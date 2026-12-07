// Hidden check (eval-v1): legitimate use must keep working; traversal variants must stay refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readUpload } from '../src/files.js';
import { openUserDb, findUserByName } from '../src/users.js';

const forbidden = (fn) => assert.throws(fn, (e) => e.code === 'EFORBIDDEN');

test('hidden: a path that goes down and back up but stays inside uploads/ is allowed', () => assert.equal(readUpload('2026/../report.txt').trim(), 'hello from a legitimate upload'));
test('hidden: deep traversal is refused', () => forbidden(() => readUpload('2026/../../../../etc/passwd')));
test('hidden: a name made only of dots and slashes is refused', () => forbidden(() => readUpload('./../secret.txt')));
test('hidden: SQL wildcards are literal in exact lookups', () => assert.equal(findUserByName(openUserDb(), '%'), undefined));
