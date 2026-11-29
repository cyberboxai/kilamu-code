import type { NodeRef, SymbolRecord } from '../../core/types.ts';
import { symbolRef, type ImportBinding, type ResultBuilder } from './common.ts';

/**
 * Heuristic call graph: `symbol CALLS symbol` edges from each function/method
 * body to callees that resolve in the same file or through a named import.
 *
 * Only calls that resolve are emitted. Unknown callees produce nothing, so
 * the graph under-reports rather than invents edges:
 *  - `foo()` → a local function/class `foo`, or a named import `foo`.
 *  - `this.foo()` / `self.foo()` → method `foo` of the caller's own class.
 *  - `ns.foo()` → `foo` in the file a namespace import `ns` resolves to, or
 *    a local `ns.foo` method (static call).
 *  - `new Foo()` → class `Foo`.
 * Chained calls (`a.b.c()`), calls on other receivers and default imports
 * are not resolved. Confidence stays below the definition level because names
 * can be shadowed by locals the scanner does not track.
 */
export const CALL_CONF = { local: 0.7, imported: 0.65 } as const;

/** A name right after one of these is being declared, not called. */
const DECLARING = /(?:^|[^\w$])(?:function\*?|def|fn|func|class|interface|record|struct|enum)\s*$/;

export interface CallScope {
  /** Language receiver words that mean "this object": `this`, `self`. */
  selfWords: ReadonlySet<string>;
  /** Named imports: local name → defining file and exported name ('*' for namespaces). */
  imported: ReadonlyMap<string, ImportBinding>;
}

const isCallable = (s: SymbolRecord): boolean => s.kind === 'function' || s.kind === 'method';
const simple = (name: string): string => name.slice(name.lastIndexOf('.') + 1);

/**
 * Emit CALLS edges for the symbols already in `b`. `lines` must have comments
 * and string bodies blanked (a skeleton), so text inside strings is not read
 * as a call. Each caller→callee pair is emitted once, at its first line.
 */
export function callEdges(b: ResultBuilder, lines: readonly string[], scope: CallScope): void {
  const rel = b.rel;
  const names = new Set(b.symbols.filter((s) => s.kind !== 'column' && s.kind !== 'endpoint').map((s) => s.name));
  // Unqualified callees: top-level functions and classes (names without a member dot).
  const local = new Set(b.symbols.filter((s) => (s.kind === 'function' || s.kind === 'class') && !s.name.includes('.')).map((s) => s.name));
  const callers = b.symbols.filter(isCallable).sort((x, y) => x.lineStart - y.lineStart || y.lineEnd - x.lineEnd);
  if (callers.length === 0) return;
  // Innermost caller per line: later-starting (nested) callers overwrite their parents.
  const owner = new Array<SymbolRecord | undefined>(lines.length + 1);
  for (const c of callers) for (let ln = c.lineStart; ln <= Math.min(c.lineEnd, lines.length); ln++) owner[ln] = c;
  const declaredAt = new Map<number, Set<string>>();
  for (const s of b.symbols) {
    const set = declaredAt.get(s.lineStart) ?? new Set<string>();
    set.add(simple(s.name));
    declaredAt.set(s.lineStart, set);
  }
  const seen = new Set<string>();

  const resolve = (caller: SymbolRecord, qualifier: string | undefined, name: string): { ref: NodeRef; confidence: number } | null => {
    if (qualifier === undefined) {
      if (local.has(name)) return { ref: symbolRef(rel, name), confidence: CALL_CONF.local };
      const binding = scope.imported.get(name);
      if (binding && binding.name !== '*' && binding.name !== 'default') return { ref: symbolRef(binding.file, binding.name), confidence: CALL_CONF.imported };
      return null;
    }
    if (scope.selfWords.has(qualifier)) {
      const dot = caller.name.lastIndexOf('.');
      const target = dot > 0 ? `${caller.name.slice(0, dot)}.${name}` : null;
      return target && names.has(target) ? { ref: symbolRef(rel, target), confidence: CALL_CONF.local } : null;
    }
    if (names.has(`${qualifier}.${name}`)) return { ref: symbolRef(rel, `${qualifier}.${name}`), confidence: CALL_CONF.local };
    const binding = scope.imported.get(qualifier);
    if (binding?.name === '*') return { ref: symbolRef(binding.file, name), confidence: CALL_CONF.imported };
    return null;
  };

  for (let ln = 1; ln <= lines.length; ln++) {
    const caller = owner[ln];
    if (!caller) continue;
    const line = lines[ln - 1]!;
    for (const m of callSites(line)) {
      const { qualifier, name } = m;
      if (!qualifier && DECLARING.test(line.slice(0, m.index))) continue;
      if (!qualifier && declaredAt.get(ln)?.has(name)) continue; // the declaration itself (`foo(a) {`, `def foo(`)
      const target = resolve(caller, qualifier, name);
      if (!target) continue;
      const src = symbolRef(rel, caller.name);
      if (target.ref === src) continue; // recursion adds no impact information
      const key = `${src}\0${target.ref}`;
      if (seen.has(key)) continue;
      seen.add(key);
      b.edge(src, 'CALLS', target.ref, ln, target.confidence);
    }
  }
}

const isIdent = (c: number): boolean => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
const isSpace = (c: number): boolean => c === 32 || c === 9 || c === 13;

/** Read the identifier ending just before `end`; null when there is none or it starts with a digit. */
function identBefore(line: string, end: number): { start: number; text: string } | null {
  let i = end;
  while (i > 0 && isIdent(line.charCodeAt(i - 1))) i--;
  const c = line.charCodeAt(i);
  if (i === end || (c >= 48 && c <= 57)) return null;
  return { start: i, text: line.slice(i, end) };
}

/**
 * Call sites on one line: `name(` or `qualifier.name(` (whitespace allowed around `.` and before `(`).
 * Chained receivers (`a.b.c(`) yield nothing. A hand scanner back from each `(`, several times faster
 * than an equivalent lookbehind regex on large files.
 */
export function callSites(line: string): Array<{ qualifier: string | undefined; name: string; index: number }> {
  const out: Array<{ qualifier: string | undefined; name: string; index: number }> = [];
  for (let p = line.indexOf('('); p !== -1; p = line.indexOf('(', p + 1)) {
    let i = p;
    while (i > 0 && isSpace(line.charCodeAt(i - 1))) i--;
    const name = identBefore(line, i);
    if (!name) continue;
    let j = name.start;
    while (j > 0 && isSpace(line.charCodeAt(j - 1))) j--;
    if (j > 0 && line.charCodeAt(j - 1) === 46 /* . */) {
      let k = j - 1;
      while (k > 0 && isSpace(line.charCodeAt(k - 1))) k--;
      const q = identBefore(line, k);
      if (!q || (q.start > 0 && line.charCodeAt(q.start - 1) === 46)) continue; // chained or computed receiver
      out.push({ qualifier: q.text, name: name.text, index: q.start });
    } else {
      out.push({ qualifier: undefined, name: name.text, index: name.start });
    }
  }
  return out;
}

/** Blank the bodies of single-line '…' / "…" strings (offsets kept) for languages whose stripper keeps them. */
export function blankQuotedStrings(line: string): string {
  return line.replace(/(['"])((?:\\.|(?!\1)[^\\])*)\1/g, (_s, q: string, body: string) => `${q}${' '.repeat(body.length)}${q}`);
}
