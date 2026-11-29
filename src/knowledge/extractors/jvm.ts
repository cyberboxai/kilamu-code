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

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const ln = i + 1;
    const depth = depths[i] ?? 0;
    if (!line) continue;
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
      if (m[1] === 'class' && annos.some((a) => ENTITY_ANNOTATION_RE.test(a))) entities.push({ name, start: i, end: blockEnd(skel, i), annotations: annos.join(' ') });
      const kind = m[1] === 'interface' || m[1] === '@interface' ? 'interface' : m[1] === 'enum' ? 'type' : 'class';
      const end = blockEnd(skel, i);
      b.symbol(name, kind, ln, end, line, !/\bprivate\b/.test(line));
      local.add(name);
      types.push({ name, depth, end });
      collectHeritage(name, m[3]!, kotlin, kind === 'interface', ln, heritage);
      continue;
    }
    annotations = line.startsWith('@') ? [...annotations, line] : [];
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
  if (entities.length) jpaEntities(b, rel, lines, entities, kotlin);
  return b.result();
}

// ---------------------------------------------------------------------------------------------
// JPA / Hibernate
// ---------------------------------------------------------------------------------------------
interface Entity {
  name: string;
  start: number;
  end: number;
  annotations: string;
}

/** `@Entity`, also with a use-site target (`@field:`) or a fully qualified name. */
const ENTITY_ANNOTATION_RE = /@(?:\w+:)?(?:(?:javax|jakarta)\.persistence\.)?Entity\b(?!\w)/;
const NAME_ARG_RE = /\bname\s*=\s*"([^"]+)"/;
const JAVA_FIELD_RE = /^(?:(?:private|protected|public|final|static|transient|volatile)\s+)*([\w.]+)(?:<[^;=]*>)?(?:\[\])?\s+(\w+)\s*(?:=[^;]*)?;$/;
const KOTLIN_PROP_RE = /^(?:(?:private|protected|internal|public|override|open|lateinit)\s+)*(?:val|var)\s+(\w+)\s*:\s*([\w.]+)/;
const COLUMN_ANNOS = /@(?:\w+:)?(Id|Column|Basic|Version|Lob|Enumerated|Temporal|CreationTimestamp|UpdateTimestamp|CreatedDate|LastModifiedDate)\b/;
const SKIP_ANNOS = /@(?:\w+:)?(Transient|OneToMany|ManyToMany|Embedded|EmbeddedId|ElementCollection|Formula)\b/;
const OWNING_ANNOS = /@(?:\w+:)?(ManyToOne|OneToOne)\b/;

/** Spring Boot's CamelCaseToUnderscoresNamingStrategy: `OrderItem` → `order_item`, `createdAt` → `created_at`. */
export function jpaSnake(name: string): string {
  return name.replace(/([a-z\d])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').toLowerCase();
}

/** Text of the first `@<name>(...)` annotation in `text`, parentheses balanced, or null. */
function annotationArgs(text: string, name: string): string | null {
  const m = new RegExp(`@(?:\\w+:)?(?:[\\w.]+\\.)?${name}\\b\\s*(\\()?`).exec(text);
  if (!m) return null;
  if (!m[1]) return '';
  let depth = 0;
  const start = m.index + m[0].length - 1;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(start + 1, i);
  }
  return text.slice(start + 1);
}

/** Members of an entity body as logical lines: annotations (multi-line arguments joined) plus the declaration. */
function members(lines: string[], from: number, to: number): Array<{ text: string; line: number }> {
  const out: Array<{ text: string; line: number }> = [];
  let buf = '';
  let depth = 0;
  for (let i = from; i < to && i < lines.length; i++) {
    const t = lines[i]!.trim();
    if (!t) continue;
    buf = buf ? `${buf} ${t}` : t;
    depth += (t.match(/\(/g)?.length ?? 0) - (t.match(/\)/g)?.length ?? 0);
    if (depth > 0) continue;
    depth = 0;
    if (stripAnnotations(buf)) {
      out.push({ text: buf, line: i + 1 });
      buf = '';
    }
  }
  return out;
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
      for (; k < rest.length; k++) {
        if (rest[k] === '(') depth++;
        else if (rest[k] === ')' && --depth === 0) break;
      }
      rest = rest.slice(k + 1).trimStart();
    }
  }
}

/** Kotlin primary-constructor parameters of the class declared at `start`, each with its line, or []. */
function kotlinConstructorParams(lines: string[], start: number, className: string): Array<{ text: string; line: number }> {
  const head = new RegExp(`\\bclass\\s+${className}\\b[^({]*\\(`).exec(lines[start] ?? '');
  if (!head) return [];
  const out: Array<{ text: string; line: number }> = [];
  let depth = 1;
  let cur = '';
  let curLine = start + 1;
  for (let i = start; i < lines.length && depth > 0; i++) {
    const t = i === start ? lines[i]!.slice(head.index + head[0].length) : lines[i]!;
    for (const ch of t) {
      if (ch === '(') depth++;
      if (ch === ')' && --depth === 0) break;
      if (ch === ',' && depth === 1) {
        if (cur.trim()) out.push({ text: cur.trim().replace(/\s+/g, ' '), line: curLine });
        cur = '';
        continue;
      }
      if (!cur.trim() && ch.trim()) curLine = i + 1;
      cur += ch;
    }
    cur += ' ';
  }
  if (cur.trim()) out.push({ text: cur.trim().replace(/\s+/g, ' '), line: curLine });
  return out;
}

function jpaEntities(b: ResultBuilder, rel: string, lines: string[], entities: Entity[], kotlin: boolean): void {
  const tableOf = new Map<string, string>();
  for (const e of entities) {
    const table = NAME_ARG_RE.exec(annotationArgs(e.annotations, 'Table') ?? '')?.[1];
    tableOf.set(e.name, (table ?? jpaSnake(e.name)).toLowerCase());
  }
  for (const e of entities) {
    const table = tableOf.get(e.name)!;
    const src = symbolRef(rel, e.name);
    b.edge(src, 'READS', `table:${table}`, e.start + 1, CONF.orm);
    // Kotlin entities often declare their fields as primary-constructor parameters.
    const bodyStart = kotlin ? lines.findIndex((l, k) => k >= e.start && l.includes('{')) : e.start;
    const all = [
      ...(kotlin ? kotlinConstructorParams(lines, e.start, e.name) : []),
      ...(bodyStart >= 0 ? members(lines, bodyStart + 1, e.end) : []),
    ];
    for (const { text, line } of all) {
      const decl = stripAnnotations(text);
      if (/\bstatic\b/.test(decl) || /^(?:(?:\w+)\s+)*(?:class|interface|enum|fun|object|companion)\b/.test(decl)) continue;
      if (!kotlin && /\btransient\b/.test(decl)) continue;
      const f = kotlin ? KOTLIN_PROP_RE.exec(decl) : JAVA_FIELD_RE.exec(decl);
      if (!f) continue;
      const [field, type] = kotlin ? [f[1]!, f[2]!] : [f[2]!, f[1]!];
      if (SKIP_ANNOS.test(text)) continue;
      if (OWNING_ANNOS.test(text)) {
        const join = annotationArgs(text, 'JoinColumn');
        const owner = OWNING_ANNOS.exec(text)![1];
        if (owner === 'OneToOne' && join === null && /mappedBy\s*=/.test(text)) continue; // inverse side
        const named = join ? NAME_ARG_RE.exec(join)?.[1] : undefined;
        const refCol = join ? /referencedColumnName\s*=\s*"([^"]+)"/.exec(join)?.[1] : undefined;
        const column = (named ?? `${jpaSnake(field)}_${refCol ? jpaSnake(refCol) : 'id'}`).toLowerCase();
        const targetClass = type.split('.').pop()!;
        const target = tableOf.get(targetClass) ?? jpaSnake(targetClass);
        b.edge(src, 'READS', `column:${table}.${column}`, line, CONF.orm);
        b.edge(`column:${table}.${column}`, 'REFERENCES', refCol ? `column:${target}.${refCol.toLowerCase()}` : `table:${target}`, line, CONF.orm);
        continue;
      }
      // Every persistent field maps to a column, annotated or not.
      const named = COLUMN_ANNOS.test(text) ? NAME_ARG_RE.exec(annotationArgs(text, 'Column') ?? '')?.[1] : undefined;
      b.edge(src, 'READS', `column:${table}.${(named ?? jpaSnake(field)).toLowerCase()}`, line, CONF.orm);
    }
  }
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
