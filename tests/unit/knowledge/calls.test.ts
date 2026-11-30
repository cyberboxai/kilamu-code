import { afterEach, describe, expect, it } from 'vitest';
import type { ExtractResult } from '../../../src/knowledge/extractors/common.ts';
import { CALL_CONF, blankQuotedStrings } from '../../../src/knowledge/extractors/calls.ts';
import * as jvm from '../../../src/knowledge/extractors/jvm.ts';
import * as python from '../../../src/knowledge/extractors/python.ts';
import * as ts from '../../../src/knowledge/extractors/typescript.ts';
import { Indexer } from '../../../src/knowledge/indexer.ts';
import { KnowledgeGraph } from '../../../src/knowledge/query.ts';
import { memoryRuntime, tempProject } from './helpers.ts';

const calls = (r: ExtractResult) => r.edges.filter((e) => e.rel === 'CALLS').map((e) => `${e.src} -> ${e.dst} @${e.line}`).sort();
const exists = (files: string[]) => ({ fileExists: (rel: string) => files.includes(rel) });

describe('call graph: TypeScript / JavaScript', () => {
  it('resolves local, named-import, namespace, this.method and new Class calls only', () => {
    const r = ts.extract('src/orders.ts', [
      "import { charge } from './billing';", "import * as audit from './audit';", "import fmt from './fmt';",
      'export function total(items) {', '  return sum(items) + charge(items) + fmt(items);', '}',
      'function sum(xs) { return xs.length ? sum(xs.slice(1)) : 0; }',
      'export class OrderService {', '  place(o) {',
      "    // place(o) total(o) in a comment", "    const s = 'total(o)';",
      '    audit.log(o);', '    this.validate(o);', '    this.unknown(o);', '    other.total(o);', '    return new Receipt(total(o), total(o));',
      '  }', '  validate(o) { return o; }', '}',
      'class Receipt {}', '',
    ].join('\n'), exists(['src/billing.ts', 'src/audit.ts', 'src/fmt.ts']));
    expect(calls(r)).toEqual([
      'symbol:src/orders.ts#OrderService.place -> symbol:src/audit.ts#log @12',
      'symbol:src/orders.ts#OrderService.place -> symbol:src/orders.ts#OrderService.validate @13',
      'symbol:src/orders.ts#OrderService.place -> symbol:src/orders.ts#Receipt @16',
      'symbol:src/orders.ts#OrderService.place -> symbol:src/orders.ts#total @16',
      'symbol:src/orders.ts#total -> symbol:src/billing.ts#charge @5',
      'symbol:src/orders.ts#total -> symbol:src/orders.ts#sum @5',
    ]);
    // Heuristic: below definition confidence; default import (fmt), recursion, comments and strings add nothing.
    for (const e of r.edges.filter((x) => x.rel === 'CALLS')) expect(e.confidence).toBeLessThanOrEqual(CALL_CONF.local);
  });

  it('attributes calls in nested functions to the innermost function; nested names do not resolve', () => {
    const r = ts.extract('src/a.ts', [
      'function helper() {}', 'function outer() {', '  function inner() { helper(); }', '  return inner();', '}', '',
    ].join('\n'));
    expect(calls(r)).toEqual(['symbol:src/a.ts#inner -> symbol:src/a.ts#helper @3']);
  });
});

describe('call graph review regressions (TS/JS)', () => {
  const tsCalls = (rel: string, lines: string[], files: string[] = []) => calls(ts.extract(rel, [...lines, ''].join('\n'), exists(files)));

  it('H1: a nested function neither becomes file-level nor lets an import leak into its parent', () => {
    expect(tsCalls('src/t.ts', [
      "import { validate } from './rules';", 'function a(x) {', '  function validate(y) { return !!y; }', '  return validate(x);', '}',
      'export function b(x) {', '  return validate(x);', '}',
    ], ['src/rules.ts'])).toEqual(['symbol:src/t.ts#b -> symbol:src/rules.ts#validate @7']);
  });

  it('H2: expression-bodied arrows end on their line without semicolons', () => {
    expect(tsCalls('src/t.ts', [
      "import { register } from './registry'", 'export const double = (x) => x * 2', 'register(double)', 'setup()', 'function setup() {', '  return 1', '}',
    ], ['src/registry.ts'])).toEqual([]);
    const r = ts.extract('src/c.ts', ["import { Get } from './nest'", 'export class Ctl {', '  handler = (x) => x + 1', "  @Get('/a')", '  find() { return 1 }', '}', ''].join('\n'), exists(['src/nest.ts']));
    expect(calls(r)).toEqual([]);
    expect(r.symbols.find((x) => x.name === 'Ctl.handler')).toMatchObject({ lineStart: 3, lineEnd: 3 });
  });

  it('M1/M2/M3: object-literal, class-expression, type-literal and generator declarations are not calls', () => {
    expect(tsCalls('src/t.ts', [
      'function sum(x) { return x; }', 'function total(x) { return x; }',
      'function make() {', '  return {', '    sum(x) { return x + 1; },', '    get total() { return 1; },', '    set total(v) { },', '  };', '}',
      'function factory() {', '  return class {', '    sum(x) { return x; }', '    async total() { return 1; }', '  };', '}',
      'function run(opts: { sum(x: number): number }) {', '  return opts;', '}',
      'function run2() {', '  const o: { sum(): void; total(a: number): void } = null as any;', '  interface Local { sum(x: number): number }',
      '  type T = { sum(x: number): void };', '  let g: ReturnType<typeof sum>;', '  return o;', '}',
      'function outer() {', '  const g = function *sum() { yield 1; };', '  const h = function* sum() { yield 1; };', '  return g;', '}',
      'function caller(c) {', '  return c ? sum(1) : total(2);', '}',
    ])).toEqual(['symbol:src/t.ts#caller -> symbol:src/t.ts#sum @32', 'symbol:src/t.ts#caller -> symbol:src/t.ts#total @32']);
  });

  it('M4/M5: JSX text and nested template literals are not code', () => {
    expect(tsCalls('src/Help.tsx', ['function sum(x) { return x; }', 'export function Help() {', '  return <p>Use sum(a, b) to add. {sum(1)}</p>;', '}']))
      .toEqual(['symbol:src/Help.tsx#Help -> symbol:src/Help.tsx#sum @3']);
    expect(tsCalls('src/t.ts', ['function total(x) { return x; }', 'function render(xs) {', '  return `<ul>${xs.map((x) => `<li>see total(${x}) below</li>`).join(\'\')}</ul>`;', '}']))
      .toEqual([]);
  });

  it('M6: re-exports bind nothing locally; import aliases resolve to the exported name', () => {
    expect(tsCalls('src/t.ts', [
      "import { charge as bill } from './billing';", "export { refund } from './billing';", "export { fetchAll as fetch } from './http';",
      'class A {', "  go() { bill(1); charge(2); refund(3); fetch('/x'); }", '}',
    ], ['src/billing.ts', 'src/http.ts'])).toEqual(['symbol:src/t.ts#A.go -> symbol:src/billing.ts#charge @5']);
  });
});

describe('call graph re-review regressions', () => {
  const tsCalls = (rel: string, lines: string[], files: string[] = []) => calls(ts.extract(rel, [...lines, ''].join('\n'), exists(files)));

  it('R1: a regex literal inside ${} does not swallow the rest of the file', () => {
    const r = ts.extract('src/t.ts', ['function total(x) { return x; }', 'function esc(s) {', '  return `\'${s.replace(/\'/g, "\\\\\'")}\'`;', '}',
      'function after(x) {', '  return total(x);', '}', ''].join('\n'));
    expect(r.symbols.find((x) => x.name === 'esc')).toMatchObject({ lineStart: 2, lineEnd: 4 });
    expect(calls(r)).toEqual(['symbol:src/t.ts#after -> symbol:src/t.ts#total @6']);
    // A backtick inside a regex in an interpolation, as in vitest's own sources.
    const v = ts.extract('src/v.ts', ['function a(s) {', '  return `x${s.replace(/`/g, "\\\\`")}y`;', '}', 'function b() {', '  return a(1);', '}', ''].join('\n'));
    expect(v.symbols.find((x) => x.name === 'a')).toMatchObject({ lineStart: 1, lineEnd: 3 });
    expect(calls(v)).toEqual(['symbol:src/v.ts#b -> symbol:src/v.ts#a @5']);
  });

  it('a top-level regex literal with a quote or backtick does not open a string (php.ts lost every call)', () => {
    const r = ts.extract('src/r.ts', [
      "const unquote = (s: string): string => s.replace(/`/g, '');",
      'const quotes = /[\'"]/;',
      'export function a(s: string) { return /x\\/y/.test(s) ? b(s) : unquote(s); }',
      'function b(s: string) { return a(s) / 2 / 3; }',
      'function c(x: number) { const half = x / 2; return typeof x / 1 + b(String(half)); }',
      'export function View() { return <p>see</p>; }',
      'function d() { return a("1"); }',
      '',
    ].join('\n'));
    expect(calls(r)).toEqual([
      'symbol:src/r.ts#a -> symbol:src/r.ts#b @3', 'symbol:src/r.ts#a -> symbol:src/r.ts#unquote @3',
      'symbol:src/r.ts#b -> symbol:src/r.ts#a @4', 'symbol:src/r.ts#c -> symbol:src/r.ts#b @5', 'symbol:src/r.ts#d -> symbol:src/r.ts#a @7',
    ]);
    expect(r.symbols.find((x) => x.name === 'd')).toMatchObject({ lineStart: 7, lineEnd: 7 });
  });

  it('object types in parameters and return types are not the body (about 11% of this repo\'s callables ended early)', () => {
    const r = ts.extract('src/sig.ts', [
      'export function parse(argv: string[], opts: { strict?: boolean } = {}): { sub: string; rest: string[] } {',
      '  const sub = argv[0] ?? "";', '  return { sub, rest: tail(argv) };', '}',
      'function tail<T extends { length: number }>(xs: T[]): Promise<{ n: number }> | T[] {', '  return xs.slice(1);', '}',
      'export function over(a: string): void;', 'export function over(a: string | number): { a: unknown } {', '  return { a: tail([a]) };', '}',
      'export const run = async (o: { argv: string[] }): Promise<{ ok: boolean }> => {', '  parse(o.argv);', '  return { ok: true };', '};',
      'export class App {', '  static open(root?: string, opts: { create?: boolean } = {}): App {', '    return make(root);', '  }',
      '  get info(): { name: string } {', '    return { name: tail(["x"]).length + "" };', '  }', '}',
      'function make(r?: string): App { return new App(); }',
      'function factory(): () => { a: number } {', '  return () => ({ a: tail([1]).length });', '}',
      '',
    ].join('\n'));
    const range = (name: string) => { const x = r.symbols.find((s) => s.name === name)!; return `${x.lineStart}-${x.lineEnd}`; };
    expect(['parse', 'tail', 'run', 'App.open', 'App.info', 'make', 'factory'].map(range)).toEqual(['1-4', '5-7', '12-15', '17-19', '20-22', '24-24', '25-27']);
    expect(calls(r)).toEqual(expect.arrayContaining([
      'symbol:src/sig.ts#App.info -> symbol:src/sig.ts#tail @21', 'symbol:src/sig.ts#App.open -> symbol:src/sig.ts#make @18',
      'symbol:src/sig.ts#factory -> symbol:src/sig.ts#tail @26', 'symbol:src/sig.ts#parse -> symbol:src/sig.ts#tail @3',
      'symbol:src/sig.ts#run -> symbol:src/sig.ts#parse @13',
    ]));
  });

  it('signatures without a body end on their own line, also without semicolons (signature-range review)', () => {
    const r = ts.extract('src/asi.ts', [
      'export function over(a: string): { x: 1 }',
      'export function over(a: string | number): { x: 1 } {', '  return { x: helper(a) }', '}',
      'declare function ext(o: { a: 1 }): void',
      'function after1() {', '  return helper(1)', '}',
      'export abstract class B {', '  abstract one(o: { a: 1 }): Promise<void>', '  field = helper(2)',
      '  three() {', '    return helper(3)', '  }', '}',
      'export function semi(a: string): { x: 1 };', 'export function semi(a: unknown): { x: 1 } {', '  return { x: helper(a) };', '}',
      'function helper(v: unknown): 1 { return 1 }',
      '',
    ].join('\n'));
    const range = (name: string, at?: number) => { const x = r.symbols.find((s) => s.name === name && (at === undefined || s.lineStart === at))!; return `${x.lineStart}-${x.lineEnd}`; };
    expect([range('over', 1), range('over', 2), range('ext'), range('after1'), range('B.one'), range('B.three'), range('semi', 16), range('semi', 17)])
      .toEqual(['1-1', '2-4', '5-5', '6-8', '10-10', '12-14', '16-16', '17-19']);
    expect(calls(r)).not.toContain('symbol:src/asi.ts#B.one -> symbol:src/asi.ts#helper @11');
    expect(calls(r)).toEqual(expect.arrayContaining([
      'symbol:src/asi.ts#B.three -> symbol:src/asi.ts#helper @13', 'symbol:src/asi.ts#after1 -> symbol:src/asi.ts#helper @7',
      'symbol:src/asi.ts#over -> symbol:src/asi.ts#helper @3', 'symbol:src/asi.ts#semi -> symbol:src/asi.ts#helper @18',
    ]));
  });

  it('more signature shapes: generic function types, type keywords, property arrows, bodies on the next line, plain JS', () => {
    const r = ts.extract('src/shapes.ts', [
      'export function memo<F extends (...a: any[]) => any>(fn: F, opts: { max?: number } = {}): F {', '  return wrap(fn)', '}',
      'function isBox(x: unknown): x is { box: true } {', '  return wrap(x)', '}',
      'export class C {', '  handler = (e: { key: string }): void =>', '  {', '    wrap(e)', '  }', '}',
      'function multi(', '  a: { x: number },', '  b: string,', '): { y: number }', '{', '  return { y: wrap(a) }', '}',
      'function wrap<T>(v: T): T { return v }',
      'export const loose = x => {', '  return wrap(x)', '}',
      '',
    ].join('\n'));
    const range = (name: string) => { const x = r.symbols.find((s) => s.name === name)!; return `${x.lineStart}-${x.lineEnd}`; };
    expect(['memo', 'isBox', 'C.handler', 'multi', 'loose'].map(range)).toEqual(['1-3', '4-6', '8-11', '13-19', '21-23']);
    const dflt = ts.extract('src/dflt.ts', ['function withDefaultBody(cb = () => {', '  const x = 1', '  return x', '}, o: { a: 1 } = { a: 1 }) {', '  return use(cb, o)', '}', 'function use(a: unknown, b: unknown) { return 1 }', ''].join('\n'));
    expect(dflt.symbols.find((s) => s.name === 'withDefaultBody')).toMatchObject({ lineStart: 1, lineEnd: 6 });
    expect(calls(dflt)).toEqual(['symbol:src/dflt.ts#withDefaultBody -> symbol:src/dflt.ts#use @5']);
    const js = ts.extract('src/plain.js', ['function a({ x } = {}, cb = () => {}) {', '  return b(x, cb)', '}', 'function b(x, cb) { return cb(x) }', ''].join('\n'));
    expect(js.symbols.find((s) => s.name === 'a')).toMatchObject({ lineStart: 1, lineEnd: 3 });
    expect(calls(js)).toEqual(['symbol:src/plain.js#a -> symbol:src/plain.js#b @2']);
  });

  it('divisions that look like regex starts do not swallow a trailing comment (regex-literal review)', () => {
    const ok = (rel: string, lines: string[]) => ts.extract(rel, [...lines, ''].join('\n'));
    // `i++ / 2` then `//`: the comment must stay a comment (its b() is not a call, its backtick opens nothing).
    const inc = ok('src/inc.ts', ['function a(i: number) { return i++ / 2; } // see b()', 'function b() { return 1; }', 'function c() { return b(); }']);
    expect(calls(inc)).toEqual(['symbol:src/inc.ts#c -> symbol:src/inc.ts#b @3']);
    expect(inc.symbols.find((x) => x.name === 'a')).toMatchObject({ lineStart: 1, lineEnd: 1 });
    // TS non-null `n! / 2` then a comment with a backtick and a brace.
    const bang = ok('src/bang.ts', ['function a(n: number) { const h = n! / 2; return b(h); } // don`t { use b() here', 'function b(x: number) { return x; }', 'function c() { return a(1); }']);
    expect(calls(bang)).toEqual(['symbol:src/bang.ts#a -> symbol:src/bang.ts#b @1', 'symbol:src/bang.ts#c -> symbol:src/bang.ts#a @3']);
    expect(bang.symbols.find((x) => x.name === 'a')).toMatchObject({ lineStart: 1, lineEnd: 1 });
    // `n! / b(m!) / 2` and `i++ / 2 + b() / 3`: divisions, so the calls between them stay.
    expect(calls(ok('src/div.ts', ['function a(n: number, m: number) { let i = 0; return n! / b(m!) / 2 + i++ / 2 + b(1) / 3; }', 'function b(x: number) { return x; }'])))
      .toEqual(['symbol:src/div.ts#a -> symbol:src/div.ts#b @1']);
    // JSX: `{...p} />` and `{16} />` are self-closing tags, not regex starts.
    const jsx = ok('src/v.tsx', ['function g(x: number) { return x; }', 'function t(s: string) { return s; }',
      'export function V(p: object) { return <><Foo {...p} /><Bar b={g(1)} /><p><Icon size={16} /> {t("back")}</p></>; }', 'export function W() { return V({}); }']);
    expect(calls(jsx)).toEqual(['symbol:src/v.tsx#V -> symbol:src/v.tsx#g @3', 'symbol:src/v.tsx#V -> symbol:src/v.tsx#t @3', 'symbol:src/v.tsx#W -> symbol:src/v.tsx#V @4']);
    // `return!/'/.test(s)` (minified style) is still a regex, and a variable named `of` divides.
    expect(calls(ok('src/min.js', ["function a(s){return!/'/.test(s)}", "function b(){return a('x')}"]))).toEqual(['symbol:src/min.js#b -> symbol:src/min.js#a @2']);
    expect(calls(ok('src/of.ts', ['function a(x: number, of: number) { return x / of / b() / 2; }', 'function b() { return 1; }']))).toEqual(['symbol:src/of.ts#a -> symbol:src/of.ts#b @1']);
  });

  it('a long line of unclosed regex starts stays linear', () => {
    const time = (n: number) => { const t = performance.now(); ts.extract('src/p.js', `x = ${'(/['.repeat(n)}\n`); return performance.now() - t; };
    time(500);
    const small = time(2000), big = time(8000);
    expect(big).toBeLessThan(small * 8 + 250);
  });

  it('R1: Kotlin backtick identifiers are not templates', () => {
    const r = jvm.extract('src/test/kotlin/GreeterTest.kt', ['class GreeterTest {', '  fun `handles ${ open brace`() {}', '}', 'class Other {', '  fun run() {}', '}', ''].join('\n'));
    expect(r.symbols.find((x) => x.name === 'GreeterTest')).toMatchObject({ lineStart: 1, lineEnd: 3 });
    expect(r.symbols.some((x) => x.name === 'Other.run')).toBe(true);
  });

  it('R3: expression-bodied arrows that span lines end where their expression ends', () => {
    const r = ts.extract('src/t.ts', ["import { connect } from './registry'", 'export const double = (x) =>', '  x * 2', 'connect()',
      'export const fmt = (x) => format(', '  x,', ')', 'connect()', 'function format(x) {', '  return x', '}', ''].join('\n'), exists(['src/registry.ts']));
    expect(r.symbols.find((x) => x.name === 'double')).toMatchObject({ lineStart: 2, lineEnd: 3 });
    expect(r.symbols.find((x) => x.name === 'fmt')).toMatchObject({ lineStart: 5, lineEnd: 7 });
    expect(calls(r)).toEqual(['symbol:src/t.ts#fmt -> symbol:src/t.ts#format @5']);
  });

  it('third pass: a regex literal with an open bracket does not extend an arrow past its semicolon', () => {
    const r = ts.extract('src/t.ts', ["import { connect } from './registry';", "const removeBrackets = (v) => v.replace(/[<[].+/, '').trim();", 'connect();',
      'const SQUARE = /\\[([^\\]]+)\\]/g;', 'class C {', '  getImports = (id) => this.imports.get(id);', '}', ''].join('\n'), exists(['src/registry.ts']));
    expect(r.symbols.find((x) => x.name === 'removeBrackets')).toMatchObject({ lineStart: 2, lineEnd: 2 });
    expect(r.symbols.find((x) => x.name === 'C.getImports')).toMatchObject({ lineStart: 6, lineEnd: 6 });
    expect(calls(r)).toEqual([]);
  });

  it('R4/R5: multi-line JSX text and multi-line member parameters are not calls', () => {
    expect(tsCalls('src/Help.tsx', ['function sum(x) { return x; }', 'export function Help() {', '  return (', '    <p>', '      Use sum(a, b) to add numbers.', '    </p>', '  );', '}'])).toEqual([]);
    expect(tsCalls('src/t.ts', ['function sum(x) { return x; }', 'function make() {', '  return {', '    sum(', '      x,', '    ) { return x; },', '  };', '}'])).toEqual([]);
    // Comparisons are not tags: the call after them still counts.
    expect(tsCalls('src/c.tsx', ['function sum(x) { return x; }', 'export function f(a, b, c, d) {', '  if (a < b && c > d) sum(1);', '}']))
      .toEqual(['symbol:src/c.tsx#f -> symbol:src/c.tsx#sum @3']);
  });
});

describe('call graph: Python', () => {
  it('resolves self/cls methods, from-imports and module imports; ignores strings', () => {
    const r = python.extract('app/services/orders.py', [
      'from app.billing import charge', 'import app.audit as audit', '',
      'def total(items):', '    return charge(items) + _sum(items)', '',
      'def _sum(xs):', '    return len(xs)', '',
      'class OrderService:', '    def place(self, o):', "        print('total(o)')", '        audit.log(o)', '        self.validate(o)',
      '        return Receipt(total(o))', '', '    def validate(self, o):', '        return o', '',
      'class Receipt:', '    pass', '',
    ].join('\n'), exists(['app/billing.py', 'app/audit.py']));
    expect(calls(r)).toEqual([
      'symbol:app/services/orders.py#OrderService.place -> symbol:app/audit.py#log @13',
      'symbol:app/services/orders.py#OrderService.place -> symbol:app/services/orders.py#OrderService.validate @14',
      'symbol:app/services/orders.py#OrderService.place -> symbol:app/services/orders.py#Receipt @15',
      'symbol:app/services/orders.py#OrderService.place -> symbol:app/services/orders.py#total @15',
      'symbol:app/services/orders.py#total -> symbol:app/billing.py#charge @5',
      'symbol:app/services/orders.py#total -> symbol:app/services/orders.py#_sum @5',
    ]);
  });

  it('blanks single-line string bodies with escapes, keeping offsets', () => {
    const s = `x = "a(\\"b\\")" + f('c(d)')`;
    const out = blankQuotedStrings(s);
    expect(out).toHaveLength(s.length);
    expect(out).toBe(`x = "        " + f('    ')`);
  });
});

describe('call graph: impact and neighbours', () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => cleanup?.());

  it('R2: many callers do not crowd importers and their dependents out of impact', async () => {
    const files: Record<string, string> = { 'src/core.ts': 'export function hot() { return 1; }\n' };
    for (let i = 0; i < 300; i++) files[`src/c${i}.ts`] = `import { hot } from './core';\nexport function c${i}() { return hot(); }\n`;
    for (let j = 0; j < 5; j++) {
      files[`src/mid${j}.ts`] = `import { hot } from './core';\nexport const mid${j} = [1].map(hot);\n`;
      files[`src/top${j}.ts`] = `import { mid${j} } from './mid${j}';\nexport const top${j} = mid${j};\n`;
    }
    const p = tempProject(files);
    cleanup = p.cleanup;
    const rt = memoryRuntime(p.root);
    await new Indexer(rt).index();
    const report = new KnowledgeGraph(rt.db).impact('hot', { limit: 1000 });
    const paths = new Set(report.layers.flatMap((l) => l.entries).map((e) => e.path));
    for (let j = 0; j < 5; j++) expect(paths.has(`src/top${j}.ts`), `top${j}`).toBe(true);
    rt.close();
  }, 60_000);

  it('lets impact and neighbours follow callers across files', async () => {
    const p = tempProject({
      'src/core.ts': 'export function core() { return 1; }\nexport function unrelated() { return 2; }\n',
      'src/mid.ts': "import { core } from './core';\nexport function mid() { return core(); }\n",
      'src/top.ts': "import { mid } from './mid';\nexport function top() { return mid(); }\n",
    });
    cleanup = p.cleanup;
    const rt = memoryRuntime(p.root);
    await new Indexer(rt).index();
    const kg = new KnowledgeGraph(rt.db);
    const callers = kg.neighbors('symbol:src/core.ts#core', 'in').filter((e) => e.rel === 'CALLS').map((e) => e.src);
    expect(callers).toEqual(['symbol:src/mid.ts#mid']);
    const entries = kg.impact('core').layers.flatMap((l) => l.entries);
    // Callers rank above files that merely import: the best path to top.ts runs through CALLS.
    const top = entries.find((e) => e.path === 'src/top.ts');
    expect(top?.via.some((v) => v.includes('-CALLS->'))).toBe(true);
    expect(entries.find((e) => e.path === 'src/mid.ts')?.via).toEqual(['symbol:src/mid.ts#mid -CALLS-> symbol:src/core.ts#core']);
    expect(kg.neighbors('symbol:src/mid.ts#mid', 'in').some((e) => e.rel === 'CALLS' && e.src === 'symbol:src/top.ts#top')).toBe(true);
    rt.close();
  });
});
