import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // The A/B harness (scripts/ab-*.ts) is a maintainer tool that drives `claude -p` trials on
    // POSIX hosts (':' PATH lists, POSIX paths in fixtures); it is not part of the plugin.
    exclude: process.platform === 'win32' ? ['tests/benchmarks/**', 'node_modules/**'] : ['node_modules/**'],
    environment: 'node',
    testTimeout: 30_000,
    pool: 'forks',
    setupFiles: ['tests/setup.ts'],
  },
});
