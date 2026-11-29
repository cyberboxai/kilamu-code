import {
  CONF, ResultBuilder, blankOut, blockEnd, braceDepths, fileRef, splitTopLevel, stripCLike, symbolRef, unresolvedSymbolRef, type ExtractResult,
} from './common.ts';
import { pluralize } from './ruby.ts';

/**
 * PHP regex/brace-depth extractor.
 *  - Symbols: namespace-qualified classes/interfaces/traits/enums (EXTENDS/IMPLEMENTS), methods, functions;
 *    `use` imports (module refs: PSR-4 autoload paths are not resolved); Laravel `Route::<verb>()` endpoints,
 *    with `Route::prefix()->group()` / `Route::group(['prefix' => …])` prefixes applied.
 *  - Laravel migrations (`database/migrations/*.php`, or any `Schema::create`/`Schema::table`): column-type
 *    calls, `foreignId()->constrained()`, `foreign()->references()->on()` and drops/renames, like SQL DDL;
 *    migration files also MIGRATES_TO.
 *  - Eloquent models (non-abstract classes extending Illuminate's `Model`/`Authenticatable`/`Pivot`/`User`):
 *    table from `$table` or Laravel's default (snake_case, pluralised), `$fillable` columns, `belongsTo`
 *    foreign keys — ORM confidence.
 *  - Doctrine entities with PHP 8 attributes (`#[ORM\Entity]`): `#[ORM\Table]`, `#[ORM\Column]`, `#[ORM\Id]`,
 *    owning `#[ORM\ManyToOne]`/`#[ORM\OneToOne]` + `#[ORM\JoinColumn]`; implicit names follow Doctrine's
 *    number-aware underscore naming — ORM confidence. Docblock annotations (`@ORM\Entity`) are not read.
 */
export const PARSER_NAME = 'php-regex';
export const PARSER_VERSION = 1;

export const LARAVEL_MIGRATION_RE = /(?:^|\/)database\/migrations\/[^/]+\.php$/;

const NAMESPACE_RE = /^namespace\s+([\w\\]+)\s*[;{]/;
const USE_RE = /^use\s+([\w\\]+)(?:\s+as\s+(\w+))?\s*;/;
const CLASS_RE = /^((?:(?:abstract|final|readonly)\s+)*)(class|interface|trait|enum)\s+(\w+)(?:\s*:\s*\w+)?(?:\s+extends\s+([\w\\]+(?:\s*,\s*[\w\\]+)*))?(?:\s+implements\s+([\w\\,\s]+))?/;
const FUNCTION_RE = /^(?:(?:public|protected|private|static|abstract|final)\s+)*function\s+&?(\w+)\s*\(/;
const ROUTE_RE = /Route::(get|post|put|patch|delete|options|any|match)\(\s*(?:\[[^\]]*\]\s*,\s*)?['"]([^'"]*)['"]/g;
const ROUTE_PREFIX_RE = /Route::(?:\w+\([^)]*\)\s*->\s*)*prefix\(\s*['"]([^'"]*)['"]\s*\)[^;]*->\s*group\(/;
const ROUTE_GROUP_RE = /Route::group\(\s*(?=\[|array\s*\()/;
const GROUP_PREFIX_RE = /['"]prefix['"]\s*=>\s*['"]([^'"]*)['"]/;
const SCHEMA_RE = /Schema::(?:connection\([^)]*\)\s*->\s*)?(create|table)\(\s*['"](\w+)['"]/;
const HEREDOC_RE = /<<<[ \t]*(["']?)([A-Za-z_]\w*)\1[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??[ \t]*\2\b/g;
/** Eloquent bases accepted when the base resolves to `Illuminate\…`. */
const ELOQUENT_BASES = new Set(['Model', 'Authenticatable', 'Pivot', 'MorphPivot', 'User']);
/** Accepted without an import (snippets, aliases resolved elsewhere); `User` is too often an app class. */
const ELOQUENT_BARE = new Set(['Model', 'Authenticatable', 'Pivot', 'MorphPivot']);
const PROPERTY_RE = /^(?:(?:public|protected|private|readonly|static|var)\s+)+(?:(\??[\w\\|]+)\s+)?\$(\w+)/;
const BUILTIN_TYPES = new Set(['int', 'float', 'string', 'bool', 'array', 'mixed', 'iterable', 'object', 'callable', 'null', 'false', 'true', 'void', 'never']);

/** Blueprint methods that add a column named by their first argument (or a fixed default). */
const COLUMN_TYPES = new Map<string, string | null>([
  ...['bigInteger', 'binary', 'boolean', 'char', 'date', 'dateTime', 'dateTimeTz', 'decimal', 'double', 'enum', 'float', 'geography',
    'geometry', 'geometryCollection', 'integer', 'json', 'jsonb', 'lineString', 'longText', 'mediumInteger', 'mediumText',
    'multiLineString', 'multiPoint', 'multiPolygon', 'point', 'polygon', 'set', 'smallInteger', 'string', 'text', 'time', 'timeTz',
    'timestamp', 'timestampTz', 'tinyInteger', 'tinyText', 'unsignedBigInteger', 'unsignedDecimal', 'unsignedDouble', 'unsignedFloat',
    'unsignedInteger', 'unsignedMediumInteger', 'unsignedSmallInteger', 'unsignedTinyInteger', 'vector', 'year']
    .map((m) => [m, null] as [string, string | null]),
  ['uuid', 'uuid'], ['ulid', 'ulid'], ['ipAddress', 'ip_address'], ['macAddress', 'mac_address'],
  ...['id', 'bigIncrements', 'increments', 'mediumIncrements', 'smallIncrements', 'tinyIncrements'].map((m) => [m, 'id'] as [string, string]),
]);
const FOREIGN_ID = new Set(['foreignId', 'foreignUuid', 'foreignUlid', 'foreignIdFor']);

/** Laravel's `Str::snake`: an underscore before every capital but the first — `OrderItem` → `order_item`, `HTMLParser` → `h_t_m_l_parser`. */
export function phpSnake(name: string): string {
  return name.replace(/(.)(?=[A-Z])/g, '$1_').toLowerCase();
}

/** Doctrine's number-aware `UnderscoreNamingStrategy`: `salesRep` → `sales_rep`, `HTMLParser` → `htmlparser`. */
export function doctrineSnake(name: string): string {
  return name.replace(/(?<=[a-z0-9])([A-Z])/g, '_$1').toLowerCase();
}

/** Blank heredoc/nowdoc bodies (offsets and newlines preserved) so their text is neither code nor braces. */
function blankHeredocs(text: string): string {
  return text.replace(HEREDOC_RE, (all: string, _q: string, _id: string, body: string | undefined) => {
    if (!body) return all; // empty heredoc: nothing to blank
    const head = all.slice(0, all.indexOf('\n') + 1);
    return head + blankOut(body) + all.slice(head.length + body.length);
  });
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

/** Merge `->…` continuation lines into the statement they continue; the merged lines become empty (indices kept). */
function joinChains(lines: string[]): string[] {
  const out = lines.slice();
  for (let i = out.length - 1; i > 0; i--) {
    if (!/^\s*->/.test(out[i]!)) continue;
    let p = i - 1;
    while (p > 0 && !out[p]!.trim()) p--;
    out[p] = `${out[p]!.trimEnd()} ${out[i]!.trim()}`;
    out[i] = '';
  }
  return out;
}

/**
 * Split leading `#[…]` attribute groups off a line, bracket-matched on the skeleton (strings blanked).
 * `open` is the bracket depth carried over from an attribute still open on earlier lines.
 */
function takeAttrs(line: string, sk: string, open: number): { attrs: string; rest: string; open: number } {
  let pos = 0;
  let depth = open;
  let attrs = '';
  for (;;) {
    const from = pos;
    if (depth === 0) {
      while (pos < sk.length && /\s/.test(sk[pos]!)) pos++;
      if (!sk.startsWith('#[', pos)) break;
      depth = 1;
      pos += 2;
    }
    for (; pos < sk.length && depth > 0; pos++) {
      if (sk[pos] === '[') depth++;
      else if (sk[pos] === ']') depth--;
    }
    attrs += ` ${line.slice(from, pos).trim()}`;
    if (depth > 0) return { attrs, rest: '', open: depth };
  }
  return { attrs, rest: line.slice(pos).trim(), open: 0 };
}

const short = (fqcn: string): string => fqcn.replace(/^\\/, '').split('\\').pop()!;
const unquote = (s: string): string => s.replace(/`/g, '');
const arg = (s: string, at: number): string | null => {
  const parts = splitTopLevel(s);
  const m = parts[at] ? /^\s*['"]([^'"]+)['"]\s*$/.exec(parts[at]!) : null;
  return m ? m[1]! : null;
};
/** Named argument `key: 'v'` (or `key="v"`) at the top level of a call's or attribute's arguments. */
const named = (args: string, key: string): string | null => {
  for (const part of splitTopLevel(args)) {
    const m = new RegExp(`^\\s*${key}\\s*[:=]\\s*['"]([^'"]+)['"]\\s*$`).exec(part);
    if (m) return m[1]!;
  }
  return null;
};
/** Named argument, else the positional one at `at`. */
const param = (args: string, key: string, at: number): string | null => named(args, key) ?? arg(args, at);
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
/** Inner text of the first `[…]` or `array(…)` literal in `s`, bracket-matched. */
const arrayLiteral = (s: string): string | null => {
  const m = /\[|\barray\s*\(/.exec(s);
  if (!m) return null;
  const start = m.index + m[0].length;
  let depth = 1;
  for (let i = start; i < s.length; i++) {
    if (s[i] === '[' || s[i] === '(') depth++;
    else if ((s[i] === ']' || s[i] === ')') && --depth === 0) return s.slice(start, i);
  }
  return s.slice(start);
};

interface ClassInfo {
  name: string;
  qualified: string;
  start: number;
  end: number;
  depth: number;
  abstract: boolean;
  anonymous: boolean;
  /** First base, short name and namespace-resolved name. */
  base: string | null;
  baseFqcn: string | null;
  baseImported: boolean;
  attrs: string;
}

export function extract(rel: string, text: string): ExtractResult {
  const b = new ResultBuilder(rel);
  const { code, skeleton } = stripCLike(stripHashComments(blankHeredocs(text)));
  const lines = code.split('\n');
  const skel = skeleton.split('\n');
  const joined = joinChains(lines);
  const depths = braceDepths(skel);
  const migration = LARAVEL_MIGRATION_RE.test(rel);
  let ns = '';
  const aliases = new Map<string, string>();
  const classes: ClassInfo[] = [];
  let attrs: string[] = [];
  let attrOpen = 0;
  const resolve = (name: string): { fqcn: string; imported: boolean } => {
    if (name.startsWith('\\')) return { fqcn: name.slice(1), imported: true };
    const [head, ...rest] = name.split('\\');
    const alias = aliases.get(head!);
    if (alias) return { fqcn: [alias, ...rest].join('\\'), imported: true };
    return { fqcn: ns ? `${ns}\\${name}` : name, imported: false };
  };
  const inClass = (ln: number): boolean => classes.some((c) => ln > c.start + 1 && ln <= c.end);

  // Pass 1: namespace, imports, types, functions.
  for (let i = 0; i < lines.length; i++) {
    const at = takeAttrs(lines[i]!, skel[i]!, attrOpen);
    attrOpen = at.open;
    if (at.attrs) attrs.push(at.attrs);
    const t = at.rest;
    if (!t) continue;
    const ln = i + 1;
    const depth = depths[i] ?? 0;
    let m: RegExpExecArray | null;
    if ((m = NAMESPACE_RE.exec(t))) {
      ns = m[1]!;
      continue;
    }
    if (depth <= 1 && (m = USE_RE.exec(t)) && !inClass(ln)) {
      aliases.set(m[2] ?? short(m[1]!), m[1]!);
      b.edge(fileRef(rel), 'IMPORTS', `module:${m[1]!.replace(/\\/g, '.')}`, ln, CONF.moduleImport);
      continue;
    }
    if ((m = CLASS_RE.exec(t))) {
      const name = m[3]!;
      const qualified = ns ? `${ns}\\${name}` : name;
      const end = blockEnd(skel, i);
      b.symbol(qualified, m[2] === 'interface' ? 'interface' : m[2] === 'enum' ? 'type' : 'class', ln, end, t, true);
      const bases = (m[4] ?? '').split(',').map((x) => x.trim()).filter(Boolean);
      for (const base of bases) b.edge(symbolRef(rel, qualified), 'EXTENDS', unresolvedSymbolRef(short(resolve(base).fqcn)), ln, CONF.inheritanceUnresolved);
      for (const base of (m[5] ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
        b.edge(symbolRef(rel, qualified), 'IMPLEMENTS', unresolvedSymbolRef(short(resolve(base).fqcn)), ln, CONF.inheritanceUnresolved);
      }
      const r = bases[0] ? resolve(bases[0]) : null;
      classes.push({
        name, qualified, start: i, end, depth, abstract: /\babstract\b/.test(m[1]!), anonymous: false,
        base: r ? short(r.fqcn) : null, baseFqcn: r?.fqcn ?? null, baseImported: r?.imported ?? false, attrs: attrs.join(' '),
      });
      attrs = [];
      continue;
    }
    attrs = [];
    if (/\bnew\s+class\b/.test(t)) {
      // Anonymous class (`return new class extends Migration {`): a scope for its methods, not a symbol.
      classes.push({ name: 'class@anonymous', qualified: 'class@anonymous', start: i, end: blockEnd(skel, i), depth, abstract: false, anonymous: true, base: null, baseFqcn: null, baseImported: false, attrs: '' });
      continue;
    }
    if ((m = FUNCTION_RE.exec(t))) {
      const owner = classes.find((c) => ln > c.start + 1 && ln <= c.end && depth === c.depth + 1);
      if (owner) {
        if (!owner.anonymous) b.symbol(`${owner.qualified}::${m[1]!}`, 'method', ln, blockEnd(skel, i), t, !/\bprivate\b/.test(t));
      } else if (!inClass(ln)) b.symbol(ns ? `${ns}\\${m[1]!}` : m[1]!, 'function', ln, blockEnd(skel, i), t, true);
    }
  }

  laravelRoutes(b, rel, lines, skel, joined);
  laravelSchema(b, rel, joined, skel, depths, migration);
  const tableOf = new Map<string, string>();
  for (const c of classes) {
    if (c.anonymous || c.abstract) continue;
    if (attr(c.attrs, 'Entity') !== null) doctrineEntity(b, rel, lines, skel, depths, c, classes);
    else if (isEloquent(c)) eloquentModel(b, rel, joined, depths, c, tableOf);
  }
  return b.result();
}

function isEloquent(c: ClassInfo): boolean {
  if (!c.base) return false;
  if (c.baseImported) return c.baseFqcn!.startsWith('Illuminate\\') && ELOQUENT_BASES.has(c.base);
  return ELOQUENT_BARE.has(c.base);
}

// --------------------------------------------------------------------------------------------------
// Laravel routes
// --------------------------------------------------------------------------------------------------
function laravelRoutes(b: ResultBuilder, rel: string, lines: string[], skel: string[], joined: string[]): void {
  const prefixes: Array<{ prefix: string; end: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    while (prefixes.length && i >= prefixes[prefixes.length - 1]!.end) prefixes.pop();
    const j = joined[i]!;
    const grp = ROUTE_GROUP_RE.exec(j);
    // Options array bracket-matched, so `'middleware' => ['auth']` before 'prefix' is not a stop.
    const prefix = ROUTE_PREFIX_RE.exec(j)?.[1] ?? (grp ? GROUP_PREFIX_RE.exec(arrayLiteral(j.slice(grp.index + grp[0].length)) ?? '')?.[1] : undefined);
    if (prefix !== undefined && skel[i]!.includes('Route::')) prefixes.push({ prefix, end: blockEnd(skel, i) });
    for (const r of lines[i]!.matchAll(ROUTE_RE)) {
      if (!skel[i]!.startsWith('Route::', r.index)) continue; // inside a string
      const verb = r[1] === 'any' || r[1] === 'match' ? 'ANY' : r[1]!.toUpperCase();
      const path = `/${[...prefixes.map((p) => p.prefix), r[2]!].map((s) => s.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/')}`;
      const ln = i + 1;
      b.symbol(`${verb} ${path}`, 'endpoint', ln, ln, lines[i]!.trim(), true);
      b.edge(fileRef(rel), 'DEFINES', `endpoint:${verb} ${path}`, ln, CONF.endpoint);
    }
  }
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
    for (const call of t.matchAll(/\$table->(\w+)\(([^)]*)\)((?:\s*->\s*\w+\([^)]*\))*)/g)) {
      const [, method = '', args = '', chain = ''] = call;
      const first = arg(args, 0)?.toLowerCase() ?? null;
      const strings = (): string[] => [...args.matchAll(/['"](\w+)['"]/g)].map((x) => x[1]!.toLowerCase());
      if (method.startsWith('drop')) {
        // Drops only touch columns; index/foreign-key drops name an index, not a column.
        if (method === 'dropColumn' || method === 'dropColumns') for (const c of strings()) touch(table, c, ln);
        else if (method === 'dropConstrainedForeignId' && first) touch(table, first, ln);
        else if (method === 'dropMorphs' && first) { touch(table, `${first}_id`, ln); touch(table, `${first}_type`, ln); }
        else if (method === 'dropTimestamps' || method === 'dropTimestampsTz') { touch(table, 'created_at', ln); touch(table, 'updated_at', ln); }
        else if (method === 'dropSoftDeletes' || method === 'dropSoftDeletesTz') touch(table, first ?? 'deleted_at', ln);
        else if (method === 'dropRememberToken') touch(table, 'remember_token', ln);
        continue;
      }
      if (method === 'renameColumn') {
        const to = arg(args, 1)?.toLowerCase();
        if (first) touch(table, first, ln);
        if (to) column(table, to, ln, t);
        continue;
      }
      if (method === 'timestamps' || method === 'timestampsTz' || method === 'nullableTimestamps') {
        column(table, 'created_at', ln, t);
        column(table, 'updated_at', ln, t);
      } else if (method === 'softDeletes' || method === 'softDeletesTz') column(table, first ?? 'deleted_at', ln, t);
      else if (method === 'rememberToken') column(table, 'remember_token', ln, t);
      else if (/(?:^m|M)orphs$/.test(method)) {
        if (first) { column(table, `${first}_id`, ln, t); column(table, `${first}_type`, ln, t); }
      } else if (FOREIGN_ID.has(method)) {
        const model = method === 'foreignIdFor' ? short(/^\s*([\w\\]+)::class/.exec(args)?.[1] ?? 'model') : null;
        const col = model ? (arg(args, 1)?.toLowerCase() ?? `${phpSnake(model)}_id`) : first;
        if (!col) continue;
        if (/->\s*change\(\)/.test(chain)) { touch(table, col, ln); continue; }
        column(table, col, ln, t);
        // foreignIdFor() sets the model's table, which constrained() then targets.
        foreignTarget(b, table, col, chain, ln, true, model ? pluralize(phpSnake(model)) : null);
      } else if (method === 'foreign') {
        if (first) foreignTarget(b, table, first, chain, ln, false);
      } else if (COLUMN_TYPES.has(method)) {
        const col = first ?? COLUMN_TYPES.get(method);
        if (!col) continue;
        if (/->\s*change\(\)/.test(chain)) touch(table, col, ln);
        else column(table, col, ln, t);
      }
      // Anything else (index(), after(), rename(), comment(), …) defines no column.
    }
  }
}

/** REFERENCES edge from `->constrained(table?, column?)` (foreignId only) or `->references(col)->on(table)`. */
function foreignTarget(b: ResultBuilder, table: string, col: string, chain: string, ln: number, allowConstrained = true, defaultTable: string | null = null): void {
  const constrained = allowConstrained ? /->\s*constrained\(([^)]*)\)/.exec(chain) : null;
  if (constrained) {
    const refCol = param(constrained[1]!, 'column', 1)?.toLowerCase() ?? 'id';
    const target = param(constrained[1]!, 'table', 0)?.toLowerCase() ?? defaultTable ?? pluralize(col.endsWith(`_${refCol}`) ? col.slice(0, -refCol.length - 1) : col);
    b.edge(`column:${table}.${col}`, 'REFERENCES', `column:${target}.${refCol}`, ln, CONF.foreignKey);
    return;
  }
  const on = /->\s*on\(\s*['"](\w+)['"]/.exec(chain)?.[1];
  const ref = /->\s*references\(\s*['"](\w+)['"]/.exec(chain)?.[1] ?? 'id';
  if (on) b.edge(`column:${table}.${col}`, 'REFERENCES', `column:${on.toLowerCase()}.${ref.toLowerCase()}`, ln, CONF.foreignKey);
}

// --------------------------------------------------------------------------------------------------
// Eloquent
// --------------------------------------------------------------------------------------------------
function eloquentModel(b: ResultBuilder, rel: string, lines: string[], depths: number[], c: ClassInfo, tableOf: Map<string, string>): void {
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
      const tbl = /^(?:protected|public)\s+(?:\??string\s+)?\$table\s*=\s*['"](\w+)['"]/.exec(t);
      if (tbl) table = tbl[1]!.toLowerCase();
      if (/^(?:protected|public)\s+(?:array\s+)?\$fillable\s*=/.test(t)) {
        let j = i;
        let body = t;
        while (!body.includes(';') && j + 1 < c.end) body += ` ${lines[++j]!.trim()}`;
        const list = arrayLiteral(body.slice(body.indexOf('=') + 1)) ?? '';
        for (const m of list.matchAll(/['"](\w+)['"]/g)) fillable.push({ col: m[1]!.toLowerCase(), line: ln });
      }
    }
    // Only a relation the method returns: `$rel = $this->belongsTo(…)` inside a scope is not one.
    const bt = /\breturn\s+\$this\s*->\s*belongsTo\(\s*([\w\\]+)::class\s*(?:,([^)]*))?\)/.exec(t);
    if (bt && method) {
      const cls = short(bt[1]!);
      const target = cls === 'self' || cls === 'static' ? c.name : cls;
      const fk = bt[2] ? param(bt[2], 'foreignKey', 0) : null;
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
}

// --------------------------------------------------------------------------------------------------
// Doctrine (PHP 8 attributes)
// --------------------------------------------------------------------------------------------------
/** Class named by a property type (`?Region`, `Region|null`, `\App\Region`); null for builtins/unions of several. */
function typeClass(type: string | undefined, self: string): string | null {
  if (!type) return null;
  const parts = type.replace(/\?/g, '').split('|').map((x) => x.trim()).filter((x) => x && x.toLowerCase() !== 'null');
  if (parts.length !== 1 || BUILTIN_TYPES.has(parts[0]!.toLowerCase())) return null;
  const cls = short(parts[0]!);
  return cls === 'self' || cls === 'static' ? self : cls;
}

function doctrineEntity(b: ResultBuilder, rel: string, lines: string[], skel: string[], depths: number[], c: ClassInfo, classes: ClassInfo[]): void {
  const tableName = (cls: ClassInfo): string => {
    const t = attr(cls.attrs, 'Table') ?? '';
    return unquote(param(t, 'name', 0) ?? doctrineSnake(cls.name)).toLowerCase();
  };
  const table = tableName(c);
  const src = symbolRef(rel, c.qualified);
  b.edge(src, 'READS', `table:${table}`, c.start + 1, CONF.orm);
  let pending: string[] = [];
  let open = 0;
  // A one-line entity (`class X { #[ORM\Id] private int $id; }`) is read from its body text (first member only).
  const oneLine = c.end === c.start + 1;
  const body = (s: string): string => s.slice(skel[c.start]!.indexOf('{') + 1, skel[c.start]!.lastIndexOf('}'));
  for (let i = oneLine ? c.start : c.start + 1; i < c.end && i < lines.length; i++) {
    const line = oneLine ? body(lines[i]!) : lines[i]!;
    if (!line.trim()) continue;
    if (!oneLine && open === 0 && (depths[i] ?? 0) !== c.depth + 1) {
      pending = [];
      continue;
    }
    const at = takeAttrs(line, oneLine ? body(skel[i]!) : skel[i]!, open);
    open = at.open;
    if (at.attrs) pending.push(at.attrs);
    if (!at.rest) continue; // attribute alone on its line (or still open)
    const decl = at.rest;
    const p = PROPERTY_RE.exec(decl);
    const a = pending.join(' ');
    pending = [];
    if (!p) continue;
    const ln = i + 1;
    const field = p[2]!;
    if (attr(a, 'OneToMany') !== null || attr(a, 'ManyToMany') !== null || attr(a, 'Embedded') !== null) continue;
    const owning = attr(a, 'ManyToOne') ?? attr(a, 'OneToOne');
    if (owning !== null) {
      if (attr(a, 'ManyToOne') === null && /\bmappedBy\s*:/.test(owning)) continue; // inverse OneToOne
      const join = attr(a, 'JoinColumn');
      const te = /\btargetEntity\s*:\s*(?:([\w\\]+)::class|['"]([\w\\]+)['"])/.exec(owning) ?? /^\s*([\w\\]+)::class/.exec(owning);
      const explicit = te ? short(te[1] ?? te[2]!) : null;
      const targetClass = explicit === 'self' || explicit === 'static' ? c.name : (explicit ?? typeClass(p[1], c.name));
      if (!targetClass) continue;
      const refCol = unquote((join ? param(join, 'referencedColumnName', 1) : null) ?? 'id');
      const col = unquote((join ? param(join, 'name', 0) : null) ?? `${doctrineSnake(field)}_${refCol}`).toLowerCase();
      const target = classes.find((x) => x.name === targetClass);
      const targetTable = target ? tableName(target) : doctrineSnake(targetClass);
      b.edge(src, 'READS', `column:${table}.${col}`, ln, CONF.orm);
      b.edge(`column:${table}.${col}`, 'REFERENCES', `column:${targetTable}.${refCol.toLowerCase()}`, ln, CONF.orm);
      continue;
    }
    // Unlike JPA, an unmapped Doctrine property is not a column: only #[ORM\Column] / #[ORM\Id] map.
    const column = attr(a, 'Column');
    if (column === null && attr(a, 'Id') === null) continue;
    b.edge(src, 'READS', `column:${table}.${unquote(param(column ?? '', 'name', 0) ?? doctrineSnake(field)).toLowerCase()}`, ln, CONF.orm);
  }
}
