import {
  CONF, ResultBuilder, blockEnd, braceDepths, fileRef, splitTopLevel, stripCLike, symbolRef, unresolvedSymbolRef, type ExtractResult,
} from './common.ts';
import { pluralize } from './ruby.ts';

/**
 * PHP regex/brace-depth extractor.
 *  - Symbols: namespace-qualified classes/interfaces/traits/enums (EXTENDS/IMPLEMENTS), methods, functions;
 *    `use` imports (module refs: PSR-4 autoload paths are not resolved); Laravel `Route::<verb>()` endpoints.
 *  - Laravel migrations (`database/migrations/*.php`, or any `Schema::create`/`Schema::table`): columns,
 *    `foreignId()->constrained()`, `foreign()->references()->on()` and drops/renames, like SQL DDL; migration
 *    files also MIGRATES_TO.
 *  - Eloquent models (`extends Model`/`Authenticatable`/`Pivot`): table from `$table` or Laravel's default
 *    (snake_case, pluralised), `$fillable` columns, `belongsTo` foreign keys — ORM confidence.
 *  - Doctrine entities with PHP 8 attributes (`#[ORM\Entity]`): `#[ORM\Table]`, `#[ORM\Column]`, `#[ORM\Id]`,
 *    owning `#[ORM\ManyToOne]`/`#[ORM\OneToOne]` + `#[ORM\JoinColumn]`; implicit names follow Symfony's default
 *    underscore naming — ORM confidence. Docblock annotations (`@ORM\Entity`) are not read.
 */
export const PARSER_NAME = 'php-regex';
export const PARSER_VERSION = 1;

export const LARAVEL_MIGRATION_RE = /(?:^|\/)database\/migrations\/[^/]+\.php$/;

const NAMESPACE_RE = /^namespace\s+([\w\\]+)\s*[;{]/;
const USE_RE = /^use\s+([\w\\]+)(?:\s+as\s+(\w+))?\s*;/;
const CLASS_RE = /^(?:(?:abstract|final|readonly)\s+)*(class|interface|trait|enum)\s+(\w+)(?:\s*:\s*\w+)?(?:\s+extends\s+([\w\\]+(?:\s*,\s*[\w\\]+)*))?(?:\s+implements\s+([\w\\,\s]+))?/;
const FUNCTION_RE = /^(?:(?:public|protected|private|static|abstract|final)\s+)*function\s+&?(\w+)\s*\(/;
const ROUTE_RE = /Route::(get|post|put|patch|delete|options|any|match)\(\s*(?:\[[^\]]*\]\s*,\s*)?['"]([^'"]*)['"]/g;
const SCHEMA_RE = /Schema::(create|table)\(\s*['"](\w+)['"]/;
const ELOQUENT_BASES = new Set(['Model', 'Authenticatable', 'Pivot', 'MorphPivot', 'User']);
const PROPERTY_RE = /^(?:(?:public|protected|private|readonly|static|var)\s+)+(?:\??[\w\\|]+\s+)?\$(\w+)/;

/** Laravel's Str::snake: `OrderItem` → `order_item`. */
export function phpSnake(name: string): string {
  return name.replace(/([a-z\d])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').toLowerCase();
}

/** Blank `#` comments (not `#[` attributes) outside quoted strings, preserving offsets. */
function stripHashComments(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      let quote: string | null = null;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i]!;
        if (quote) {
          if (ch === '\\') i++;
          else if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '/' && (line[i + 1] === '/' || line[i + 1] === '*')) return line; // left to stripCLike
        else if (ch === '#' && line[i + 1] !== '[') return line.slice(0, i) + ' '.repeat(line.length - i);
      }
      return line;
    })
    .join('\n');
}

const short = (fqcn: string): string => fqcn.replace(/^\\/, '').split('\\').pop()!;
const arg = (s: string, at: number): string | null => {
  const parts = splitTopLevel(s);
  const m = parts[at] ? /^\s*['"]([^'"]+)['"]\s*$/.exec(parts[at]!) : null;
  return m ? m[1]! : null;
};
/** Named attribute argument `key: 'v'` (or `key="v"`) at the top level of an attribute's arguments. */
const named = (args: string, key: string): string | null => {
  for (const part of splitTopLevel(args)) {
    const m = new RegExp(`^\\s*${key}\\s*[:=]\\s*['"]([^'"]+)['"]\\s*$`).exec(part);
    if (m) return m[1]!;
  }
  return null;
};
/** Arguments of the first `#[ORM\<name>(...)]` / `#[<name>(...)]` in `text`; '' when it has none; null when absent. */
const attr = (text: string, name: string): string | null => {
  const m = new RegExp(`(?:ORM\\\\|\\\\?Doctrine\\\\ORM\\\\Mapping\\\\|\\b)${name}\\b\\s*(\\()?`).exec(text);
  if (!m) return null;
  if (!m[1]) return '';
  let depth = 0;
  const start = m.index + m[0].length - 1;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(start + 1, i);
  }
  return text.slice(start + 1);
};

interface ClassInfo {
  name: string;
  qualified: string;
  start: number;
  end: number;
  depth: number;
  base: string | null;
  attrs: string;
}

export function extract(rel: string, text: string): ExtractResult {
  const b = new ResultBuilder(rel);
  const { code, skeleton } = stripCLike(stripHashComments(text));
  const lines = code.split('\n');
  const skel = skeleton.split('\n');
  const depths = braceDepths(skel);
  const migration = LARAVEL_MIGRATION_RE.test(rel);
  let ns = '';
  const aliases = new Map<string, string>();
  const classes: ClassInfo[] = [];
  let attrs: string[] = [];

  // Pass 1: namespace, imports, types, functions, routes.
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!.trim();
    if (!t) continue;
    const ln = i + 1;
    const depth = depths[i] ?? 0;
    let m: RegExpExecArray | null;
    if ((m = NAMESPACE_RE.exec(t))) {
      ns = m[1]!;
      continue;
    }
    if (depth <= 1 && (m = USE_RE.exec(t)) && !classes.some((c) => ln > c.start + 1 && ln <= c.end)) {
      aliases.set(m[2] ?? short(m[1]!), m[1]!);
      b.edge(fileRef(rel), 'IMPORTS', `module:${m[1]!.replace(/\\/g, '.')}`, ln, CONF.moduleImport);
      continue;
    }
    if (t.startsWith('#[')) {
      attrs.push(t);
      continue;
    }
    if ((m = CLASS_RE.exec(t))) {
      const name = m[2]!;
      const qualified = ns ? `${ns}\\${name}` : name;
      const end = blockEnd(skel, i);
      b.symbol(qualified, m[1] === 'interface' ? 'interface' : m[1] === 'enum' ? 'type' : 'class', ln, end, t, true);
      const bases = (m[3] ?? '').split(',').map((x) => x.trim()).filter(Boolean);
      for (const base of bases) b.edge(symbolRef(rel, qualified), 'EXTENDS', unresolvedSymbolRef(short(aliases.get(base) ?? base)), ln, CONF.inheritanceUnresolved);
      for (const base of (m[4] ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
        b.edge(symbolRef(rel, qualified), 'IMPLEMENTS', unresolvedSymbolRef(short(aliases.get(base) ?? base)), ln, CONF.inheritanceUnresolved);
      }
      classes.push({ name, qualified, start: i, end, depth, base: bases[0] ? short(aliases.get(bases[0]) ?? bases[0]) : null, attrs: attrs.join(' ') });
      attrs = [];
      continue;
    }
    attrs = [];
    if ((m = FUNCTION_RE.exec(t))) {
      const owner = classes.find((c) => ln > c.start + 1 && ln <= c.end && depth === c.depth + 1);
      if (owner) b.symbol(`${owner.qualified}::${m[1]!}`, 'method', ln, blockEnd(skel, i), t, !/\bprivate\b/.test(t));
      else if (!classes.some((c) => ln > c.start + 1 && ln <= c.end)) b.symbol(ns ? `${ns}\\${m[1]!}` : m[1]!, 'function', ln, blockEnd(skel, i), t, true);
    }
  }
  for (const r of code.matchAll(ROUTE_RE)) {
    const verb = r[1] === 'any' || r[1] === 'match' ? 'ANY' : r[1]!.toUpperCase();
    const path = r[2]!.startsWith('/') ? r[2]! : `/${r[2]!}`;
    const ln = code.slice(0, r.index).split('\n').length;
    b.symbol(`${verb} ${path}`, 'endpoint', ln, ln, (lines[ln - 1] ?? '').trim(), true);
    b.edge(fileRef(rel), 'DEFINES', `endpoint:${verb} ${path}`, ln, CONF.endpoint);
  }

  laravelSchema(b, rel, lines, skel, depths, migration);
  const tableOf = new Map<string, string>();
  for (const c of classes) {
    if (c.base && ELOQUENT_BASES.has(c.base)) eloquentModel(b, rel, lines, skel, depths, c, tableOf);
    else if (attr(c.attrs, 'Entity') !== null) doctrineEntity(b, rel, lines, skel, depths, c, classes);
  }
  return b.result();
}

// --------------------------------------------------------------------------------------------------
// Laravel migrations
// --------------------------------------------------------------------------------------------------
function laravelSchema(b: ResultBuilder, rel: string, lines: string[], skel: string[], depths: number[], migration: boolean): void {
  let table: string | null = null;
  let tableEnd = -1;
  const column = (t: string, col: string, line: number, sig: string): void => {
    b.symbol(`${t}.${col}`, 'column', line, line, sig.slice(0, 160), true);
    b.edge(`table:${t}`, 'DEFINES', `column:${t}.${col}`, line, CONF.schema);
    if (migration) b.edge(fileRef(rel), 'MIGRATES_TO', `column:${t}.${col}`, line, CONF.schema);
  };
  const touch = (t: string, col: string, line: number): void => b.edge(fileRef(rel), 'MIGRATES_TO', `column:${t}.${col}`, line, CONF.schema);
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!.trim();
    if (!t) continue;
    const ln = i + 1;
    if (table && i > tableEnd) table = null;
    const s = SCHEMA_RE.exec(t);
    if (s) {
      table = s[2]!.toLowerCase();
      tableEnd = blockEnd(skel, i) - 1;
      if (s[1] === 'create') {
        b.symbol(table, 'table', ln, tableEnd + 1, `Schema::create ${table}`, true);
        b.edge(fileRef(rel), 'DEFINES', `table:${table}`, ln, CONF.schema);
      }
      continue;
    }
    if (!table || (depths[i] ?? 0) === 0) continue;
    for (const call of t.matchAll(/\$table->(\w+)\(([^)]*)\)((?:->\w+\([^)]*\))*)/g)) {
      const [, method, args = '', chain = ''] = call;
      const first = arg(args, 0)?.toLowerCase() ?? null;
      switch (method) {
        case 'id': case 'bigIncrements': case 'increments': column(table, first ?? 'id', ln, t); break;
        case 'timestamps': case 'timestampsTz': case 'nullableTimestamps': column(table, 'created_at', ln, t); column(table, 'updated_at', ln, t); break;
        case 'softDeletes': case 'softDeletesTz': column(table, first ?? 'deleted_at', ln, t); break;
        case 'rememberToken': column(table, 'remember_token', ln, t); break;
        case 'morphs': case 'nullableMorphs': case 'uuidMorphs': if (first) { column(table, `${first}_id`, ln, t); column(table, `${first}_type`, ln, t); } break;
        case 'foreignId': case 'foreignUuid': case 'foreignIdFor': {
          const col = method === 'foreignIdFor' ? (arg(args, 1)?.toLowerCase() ?? `${phpSnake(short(/^\s*([\w\\]+)::class/.exec(args)?.[1] ?? 'model'))}_id`) : first;
          if (!col) break;
          column(table, col, ln, t);
          const constrained = /->constrained\(([^)]*)\)/.exec(chain);
          if (constrained) {
            const target = arg(constrained[1]!, 0)?.toLowerCase() ?? pluralize(col.replace(/_id$/, ''));
            b.edge(`column:${table}.${col}`, 'REFERENCES', `column:${target}.id`, ln, CONF.foreignKey);
          }
          break;
        }
        case 'foreign': {
          const on = /->on\(\s*['"](\w+)['"]/.exec(chain)?.[1];
          const ref = /->references\(\s*['"](\w+)['"]/.exec(chain)?.[1] ?? 'id';
          if (first && on) b.edge(`column:${table}.${first}`, 'REFERENCES', `column:${on.toLowerCase()}.${ref.toLowerCase()}`, ln, CONF.foreignKey);
          break;
        }
        case 'dropColumn': case 'dropIfExists': {
          const cols = /^\s*\[/.test(args) ? [...args.matchAll(/['"](\w+)['"]/g)].map((x) => x[1]!) : first ? [first] : [];
          if (method === 'dropColumn') for (const c of cols) touch(table, c.toLowerCase(), ln);
          break;
        }
        case 'renameColumn': {
          const to = arg(args, 1)?.toLowerCase();
          if (first) touch(table, first, ln);
          if (to) column(table, to, ln, t);
          break;
        }
        case 'index': case 'unique': case 'primary': case 'dropIndex': case 'dropUnique': case 'dropForeign': case 'dropPrimary':
        case 'engine': case 'charset': case 'collation': case 'comment': case 'spatialIndex': case 'fullText':
          break;
        default:
          if (first && /^[a-z]\w*$/i.test(method!)) {
            if (/->change\(\)/.test(chain)) touch(table, first, ln);
            else column(table, first, ln, t);
          }
      }
    }
  }
}

// --------------------------------------------------------------------------------------------------
// Eloquent
// --------------------------------------------------------------------------------------------------
function eloquentModel(b: ResultBuilder, rel: string, lines: string[], skel: string[], depths: number[], c: ClassInfo, tableOf: Map<string, string>): void {
  let table = pluralize(phpSnake(c.name));
  const fillable: Array<{ col: string; line: number }> = [];
  const fks: Array<{ col: string; target: string; line: number }> = [];
  let method: string | null = null;
  const oneLine = c.end === c.start + 1;
  for (let i = oneLine ? c.start : c.start + 1; i < c.end && i < lines.length; i++) {
    // A one-line model (`class X extends Model { protected $table = 'x'; }`) is read from its body text.
    const t = oneLine ? lines[i]!.slice(lines[i]!.indexOf('{') + 1, lines[i]!.lastIndexOf('}')).trim() : lines[i]!.trim();
    const ln = i + 1;
    const depth = oneLine ? c.depth + 1 : (depths[i] ?? 0);
    if (depth === c.depth + 1) {
      const fn = FUNCTION_RE.exec(t);
      if (fn) method = fn[1]!;
      const tbl = /^(?:protected|public)\s+(?:string\s+)?\$table\s*=\s*['"](\w+)['"]/.exec(t);
      if (tbl) table = tbl[1]!.toLowerCase();
      if (/^(?:protected|public)\s+(?:array\s+)?\$fillable\s*=/.test(t)) {
        let j = i;
        let body = t;
        while (!body.includes(']') && j + 1 < c.end) body += ` ${lines[++j]!.trim()}`;
        for (const m of body.matchAll(/['"](\w+)['"]/g)) fillable.push({ col: m[1]!.toLowerCase(), line: ln });
      }
    }
    const bt = /\$this->belongsTo\(\s*([\w\\]+)::class\s*(?:,\s*([^)]*))?\)/.exec(t);
    if (bt && method) {
      const target = short(bt[1]!);
      const fk = bt[2] ? arg(bt[2], 0) : null;
      fks.push({ col: (fk ?? `${phpSnake(method)}_id`).toLowerCase(), target, line: ln });
    }
  }
  tableOf.set(c.name, table);
  const src = symbolRef(rel, c.qualified);
  b.edge(src, 'READS', `table:${table}`, c.start + 1, CONF.orm);
  for (const f of fillable) b.edge(src, 'READS', `column:${table}.${f.col}`, f.line, CONF.orm);
  for (const fk of fks) {
    b.edge(src, 'READS', `column:${table}.${fk.col}`, fk.line, CONF.orm);
    b.edge(`column:${table}.${fk.col}`, 'REFERENCES', `table:${tableOf.get(fk.target) ?? pluralize(phpSnake(fk.target))}`, fk.line, CONF.orm);
  }
  void skel;
}

// --------------------------------------------------------------------------------------------------
// Doctrine (PHP 8 attributes)
// --------------------------------------------------------------------------------------------------
function doctrineEntity(b: ResultBuilder, rel: string, lines: string[], skel: string[], depths: number[], c: ClassInfo, classes: ClassInfo[]): void {
  const tableName = (cls: ClassInfo): string => (named(attr(cls.attrs, 'Table') ?? '', 'name') ?? phpSnake(cls.name)).toLowerCase();
  const table = tableName(c);
  const src = symbolRef(rel, c.qualified);
  b.edge(src, 'READS', `table:${table}`, c.start + 1, CONF.orm);
  let pending: string[] = [];
  let open = 0;
  for (let i = c.start + 1; i < c.end && i < lines.length; i++) {
    const t = lines[i]!.trim();
    if (!t) continue;
    if (open === 0 && (depths[i] ?? 0) !== c.depth + 1) {
      pending = [];
      continue;
    }
    if (open > 0 || t.startsWith('#[')) {
      pending.push(t);
      open = Math.max(0, open + (skel[i]!.match(/\[/g)?.length ?? 0) - (skel[i]!.match(/\]/g)?.length ?? 0));
      if (!/\]\s*\S/.test(t) || open > 0) continue; // attribute alone on its line
    }
    const decl = t.replace(/^(?:#\[[^\]]*\]\s*)+/, '');
    const p = PROPERTY_RE.exec(decl);
    const a = pending.join(' ');
    pending = [];
    if (!p) continue;
    const ln = i + 1;
    const field = p[1]!;
    if (attr(a, 'OneToMany') !== null || attr(a, 'ManyToMany') !== null || attr(a, 'Embedded') !== null) continue;
    const owning = attr(a, 'ManyToOne') ?? attr(a, 'OneToOne');
    if (owning !== null) {
      const join = attr(a, 'JoinColumn');
      if (attr(a, 'OneToOne') !== null && (/mappedBy\s*:/.test(owning) || join === null) && attr(a, 'ManyToOne') === null) continue;
      const targetClass = short(/targetEntity\s*:\s*([\w\\]+)::class/.exec(owning)?.[1] ?? (/\$\w+/.test(decl) ? (/\??([\w\\]+)\s+\$/.exec(decl)?.[1] ?? '') : ''));
      if (!targetClass) continue;
      const refCol = (join ? named(join, 'referencedColumnName') : null) ?? 'id';
      const col = (join ? named(join, 'name') : null) ?? `${phpSnake(field)}_${refCol}`;
      const target = classes.find((x) => x.name === targetClass);
      const targetTable = target ? tableName(target) : phpSnake(targetClass);
      b.edge(src, 'READS', `column:${table}.${col.toLowerCase()}`, ln, CONF.orm);
      b.edge(`column:${table}.${col.toLowerCase()}`, 'REFERENCES', `column:${targetTable}.${refCol.toLowerCase()}`, ln, CONF.orm);
      continue;
    }
    // Unlike JPA, an unmapped Doctrine property is not a column: only #[ORM\Column] / #[ORM\Id] map.
    const column = attr(a, 'Column');
    if (column === null && attr(a, 'Id') === null) continue;
    b.edge(src, 'READS', `column:${table}.${(named(column ?? '', 'name') ?? phpSnake(field)).toLowerCase()}`, ln, CONF.orm);
  }
}
