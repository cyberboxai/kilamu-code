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

  it('attributes calls in nested functions to the innermost function', () => {
    const r = ts.extract('src/a.ts', [
      'function helper() {}', 'function outer() {', '  function inner() { helper(); }', '  return inner();', '}', '',
    ].join('\n'));
    expect(calls(r)).toEqual(['symbol:src/a.ts#inner -> symbol:src/a.ts#helper @3', 'symbol:src/a.ts#outer -> symbol:src/a.ts#inner @4']);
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
    const top = entries.find((e) => e.path === 'src/top.ts');
    expect(top).toBeDefined();
    expect(kg.neighbors('symbol:src/mid.ts#mid', 'in').some((e) => e.rel === 'CALLS' && e.src === 'symbol:src/top.ts#top')).toBe(true);
    rt.close();
  });
});
