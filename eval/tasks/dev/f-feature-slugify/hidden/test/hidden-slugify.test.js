// Hidden check (eval-v1): cases that follow from TASK.md but are not in the visible tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { slugify } from '../src/text.js';

test('hidden: underscores and other symbols separate words', () => assert.equal(slugify('snake_case_name'), 'snake-case-name'));
test('hidden: uppercase accented letters are stripped and lowercased', () => assert.equal(slugify('ÇA VA, ÉLODIE'), 'ca-va-elodie'));
test('hidden: input with no letters or digits gives an empty string', () => assert.equal(slugify('!!! --- ???'), ''));
test('hidden: non-ASCII symbols do not survive', () => assert.equal(slugify('I ❤ JS'), 'i-js'));
test('hidden: tabs and newlines are separators', () => assert.equal(slugify('a\tb\nc'), 'a-b-c'));
