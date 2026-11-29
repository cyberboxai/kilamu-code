import type { NodeRef, SymbolRecord } from '../../core/types.ts';
import { symbolRef, type ImportBinding, type ResultBuilder } from './common.ts';

/**
 * Heuristic call graph: `symbol CALLS symbol` edges from each function/method
 * body to callees that resolve in the same file or through an import.
 *
 * Only calls that resolve are emitted. Unknown callees produce nothing, so
 * the graph under-reports rather than invents edges:
 *  - `foo()` → a file-level function/class `foo`, or a named import `foo`.
 *    A function or class nested in another function is not file-level: it
 *    resolves nowhere, and inside its parent it shadows an import of the same name.
 *  - `this.foo()` / `self.foo()` → method `foo` of the caller's own class.
 *  - `ns.foo()` → `foo` in the file a namespace import `ns` resolves to, or
 *    a local `ns.foo` method (static call).
 *  - `new Foo()` → class `Foo`.
 * Chained calls (`a.b.c()`), calls on other receivers and default imports
 * are not resolved. Confidence equals resolved inheritance (the same
 * file-or-import resolution); locals that shadow a name are not tracked.
 */
export const CALL_CONF = { local: 0.85, imported: 0.85 } as const;

/** A name right after one of these is being declared, not called. */
const DECLARING = /(?:^|[^\w$])(?:function\s*\*?|def|class|interface|enum)\s*$/;
/** Text that can precede a member declaration (`{ sum(x) {`, `, get total(): T`). */
const MEMBER_PREFIX = /(?:^|[{,;*]|\b(?:get|set|async|static|public|private|protected|readonly|abstract|override|declare))\s*$/;

export interface CallScope {
  /** Language receiver words that mean "this object": `this`, `self`. */
  selfWords: ReadonlySet<string>;
  /** Import bindings: local name → defining file and exported name ('*' namespace, 'default'). */
  imported: ReadonlyMap<string, ImportBinding>;
  /** C-like member syntax: skip `name(…) {` / `name(…):` declarations (object-literal and type-literal members). */
  memberDeclarations?: boolean;
  /** JSX/TSX: skip text between a tag's `>` and the next `<`. */
  jsx?: boolean;
}

const isCallable = (s: SymbolRecord): boolean => s.kind === 'function' || s.kind === 'method';
const simple = (name: string): string => name.slice(name.lastIndexOf('.') + 1);
const contains = (outer: SymbolRecord, inner: SymbolRecord): boolean => outer.lineStart <= inner.lineStart && inner.lineEnd <= outer.lineEnd;

/**
 * Emit CALLS edges for the symbols already in `b`. `lines` must have comments
 * and string bodies blanked (a skeleton), so text inside strings is not read
 * as a call. Each caller→callee pair is emitted once, at its first line.
 */
export function callEdges(b: ResultBuilder, lines: readonly string[], scope: CallScope): void {
  const declaredAt = new Map<number, Set<string>>();
  for (const s of b.symbols) {
    if (!isCallable(s) && s.kind !== 'class') continue;
    const set = declaredAt.get(s.lineStart) ?? new Set<string>();
    set.add(simple(s.name));
    declaredAt.set(s.lineStart, set);
  }
  const jsxText = scope.jsx ? jsxTextLines(lines) : null;
  const sites: CallSite[] = [];
  for (let ln = 1; ln <= lines.length; ln++) {
    const line = lines[ln - 1]!;
    if (jsxText?.[ln]) continue;
    for (const m of callSites(line)) {
      const { qualifier, name } = m;
      const before = line.slice(0, m.index);
      if (!qualifier && DECLARING.test(before)) continue;
      if (!qualifier && declaredAt.get(ln)?.has(name)) continue; // the declaration itself (`foo(a) {`, `def foo(`)
      if (!qualifier && scope.memberDeclarations && MEMBER_PREFIX.test(before) && /^[{:]/.test(afterParen(lines, ln - 1, m.paren) ?? '')) continue;
      if (scope.jsx && inJsxText(before)) continue;
      sites.push({ line: ln, qualifier, name });
    }
  }
  emitCallEdges(b, sites, scope);
}

/** A call site: `name(` or `qualifier.name(` at a 1-based line. */
export interface CallSite {
  line: number;
  qualifier: string | undefined;
  name: string;
  /**
   * Caller symbol name when the source knows it exactly (syntax trees); null for top-level code.
   * Undefined: attribute by line to the innermost function/method (line scanner).
   */
  owner?: string | null;
}

/**
 * Resolve call sites (from the line scanner or a syntax tree) to CALLS edges, attributing each to the
 * innermost function/method whose range holds its line.
 */
export function emitCallEdges(
  b: ResultBuilder, sites: readonly CallSite[], scope: Pick<CallScope, 'selfWords' | 'imported'>,
  /** Exact nesting from a syntax tree: declared function/class name → enclosing callable of each declaration (null at file level). */
  nesting?: ReadonlyMap<string, ReadonlySet<string | null>>,
): void {
  if (sites.length === 0) return;
  const rel = b.rel;
  const names = new Set(b.symbols.filter((s) => s.kind !== 'column' && s.kind !== 'endpoint').map((s) => s.name));
  const callers = b.symbols.filter(isCallable).sort((x, y) => x.lineStart - y.lineStart || y.lineEnd - x.lineEnd);
  if (callers.length === 0) return;
  if (nesting) {
    emitWithNesting(b, sites, scope, nesting, names, callers);
    return;
  }
  // A function/class nested in a callable is not file-level; inside its parent it shadows imports.
  const order = new Map(b.symbols.map((x, k) => [x, k]));
  const parentOf = (s: SymbolRecord): SymbolRecord | undefined => {
    let best: SymbolRecord | undefined;
    for (const c of callers) {
      if (c.lineStart > s.lineStart) break; // callers are sorted by start
      if (c === s || !contains(c, s) || (c.lineStart === s.lineStart && c.lineEnd === s.lineEnd && order.get(c)! > order.get(s)!)) continue;
      if (!best || contains(best, c)) best = c;
    }
    return best;
  };
  const local = new Set<string>();
  const shadows: Array<{ name: string; start: number; end: number }> = [];
  for (const s of b.symbols) {
    if (s.kind !== 'function' && s.kind !== 'class') continue;
    const parent = parentOf(s);
    if (parent) shadows.push({ name: simple(s.name), start: parent.lineStart, end: parent.lineEnd });
    else if (!s.name.includes('.')) local.add(s.name);
  }
  // Innermost caller per line: later-starting (nested) callers overwrite their parents.
  let lastLine = 0;
  for (const x of sites) if (x.line > lastLine) lastLine = x.line;
  const owner = new Array<SymbolRecord | undefined>(lastLine + 1);
  for (const c of callers) for (let ln = c.lineStart; ln <= Math.min(c.lineEnd, lastLine); ln++) owner[ln] = c;
  const seen = existingCalls(b);
  const byName = new Map(callers.map((c) => [c.name, c]));

  const resolve = (caller: SymbolRecord, qualifier: string | undefined, name: string, ln: number): { ref: NodeRef; confidence: number } | null => {
    if (qualifier === undefined) {
      if (shadows.some((x) => x.name === name && x.start <= ln && ln <= x.end)) return null;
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

  for (const site of [...sites].sort((x, y) => x.line - y.line)) {
    const caller = site.owner === undefined ? owner[site.line] : site.owner === null ? undefined : byName.get(site.owner);
    if (!caller) continue;
    const target = resolve(caller, site.qualifier, site.name, site.line);
    if (!target) continue;
    const src = symbolRef(rel, caller.name);
    if (target.ref === src) continue; // recursion adds no impact information
    const key = `${src}\0${target.ref}`;
    if (seen.has(key)) continue;
    seen.add(key);
    b.edge(src, 'CALLS', target.ref, site.line, target.confidence);
  }
}

/** Caller→callee pairs already emitted into `b`, so a second pass (tree, then line scanner) adds no duplicates. */
function existingCalls(b: ResultBuilder): Set<string> {
  const seen = new Set<string>();
  for (const e of b.edges) if (e.rel === 'CALLS') seen.add(`${e.src}\0${e.dst}`);
  return seen;
}

/**
 * Tree path: nesting is exact, so file-level names and shadows come from the tree instead of line
 * containment (which was quadratic with many functions on one line, and wrong for same-line siblings).
 * Every site carries its exact owner. A name declared both at file level and inside a callable is
 * file-level everywhere except inside that callable, where the nested declaration shadows it.
 */
function emitWithNesting(
  b: ResultBuilder, sites: readonly CallSite[], scope: Pick<CallScope, 'selfWords' | 'imported'>,
  nesting: ReadonlyMap<string, ReadonlySet<string | null>>, names: ReadonlySet<string>, callers: readonly SymbolRecord[],
): void {
  const rel = b.rel;
  const local = new Set<string>();
  const nestedIn = new Map<string, Set<string>>(); // enclosing callable → simple names declared inside it
  for (const s of b.symbols) {
    if (s.kind !== 'function' && s.kind !== 'class') continue;
    const parents = nesting.get(s.name);
    if (!parents) { // kept from the heuristic extractor (a tree with syntax errors): treated as file-level
      if (!s.name.includes('.')) local.add(s.name);
      continue;
    }
    for (const parent of parents) {
      if (parent === null) {
        if (!s.name.includes('.')) local.add(s.name);
        continue;
      }
      const set = nestedIn.get(parent) ?? new Set<string>();
      set.add(simple(s.name));
      nestedIn.set(parent, set);
    }
  }
  /** True when `name` is declared inside the caller or any callable enclosing it. */
  const shadowedAt = (caller: string, name: string): boolean => {
    const visited = new Set<string>();
    const queue = [caller];
    while (queue.length && visited.size < 256) {
      const p = queue.pop()!;
      if (visited.has(p)) continue;
      visited.add(p);
      if (nestedIn.get(p)?.has(name)) return true;
      for (const up of nesting.get(p) ?? []) if (up !== null) queue.push(up);
    }
    return false;
  };
  const byName = new Map(callers.map((c) => [c.name, c]));
  const seen = existingCalls(b);
  for (const site of sites) {
    const caller = site.owner ? byName.get(site.owner) : undefined;
    if (!caller) continue;
    let target: { ref: NodeRef; confidence: number } | null = null;
    if (site.qualifier === undefined) {
      if (!shadowedAt(caller.name, site.name)) {
        if (local.has(site.name)) target = { ref: symbolRef(rel, site.name), confidence: CALL_CONF.local };
        else {
          const binding = scope.imported.get(site.name);
          if (binding && binding.name !== '*' && binding.name !== 'default') target = { ref: symbolRef(binding.file, binding.name), confidence: CALL_CONF.imported };
        }
      }
    } else if (scope.selfWords.has(site.qualifier)) {
      const dot = caller.name.lastIndexOf('.');
      const t = dot > 0 ? `${caller.name.slice(0, dot)}.${site.name}` : null;
      if (t && names.has(t)) target = { ref: symbolRef(rel, t), confidence: CALL_CONF.local };
    } else if (names.has(`${site.qualifier}.${site.name}`)) {
      target = { ref: symbolRef(rel, `${site.qualifier}.${site.name}`), confidence: CALL_CONF.local };
    } else {
      const binding = scope.imported.get(site.qualifier);
      if (binding?.name === '*') target = { ref: symbolRef(binding.file, site.name), confidence: CALL_CONF.imported };
    }
    if (!target) continue;
    const src = symbolRef(rel, caller.name);
    if (target.ref === src) continue;
    const key = `${src}\0${target.ref}`;
    if (seen.has(key)) continue;
    seen.add(key);
    b.edge(src, 'CALLS', target.ref, site.line, target.confidence);
  }
}

/** Trimmed text after the `)` matching the `(` at `open` on line `idx` (0-based), within 10 lines; null if none. */
function afterParen(lines: readonly string[], idx: number, open: number): string | null {
  let depth = 0;
  for (let k = idx; k < lines.length && k < idx + 10; k++) {
    const line = lines[k]!;
    for (let i = k === idx ? open : 0; i < line.length; i++) {
      const c = line.charCodeAt(i);
      if (c === 40) depth++;
      else if (c === 41 && --depth === 0) {
        const rest = line.slice(i + 1).trimStart();
        if (rest || k + 1 >= lines.length) return rest;
        return (lines.slice(k + 1).find((l) => l.trim()) ?? '').trimStart();
      }
    }
  }
  return null;
}

/**
 * JSX text lines (1-based flags): a line after one ending in a tag's `>`, or continuing such text,
 * that holds no `<`, `{`, `}` or `;` — Prettier puts long element text on lines of its own.
 */
function jsxTextLines(lines: readonly string[]): boolean[] {
  const out = new Array<boolean>(lines.length + 1).fill(false);
  let afterTag = false;
  let inText = false;
  for (let k = 0; k < lines.length; k++) {
    const t = lines[k]!.trim();
    if (!t) continue;
    const text: boolean = (afterTag || inText) && !/[<{};]/.test(t);
    out[k + 1] = text;
    inText = text;
    afterTag = /(?:^|[^=\-])>$/.test(t);
  }
  return out;
}

/** True when `before` ends inside JSX text: after a tag's `>` with no `{` or `<` since. */
function inJsxText(before: string): boolean {
  let lt = -1;
  for (const m of before.matchAll(/<[A-Za-z/>]/g)) lt = m.index; // a tag, not a comparison
  if (lt === -1) return false;
  let gt = -1;
  for (let i = before.length - 1; i > lt; i--) {
    if (before[i] === '>' && before[i - 1] !== '=' && before[i - 1] !== '-') {
      gt = i;
      break;
    }
  }
  return gt > lt && gt > before.lastIndexOf('{');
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
export function callSites(line: string): Array<{ qualifier: string | undefined; name: string; index: number; paren: number }> {
  const out: Array<{ qualifier: string | undefined; name: string; index: number; paren: number }> = [];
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
      out.push({ qualifier: q.text, name: name.text, index: q.start, paren: p });
    } else {
      out.push({ qualifier: undefined, name: name.text, index: name.start, paren: p });
    }
  }
  return out;
}

/** Blank the bodies of single-line '…' / "…" strings (offsets kept) for languages whose stripper keeps them. */
export function blankQuotedStrings(line: string): string {
  return line.replace(/(['"])((?:\\.|(?!\1)[^\\])*)\1/g, (_s, q: string, body: string) => `${q}${' '.repeat(body.length)}${q}`);
}
