import { CONF, ResultBuilder, fileRef, symbolRef, type ExtractResult } from './common.ts';

/**
 * Prisma schema (`*.prisma`) extractor. A Prisma schema *is* the database schema (migrations are
 * generated from it), so tables, columns and relations are emitted like SQL DDL, at schema
 * confidence:
 *  - `model X { … }` → table `@@map("…")` or the model name; scalar fields → columns (`@map("…")`);
 *  - `@relation(fields: [a], references: [b])` → `column:t.a REFERENCES column:target.b`;
 *  - model-typed list fields (`Post[]`) and back-relations (model-typed fields without `fields:`) are
 *    not columns; scalar lists (`String[]`, a PostgreSQL array) are;
 *  - `enum X { … }` is recorded as a type.
 * Identifiers are lowercased, matching the SQL extractor's namespace.
 */
export const PARSER_NAME = 'prisma-regex';
export const PARSER_VERSION = 1;

const BLOCK_RE = /^(model|enum|type|view)\s+(\w+)\s*\{/;
const FIELD_RE = /^(\w+)\s+(\w+)(\[\])?(\?)?(?:\s+(.*))?$/;
const MAP_RE = /@map\(\s*(?:name\s*:\s*)?"([^"]+)"/;
const TABLE_MAP_RE = /^@@map\(\s*(?:name\s*:\s*)?"([^"]+)"/;
const RELATION_RE = /@relation\(([^)]*)\)/;

interface Block {
  kind: 'model' | 'enum' | 'type' | 'view';
  name: string;
  start: number;
  end: number;
  lines: Array<{ text: string; line: number }>;
}

/** Blank `//` comments (including `///` doc comments) outside double-quoted strings. */
function stripComments(line: string): string {
  let inString = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '\\' && inString) {
      i++;
    } else if (ch === '"') {
      inString = !inString;
    } else if (!inString && ch === '/' && line[i + 1] === '/') {
      return line.slice(0, i);
    }
  }
  return line;
}

function blocks(text: string): Block[] {
  const out: Block[] = [];
  let cur: Block | null = null;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const t = stripComments(lines[i]!).trim();
    if (!cur) {
      const m = BLOCK_RE.exec(t);
      if (m) cur = { kind: m[1] as Block['kind'], name: m[2]!, start: i + 1, end: i + 1, lines: [] };
      continue;
    }
    if (t === '}') {
      cur.end = i + 1;
      out.push(cur);
      cur = null;
    } else if (t) {
      cur.lines.push({ text: t, line: i + 1 });
    }
  }
  return out;
}

const list = (s: string | undefined): string[] => (s ?? '').split(',').map((x) => x.trim()).filter(Boolean);

export function extract(rel: string, text: string): ExtractResult {
  const b = new ResultBuilder(rel);
  const all = blocks(text);
  const models = all.filter((x) => x.kind === 'model' || x.kind === 'view');
  // Table of every model in this file (a relation's target may be declared later).
  const tableOf = new Map<string, string>();
  for (const m of models) {
    const mapped = m.lines.map((l) => TABLE_MAP_RE.exec(l.text)).find(Boolean);
    tableOf.set(m.name, (mapped ? mapped[1]! : m.name).toLowerCase());
  }
  const isModel = (type: string): boolean => tableOf.has(type);

  for (const blk of all) {
    if (blk.kind === 'enum' || blk.kind === 'type') {
      b.symbol(blk.name, 'type', blk.start, blk.end, `${blk.kind} ${blk.name}`, true);
      continue;
    }
    const table = tableOf.get(blk.name)!;
    b.symbol(blk.name, 'class', blk.start, blk.end, `${blk.kind} ${blk.name}`, true);
    b.symbol(table, 'table', blk.start, blk.end, `${blk.kind} ${blk.name} → ${table}`, true);
    b.edge(fileRef(rel), 'DEFINES', `table:${table}`, blk.start, CONF.schema);
    b.edge(symbolRef(rel, blk.name), 'READS', `table:${table}`, blk.start, CONF.schema);

    // Field name → column name, so relation `fields: [...]` (which use field names) resolve to columns.
    const columnOf = new Map<string, string>();
    for (const { text: t } of blk.lines) {
      const f = t.startsWith('@@') ? null : FIELD_RE.exec(t);
      if (f && !isModel(f[2]!)) columnOf.set(f[1]!, (MAP_RE.exec(f[5] ?? '')?.[1] ?? f[1]!).toLowerCase());
    }
    for (const { text: t, line } of blk.lines) {
      if (t.startsWith('@@')) continue;
      const f = FIELD_RE.exec(t);
      if (!f) continue;
      const [, field, type, isList, , attrs = ''] = f;
      if (isModel(type!)) {
        if (isList) continue;
        const relation = RELATION_RE.exec(attrs)?.[1] ?? '';
        const from = list(/fields\s*:\s*\[([^\]]*)\]/.exec(relation)?.[1]);
        const to = list(/references\s*:\s*\[([^\]]*)\]/.exec(relation)?.[1]);
        const target = tableOf.get(type!)!;
        from.forEach((name, k) => {
          const col = columnOf.get(name) ?? name.toLowerCase();
          const ref = to[k] ? `column:${target}.${to[k]!.toLowerCase()}` : `table:${target}`;
          b.edge(`column:${table}.${col}`, 'REFERENCES', ref, line, CONF.foreignKey);
        });
        continue;
      }
      const col = columnOf.get(field!)!;
      b.symbol(`${table}.${col}`, 'column', line, line, `${table}.${col} ${type}${isList ?? ''}${f[4] ?? ''} ${attrs}`.trim(), true);
      b.edge(`table:${table}`, 'DEFINES', `column:${table}.${col}`, line, CONF.schema);
      b.edge(symbolRef(rel, blk.name), 'READS', `column:${table}.${col}`, line, CONF.schema);
    }
  }
  return b.result();
}
