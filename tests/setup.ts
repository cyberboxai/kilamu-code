import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';

// Isolate the user-scope trust/policy directory per test file so tests
// never read or write the developer's real ~/.config/kilamu-code. Removed after each test file.
const configHome = mkdtempSync(join(tmpdir(), 'kilamu-cfg-'));
process.env.KILAMU_CONFIG_HOME = configHome;
afterAll(() => rmSync(configHome, { recursive: true, force: true }));
delete process.env.KILAMU_DATA_DIR;
delete process.env.KILAMU_PROJECT_DIR;

// Tree-sitter downloads on first use (ADR-019). Tests stay offline and on the heuristic extractors unless a
// test opts in with an explicit cache directory (tests/helpers/syntax.ts).
process.env.KILAMU_TREESITTER = 'off';
