// Hidden check (eval-v1): cases that follow from TASK.md and the documented contract (1-based pages).
import test from 'node:test';
import assert from 'node:assert/strict';
import { paginate } from '../src/paginate.js';
import { listHandler } from '../src/api.js';

const data = Array.from({ length: 23 }, (_, i) => i + 1);

test('hidden: second page continues where the first ended', () => assert.deepEqual(paginate(data, 2, 10).items, [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]));
test('hidden: a page past the end is empty and has no next page', () => {
  const p = paginate(data, 4, 10);
  assert.deepEqual(p.items, []);
  assert.equal(p.hasNext, false);
});
test('hidden: page size 1 counts every item as a page', () => assert.equal(paginate(data, 1, 1).totalPages, 23));
test('hidden: handler honours the size parameter', () => assert.deepEqual(listHandler(data, { page: '2', size: '5' }).body.items, [6, 7, 8, 9, 10]));
