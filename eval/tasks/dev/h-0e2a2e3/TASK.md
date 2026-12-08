A security review of the Windows handling in src/core/exec.ts found two problems.

1. `windowsArgv` rewrites more program names than the verification policy allows. It turns `NPM`, `npm.cmd` or `NPX.cmd` into a run of npm's CLI script through node, so an extra program entry such as `npm.cmd` escapes the npm-specific rules. Only an `argv[0]` exactly equal to `npm` or `npx` should be rewritten; `NPM`, `npm.cmd`, `NPX.cmd`, `npm.exe` and `./npm` must be returned unchanged.

2. When `run()` starts a bare program name on Windows, process search looks in the working directory before PATH, so a `go.exe` planted in the project shadows the real tool. Bare names must be resolved from PATH only. Add and export this helper from src/core/exec.ts and use it in `run()`:

`resolveWindowsProgram(cmd: string, pathEnv: string | undefined, exists: (p: string) => boolean): string | null`

It splits `pathEnv` on `;`, trims each entry and strips surrounding double quotes, skips empty entries and any entry that is not an absolute Windows path (including `.`), and returns the first `path.win32.join(dir, cmd + ext)` for which `exists` returns true, trying `.exe` then `.com` in each directory. A `cmd` that already ends in `.exe` or `.com` is tried as is. It returns null when nothing matches or `pathEnv` is undefined. When `run()` cannot resolve a bare name on Windows, it should resolve to a failed result whose stderr contains `ENOENT`, without spawning anything.
