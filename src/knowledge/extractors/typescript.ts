import { posix } from 'node:path';
import {
  CONF, ResultBuilder, blockEnd, braceDepths, fileRef, firstExisting, joinRel, lineAt, lineIndex, splitTopLevel, stripCLike, symbolRef, typeTarget,
  type ExtractContext, type ExtractResult, type ImportBinding,
} from './common.ts';
import { callEdges, emitCallEdges } from './calls.ts';
import { JS_DECLARATION_KINDS, jsSyntaxFacts, replaceDeclarations } from './syntax.ts';

/**
 * TypeScript / JavaScript (ts, tsx, js, jsx, mjs, cjs) regex extractor.
 * Best effort: declarations are matched per line after blanking comments;
 * method detection relies on brace depth and may miss unusual formatting.
 * TypeORM entities (`@Entity` classes) are mapped to table/column nodes at ORM
 * confidence, following TypeORM's DefaultNamingStrategy (table = snake_case class
 * name, column = property name, join column = `<relation>Id`) unless names are given.
 */
export const PARSER_NAME = 'ts-js-regex';
export const PARSER_VERSION = 4;
/** Identity when Tree-sitter supplies declarations and calls (ADR-019). */
export const SYNTAX_PARSER_NAME = 'ts-js-tree-sitter';
export const SYNTAX_PARSER_VERSION = 1;

const ID = '[A-Za-z_$][\\w$]*';
const FUNC_RE = new RegExp(`^(export\\s+)?(default\\s+)?(?:declare\\s+)?(?:async\\s+)?function\\s*\\*?\\s*(${ID})`);
const CLASS_RE = new RegExp(`^(export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?class\\s+(${ID})\\s*(?:<[^{]*?>)?\\s*(?:extends\\s+(${ID}(?:\\.${ID})*)(?:<[^{]*?>)?)?\\s*(?:implements\\s+([^{]+))?`);
const INTERFACE_RE = new RegExp(`^(export\\s+)?(?:declare\\s+)?interface\\s+(${ID})\\s*(?:<[^{]*?>)?\\s*(?:extends\\s+([^{]+))?`);
const TYPE_RE = new RegExp(`^(export\\s+)?(?:declare\\s+)?type\\s+(${ID})\\s*(?:<[^=]*>)?\\s*=`);
const ENUM_RE = new RegExp(`^(export\\s+)?(?:declare\\s+)?(?:const\\s+)?enum\\s+(${ID})`);
const VAR_RE = new RegExp(`^(export\\s+)?(?:declare\\s+)?(?:const|let|var)\\s+(${ID})\\s*(?::[^=]+)?=\\s*(.*)$`);
const FUNC_VALUE_RE = new RegExp(`^(?:async\\s+)?(?:function\\b|\\([^)]*\\)\\s*(?::[^=]+)?=>|${ID}\\s*=>)`);
const METHOD_RE = new RegExp(`^(?:(?:public|private|protected|static|async|readonly|override|abstract|get|set|declare)\\s+)*\\*?\\s*(#?${ID})\\s*(?:<[^>]*>)?\\s*\\(`);
const PROP_FN_RE = new RegExp(`^(?:(?:public|private|protected|static|readonly|override)\\s+)*(#?${ID})\\s*(?::[^=]+)?=\\s*(?:async\\s+)?(?:\\([^)]*\\)|${ID})\\s*(?::[^=]+)?=>`);
const EXPORT_LIST_RE = /^export\s*\{([^}]*)\}\s*;?\s*$/;
/** Cheap guard: only lines starting with a declaration keyword can match the declaration regexes. */
const DECL_START = /^(?:export|default|declare|abstract|async|function|class|interface|type|enum|const|let|var)\b/;
const NOT_METHODS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'new', 'super', 'await', 'typeof', 'with', 'do', 'else', 'constructor']);

const IMPORT_FROM_RE = /\b(?:import|export)\s+(?:type\s+)?([\w*{}\s,$]*?)\s*from\s*(['"])([^'"\n]+)\2/g;
const SIDE_EFFECT_RE = /(?:^|[;\s])import\s*(['"])([^'"\n]+)\1/g;
const DYNAMIC_RE = /\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g;
const REQUIRE_RE = /\b(?:(?:const|let|var)\s+([\w$]+|\{[^}]*\})\s*=\s*)?require\s*\(\s*(['"])([^'"\n]+)\2\s*\)/g;
const ROUTE_RE = /\b(app|router|server|[A-Za-z_$][\w$]*(?:Router|router|App|app))\s*\.\s*(get|post|put|patch|delete|options|head|all)\s*\(\s*(['"`])(\/[^'"`\n]*)\3/g;

const JS_EXTS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];

/** Resolve a relative module specifier to a project file, or null. */
export function resolveJsImport(rel: string, spec: string, ctx: ExtractContext | undefined): string | null {
  if (!spec.startsWith('.')) return null;
  const base = joinRel(posix.dirname(rel), spec);
  if (base === null) return null;
  const candidates = [base, ...JS_EXTS.map((e) => base + e), ...JS_EXTS.map((e) => `${base}/index${e}`)];
  const jsExt = /\.(m|c)?jsx?$/.exec(base);
  if (jsExt) {
    const stem = base.slice(0, -jsExt[0].length);
    candidates.splice(1, 0, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`);
  }
  return firstExisting(candidates, ctx);
}

/** [local, imported] name pairs from an import clause like `A, { b as c }, * as ns`. */
function bindingNames(clause: string): Array<[string, string]> {
  const names: Array<[string, string]> = [];
  const braces = /\{([^}]*)\}/.exec(clause);
  if (braces) {
    for (const part of braces[1]!.split(',')) {
      const m = /^(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(part.trim());
      if (m) names.push([m[2] ?? m[1]!, m[1]!]);
    }
  }
  const rest = clause.replace(/\{[^}]*\}/, '');
  const ns = /\*\s*as\s+([\w$]+)/.exec(rest);
  if (ns) names.push([ns[1]!, '*']);
  const def = /^\s*([\w$]+)\s*(,|$)/.exec(rest);
  if (def && def[1] !== 'type') names.push([def[1]!, 'default']);
  return names;
}

interface ImportSite {
  spec: string;
  line: number;
  names: Array<[string, string]>;
}

function importSites(code: string, starts: number[]): ImportSite[] {
  const sites: ImportSite[] = [];
  // `export … from` re-exports create no local binding: IMPORTS edge only.
  for (const m of code.matchAll(IMPORT_FROM_RE)) sites.push({ spec: m[3]!, line: lineAt(starts, m.index), names: m[0].startsWith('export') ? [] : bindingNames(m[1]!) });
  for (const m of code.matchAll(SIDE_EFFECT_RE)) sites.push({ spec: m[2]!, line: lineAt(starts, m.index), names: [] });
  for (const m of code.matchAll(DYNAMIC_RE)) sites.push({ spec: m[2]!, line: lineAt(starts, m.index), names: [] });
  for (const m of code.matchAll(REQUIRE_RE)) sites.push({ spec: m[3]!, line: lineAt(starts, m.index), names: m[1] ? bindingNames(m[1]) : [] });
  return sites;
}

interface ClassScope {
  name: string;
  depth: number;
  endLine: number;
}

export function extract(rel: string, text: string, ctx?: ExtractContext): ExtractResult {
  const b = new ResultBuilder(rel);
  const { code, skeleton } = stripCLike(text, { backtickStrings: true, templateInterpolation: true, regexLiterals: true });
  const starts = lineIndex(code);
  const lines = code.split('\n');
  const skel = skeleton.split('\n');
  const depths = braceDepths(skel);

  const importedFrom = new Map<string, ImportBinding>();
  for (const site of importSites(code, starts)) {
    const target = resolveJsImport(rel, site.spec, ctx);
    if (target) {
      b.edge(fileRef(rel), 'IMPORTS', fileRef(target), site.line, CONF.resolvedImport);
      for (const [localName, name] of site.names) importedFrom.set(localName, { file: target, name });
    } else {
      b.edge(fileRef(rel), 'IMPORTS', `module:${site.spec}`, site.line, CONF.moduleImport);
    }
  }

  const local = new Set<string>();
  const heritage: Array<{ name: string; rel: 'EXTENDS' | 'IMPLEMENTS'; base: string; line: number }> = [];
  const exportList = new Set<string>();
  const classes: ClassScope[] = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const line = raw.trim();
    if (!line) continue;
    const ln = i + 1;
    const depth = depths[i] ?? 0;
    const end = () => blockEnd(skel, i);
    const decl = DECL_START.test(line);

    const exportsList = decl ? EXPORT_LIST_RE.exec(line) : null;
    if (exportsList) {
      for (const part of exportsList[1]!.split(',')) {
        const m = /^([\w$]+)/.exec(part.trim());
        if (m) exportList.add(m[1]!);
      }
      continue;
    }
    let m = decl ? CLASS_RE.exec(line) : null;
    if (m) {
      const name = m[2]!;
      const e = end();
      b.symbol(name, 'class', ln, e, line, Boolean(m[1]));
      local.add(name);
      classes.push({ name, depth, endLine: e });
      if (m[3]) heritage.push({ name, rel: 'EXTENDS', base: m[3], line: ln });
      if (m[4]) for (const base of splitTopLevel(m[4])) heritage.push({ name, rel: 'IMPLEMENTS', base, line: ln });
      continue;
    }
    if (decl && (m = INTERFACE_RE.exec(line))) {
      const name = m[2]!;
      b.symbol(name, 'interface', ln, end(), line, Boolean(m[1]));
      local.add(name);
      if (m[3]) for (const base of splitTopLevel(m[3])) heritage.push({ name, rel: 'EXTENDS', base, line: ln });
      continue;
    }
    if (decl && ((m = TYPE_RE.exec(line)) || (m = ENUM_RE.exec(line)))) {
      b.symbol(m[2]!, 'type', ln, end(), line, Boolean(m[1]));
      local.add(m[2]!);
      continue;
    }
    if (decl && (m = FUNC_RE.exec(line))) {
      b.symbol(m[3]!, 'function', ln, callableEnd(skel, i, false) ?? end(), line, Boolean(m[1]));
      local.add(m[3]!);
      continue;
    }
    if (decl && (m = VAR_RE.exec(line))) {
      const isFn = FUNC_VALUE_RE.test(m[3]!);
      const exported = Boolean(m[1]);
      if (exported || (isFn && depth === 0)) {
        b.symbol(m[2]!, isFn ? 'function' : 'variable', ln, isFn ? (arrowExpressionEnd(skel, i) ?? callableEnd(skel, i, true) ?? end()) : ln, line, exported);
        local.add(m[2]!);
      }
      continue;
    }
    const owner = classes.length === 0 ? undefined : classes.find((c) => ln <= c.endLine && depth === c.depth + 1);
    if (owner) {
      const prop = PROP_FN_RE.exec(line);
      const mm = prop ?? METHOD_RE.exec(line);
      if (mm && !NOT_METHODS.has(mm[1]!)) b.symbol(`${owner.name}.${mm[1]!}`, 'method', ln, (prop ? arrowExpressionEnd(skel, i) : null) ?? callableEnd(skel, i, Boolean(prop)) ?? end(), line, false);
    }
  }

  for (const s of b.symbols) if (exportList.has(s.name)) s.exported = true;
  for (const h of heritage) {
    const t = typeTarget(h.base, rel, local, importedFrom);
    b.edge(symbolRef(rel, h.name), h.rel, t.ref, h.line, t.confidence);
  }
  if (code.includes('@Entity')) typeormEntities(b, rel, lines, classes);
  for (const r of code.matchAll(ROUTE_RE)) {
    const method = r[2]!.toUpperCase();
    const name = `${method} ${r[4]!}`;
    const ln = lineAt(starts, r.index);
    b.symbol(name, 'endpoint', ln, ln, (lines[ln - 1] ?? '').trim(), true);
    b.edge(fileRef(rel), 'DEFINES', `endpoint:${name}`, ln, CONF.endpoint);
  }
  const grammar = /\.tsx$/i.test(rel) ? 'tsx' : /\.[cm]?ts$/i.test(rel) ? 'typescript' : 'javascript';
  const tree = ctx?.syntax?.parse(grammar, text);
  if (tree) {
    try {
      const facts = jsSyntaxFacts(tree, text.split('\n'), grammar !== 'javascript');
      replaceDeclarations(b, facts.declarations, JS_DECLARATION_KINDS, tree.root.hasError);
      b.syntaxUsed = true;
      emitCallEdges(b, facts.sites, { selfWords: TS_SELF, imported: importedFrom }, facts.nesting);
      // A tree with syntax errors (a real one, or a grammar gap such as a property named `abstract`) can
      // hide calls inside ERROR nodes: add the line scanner's calls to the tree's (duplicates are skipped).
      if (tree.root.hasError) callEdges(b, skel, { selfWords: TS_SELF, imported: importedFrom, memberDeclarations: true, jsx: /\.[jt]sx$/i.test(rel) });
    } finally {
      tree.dispose();
    }
  } else {
    callEdges(b, skel, { selfWords: TS_SELF, imported: importedFrom, memberDeclarations: true, jsx: /\.[jt]sx$/.test(rel) });
  }
  return b.result();
}

const TS_SELF = new Set(['this']);

/** Tokens after which a `{` in a return-type annotation opens an object type, not the body. */
const TYPE_LITERAL_AFTER = new Set([':', '|', '&', '<', ',', '(', '[', '?', '=>', 'is', 'extends', 'keyof', 'readonly', 'infer']);
/** A line that clearly starts a new declaration: a signature still open there never completed. */
const NEW_DECLARATION = /^(?:export\s|declare\s|function[\s*]|class\s|interface\s|(?:const|let|var)\s+[\w$]+\s*[=:])/;
/** How a line may start when it continues a signature (`{` on its own line, `| B`, `=> {`, `: T`, `extends …`). */
const CONTINUES_SIGNATURE = /^(?:[{|&[.?=<:]|(?:extends|is|keyof)\b)/;

/**
 * 1-based end line of a function, method or arrow declared on line `i` (0-based), skipping the braces of
 * its generic parameters, parameter list and return type (`(o: { a: T }): { b: U } {`), which
 * `blockEnd` would take for the body. For an arrow (`isArrow`), the first top-level `=>` after the
 * parameters is the arrow itself. No body: a top-level `;`, or (semicolon-free code) a complete
 * signature whose next line does not continue it (an overload, `declare function`, an abstract method).
 * Null when the signature does not read that way; the caller then uses `blockEnd`.
 */
function callableEnd(skel: string[], i: number, isArrow: boolean): number | null {
  const limit = Math.min(skel.length, i + 200);
  let phase = 'pre' as 'pre' | 'params' | 'after'; // widened: assigned inside the character loop
  let angle = 0;
  let paren = 0;
  let depth = 0; // ( [ < { inside the return type
  let prev = ')';
  for (let k = i; k < limit; k++) {
    const line = skel[k]!;
    // A new declaration outside the parameter list (where a default can hold a block body): let blockEnd decide, as before.
    if (k > i && phase !== 'params' && NEW_DECLARATION.test(line.trimStart())) return null;
    for (let c = 0; c < line.length; c++) {
      const ch = line[c]!;
      if (ch === ' ' || ch === '\t' || ch === '\r') continue;
      const arrow = ch === '=' && line[c + 1] === '>';
      if (phase === 'pre') {
        if (arrow) {
          if (angle === 0) return null; // `x => …` without parentheses
          c++; // a function type inside generic parameters (`F extends (...a: any[]) => any`)
        } else if (ch === '<') angle++;
        else if (ch === '>' && --angle < 0) return null;
        else if (ch === '(' && angle === 0) { phase = 'params'; paren = 1; }
        else if ((ch === '{' || ch === ';') && angle === 0) return null;
        continue;
      }
      if (phase === 'params') {
        if (ch === '(') paren++;
        else if (ch === ')' && --paren === 0) phase = 'after';
        continue;
      }
      if (arrow) {
        c++;
        if (depth === 0 && isArrow) { // the arrow: a block body must follow
          const rest = line.slice(c + 1).trim();
          const body = rest || (skel.slice(k + 1, limit).find((l) => l.trim()) ?? '').trim();
          if (!body.startsWith('{')) return null;
          return braceBlockEnd(skel, k, rest ? line.indexOf('{', c + 1) : -1);
        }
        prev = '=>';
        continue;
      }
      if (/[A-Za-z_$]/.test(ch)) { // a whole word, so `is`, `extends` and `keyof` are seen as tokens
        let e = c + 1;
        while (e < line.length && /[\w$]/.test(line[e]!)) e++;
        prev = line.slice(c, e);
        c = e - 1;
        continue;
      }
      if (depth === 0) {
        if (ch === ';') return k + 1;
        if (ch === '{' && !TYPE_LITERAL_AFTER.has(prev)) return braceBlockEnd(skel, k, c);
      }
      if (ch === '(' || ch === '[' || ch === '<' || ch === '{') depth++;
      else if ((ch === ')' || ch === ']' || ch === '>' || ch === '}') && --depth < 0) return null;
      prev = ch;
    }
    if (phase === 'after' && depth === 0 && !TYPE_LITERAL_AFTER.has(prev)) {
      let n = k + 1;
      while (n < limit && !skel[n]!.trim()) n++;
      if (n < limit && !CONTINUES_SIGNATURE.test(skel[n]!.trim())) return k + 1; // complete signature, no body
    }
  }
  return null;
}

/** 1-based line where the brace block opening at (`k`, `c`) closes; `c` -1: the first `{` on a later line. */
function braceBlockEnd(skel: string[], k: number, c: number): number {
  let line = k;
  let col = c;
  if (col === -1) {
    line = k + 1;
    while (line < skel.length && !skel[line]!.includes('{')) line++;
    if (line >= skel.length) return k + 1;
    col = skel[line]!.indexOf('{');
  }
  let depth = 0;
  const limit = Math.min(skel.length, line + 5000);
  for (let n = line; n < limit; n++) {
    const text = skel[n]!;
    for (let x = n === line ? col : 0; x < text.length; x++) {
      if (text[x] === '{') depth++;
      else if (text[x] === '}' && --depth === 0) return n + 1;
    }
  }
  return limit;
}

/**
 * 1-based end line of an arrow with an expression body (`=> x * 2`, `=> ({ a })`, or one
 * continued over lines until brackets balance); null for block bodies. Without it,
 * semicolon-free code ran `blockEnd` past the arrow into the next block.
 */
function arrowExpressionEnd(skel: string[], i: number): number | null {
  const first = skel[i]!;
  const at = first.lastIndexOf('=>');
  if (at === -1) return null;
  const body = first.slice(at + 2).trim();
  if (body.startsWith('{')) return null;
  const CONTINUES_AFTER = /[.?:+\-*/%&|^<>=,([{]\s*$/;
  const CONTINUES_BEFORE = /^\s*(?:[.?:+\-*/%&|^<>=,]|=>)/;
  let depth = 0;
  let curly = 0;
  let seenBody = body.length > 0;
  for (let k = i; k < skel.length && k < i + 200; k++) {
    const line = skel[k]!;
    if (k > i && line.trim()) {
      if (!seenBody && line.trim().startsWith('{')) return null; // `=>` then a block on the next line
      seenBody = true;
    }
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') depth--;
      if (ch === '{') curly++;
      else if (ch === '}') curly--;
    }
    if (depth < 0) return k + 1;
    // An expression body holds no top-level `;`: stop there even if a regex literal
    // (kept as code in the skeleton) left a bracket unbalanced.
    if (curly <= 0 && line.trimEnd().endsWith(';')) return k + 1;
    if (depth > 0 || !seenBody || CONTINUES_AFTER.test(line)) continue;
    let n = k + 1;
    while (n < skel.length && !skel[n]!.trim()) n++;
    if (n < skel.length && CONTINUES_BEFORE.test(skel[n]!)) continue;
    return k + 1;
  }
  return null;
}
const COLUMN_DECORATORS = ['Column', 'PrimaryColumn', 'PrimaryGeneratedColumn', 'CreateDateColumn', 'UpdateDateColumn', 'DeleteDateColumn', 'VersionColumn', 'ObjectIdColumn'];
/** First argument of a relation decorator: `() => User`, legacy `type => User`, or a string target `'User'`. */
const RELATION_TARGET_RE = /^\s*(?:(?:\(\s*\w*\s*\)|\w+)\s*=>\s*)?['"`]?([\w.]+)/;
const PROPERTY_RE = new RegExp(`^(?:(?:public|private|protected|readonly|declare|override)\\s+)*(${ID})[?!]?\\s*:`);
const NAME_OPTION_RE = /\bname\s*:\s*['"`]([^'"`]+)['"`]/;

/** TypeORM DefaultNamingStrategy table name: `OrderItem` → `order_item`. */
export function typeormTable(className: string): string {
  return className.replace(/([a-z\d])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').toLowerCase();
}

/** Parenthesis balance of a line, ignoring parentheses inside quoted strings. */
const parenBalance = (s: string): number => {
  const bare = s.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""');
  return (bare.match(/\(/g)?.length ?? 0) - (bare.match(/\)/g)?.length ?? 0);
};

/** Lines with multi-line decorator arguments (`@Column({` … `})`) joined into one logical line. */
function logicalDecoratorLines(lines: string[]): Array<{ text: string; line: number }> {
  const out: Array<{ text: string; line: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    let text = lines[i]!.trim();
    const line = i + 1;
    if (text.startsWith('@')) {
      let depth = parenBalance(text);
      while (depth > 0 && i + 1 < lines.length) {
        const next = lines[++i]!.trim();
        text += ` ${next}`;
        depth += parenBalance(next);
      }
    }
    out.push({ text, line });
  }
  return out;
}

/** Split leading decorators off a logical line: `[{name, args}], rest`. Arguments are balanced (`default: () => 'now()'`). */
function splitDecorators(line: string): { decorators: Array<{ name: string; args: string }>; rest: string } {
  const decorators: Array<{ name: string; args: string }> = [];
  let rest = line;
  while (rest.startsWith('@')) {
    const end = decoratorEnd(rest);
    const text = rest.slice(0, end);
    const m = /^@([\w.]+)\s*(?:\(([\s\S]*)\))?$/.exec(text);
    decorators.push({ name: m?.[1] ?? '', args: m?.[2] ?? '' });
    rest = rest.slice(end).trim();
  }
  return { decorators, rest };
}

/** Map `@Entity` classes to table/column/foreign-key edges (ORM confidence: naming strategies can be customised). */
function typeormEntities(b: ResultBuilder, rel: string, lines: string[], classes: ClassScope[]): void {
  const logical = logicalDecoratorLines(lines);
  // Pass 1: entity classes and their tables, so relation targets in the same file use their real table.
  const entities: Array<{ cls: ClassScope; table: string; at: number; line: number }> = [];
  let entityArgs: string | null = null;
  for (let i = 0; i < logical.length; i++) {
    const { decorators, rest } = splitDecorators(logical[i]!.text);
    const entity = decorators.find((d) => d.name === 'Entity');
    if (entity) entityArgs = entity.args;
    if (entityArgs === null || !rest) continue;
    const cm = CLASS_RE.exec(rest);
    if (!cm) continue;
    const explicit = /^\s*['"`]([^'"`]+)['"`]/.exec(entityArgs) ?? NAME_OPTION_RE.exec(entityArgs);
    const cls = classes.find((c) => c.name === cm[2]);
    if (cls) entities.push({ cls, table: (explicit ? explicit[1]! : typeormTable(cm[2]!)).toLowerCase(), at: i, line: logical[i]!.line });
    entityArgs = null;
  }
  const tableOf = new Map(entities.map((e) => [e.cls.name, e.table]));

  for (const { cls, table, at, line: classLine } of entities) {
    const src = symbolRef(rel, cls.name);
    b.edge(src, 'READS', `table:${table}`, classLine, CONF.orm);
    let pending: Array<{ name: string; args: string }> = [];
    for (let j = at + 1; j < logical.length && logical[j]!.line < cls.endLine; j++) {
      const { decorators, rest } = splitDecorators(logical[j]!.text);
      pending.push(...decorators);
      if (!rest) continue;
      const prop = PROPERTY_RE.exec(rest);
      const decs = pending;
      pending = [];
      if (!prop || decs.length === 0) continue;
      const ln = logical[j]!.line;
      const col = decs.find((d) => COLUMN_DECORATORS.includes(d.name));
      const relation = decs.find((d) => d.name === 'ManyToOne' || d.name === 'OneToOne');
      const join = decs.find((d) => d.name === 'JoinColumn');
      if (col) {
        // `@Column(() => Address)` is an embedded entity: TypeORM creates prefixed columns, not one named after the property.
        if (col.name === 'Column' && /^\s*(?:\(\s*\w*\s*\)|\w+)\s*=>/.test(col.args)) continue;
        const named = NAME_OPTION_RE.exec(col.args);
        b.edge(src, 'READS', `column:${table}.${(named ? named[1]! : prop[1]!).toLowerCase()}`, ln, CONF.orm);
      } else if (relation && (relation.name === 'ManyToOne' || join)) {
        // The owning side holds the join column (ManyToOne always; OneToOne with @JoinColumn).
        const targetClass = RELATION_TARGET_RE.exec(relation.args)?.[1]?.split('.').pop(); // `() => Models.Team` → Team
        if (!targetClass) continue;
        // Without referencedColumnName TypeORM uses the target's primary column, assumed `id` for the default name;
        // the foreign key then points at the table, since the primary column is not known here.
        const explicitRef = /referencedColumnName\s*:\s*['"`](\w+)['"`]/.exec(join?.args ?? '')?.[1];
        const refCol = explicitRef ?? 'id';
        const named = join ? NAME_OPTION_RE.exec(join.args) : null;
        // DefaultNamingStrategy.joinColumnName = camelCase(`${relationName}_${referencedColumnName}`).
        // camelCase drops the separators; identifiers are lowercased in the graph, so `author_user_uuid` → `authoruseruuid`.
        const column = (named ? named[1]! : `${prop[1]!}_${refCol}`.replace(/[_\W]+/g, '')).toLowerCase();
        const target = tableOf.get(targetClass) ?? typeormTable(targetClass);
        b.edge(src, 'READS', `column:${table}.${column}`, ln, CONF.orm);
        b.edge(`column:${table}.${column}`, 'REFERENCES', explicitRef ? `column:${target}.${explicitRef.toLowerCase()}` : `table:${target}`, ln, CONF.orm);
      }
    }
  }
}

/** Index just past a leading `@Name(...)` / `@Name` decorator, balancing parentheses outside strings. */
function decoratorEnd(line: string): number {
  const m = /^@[\w.]+/.exec(line);
  let i = m ? m[0].length : 1;
  while (line[i] === ' ') i++;
  if (line[i] !== '(') return m ? m[0].length : line.length;
  let depth = 0;
  let quote: string | null = null;
  for (; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')' && --depth === 0) {
      return i + 1;
    }
  }
  return line.length;
}
