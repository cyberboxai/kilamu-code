import { afterEach, describe, expect, it } from 'vitest';
import type { ExtractResult } from '../../../src/knowledge/extractors/common.ts';
import * as python from '../../../src/knowledge/extractors/python.ts';
import { emitCallEdges } from '../../../src/knowledge/extractors/calls.ts';
import { ResultBuilder } from '../../../src/knowledge/extractors/common.ts';
import { jsSyntaxFacts, replaceDeclarations, JS_DECLARATION_KINDS } from '../../../src/knowledge/extractors/syntax.ts';
import * as ts from '../../../src/knowledge/extractors/typescript.ts';
import { Indexer } from '../../../src/knowledge/indexer.ts';
import { KnowledgeGraph } from '../../../src/knowledge/query.ts';
import { SYNTAX_DIR, syntax } from '../../helpers/syntax.ts';
import { memoryRuntime, tempProject } from './helpers.ts';

const calls = (r: ExtractResult) => r.edges.filter((e) => e.rel === 'CALLS').map((e) => `${e.src.split('#')[1]} -> ${e.dst.replace(/^symbol:/, '')}`).sort();
const syms = (r: ExtractResult) => r.symbols.map((s) => `${s.kind} ${s.name} ${s.lineStart}-${s.lineEnd}${s.exported ? ' *' : ''}`).sort();
const withTree = (files: string[] = []) => ({ fileExists: (r: string) => files.includes(r), syntax: syntax! });
const src = (...lines: string[]) => [...lines, ''].join('\n');

describe.skipIf(!syntax)('Tree-sitter extraction (TS/JS)', () => {
  it('declares with exact ranges: exports, arrows, classes, fields, constructors, types', () => {
    const r = ts.extract('src/a.ts', src(
      "import { charge } from './billing';",
      'export interface Cart { total(): number }',
      'export type Id = string;',
      'export const rate = 0.2, apply = (x: number): number =>',
      '  x * rate',
      'export class Shop {',
      '  constructor(private readonly id: Id) { charge(1); }',
      '  handler = (x: number) => this.sum(x)',
      '  sum(x: number) { return x; }',
      '}',
      'function helper() {',
      '  const inner = () => 1;',
      '  return inner();',
      '}',
      'export { helper };',
    ), withTree(['src/billing.ts']));
    expect(syms(r)).toEqual([
      'class Shop 6-10 *', 'function apply 4-5 *', 'function helper 11-14 *', 'interface Cart 2-2 *', 'method Shop.constructor 7-7',
      'method Shop.handler 8-8', 'method Shop.sum 9-9', 'type Id 3-3 *', 'variable rate 4-4 *',
    ]);
    expect(calls(r)).toEqual(['Shop.constructor -> src/billing.ts#charge', 'Shop.handler -> src/a.ts#Shop.sum']);
  });

  it('is not fooled by strings, regex literals, nested templates, JSX text or member declarations', () => {
    expect(calls(ts.extract('src/t.tsx', src(
      'function sum(x) { return x; }', 'function total(x) { return x; }',
      'function parse(s) {', '  const re = /`/;', '  return s.replace(re, "total(1)");', '}',
      'function render(xs) {', '  return `<ul>${xs.map((x) => `<li>see total(${x})</li>`).join("")}</ul>`;', '}',
      'export function Help() {', '  return (', '    <p>', '      Use sum(a, b) to add.', '    </p>', '  );', '}',
      'function make() {', '  return { sum(x) { return x; }, get total() { return 1; } };', '}',
      'function run(opts: { sum(x: number): number }) { return opts; }',
      'function real(s) { const re = /"/g; return sum(s); }',
    ), withTree()))).toEqual(['real -> src/t.tsx#sum']);
  });

  it('parses plain JavaScript with the JavaScript grammar', () => {
    const r = ts.extract('src/a.js', src('class A { f = () => g(); m() { this.n(); } n() {} }', 'export function g() { return new A(); }'), withTree());
    expect(syms(r)).toEqual(['class A 1-1', 'function g 2-2 *', 'method A.f 1-1', 'method A.m 1-1', 'method A.n 1-1']);
    expect(calls(r)).toEqual(['A.f -> src/a.js#g', 'A.m -> src/a.js#A.n', 'g -> src/a.js#A']);
  });
});

describe.skipIf(!syntax)('Tree-sitter review regressions', () => {
  // Scaling, not wall-clock limits (parallel CI workers make absolute times flaky): 4× the input must cost
  // well under 8× the time. Linear code gives about 4×; the old parent walks gave 16× to 64×.
  const scalesLinearly = (run: (n: number) => void, n: number) => {
    const time = (k: number) => { const t = performance.now(); run(k); return performance.now() - t; };
    time(n); // warm-up
    const small = time(n);
    const large = time(4 * n);
    expect(large).toBeLessThan(8 * small + 250);
  };

  it('stays linear on long concatenations and deep callback nesting (no per-site parent walks)', () => {
    const concat = (n: number) => `function render(x) {\n  return "" + ${Array.from({ length: n }, (_, i) => `esc(x.f${i})`).join(' + ')};\n}\nfunction esc(v) { return v; }\n`;
    expect(calls(ts.extract('src/c.js', concat(1000), withTree()))).toEqual(['render -> src/c.js#esc']);
    scalesLinearly((n) => ts.extract('src/c.js', concat(n), withTree()), 250);
    const nested = (n: number) => `function h() {}\nexport function top() {\n${'g(() => {\n'.repeat(n)}h();\n${'});\n'.repeat(n)}}\nfunction g(f) { f(); }\n`;
    expect(calls(ts.extract('src/n.ts', nested(300), withTree()))).toEqual(['top -> src/n.ts#g', 'top -> src/n.ts#h']);
    scalesLinearly((n) => ts.extract('src/n.ts', nested(n), withTree()), 75);
    const py = (n: number) => `def render(x):\n    return ("" + ${Array.from({ length: n }, (_, i) => `esc(x.f${i})`).join(' + ')})\n\ndef esc(v):\n    return v\n`;
    expect(calls(python.extract('app/r.py', py(500), withTree()))).toEqual(['render -> app/r.py#esc']);
    scalesLinearly((n) => python.extract('app/r.py', py(n), withTree()), 125);
  });

  it('keeps heuristic declarations the tree lacks when the tree has errors (Flow), and picks grammars case-insensitively', () => {
    const flow = ts.extract('src/flow.js', src('// @flow', 'export type Props = { n: number };', 'class Widget extends Component<Props> {', '  render(): Node { return helper(this.props); }', '}', 'export function helper(p: Props): string { return ""; }'), withTree());
    expect(flow.symbols.map((x) => x.name)).toEqual(expect.arrayContaining(['Widget', 'Widget.render', 'helper']));
    const up = ts.extract('src/UP.TS', src('interface IRepo { find(): void }', 'export class Svc extends Base implements IRepo { find() {} }'), withTree());
    expect(syms(up)).toEqual(expect.arrayContaining(['interface IRepo 1-1', 'class Svc 2-2 *', 'method Svc.find 2-2']));
    expect(up.edges.some((e) => e.rel === 'IMPLEMENTS' && e.dst === 'symbol:src/UP.TS#IRepo')).toBe(true);
  });

  it('resolves calls between functions on the same line, and keeps calls in files with syntax errors', () => {
    expect(calls(ts.extract('src/one.js', 'function a(){return b()}function b(){return 1}function c(){return a()}\n', withTree())))
      .toEqual(['a -> src/one.js#b', 'c -> src/one.js#a']);
    const flow = ts.extract('src/flow.js', src('// @flow', 'export type Props = { n: number };', 'class Widget extends Component<Props> {', '  render(): Node { return helper(this.props); }', '}', 'export function helper(p: Props): string { return ""; }'), withTree());
    expect(calls(flow)).toEqual(['Widget.render -> src/flow.js#helper']);
  });

  it('a nested function shadows a same-named file-level one only inside its parent', () => {
    const r = ts.extract('src/dup.ts', src(
      'export function helper() { return 1; }',
      'function f() {', '  function helper() { return 2; }', '  return helper();', '}',
      'export function g() { return helper(); }',
    ), withTree());
    expect(calls(r)).toEqual(['g -> src/dup.ts#helper']);
    const py = python.extract('app/dup.py', src('def helper():', '    return 1', '', 'def f():', '    class helper:', '        pass', '    return helper()', '', 'def g():', '    return helper()'), withTree());
    expect(calls(py)).toEqual(['g -> app/dup.py#helper']);
  });

  it('a tree with a grammar gap keeps its own calls and adds the line scanner\'s', () => {
    // tree-sitter-typescript 0.23.2 reports an error on a property named `abstract` (valid TypeScript).
    const text = src(
      'interface Flags { abstract: boolean }',
      'function a() { return 1; }', 'function b() { return 2; }',
      'export function run() { return `${a()}` + b(); }',
    );
    const tree = syntax!.parse('typescript', text)!;
    try { expect(tree.root.hasError).toBe(true); } finally { tree.dispose(); }
    // `a()` inside the template is seen only by the tree; `b()` by both (emitted once).
    expect(calls(ts.extract('src/flags.ts', text, withTree()))).toEqual(['run -> src/flags.ts#a', 'run -> src/flags.ts#b']);
  });

  it('call resolution stays linear with thousands of functions on one line', () => {
    const resolve = (n: number) => {
      const text = `${Array.from({ length: n }, (_, i) => `function a${i}(b){return a${(i + 1) % n}(b)}`).join('')}\n`;
      const tree = syntax!.parse('javascript', text)!;
      try {
        const facts = jsSyntaxFacts(tree, [text], false);
        const b = new ResultBuilder('src/min.js');
        replaceDeclarations(b, facts.declarations, JS_DECLARATION_KINDS);
        emitCallEdges(b, facts.sites, { selfWords: new Set(['this']), imported: new Map() }, facts.nesting);
        return b.edges.length;
      } finally {
        tree.dispose();
      }
    };
    expect(resolve(2000)).toBe(2000);
    scalesLinearly(resolve, 1000);
  });

  it('drops heuristic edges whose symbol the tree shows is not code (a class inside a template string)', () => {
    const r = ts.extract('src/gen.js', src('export const tpl = `', 'class HelloWorld extends LitElement {}', '`;'), withTree());
    expect(r.symbols.some((x) => x.name === 'HelloWorld')).toBe(false);
    expect(r.edges.some((e) => e.src.endsWith('#HelloWorld'))).toBe(false);
  });

  it('resolves new ns.Foo() and this.#priv(); skips computed names; signatures skip decorators; exports are exact', () => {
    const r = ts.extract('src/a.ts', src(
      "import * as ns from './lib';", "function open() {}", "export { open as reopen } from './other';",
      '@Entity()', 'export class User {', '  #priv() { return 1; }', '  [Symbol.iterator]() {}', '  run() { return this.#priv() + new ns.Foo(); }', '}',
      'export declare function amb(): void;',
    ), withTree(['src/lib.ts']));
    expect(calls(r)).toEqual(['User.run -> src/a.ts#User.#priv', 'User.run -> src/lib.ts#Foo']);
    expect(r.symbols.find((x) => x.name === 'User')).toMatchObject({ lineStart: 4, signature: 'export class User {' });
    expect(r.symbols.some((x) => x.name.includes('Symbol.iterator'))).toBe(false);
    expect(r.symbols.find((x) => x.name === 'open')).toMatchObject({ exported: false });
    expect(r.symbols.find((x) => x.name === 'amb')).toMatchObject({ exported: true });
  });

  it('a long minified line costs linear time and signatures are sliced to the declaration', () => {
    // The tree path alone: the heuristic line scanner is itself slow on minified files (not changed here).
    const facts = (n: number) => {
      const text = `${Array.from({ length: n }, (_, i) => `function a${i}(b){return b}`).join('')}\n`;
      const tree = syntax!.parse('javascript', text)!;
      try { return jsSyntaxFacts(tree, text.split('\n'), false); } finally { tree.dispose(); }
    };
    const f = facts(4000);
    expect(f.declarations).toHaveLength(4000);
    expect(f.declarations[1]!.signature.startsWith('function a1(b)')).toBe(true);
    scalesLinearly(facts, 1000);
  });
});

describe.skipIf(!syntax)('Tree-sitter extraction (Python)', () => {
  it('keeps the heuristic naming: qualified classes, methods, no nested defs, decorators start the range', () => {
    const r = python.extract('app/svc.py', src(
      'from app.billing import charge', '',
      '@app.get("/orders")', 'def list_orders(q):', '    return charge(q) + helper(q)', '',
      'def helper(q):', '    def inner():', '        return 1', '    return inner()', '',
      'class Svc:', '    class Meta:', '        pass', '    def run(self, s="charge(x)"):', '        return self.go()', '    def go(self):', '        return 1',
    ), withTree(['app/billing.py']));
    expect(syms(r).filter((s) => !s.startsWith('endpoint'))).toEqual([
      'class Svc 12-18 *', 'class Svc.Meta 13-14 *', 'function helper 7-10 *', 'function list_orders 3-5 *', 'method Svc.go 17-18 *', 'method Svc.run 15-16 *',
    ]);
    expect(calls(r)).toEqual(['Svc.run -> app/svc.py#Svc.go', 'list_orders -> app/billing.py#charge', 'list_orders -> app/svc.py#helper']);
  });
});

describe.skipIf(!syntax)('Tree-sitter in the indexer', () => {
  const saved = { mode: process.env.KILAMU_TREESITTER, dir: process.env.KILAMU_TREESITTER_DIR };
  let cleanup: (() => void) | undefined;
  afterEach(() => {
    process.env.KILAMU_TREESITTER = saved.mode;
    if (saved.dir === undefined) delete process.env.KILAMU_TREESITTER_DIR;
    else process.env.KILAMU_TREESITTER_DIR = saved.dir;
    cleanup?.();
  });

  it('uses the tree parser identity, reports structural-syntax coverage, and re-indexes when switched off', async () => {
    const p = tempProject({ 'src/a.ts': 'export function a() { return b(); }\nfunction b() { return 1; }\n', 'app/m.py': 'def f():\n    return 1\n', 'README.md': '# r\n' });
    cleanup = p.cleanup;
    process.env.KILAMU_TREESITTER = 'auto';
    process.env.KILAMU_TREESITTER_DIR = SYNTAX_DIR;
    const rt = memoryRuntime(p.root);
    const stats = await new Indexer(rt).index();
    expect(stats.syntax).toEqual({ state: 'ready' });
    const kg = new KnowledgeGraph(rt.db);
    const cov = kg.coverage();
    expect(cov).toEqual(expect.arrayContaining([
      expect.objectContaining({ language: 'typescript', parser: 'ts-js-tree-sitter', confidence: 'structural-syntax' }),
      expect.objectContaining({ language: 'python', parser: 'python-tree-sitter', confidence: 'structural-syntax' }),
    ]));
    expect(kg.neighbors('symbol:src/a.ts#b', 'in').some((e) => e.rel === 'CALLS')).toBe(true);
    process.env.KILAMU_TREESITTER = 'off';
    const again = await new Indexer(rt).index();
    expect(again.syntax).toEqual({ state: 'off' });
    expect(again.indexed).toBe(2); // the TS and Python files, under the heuristic identity again
    expect(kg.coverage().find((c) => c.language === 'typescript')).toMatchObject({ parser: 'ts-js-regex', confidence: 'structural-heuristic' });
    rt.close();
  });
});
