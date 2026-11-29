import { afterEach, describe, expect, it } from 'vitest';
import type { ExtractResult } from '../../../src/knowledge/extractors/common.ts';
import { CALL_CONF, blankQuotedStrings } from '../../../src/knowledge/extractors/calls.ts';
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
