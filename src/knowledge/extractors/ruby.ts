import { CONF, ResultBuilder, fileRef, symbolRef, typeTarget, type ExtractResult } from './common.ts';

/**
 * Ruby regex/indentation extractor.
 *  - Symbols: `class X < Y` (EXTENDS), `module X`, `def m` / `def self.m` / methods inside
 *    `class << self`; a block ends at the next `end` with the opener's indentation (idiomatic
 *    Ruby formatting assumed). One-line `class X; end` and endless `def x = …` open no block.
 *    Heredoc bodies and `=begin … =end` are ignored.
 *  - ActiveRecord schema (`db/[<name>_]schema.rb`, `db/[<name>_]migrate/*.rb`): `create_table`,
 *    `t.<type> "col"`, `t.references`/`t.belongs_to`, `t.timestamps`, implicit `id`, `add_column`,
 *    `add_reference`, `add_foreign_key` — emitted like SQL DDL. Migrations also emit MIGRATES_TO,
 *    including for `remove_column`, `rename_column` and `change_column`.
 *  - ActiveRecord models (`< ApplicationRecord` / `< ActiveRecord::Base`, abstract classes skipped):
 *    table from `self.table_name` or Rails' default inflection, `belongs_to` foreign keys
 *    (polymorphic ones have no target table). Model edges are low confidence: applications can
 *    customise inflections and table names at runtime.
 */
export const PARSER_NAME = 'ruby-regex';
export const PARSER_VERSION = 1;

const CLASS_RE = /^class\s+([A-Z][\w:]*)(?:\s*<\s*([A-Z][\w:]*))?/;
const SINGLETON_RE = /^class\s*<<\s*self\b/;
const MODULE_RE = /^module\s+([A-Z][\w:]*)/;
const DEF_RE = /^def\s+(self\.)?([\w?!=\[\]<>+\-*/%]+)/;
const NAME = String.raw`(?::(\w+)|["'](\w+)["'])`;
const CREATE_TABLE_RE = new RegExp(String.raw`^create_table\s*\(?\s*${NAME}(.*)$`);
const T_COLUMN_RE = new RegExp(String.raw`^t\.(\w+)\s*\(?\s*${NAME}(.*)$`);
const ADD_COLUMN_RE = new RegExp(String.raw`^add_column\s*\(?\s*${NAME}\s*,\s*${NAME}`);
const TOUCH_COLUMN_RE = new RegExp(String.raw`^(remove_column|change_column|change_column_null|change_column_default|rename_column)\s*\(?\s*${NAME}\s*,\s*${NAME}(?:\s*,\s*${NAME})?`);
const ADD_REFERENCE_RE = new RegExp(String.raw`^add_(?:reference|belongs_to)\s*\(?\s*${NAME}\s*,\s*${NAME}(.*)$`);
const ADD_FK_RE = new RegExp(String.raw`^add_foreign_key\s*\(?\s*${NAME}\s*,\s*${NAME}(.*)$`);
const TABLE_NAME_RE = /^self\.table_name\s*=\s*["'](\w+)["']/;
const ABSTRACT_RE = /^(?:self\.abstract_class\s*=\s*true|primary_abstract_class)\b/;
const BELONGS_TO_RE = /^belongs_to\s+:(\w+)(.*)$/;
/** A heredoc opener: not a left shift (`1<<BIT`, `x<<y` after an identifier, `)` or `]`). */
const HEREDOC_RE = /(?<![\w)\]])<<[~-]?(['"`]?)([A-Za-z_]\w*)\1/g;
const AR_BASES = new Set(['ApplicationRecord', 'ActiveRecord::Base']);
/** `t.<x>` calls that are not columns. */
const NOT_COLUMNS = new Set(['index', 'timestamps', 'references', 'belongs_to', 'check_constraint', 'foreign_key', 'remove', 'rename', 'change', 'change_default']);

/** Schema snapshots (`db/schema.rb`, Rails 8 `db/queue_schema.rb` …) and migrations (`db/migrate/`, `db/queue_migrate/` …). */
export const RAILS_SCHEMA_RE = /(?:^|\/)db\/(?:\w+_)?schema\.rb$/;
export const RAILS_MIGRATION_RE = /(?:^|\/)db\/(?:\w+_)?migrate\/[^/]+\.rb$/;

const name = (m: RegExpExecArray, at: number): string => (m[at] ?? m[at + 1]!).toLowerCase();
const opt = (rest: string, key: string): string | null => {
  const m = new RegExp(String.raw`\b${key}:\s*(?::(\w+)|["'](\w+)["'])`).exec(rest);
  return m ? (m[1] ?? m[2]!).toLowerCase() : null;
};

// ---------------------------------------------------------------------------------------------
// Inflection: a port of ActiveSupport's default English rules (irregulars, uncountables and the
// ordered regex rules; first match wins, most specific first). Applications can add their own
// inflections, which this cannot see.
// ---------------------------------------------------------------------------------------------
const UNCOUNTABLE = new Set(['equipment', 'information', 'rice', 'money', 'species', 'series', 'fish', 'sheep', 'jeans', 'police', 'news']);
const IRREGULAR: Array<[string, string]> = [['person', 'people'], ['man', 'men'], ['child', 'children'], ['sex', 'sexes'], ['move', 'moves'], ['zombie', 'zombies']];
const PLURAL_RULES: Array<[RegExp, string]> = [
  [/(quiz)$/, '$1zes'], [/^(oxen)$/, '$1'], [/^(ox)$/, '$1en'], [/^(m|l)ice$/, '$1ice'], [/^(m|l)ouse$/, '$1ice'],
  [/(matr|vert|ind)(?:ix|ex)$/, '$1ices'], [/(x|ch|ss|sh)$/, '$1es'], [/([^aeiouy]|qu)y$/, '$1ies'], [/(hive)$/, '$1s'],
  [/(?:([^f])fe|([lr])f)$/, '$1$2ves'], [/sis$/, 'ses'], [/([ti])a$/, '$1a'], [/([ti])um$/, '$1a'], [/(buffal|tomat)o$/, '$1oes'],
  [/(bu)s$/, '$1ses'], [/(alias|status)$/, '$1es'], [/(octop|vir)i$/, '$1i'], [/(octop|vir)us$/, '$1i'], [/^(ax|test)is$/, '$1es'],
  [/s$/, 's'], [/$/, 's'],
];
const SINGULAR_RULES: Array<[RegExp, string]> = [
  [/(database)s$/, '$1'], [/(quiz)zes$/, '$1'], [/(matr)ices$/, '$1ix'], [/(vert|ind)ices$/, '$1ex'], [/^(ox)en/, '$1'],
  [/(alias|status)(es)?$/, '$1'], [/(octop|vir)(us|i)$/, '$1us'], [/^(a)x[ie]s$/, '$1xis'], [/(cris|test)(is|es)$/, '$1is'],
  [/(shoe)s$/, '$1'], [/(o)es$/, '$1'], [/(bus)(es)?$/, '$1'], [/^(m|l)ice$/, '$1ouse'], [/(x|ch|ss|sh)es$/, '$1'],
  [/(m)ovies$/, '$1ovie'], [/(s)eries$/, '$1eries'], [/([^aeiouy]|qu)ies$/, '$1y'], [/([lr])ves$/, '$1f'], [/(tive)s$/, '$1'],
  [/(hive)s$/, '$1'], [/([^f])ves$/, '$1fe'], [/(^analy)(sis|ses)$/, '$1sis'],
  [/((a)naly|(b)a|(d)iagno|(p)arenthe|(p)rogno|(s)ynop|(t)he)(sis|ses)$/, '$1sis'], [/([ti])a$/, '$1um'], [/(n)ews$/, '$1ews'],
  [/(ss)$/, '$1'], [/s$/, ''],
];

function inflect(word: string, rules: Array<[RegExp, string]>, irregular: Map<string, string>): string {
  const lower = word.toLowerCase();
  if (UNCOUNTABLE.has(lower)) return word;
  const parts = lower.split('_');
  const last = parts.pop()!;
  // Irregulars match as a suffix, like ActiveSupport's /(m)an$/ rule: woman → women, salesperson → salespeople.
  for (const [from, to] of irregular) {
    if (last.endsWith(from)) return [...parts, last.slice(0, last.length - from.length) + to].join('_');
  }
  for (const [re, rep] of rules) if (re.test(last)) return [...parts, last.replace(re, rep)].join('_');
  return lower;
}
const PLURAL_IRREGULAR = new Map(IRREGULAR);
const SINGULAR_IRREGULAR = new Map(IRREGULAR.map(([s, p]) => [p, s]));

export const pluralize = (word: string): string => inflect(word, PLURAL_RULES, PLURAL_IRREGULAR);
export const singularize = (word: string): string => inflect(word, SINGULAR_RULES, SINGULAR_IRREGULAR);

/** Rails' default table name for a model class (`OrderItem` → `order_items`, `Person` → `people`). */
export function tableize(className: string): string {
  const last = className.split('::').pop()!;
  return pluralize(last.replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase());
}

/** Blank `#` comments outside quoted strings, `=begin … =end` blocks and heredoc bodies. */
function stripRuby(text: string): string[] {
  const out: string[] = [];
  let inDoc = false;
  const heredocs: string[] = [];
  const all = text.split('\n');
  for (let n = 0; n < all.length; n++) {
    const raw = all[n]!;
    if (heredocs.length) {
      if (raw.trim() === heredocs[0]) heredocs.shift();
      out.push('');
      continue;
    }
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
    const kept = raw.slice(0, cut);
    // Only treat it as a heredoc if its terminator line exists: a stray `<<X` must never blank the rest of the file.
    for (const h of kept.matchAll(HEREDOC_RE)) {
      if (all.slice(n + 1).some((l) => l.trim() === h[2])) heredocs.push(h[2]!);
    }
    out.push(kept);
  }
  return out;
}

interface Opener {
  kind: 'class' | 'module' | 'singleton' | 'def' | 'table';
  indent: number;
  close: (endLine: number) => void;
}

interface Model {
  name: string;
  table: string;
  line: number;
  abstract: boolean;
  fks: Array<{ column: string; target: string | null; line: number }>;
}

/** A one-line block such as `class X < Y; end` or `def x; 1; end`. */
const closesOnSameLine = (t: string): boolean => /(?:;|\s)end\s*;?\s*$/.test(t);

export function extract(rel: string, text: string): ExtractResult {
  const b = new ResultBuilder(rel);
  const lines = stripRuby(text);
  const migration = RAILS_MIGRATION_RE.test(rel);
  const schemaFile = migration || RAILS_SCHEMA_RE.test(rel);
  const stack: Opener[] = [];
  const names: string[] = [];
  const local = new Set<string>();
  const heritage: Array<{ name: string; base: string; line: number }> = [];
  const models: Model[] = [];
  let currentTable: string | null = null;

  const column = (table: string, col: string, line: number, sig: string): void => {
    const ref = `column:${table}.${col}`;
    b.symbol(`${table}.${col}`, 'column', line, line, sig.slice(0, 160), true);
    b.edge(`table:${table}`, 'DEFINES', ref, line, CONF.schema);
    if (migration) b.edge(fileRef(rel), 'MIGRATES_TO', ref, line, CONF.schema);
  };
  const reference = (table: string, assoc: string, rest: string, line: number, sig: string): void => {
    column(table, `${assoc}_id`, line, sig);
    if (/polymorphic:\s*true/.test(rest)) {
      column(table, `${assoc}_type`, line, sig);
      return; // a polymorphic reference has no single target table
    }
    const toTable = /foreign_key:\s*\{[^}]*\bto_table:\s*(?::(\w+)|["'](\w+)["'])/.exec(rest);
    if (toTable || /foreign_key:\s*(?:true|\{)/.test(rest)) {
      const target = toTable ? (toTable[1] ?? toTable[2]!).toLowerCase() : pluralize(assoc);
      b.edge(`column:${table}.${assoc}_id`, 'REFERENCES', `column:${target}.id`, line, CONF.foreignKey);
    }
  };
  const currentModel = (): Model | undefined => {
    const top = [...stack].reverse().find((o) => o.kind === 'class');
    return top ? models.find((m) => m.name === names.join('::')) : undefined;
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
    if (SINGLETON_RE.test(t)) {
      if (!closesOnSameLine(t)) stack.push({ kind: 'singleton', indent, close: () => {} });
      continue;
    }
    if ((m = CLASS_RE.exec(t))) {
      const qualified = [...names, m[1]!].join('::');
      b.symbol(qualified, 'class', ln, ln, t, true);
      const sym = b.symbols[b.symbols.length - 1]!;
      local.add(m[1]!);
      if (m[2]) heritage.push({ name: qualified, base: m[2], line: ln });
      // ApplicationRecord itself is abstract by convention.
      if (m[2] && AR_BASES.has(m[2])) models.push({ name: qualified, table: tableize(m[1]!), line: ln, abstract: m[1] === 'ApplicationRecord', fks: [] });
      if (!closesOnSameLine(t)) {
        names.push(m[1]!);
        stack.push({ kind: 'class', indent, close: (e) => { sym.lineEnd = e; } });
      }
      continue;
    }
    if ((m = MODULE_RE.exec(t))) {
      const qualified = [...names, m[1]!].join('::');
      b.symbol(qualified, 'other', ln, ln, t, true);
      const sym = b.symbols[b.symbols.length - 1]!;
      if (!closesOnSameLine(t)) {
        names.push(m[1]!);
        stack.push({ kind: 'module', indent, close: (e) => { sym.lineEnd = e; } });
      }
      continue;
    }
    if ((m = DEF_RE.exec(t))) {
      const owner = names.join('::');
      const singleton = Boolean(m[1]) || stack.some((o) => o.kind === 'singleton');
      const qualified = owner ? `${owner}${singleton ? '.' : '#'}${m[2]!}` : m[2]!;
      b.symbol(qualified, owner ? 'method' : 'function', ln, ln, t, !m[2]!.startsWith('_'));
      const sym = b.symbols[b.symbols.length - 1]!;
      // Endless `def x = expr` / `def f(a) = expr` (Ruby 3: whitespace before `=`; a setter `def x=(v)` has none)
      // and `def x; …; end` have no block of their own.
      if (!closesOnSameLine(t) && !/^def\s+(?:self\.)?[\w?!]+(?:\s+=\s|\(.*\)\s*=\s)/.test(t)) {
        stack.push({ kind: 'def', indent, close: (e) => { sym.lineEnd = e; } });
      }
      continue;
    }
    const model = currentModel();
    if (model && ABSTRACT_RE.test(t)) {
      model.abstract = true;
      continue;
    }
    if (model && (m = TABLE_NAME_RE.exec(t))) {
      model.table = m[1]!.toLowerCase();
      continue;
    }
    if (model && (m = BELONGS_TO_RE.exec(t))) {
      const rest = m[2] ?? '';
      const cls = /class_name:\s*["']([\w:]+)["']/.exec(rest);
      model.fks.push({
        column: opt(rest, 'foreign_key') ?? `${m[1]!.toLowerCase()}_id`,
        target: /polymorphic:\s*true/.test(rest) ? null : cls ? tableize(cls[1]!) : pluralize(m[1]!.toLowerCase()),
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
      // No implicit key with `id: false` or a composite `primary_key: [...]` (its columns are declared below).
      if (!/\bid:\s*false/.test(rest) && !/primary_key:\s*\[/.test(rest)) {
        const pk = opt(rest, 'primary_key') ?? 'id';
        column(table, pk, ln, `${table}.${pk} (implicit primary key)`);
      }
      if (/\bdo\s*(\|\s*\w+\s*\|)?\s*$/.test(rest)) {
        currentTable = table;
        stack.push({ kind: 'table', indent, close: (e) => { sym.lineEnd = e; currentTable = null; } });
      }
      continue;
    }
    if (currentTable && /^t\.timestamps\b/.test(t)) {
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
    if (migration && (m = TOUCH_COLUMN_RE.exec(t))) {
      const table = name(m, 2);
      b.edge(fileRef(rel), 'MIGRATES_TO', `column:${table}.${name(m, 4)}`, ln, CONF.schema);
      if (m[1] === 'rename_column' && (m[6] ?? m[7])) column(table, name(m, 6), ln, t);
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
      const fromCol = opt(rest, 'column') ?? `${singularize(to)}_id`;
      b.edge(`column:${from}.${fromCol}`, 'REFERENCES', `column:${to}.${opt(rest, 'primary_key') ?? 'id'}`, ln, CONF.foreignKey);
    }
  }
  while (stack.length) stack.pop()!.close(lines.length);

  for (const model of models) {
    if (model.abstract) continue;
    const src = symbolRef(rel, model.name);
    b.edge(src, 'READS', `table:${model.table}`, model.line, CONF.orm);
    for (const fk of model.fks) {
      b.edge(src, 'READS', `column:${model.table}.${fk.column}`, fk.line, CONF.orm);
      if (fk.target) b.edge(`column:${model.table}.${fk.column}`, 'REFERENCES', `table:${fk.target}`, fk.line, CONF.orm);
    }
  }
  for (const h of heritage) {
    const tt = typeTarget(h.base.split('::').pop()!, rel, local, new Map());
    b.edge(symbolRef(rel, h.name), 'EXTENDS', tt.ref, h.line, tt.confidence);
  }
  return b.result();
}
