import { CONF, ResultBuilder, fileRef, symbolRef, type ExtractResult } from './common.ts';

/**
 * Prisma schema (`*.prisma`) extractor. A Prisma schema *is* the database schema (migrations are
 * generated from it), so tables, columns and relations are emitted like SQL DDL, at schema
 * confidence:
 *  - `model X { … }` → table `@@map("…")` or the model name; scalar fields → columns (`@map("…")`);
 *  - `@relation(fields: [a], references: [b])` → `column:t.a REFERENCES column:target.b`;
 *  - model-typed list fields (`Post[]`) and back-relations (model-typed fields without `fields:`) are
 *    not columns; scalar lists (`String[]`, a PostgreSQL array) are;
 *  - `enum X { … }` is recorded as a type;
 *  - multi-file schemas (`prisma/schema/*.prisma`): a field whose type is neither a Prisma scalar nor an
 *    enum/type of this file is treated as a relation to a model defined elsewhere (never as a column).
 * Identifiers are lowercased, matching the SQL extractor's namespace.
 */
export const PARSER_NAME = 'prisma-regex';
export const PARSER_VERSION = 1;

const BLOCK_RE = /^(model|enum|type|view)\s+(\w+)\s*\{/;
const FIELD_RE = /^(\w+)\s+(\w+)(?:\("[^"]*"\))?(\[\])?(\?)?(?:\s+(.*))?$/;
const SCALARS = new Set(['String', 'Boolean', 'Int', 'BigInt', 'Float', 'Decimal', 'DateTime', 'Json', 'Bytes', 'Unsupported']);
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
  const localTypes = new Set(all.filter((x) => x.kind === 'enum' || x.kind === 'type').map((x) => x.name));
  // Table of every model in this file (a relation's target may be declared later).
  const tableOf = new Map<string, string>();
  for (const m of models) {
    const mapped = m.lines.map((l) => TABLE_MAP_RE.exec(l.text)).find(Boolean);
    tableOf.set(m.name, (mapped ? mapped[1]! : m.name).toLowerCase());
  }
  const isRelation = (type: string, attrs: string): boolean =>
    tableOf.has(type) || /@relation\b/.test(attrs) || (!SCALARS.has(type) && !localTypes.has(type));
  // Field name → column name per model, so `fields: [...]` and `references: [...]` (field names) resolve to columns.
  const columnsOf = new Map<string, Map<string, string>>();
  for (const m of models) {
    const cols = new Map<string, string>();
    for (const { text: t } of m.lines) {
      const f = t.startsWith('@@') ? null : FIELD_RE.exec(t);
      if (f && !isRelation(f[2]!, f[5] ?? '')) cols.set(f[1]!, (MAP_RE.exec(f[5] ?? '')?.[1] ?? f[1]!).toLowerCase());
    }
    columnsOf.set(m.name, cols);
  }

  for (const blk of all) {
    if (blk.kind === 'enum' || blk.kind === 'type') {
      b.symbol(blk.name, 'type', blk.start, blk.end, `${blk.kind} ${blk.name}`, true);
      continue;
    }
    const table = tableOf.get(blk.name)!;
    const columnOf = columnsOf.get(blk.name)!;
    b.symbol(blk.name, 'class', blk.start, blk.end, `${blk.kind} ${blk.name}`, true);
    b.symbol(table, 'table', blk.start, blk.end, `${blk.kind} ${blk.name} → ${table}`, true);
    b.edge(fileRef(rel), 'DEFINES', `table:${table}`, blk.start, CONF.schema);
    b.edge(symbolRef(rel, blk.name), 'READS', `table:${table}`, blk.start, CONF.schema);

    for (const { text: t, line } of blk.lines) {
      if (t.startsWith('@@')) continue;
      const f = FIELD_RE.exec(t);
      if (!f) continue;
      const [, field, type, isList, optional, attrs = ''] = f;
      if (isRelation(type!, attrs)) {
        if (isList) continue;
        const relation = RELATION_RE.exec(attrs)?.[1] ?? '';
        const from = list(/fields\s*:\s*\[([^\]]*)\]/.exec(relation)?.[1]);
        const to = list(/references\s*:\s*\[([^\]]*)\]/.exec(relation)?.[1]);
        const target = tableOf.get(type!) ?? type!.toLowerCase();
        const targetCols = columnsOf.get(type!);
        from.forEach((name, k) => {
          const col = columnOf.get(name) ?? name.toLowerCase();
          const refField = to[k];
          const ref = refField ? `column:${target}.${targetCols?.get(refField) ?? refField.toLowerCase()}` : `table:${target}`;
          // A target model from another file may carry its own @@map, invisible here: lower confidence.
          b.edge(`column:${table}.${col}`, 'REFERENCES', ref, line, tableOf.has(type!) ? CONF.foreignKey : CONF.orm);
        });
        continue;
      }
      const col = columnOf.get(field!)!;
      b.symbol(`${table}.${col}`, 'column', line, line, `${table}.${col} ${type}${isList ?? ''}${optional ?? ''} ${attrs}`.trim(), true);
      b.edge(`table:${table}`, 'DEFINES', `column:${table}.${col}`, line, CONF.schema);
      b.edge(symbolRef(rel, blk.name), 'READS', `column:${table}.${col}`, line, CONF.schema);
    }
  }
  return b.result();
}
