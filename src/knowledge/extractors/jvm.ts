import {
  CONF, ResultBuilder, blockEnd, braceDepths, fileRef, firstExisting, splitTopLevel, stripCLike, symbolRef, typeTarget,
  type ExtractContext, type ExtractResult, type ImportBinding,
} from './common.ts';

/**
 * Java / Kotlin extractor: classes/interfaces/enums/records/objects, methods/funs, imports, extends/implements,
 * and JPA/Hibernate entities (`@Entity`) mapped to table/column nodes at ORM confidence. Implicit names follow
 * Spring Boot's default physical naming (snake_case); plain Hibernate keeps names as written, which this
 * cannot see. Explicit `@Table`/`@Column`/`@JoinColumn` names always win.
 */
export const PARSER_NAME = 'jvm-regex';
export const PARSER_VERSION = 2;

const MODS = '(?:(?:public|private|protected|internal|abstract|final|static|sealed|non-sealed|data|open|inner|value|annotation|enum|strictfp)\\s+)*';
const TYPE_RE = new RegExp(`^(?:@\\w+(?:\\([^)]*\\))?\\s+)*${MODS}(class|interface|enum|record|object|@interface)\\s+(\\w+)([^{]*)`);
const JAVA_METHOD_RE = /^(?:@\w+(?:\([^)]*\))?\s+)*((?:public|private|protected|static|final|abstract|synchronized|native|default)\s+)+[\w<>[\], ?.]+\s+(\w+)\s*\(/;
const KOTLIN_FUN_RE = /^(?:@\w+(?:\([^)]*\))?\s+)*((?:public|private|protected|internal|override|suspend|inline|open|abstract|operator|infix|tailrec)\s+)*fun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?(\w+)\s*\(/;
const IMPORT_RE = /^import\s+(?:static\s+)?([\w.]+)(?:\.\*)?\s*;?/;
const SOURCE_ROOTS = ['', 'src/', 'src/main/java/', 'src/main/kotlin/', 'app/src/main/java/', 'app/src/main/kotlin/'];

export function extract(rel: string, text: string, ctx?: ExtractContext): ExtractResult {
  const b = new ResultBuilder(rel);
  const kotlin = /\.kts?$/.test(rel);
  const { code, skeleton } = stripCLike(text, { backtickStrings: kotlin });
  const lines = code.split('\n');
  const skel = skeleton.split('\n');
  const depths = braceDepths(skel);
  const local = new Set<string>();
  const importedFrom = new Map<string, ImportBinding>();
  const types: Array<{ name: string; depth: number; end: number }> = [];
  const heritage: Array<{ name: string; rel: 'EXTENDS' | 'IMPLEMENTS'; base: string; line: number }> = [];
  const entities: Entity[] = [];
  let annotations: string[] = [];
  let annotationOpen = 0; // unbalanced '(' of a multi-line annotation (counted on the string-blanked skeleton)

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const ln = i + 1;
    const depth = depths[i] ?? 0;
    if (!line) continue;
    if (annotationOpen > 0) {
      annotations.push(line);
      annotationOpen = Math.max(0, annotationOpen + parenBalance(skel[i]!));
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = IMPORT_RE.exec(line))) {
      const fqcn = m[1]!;
      const asPath = fqcn.replaceAll('.', '/');
      const file = firstExisting(SOURCE_ROOTS.flatMap((r) => [`${r}${asPath}.java`, `${r}${asPath}.kt`]), ctx);
      b.edge(fileRef(rel), 'IMPORTS', file ? fileRef(file) : `module:${fqcn}`, ln, file ? CONF.resolvedImport : CONF.moduleImport);
      if (file) importedFrom.set(fqcn.split('.').pop()!, { file, name: fqcn.split('.').pop()! });
      continue;
    }
    if ((m = TYPE_RE.exec(line))) {
      const name = m[2]!;
      const annos = [...annotations, line];
      annotations = [];
      if (m[1] === 'class' && annos.some((a) => ENTITY_ANNOTATION_RE.test(a))) entities.push({ name, start: i, depth, annotations: annos.join(' ') });
      const kind = m[1] === 'interface' || m[1] === '@interface' ? 'interface' : m[1] === 'enum' ? 'type' : 'class';
      const end = blockEnd(skel, i);
      b.symbol(name, kind, ln, end, line, !/\bprivate\b/.test(line));
      local.add(name);
      types.push({ name, depth, end });
      collectHeritage(name, m[3]!, kotlin, kind === 'interface', ln, heritage);
      continue;
    }
    if (line.startsWith('@')) {
      annotations.push(line);
      annotationOpen = Math.max(0, parenBalance(skel[i]!));
    } else {
      annotations = [];
    }
    const owner = types.find((t) => ln <= t.end && depth === t.depth + 1);
    m = kotlin ? KOTLIN_FUN_RE.exec(line) : JAVA_METHOD_RE.exec(line);
    if (m && (owner || (kotlin && depth === 0))) {
      const name = owner ? `${owner.name}.${m[2]!}` : m[2]!;
      b.symbol(name, owner ? 'method' : 'function', ln, blockEnd(skel, i), line, !/\bprivate\b/.test(m[1] ?? ''));
    }
  }
  for (const h of heritage) {
    const t = typeTarget(h.base, rel, local, importedFrom);
    b.edge(symbolRef(rel, h.name), h.rel, t.ref, h.line, t.confidence);
  }
  if (entities.length) jpaEntities(b, rel, lines, skel, depths, entities, heritage, kotlin);
  return b.result();
}

function collectHeritage(
  name: string, tail: string, kotlin: boolean, isInterface: boolean, line: number,
  out: Array<{ name: string; rel: 'EXTENDS' | 'IMPLEMENTS'; base: string; line: number }>,
): void {
  if (kotlin) {
    // Kotlin: `class A(...) : B(), C` — superclass vs interface is not syntactically distinguishable.
    const colon = /\)?\s*:\s*([^{]+)$/.exec(tail.replace(/\([^)]*\)/g, (s) => (s.includes(':') ? '()' : s)));
    if (colon) for (const base of splitTopLevel(colon[1]!)) out.push({ name, rel: 'EXTENDS', base: base.replace(/\(.*$/, ''), line });
    return;
  }
  const ext = /\bextends\s+([^{]+?)(?:\bimplements\b|$)/.exec(tail);
  if (ext) for (const base of splitTopLevel(ext[1]!)) out.push({ name, rel: 'EXTENDS', base, line });
  const impl = /\bimplements\s+([^{]+)/.exec(tail);
  if (impl && !isInterface) for (const base of splitTopLevel(impl[1]!)) out.push({ name, rel: 'IMPLEMENTS', base, line });
}

// ---------------------------------------------------------------------------------------------
// JPA / Hibernate
// ---------------------------------------------------------------------------------------------
interface Entity {
  name: string;
  /** Line index of the class declaration. */
  start: number;
  /** Brace depth of the class declaration (its members sit at depth + 1). */
  depth: number;
  annotations: string;
}

/** `@Entity`, also with a use-site target (`@field:`) or a fully qualified name. */
const ENTITY_ANNOTATION_RE = /@(?:\w+:)?(?:(?:javax|jakarta)\.persistence\.)?Entity\b(?!\w)/;
const JAVA_FIELD_RE = /^(?:(?:private|protected|public|final|static|transient|volatile)\s+)*([\w.]+)(?:<.*>)?(?:\[\])?\s+(\w+)\s*(?:=.*)?;$/;
const KOTLIN_PROP_RE = /^(?:(?:private|protected|internal|public|override|open|lateinit)\s+)*(?:val|var)\s+(\w+)\s*(?::\s*([\w.]+))?/;
const SKIP_ANNOS = /@(?:\w+:)?(?:[\w.]+\.)?(Transient|OneToMany|ManyToMany|Embedded|EmbeddedId|ElementCollection|Formula|MapsId)\b/;
const OWNING_ANNOS = /@(?:\w+:)?(?:[\w.]+\.)?(ManyToOne|OneToOne)\b/;
const ID_ANNO = /@(?:\w+:)?(?:[\w.]+\.)?Id\b/;

const parenBalance = (skeletonLine: string): number => (skeletonLine.match(/\(/g)?.length ?? 0) - (skeletonLine.match(/\)/g)?.length ?? 0);

/**
 * Spring Boot's CamelCaseToUnderscoresNamingStrategy, a *physical* strategy: it applies to implicit and
 * explicit names alike (`OrderItem` → `order_item`, `@Table(name = "ShopOrders")` → `shop_orders`).
 */
export function jpaSnake(name: string): string {
  return name.replace(/([a-z\d])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').replace(/[.-]/g, '_').toLowerCase();
}

/** Text inside the first `@<name>(...)` (parentheses balanced), '' for a bare `@<name>`, or null when absent. */
function annotationArgs(text: string, name: string): string | null {
  const m = new RegExp(`@(?:\\w+:)?(?:[\\w.]+\\.)?${name}\\b(?!\\.)\\s*(\\()?`).exec(text);
  if (!m) return null;
  if (!m[1]) return '';
  let depth = 0;
  let quote = false;
  const start = m.index + m[0].length - 1;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"' && text[i - 1] !== '\\') quote = !quote;
    if (quote) continue;
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return text.slice(start + 1, i);
  }
  return text.slice(start + 1);
}

/** A top-level `key = "value"` argument (never one inside a nested annotation such as `@Index(name = …)`). */
function topArg(args: string | null, key: string): string | undefined {
  if (!args) return undefined;
  for (const part of splitTopLevel(args)) {
    const m = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"\\s*$`).exec(part);
    if (m) return m[1];
  }
  return undefined;
}

/** Leading annotations removed (`@Id @Column(name = "x") private …` → `private …`). */
function stripAnnotations(text: string): string {
  let rest = text.trim();
  for (;;) {
    const m = /^@[\w.:]+\s*/.exec(rest);
    if (!m) return rest;
    rest = rest.slice(m[0].length);
    if (rest.startsWith('(')) {
      let depth = 0;
      let k = 0;
      let quote = false;
      for (; k < rest.length; k++) {
        if (rest[k] === '"' && rest[k - 1] !== '\\') quote = !quote;
        if (quote) continue;
        if (rest[k] === '(') depth++;
        else if (rest[k] === ')' && --depth === 0) break;
      }
      rest = rest.slice(k + 1).trimStart();
    }
  }
}

interface Member {
  text: string;
  line: number;
}

/**
 * Members declared directly in a class body: lines at exactly `memberDepth` (so method bodies, nested
 * classes and companion objects are excluded), with annotations and multi-line arguments joined.
 */
function bodyMembers(lines: string[], skel: string[], depths: number[], from: number, to: number, memberDepth: number): Member[] {
  const out: Member[] = [];
  let buf = '';
  let open = 0;
  for (let i = from; i < to && i < lines.length; i++) {
    const t = lines[i]!.trim();
    if (!t) continue;
    if (open === 0 && depths[i] !== memberDepth) {
      buf = '';
      continue;
    }
    buf = buf ? `${buf} ${t}` : t;
    open = Math.max(0, open + parenBalance(skel[i]!));
    if (open > 0) continue;
    if (stripAnnotations(buf)) {
      out.push({ text: buf, line: i + 1 });
      buf = '';
    }
  }
  return out;
}

/** Kotlin primary-constructor parameters, and the position just after the closing `)` (or null without one). */
function kotlinConstructor(lines: string[], skel: string[], start: number, className: string): { params: Member[]; after: { line: number; col: number } | null } {
  const head = new RegExp(`\\bclass\\s+${className}\\b[^({]*\\(`).exec(skel[start] ?? '');
  if (!head) return { params: [], after: null };
  const params: Member[] = [];
  let depth = 1;
  let cur = '';
  let curLine = start + 1;
  for (let i = start; i < lines.length; i++) {
    const from = i === start ? head.index + head[0].length : 0;
    const sk = skel[i]!;
    const tx = lines[i]!;
    for (let k = from; k < sk.length; k++) {
      const ch = sk[k]!;
      if (ch === '(') depth++;
      else if (ch === ')' && --depth === 0) {
        if (cur.trim()) params.push({ text: cur.trim().replace(/\s+/g, ' '), line: curLine });
        return { params, after: { line: i, col: k + 1 } };
      }
      if (ch === ',' && depth === 1) {
        if (cur.trim()) params.push({ text: cur.trim().replace(/\s+/g, ' '), line: curLine });
        cur = '';
        continue;
      }
      if (!cur.trim() && ch.trim()) curLine = i + 1;
      cur += tx[k] ?? ch;
    }
    cur += ' ';
  }
  return { params, after: null };
}

/** Line index of the `{` opening a class body, or -1 when the class has none (a Kotlin `class A(...)` alone). */
function bodyOpen(skel: string[], from: { line: number; col: number }): number {
  // Between the header's end and `{` only a supertype list may appear; anything else starts a new declaration.
  let between = '';
  for (let i = from.line; i < skel.length; i++) {
    const seg = i === from.line ? skel[i]!.slice(from.col) : skel[i]!;
    const brace = seg.indexOf('{');
    const chunk = brace >= 0 ? seg.slice(0, brace) : seg;
    between += ` ${chunk}`;
    if (/\b(class|interface|object|fun|val|var|enum)\b|@/.test(between) || /^\s*[^\s:,]/.test(between.replace(/^\s*:.*$/s, ''))) return -1;
    if (brace >= 0) return i;
  }
  return -1;
}

interface EntityInfo {
  entity: Entity;
  table: string;
  members: Member[];
  idColumn: string | null;
}

function jpaEntities(
  b: ResultBuilder, rel: string, lines: string[], skel: string[], depths: number[], entities: Entity[],
  heritage: Array<{ name: string; rel: 'EXTENDS' | 'IMPLEMENTS'; base: string; line: number }>, kotlin: boolean,
): void {
  // Pass 1: each entity's own table, members and primary-key column.
  const info = new Map<string, EntityInfo>();
  for (const e of entities) {
    const explicit = topArg(annotationArgs(e.annotations, 'Table'), 'name') ?? topArg(annotationArgs(e.annotations, 'Entity'), 'name');
    const members: Member[] = [];
    let open = e.start;
    if (kotlin) {
      const ctor = kotlinConstructor(lines, skel, e.start, e.name);
      members.push(...ctor.params);
      open = bodyOpen(skel, ctor.after ?? { line: e.start, col: (skel[e.start]!.search(new RegExp(`\\b${e.name}\\b`)) + e.name.length) });
    } else {
      open = skel.findIndex((l, k) => k >= e.start && l.includes('{'));
    }
    if (open >= 0) {
      const end = blockEnd(skel, open);
      if (end === open + 1) {
        // One-line body: `class Org { @Id private String code; }`.
        const body = lines[open]!.slice(lines[open]!.indexOf('{') + 1, lines[open]!.lastIndexOf('}'));
        for (const part of body.split(kotlin ? /\n/ : /;/)) if (part.trim()) members.push({ text: kotlin ? part.trim() : `${part.trim()};`, line: open + 1 });
      } else {
        members.push(...bodyMembers(lines, skel, depths, open + 1, end, (depths[open] ?? e.depth) + 1));
      }
    }
    const idMember = members.find((mb) => ID_ANNO.test(mb.text));
    const idField = idMember ? fieldOf(stripAnnotations(idMember.text), kotlin)?.field : undefined;
    const idCol = idMember ? (topArg(annotationArgs(idMember.text, 'Column'), 'name') ?? idField) : undefined;
    info.set(e.name, { entity: e, table: jpaSnake(explicit ?? e.name), members, idColumn: idCol ? jpaSnake(idCol) : null });
  }
  // SINGLE_TABLE (the JPA default) stores a subclass entity in its root entity's table.
  const parentOf = new Map(heritage.filter((h) => h.rel === 'EXTENDS').map((h) => [h.name, h.base.replace(/<.*$/, '').split('.').pop()!]));
  const tableFor = (name: string, seen = new Set<string>()): string => {
    const own = info.get(name)!;
    const parent = parentOf.get(name);
    const p = parent ? info.get(parent) : undefined;
    if (!p || seen.has(parent!)) return own.table;
    const strategy = annotationArgs(p.entity.annotations, 'Inheritance') ?? '';
    if (/JOINED|TABLE_PER_CLASS/.test(strategy)) return own.table;
    seen.add(name);
    return tableFor(parent!, seen);
  };

  for (const { entity: e, members } of info.values()) {
    const table = tableFor(e.name);
    const src = symbolRef(rel, e.name);
    b.edge(src, 'READS', `table:${table}`, e.start + 1, CONF.orm);
    for (const { text, line } of members) {
      const decl = stripAnnotations(text);
      if (/\bstatic\b/.test(decl) || (!kotlin && /\btransient\b/.test(decl))) continue;
      if (kotlin && /\bget\s*\(\s*\)/.test(decl)) continue; // computed property, no backing field
      const f = fieldOf(decl, kotlin);
      if (!f || SKIP_ANNOS.test(text)) continue;
      const owning = OWNING_ANNOS.exec(text);
      if (owning) {
        const join = annotationArgs(text, 'JoinColumn');
        if (owning[1] === 'OneToOne' && join === null) continue; // the inverse side, or no join column on this table
        const targetClass = (f.type ?? '').split('.').pop()!;
        if (!targetClass) continue;
        const target = info.get(targetClass);
        const refCol = topArg(join, 'referencedColumnName');
        const targetPk = refCol ? jpaSnake(refCol) : (target?.idColumn ?? 'id');
        const column = jpaSnake(topArg(join, 'name') ?? `${f.field}_${targetPk}`);
        const targetTable = target ? tableFor(targetClass) : jpaSnake(targetClass);
        b.edge(src, 'READS', `column:${table}.${column}`, line, CONF.orm);
        b.edge(`column:${table}.${column}`, 'REFERENCES', refCol || target?.idColumn ? `column:${targetTable}.${targetPk}` : `table:${targetTable}`, line, CONF.orm);
        continue;
      }
      // Every other persistent field maps to a column, annotated or not.
      const named = topArg(annotationArgs(text, 'Column'), 'name');
      b.edge(src, 'READS', `column:${table}.${jpaSnake(named ?? f.field)}`, line, CONF.orm);
    }
  }
}

/** `{ field, type }` of a Java field or Kotlin property declaration, or null when it is not one. */
function fieldOf(decl: string, kotlin: boolean): { field: string; type: string | null } | null {
  if (kotlin) {
    const m = KOTLIN_PROP_RE.exec(decl);
    return m ? { field: m[1]!, type: m[2] ?? null } : null;
  }
  const m = JAVA_FIELD_RE.exec(decl);
  if (!m || /^(?:return|throw|new|else|case)$/.test(m[1]!)) return null;
  return { field: m[2]!, type: m[1]! };
}
