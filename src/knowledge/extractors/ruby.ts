import { CONF, ResultBuilder, fileRef, symbolRef, typeTarget, type ExtractResult } from './common.ts';

/**
 * Ruby regex/indentation extractor.
 *  - Symbols: `class X < Y` (EXTENDS), `module X`, `def m` / `def self.m`; a block ends at the
 *    next `end` with the opener's indentation (idiomatic Ruby formatting assumed).
 *  - ActiveRecord schema (`db/schema.rb`, `db/migrate/*.rb`): `create_table`, `t.<type> "col"`,
 *    `t.references`/`t.belongs_to`, `t.timestamps`, implicit `id`, `add_column`, `add_reference`,
 *    `add_foreign_key` — emitted like SQL DDL (migrations also MIGRATES_TO).
 *  - ActiveRecord models (`< ApplicationRecord` / `< ActiveRecord::Base`): table from
 *    `self.table_name` or Rails' default pluralisation, `belongs_to` foreign keys. Model edges are
 *    low confidence: pluralisation is a heuristic and inflections can be customised.
 */
export const PARSER_NAME = 'ruby-regex';
export const PARSER_VERSION = 1;

const CLASS_RE = /^class\s+([A-Z][\w:]*)(?:\s*<\s*([A-Z][\w:]*))?/;
const MODULE_RE = /^module\s+([A-Z][\w:]*)/;
const DEF_RE = /^def\s+(self\.)?([\w?!=\[\]<>+\-*/%]+)/;
const NAME = String.raw`(?::(\w+)|["'](\w+)["'])`;
const CREATE_TABLE_RE = new RegExp(String.raw`^create_table\s*\(?\s*${NAME}(.*)$`);
const T_COLUMN_RE = new RegExp(String.raw`^t\.(\w+)\s*\(?\s*${NAME}(.*)$`);
const ADD_COLUMN_RE = new RegExp(String.raw`^add_column\s*\(?\s*${NAME}\s*,\s*${NAME}`);
const ADD_REFERENCE_RE = new RegExp(String.raw`^add_(?:reference|belongs_to)\s*\(?\s*${NAME}\s*,\s*${NAME}(.*)$`);
const ADD_FK_RE = new RegExp(String.raw`^add_foreign_key\s*\(?\s*${NAME}\s*,\s*${NAME}(.*)$`);
const TABLE_NAME_RE = /^self\.table_name\s*=\s*["'](\w+)["']/;
const BELONGS_TO_RE = /^belongs_to\s+:(\w+)(.*)$/;
const AR_BASES = new Set(['ApplicationRecord', 'ActiveRecord::Base']);
/** `t.<x>` calls that are not columns. */
const NOT_COLUMNS = new Set(['index', 'timestamps', 'references', 'belongs_to', 'check_constraint', 'foreign_key', 'remove', 'rename', 'change', 'change_default']);

const name = (m: RegExpExecArray, at: number): string => (m[at] ?? m[at + 1]!).toLowerCase();

/** Rails' default table name for a model class (`OrderItem` → `order_items`). Heuristic. */
export function tableize(className: string): string {
  const last = className.split('::').pop()!;
  return pluralize(last.replace(/([a-z\d])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').toLowerCase());
}

export function pluralize(word: string): string {
  if (/[^aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/.test(word)) return `${word}es`;
  return `${word}s`;
}

export function singularize(word: string): string {
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (/(s|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** Blank `#` comments outside quoted strings, and `=begin … =end` blocks. */
function stripRuby(text: string): string[] {
  const out: string[] = [];
  let inDoc = false;
  for (const raw of text.split('\n')) {
    if (inDoc) {
      if (/^=end\b/.test(raw)) inDoc = false;
      out.push('');
      continue;
    }
    if (/^=begin\b/.test(raw)) {
      inDoc = true;
      out.push('');
      continue;
    }
    let quote: string | null = null;
    let cut = raw.length;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i]!;
      if (quote) {
        if (ch === '\\') i++;
        else if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '#') {
        cut = i;
        break;
      }
    }
    out.push(raw.slice(0, cut));
  }
  return out;
}

interface Opener {
  kind: 'class' | 'module' | 'def' | 'table';
  indent: number;
  line: number;
  close: (endLine: number) => void;
}

export function extract(rel: string, text: string): ExtractResult {
  const b = new ResultBuilder(rel);
  const lines = stripRuby(text);
  const migration = /(^|\/)db\/migrate\//.test(rel);
  const schemaFile = migration || /(^|\/)db\/schema\.rb$/.test(rel);
  const stack: Opener[] = [];
  const names: string[] = [];
  const local = new Set<string>();
  const heritage: Array<{ name: string; base: string; line: number }> = [];
  let model: { name: string; table: string; line: number; fks: Array<{ column: string; target: string; line: number }> } | null = null;
  let currentTable: string | null = null;

  const column = (table: string, col: string, line: number, sig: string): void => {
    const ref = `column:${table}.${col}`;
    b.symbol(`${table}.${col}`, 'column', line, line, sig.slice(0, 160), true);
    b.edge(`table:${table}`, 'DEFINES', ref, line, CONF.schema);
    if (migration) b.edge(fileRef(rel), 'MIGRATES_TO', ref, line, CONF.schema);
  };
  const reference = (table: string, assoc: string, rest: string, line: number, sig: string): void => {
    const polymorphic = /polymorphic:\s*true/.test(rest);
    column(table, `${assoc}_id`, line, sig);
    if (polymorphic) column(table, `${assoc}_type`, line, sig);
    const explicit = /foreign_key:\s*\{\s*to_table:\s*(?::(\w+)|["'](\w+)["'])/.exec(rest);
    if (explicit || /foreign_key:\s*true/.test(rest)) {
      const target = explicit ? (explicit[1] ?? explicit[2]!).toLowerCase() : pluralize(assoc);
      b.edge(`column:${table}.${assoc}_id`, 'REFERENCES', `column:${target}.id`, line, CONF.foreignKey);
    }
  };
  const finishModel = (): void => {
    if (!model) return;
    const src = symbolRef(rel, model.name);
    b.edge(src, 'READS', `table:${model.table}`, model.line, CONF.orm);
    for (const fk of model.fks) {
      b.edge(src, 'READS', `column:${model.table}.${fk.column}`, fk.line, CONF.orm);
      b.edge(`column:${model.table}.${fk.column}`, 'REFERENCES', `table:${fk.target}`, fk.line, CONF.orm);
    }
    model = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const t = raw.trim();
    if (!t) continue;
    const ln = i + 1;
    const indent = raw.length - raw.trimStart().length;
    let m: RegExpExecArray | null;

    if (/^end\b/.test(t)) {
      const top = stack[stack.length - 1];
      if (top && indent <= top.indent) {
        stack.pop()!.close(ln);
        if (top.kind === 'class' || top.kind === 'module') names.pop();
      }
      continue;
    }
    if ((m = CLASS_RE.exec(t))) {
      const qualified = [...names, m[1]!].join('::');
      b.symbol(qualified, 'class', ln, ln, t, true);
      const sym = b.symbols[b.symbols.length - 1]!;
      local.add(m[1]!);
      if (m[2]) heritage.push({ name: qualified, base: m[2], line: ln });
      if (m[2] && AR_BASES.has(m[2])) {
        finishModel();
        model = { name: qualified, table: tableize(m[1]!), line: ln, fks: [] };
      }
      names.push(m[1]!);
      stack.push({ kind: 'class', indent, line: ln, close: (e) => { sym.lineEnd = e; if (model?.name === qualified) finishModel(); } });
      continue;
    }
    if ((m = MODULE_RE.exec(t))) {
      const qualified = [...names, m[1]!].join('::');
      b.symbol(qualified, 'other', ln, ln, t, true);
      const sym = b.symbols[b.symbols.length - 1]!;
      names.push(m[1]!);
      stack.push({ kind: 'module', indent, line: ln, close: (e) => { sym.lineEnd = e; } });
      continue;
    }
    if ((m = DEF_RE.exec(t))) {
      const owner = names.join('::');
      const qualified = owner ? `${owner}${m[1] ? '.' : '#'}${m[2]!}` : m[2]!;
      b.symbol(qualified, owner ? 'method' : 'function', ln, ln, t, !m[2]!.startsWith('_'));
      const sym = b.symbols[b.symbols.length - 1]!;
      // One-line `def x = expr` / `def f(a) = expr` (Ruby 3, whitespace before `=`; a setter `def x=(v)` has none)
      // and `def x; …; end` have no block of their own.
      if (!/\bend\s*$/.test(t) && !/^def\s+(?:self\.)?[\w?!]+(?:\s+=\s|\(.*\)\s*=\s)/.test(t)) {
        stack.push({ kind: 'def', indent, line: ln, close: (e) => { sym.lineEnd = e; } });
      }
      continue;
    }
    if (model && (m = TABLE_NAME_RE.exec(t))) {
      model.table = m[1]!.toLowerCase();
      continue;
    }
    if (model && (m = BELONGS_TO_RE.exec(t))) {
      const rest = m[2] ?? '';
      const fk = /foreign_key:\s*(?::(\w+)|["'](\w+)["'])/.exec(rest);
      const cls = /class_name:\s*["']([\w:]+)["']/.exec(rest);
      model.fks.push({
        column: (fk ? fk[1] ?? fk[2]! : `${m[1]!}_id`).toLowerCase(),
        target: cls ? tableize(cls[1]!) : pluralize(m[1]!.toLowerCase()),
        line: ln,
      });
      continue;
    }
    if (!schemaFile) continue;
    if ((m = CREATE_TABLE_RE.exec(t))) {
      const table = name(m, 1);
      const rest = m[3] ?? '';
      b.symbol(table, 'table', ln, ln, `create_table ${table}`, true);
      const sym = b.symbols[b.symbols.length - 1]!;
      b.edge(fileRef(rel), 'DEFINES', `table:${table}`, ln, CONF.schema);
      if (!/\bid:\s*false/.test(rest)) column(table, (/primary_key:\s*(?::(\w+)|["'](\w+)["'])/.exec(rest)?.slice(1).find(Boolean) ?? 'id').toLowerCase(), ln, `${table}.id (implicit primary key)`);
      if (/\bdo\s*(\|\s*\w+\s*\|)?\s*$/.test(rest)) {
        currentTable = table;
        stack.push({ kind: 'table', indent, line: ln, close: (e) => { sym.lineEnd = e; currentTable = null; } });
      }
      continue;
    }
    if (currentTable && (m = /^t\.timestamps\b/.exec(t))) {
      column(currentTable, 'created_at', ln, t);
      column(currentTable, 'updated_at', ln, t);
      continue;
    }
    if (currentTable && (m = T_COLUMN_RE.exec(t))) {
      const kind = m[1]!;
      if (kind === 'references' || kind === 'belongs_to') reference(currentTable, name(m, 2), m[4] ?? '', ln, t);
      else if (!NOT_COLUMNS.has(kind)) column(currentTable, name(m, 2), ln, t);
      continue;
    }
    if ((m = ADD_COLUMN_RE.exec(t))) {
      column(name(m, 1), name(m, 3), ln, t);
      continue;
    }
    if ((m = ADD_REFERENCE_RE.exec(t))) {
      reference(name(m, 1), name(m, 3), m[5] ?? '', ln, t);
      continue;
    }
    if ((m = ADD_FK_RE.exec(t))) {
      const from = name(m, 1);
      const to = name(m, 3);
      const rest = m[5] ?? '';
      const col = /column:\s*(?::(\w+)|["'](\w+)["'])/.exec(rest);
      const pk = /primary_key:\s*(?::(\w+)|["'](\w+)["'])/.exec(rest);
      const fromCol = (col ? col[1] ?? col[2]! : `${singularize(to)}_id`).toLowerCase();
      b.edge(`column:${from}.${fromCol}`, 'REFERENCES', `column:${to}.${(pk ? pk[1] ?? pk[2]! : 'id').toLowerCase()}`, ln, CONF.foreignKey);
    }
  }
  while (stack.length) stack.pop()!.close(lines.length);
  finishModel();

  for (const h of heritage) {
    const tt = typeTarget(h.base.split('::').pop()!, rel, local, new Map());
    b.edge(symbolRef(rel, h.name), 'EXTENDS', tt.ref, h.line, tt.confidence);
  }
  return b.result();
}
