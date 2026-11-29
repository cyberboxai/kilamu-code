import { afterEach, describe, expect, it } from 'vitest';
import type { ExtractResult } from '../../../src/knowledge/extractors/common.ts';
import * as python from '../../../src/knowledge/extractors/python.ts';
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
  it('stays linear on long concatenations and deep callback nesting (no per-site parent walks)', () => {
    const concat = `function render(x) {\n  return "" + ${Array.from({ length: 1000 }, (_, i) => `esc(x.f${i})`).join(' + ')};\n}\nfunction esc(v) { return v; }\n`;
    let t = performance.now();
    expect(calls(ts.extract('src/c.js', concat, withTree()))).toEqual(['render -> src/c.js#esc']);
    expect(performance.now() - t).toBeLessThan(3_000);
    const nested = `function h() {}\nexport function top() {\n${'g(() => {\n'.repeat(300)}h();\n${'});\n'.repeat(300)}}\nfunction g(f) { f(); }\n`;
    t = performance.now();
    const r = ts.extract('src/n.ts', nested, withTree());
    expect(calls(r)).toEqual(['top -> src/n.ts#g', 'top -> src/n.ts#h']);
    expect(performance.now() - t).toBeLessThan(3_000);
    const py = `def render(x):\n    return ("" + ${Array.from({ length: 500 }, (_, i) => `esc(x.f${i})`).join(' + ')})\n\ndef esc(v):\n    return v\n`;
    t = performance.now();
    expect(calls(python.extract('app/r.py', py, withTree()))).toEqual(['render -> app/r.py#esc']);
    expect(performance.now() - t).toBeLessThan(3_000);
  });

  it('keeps heuristic declarations the tree lacks when the tree has errors (Flow), and picks grammars case-insensitively', () => {
    const flow = ts.extract('src/flow.js', src('// @flow', 'export type Props = { n: number };', 'class Widget extends Component<Props> {', '  render(): Node { return helper(this.props); }', '}', 'export function helper(p: Props): string { return ""; }'), withTree());
    expect(flow.symbols.map((x) => x.name)).toEqual(expect.arrayContaining(['Widget', 'Widget.render', 'helper']));
    const up = ts.extract('src/UP.TS', src('interface IRepo { find(): void }', 'export class Svc extends Base implements IRepo { find() {} }'), withTree());
    expect(syms(up)).toEqual(expect.arrayContaining(['interface IRepo 1-1', 'class Svc 2-2 *', 'method Svc.find 2-2']));
    expect(up.edges.some((e) => e.rel === 'IMPLEMENTS' && e.dst === 'symbol:src/UP.TS#IRepo')).toBe(true);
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
    const line = Array.from({ length: 4000 }, (_, i) => `function a${i}(b){return b}`).join('');
    const t = performance.now();
    const r = ts.extract('src/min.js', `${line}\n`, withTree());
    expect(r.symbols).toHaveLength(4000);
    expect(r.symbols[1]!.signature.startsWith('function a1(b)')).toBe(true);
    expect(performance.now() - t).toBeLessThan(5_000);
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
