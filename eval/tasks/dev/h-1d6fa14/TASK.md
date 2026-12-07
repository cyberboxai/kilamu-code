On Windows, every verification command that starts with npm or npx (for example `npm test`) fails to spawn. npm and npx are installed there as `.cmd` shims, which Node can only start through a shell, and `run()` in src/core/exec.ts deliberately never uses a shell.

Please make npm and npx work on Windows without introducing a shell, by running npm's own CLI script with the current Node binary. Add and export this function from src/core/exec.ts and use it inside `run()`:

`windowsArgv(argv: string[], env: { platform: NodeJS.Platform; execPath: string; exists: (p: string) => boolean }): string[]`

When `env.platform` is `'win32'` and `argv[0]` is npm or npx (case-insensitive, with or without a `.cmd` suffix, so `NPX.cmd` counts), it returns `[env.execPath, cli, ...argv.slice(1)]`, where `cli` is `join(dirname(env.execPath), 'node_modules', 'npm', 'bin', '<tool>-cli.js')` built with `node:path`, and `<tool>` is the lowercase `npm` or `npx`. In every other case it returns argv unchanged: other platforms, other programs (`node`, `pnpm`, `npmx`), and when `env.exists(cli)` is false.

`run()` must keep reporting the caller's original argv in its result, so `run(['npm', '--version'], ...)` still returns `argv: ['npm', '--version']`, exit code 0 and the npm version on stdout, on any platform.
