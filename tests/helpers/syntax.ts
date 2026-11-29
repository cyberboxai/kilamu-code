import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareSyntax, type SyntaxProvider } from '../../src/knowledge/treesitter/runtime.ts';

/**
 * Real Tree-sitter for tests that need it: the pinned files are downloaded once into a shared cache
 * (outside any project) and reused. CI sets KILAMU_REQUIRE_TREESITTER=1, so an unavailable download
 * fails there instead of skipping; locally, offline runs skip those tests with the reason printed.
 */
// Per user: a fixed shared /tmp path could be pre-created by someone else (the cache must be private).
export const SYNTAX_DIR = process.env.KILAMU_TEST_TREESITTER_DIR ?? join(tmpdir(), `kilamu-tree-sitter-test-cache-${process.getuid?.() ?? 'user'}`);
const prepared = await prepareSyntax('auto', { dir: SYNTAX_DIR });
if (!prepared.provider) {
  const why = `Tree-sitter unavailable for tests: ${prepared.status.detail ?? prepared.status.state}`;
  if (process.env.KILAMU_REQUIRE_TREESITTER === '1') throw new Error(why);
  console.warn(`${why} (skipping syntax tests)`);
}
export const syntax: SyntaxProvider | null = prepared.provider;
