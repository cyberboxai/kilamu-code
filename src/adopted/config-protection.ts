/*
 * Third-party provenance (THIRD_PARTY_NOTICES.md):
 *   Source: ecc, https://github.com/affaan-m/ecc, scripts/hooks/config-protection.js
 *   Commit: 4adeee6732a12d1540f49a4d50a38ce8c97f9a53
 *   Copyright (c) 2026 Affaan Mustafa. MIT licence.
 *   Modifications: ported to TypeScript as a Kilamu adopted check; returns ask (deny under the strict
 *   profile) instead of exit code 2; relative paths resolve against the project root; the stdin reader,
 *   truncation handling and recovery-hint helper are replaced by Kilamu's hook entry point (fail open).
 *
 * Blocks modifications to existing linter and formatter configuration. Agents often edit these to make a
 * check pass instead of fixing the code. Creating a config that does not exist yet stays allowed.
 * Build and test tooling (vite, vitest, jest, playwright, tsconfig) is deliberately not covered.
 */
import { lstatSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import type { AdoptedCheck, CheckResult } from './flags.ts';

const PROTECTED_FILES = new Set([
  // ESLint (legacy and flat config)
  '.eslintrc', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.json', '.eslintrc.yml', '.eslintrc.yaml',
  'eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs', 'eslint.config.ts', 'eslint.config.mts', 'eslint.config.cts',
  // Prettier
  '.prettierrc', '.prettierrc.js', '.prettierrc.cjs', '.prettierrc.json', '.prettierrc.yml', '.prettierrc.yaml',
  'prettier.config.js', 'prettier.config.cjs', 'prettier.config.mjs',
  // Biome (discovered names only)
  'biome.json', 'biome.jsonc', '.biome.json', '.biome.jsonc',
  // Ruff (pyproject.toml is not listed: it also holds project metadata and dependencies)
  '.ruff.toml', 'ruff.toml',
  // Shell, style, Markdown
  '.shellcheckrc',
  '.stylelintrc', '.stylelintrc.json', '.stylelintrc.yml', '.stylelintrc.yaml', '.stylelintrc.js', '.stylelintrc.cjs', '.stylelintrc.mjs',
  'stylelint.config.js', 'stylelint.config.cjs', 'stylelint.config.mjs', 'stylelint.config.ts', 'stylelint.config.mts', 'stylelint.config.cts',
  '.markdownlint.json', '.markdownlint.jsonc', '.markdownlint.yaml', '.markdownlint.yml', '.markdownlint.cjs', '.markdownlint.mjs', '.markdownlintrc',
  '.markdownlint-cli2.jsonc', '.markdownlint-cli2.yaml', '.markdownlint-cli2.cjs', '.markdownlint-cli2.mjs',
  // Ignore files silence a failing file without touching the code or the config
  '.eslintignore', '.prettierignore', '.stylelintignore', '.markdownlintignore',
]);

/** Shared and split configs: `<tool>.config.<qualifier>.<ext>` and `.<tool>rc.<qualifier>.<ext>`. */
const PROTECTED_PATTERNS = [
  /^(eslint|prettier|stylelint|commitlint|oxlint)\.config(\.[A-Za-z0-9_-]+)*\.(js|mjs|cjs|ts|mts|cts)$/i,
  /^\.(eslintrc|prettierrc|stylelintrc|markdownlintrc)(\.[A-Za-z0-9_-]+)*\.(js|cjs|mjs|ts|mts|cts|json|jsonc|json5|yml|yaml|toml)$/i,
];

export function isProtectedName(name: string): boolean {
  // Case-insensitive: on macOS and Windows `.ESLINTRC.JS` is the same file as `.eslintrc.js`.
  return PROTECTED_FILES.has(name) || PROTECTED_FILES.has(name.toLowerCase()) || PROTECTED_PATTERNS.some((re) => re.test(name));
}

/** Every path the tool call would write, including per-entry MultiEdit paths. */
export function targetPaths(input: Record<string, unknown>): string[] {
  const shared = [input.file_path, input.file, input.notebook_path].find((p) => typeof p === 'string' && p) as string | undefined;
  const edits = Array.isArray(input.edits) ? input.edits : [];
  const entries = edits.map((e) => (e && typeof e === 'object' ? (e as Record<string, unknown>).file_path : undefined));
  return [...new Set([shared, ...entries].filter((p): p is string => typeof p === 'string' && p.length > 0))];
}

/** Present unless lstat says ENOENT: any other error (EACCES, ELOOP) and dangling symlinks count as present. */
function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

export function checkConfigProtection(tool: string, input: Record<string, unknown>, root: string): CheckResult | null {
  if (!['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) return null;
  for (const p of targetPaths(input)) {
    const name = basename(p);
    if (isProtectedName(name) && exists(isAbsolute(p) ? p : join(root, p))) {
      return { decision: 'ask', rule: 'config-protection', reason: `modifying ${name} can weaken lint or format checks; fix the code instead unless this config change is intended` };
    }
  }
  return null;
}

export const configProtection: AdoptedCheck = { id: 'config-protection', run: (tool, input, ctx) => checkConfigProtection(tool, input, ctx.root) };
