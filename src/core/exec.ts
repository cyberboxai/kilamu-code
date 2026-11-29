import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, win32 } from 'node:path';
import { KilamuError } from './errors.ts';

/**
 * Safe command execution (directive §17).
 *  - never uses a shell: commands are parsed into argv
 *  - rejects shell metacharacters instead of interpreting them
 *  - bounded runtime (timeout + SIGKILL escalation) and bounded captured output
 *  - program allowlist enforced by callers that run model-authored commands
 */

export interface ExecResult {
  argv: string[];
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  /** True if output exceeded maxOutputBytes and was cut. */
  truncated: boolean;
}

export interface ExecOptions {
  cwd: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  env?: NodeJS.ProcessEnv;
}

const SHELL_META = /[|&;<>`$(){}\n\r\\*?!~]|\[|\]/;

/**
 * Parse a command string into argv. Supports single/double quotes and plain
 * whitespace separation only. Rejects anything that would need a shell.
 */
export function parseCommand(command: string): string[] {
  const argv: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let hasToken = false;
  for (const ch of command.trim()) {
    if (quote) {
      if (ch === quote) quote = null;
      else if (quote === '"' && (ch === '$' || ch === '`' || ch === '\\')) {
        throw new KilamuError('UNSAFE_COMMAND', `Shell expansion is not supported in commands: ${command}`);
      } else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) argv.push(cur);
      cur = '';
      hasToken = false;
      continue;
    }
    if (SHELL_META.test(ch)) {
      throw new KilamuError('UNSAFE_COMMAND', `Shell metacharacter "${ch}" is not allowed (commands run without a shell): ${command}`);
    }
    cur += ch;
    hasToken = true;
  }
  if (quote) throw new KilamuError('UNSAFE_COMMAND', `Unterminated quote in command: ${command}`);
  if (hasToken) argv.push(cur);
  if (argv.length === 0) throw new KilamuError('UNSAFE_COMMAND', 'Empty command');
  return argv;
}

/**
 * Windows: `npm`/`npx` are `.cmd` shims, which Node only starts through a shell
 * (CVE-2024-27980). Run npm's own CLI script with the current Node instead, so
 * commands still never touch a shell. Other argv pass through unchanged; any
 * other `.cmd`/`.bat` program fails to spawn and gets an explanatory error.
 */
export function windowsArgv(argv: string[], env: { platform: NodeJS.Platform; execPath: string; exists: (p: string) => boolean }): string[] {
  if (env.platform !== 'win32' || argv.length === 0) return argv;
  // Exact names only, as the verification policy allows them: `npm.cmd` / `NPM` stay unrewritten.
  const tool = argv[0] === 'npm' || argv[0] === 'npx' ? argv[0] : null;
  if (!tool) return argv;
  const cli = join(dirname(env.execPath), 'node_modules', 'npm', 'bin', `${tool}-cli.js`);
  return env.exists(cli) ? [env.execPath, cli, ...argv.slice(1)] : argv;
}

/**
 * Windows: resolve a bare program name to an `.exe`/`.com` on PATH. Windows process search
 * otherwise tries the working directory first, so a planted `go.exe` in the project would
 * shadow the real tool. `.` and relative PATH entries are skipped. Null when not found.
 */
export function resolveWindowsProgram(cmd: string, pathEnv: string | undefined, exists: (p: string) => boolean): string | null {
  const exts = /\.(exe|com)$/i.test(cmd) ? [''] : ['.exe', '.com'];
  for (const dir of (pathEnv ?? '').split(';')) {
    const d = dir.trim().replace(/^"|"$/g, '');
    if (!d || !win32.isAbsolute(d)) continue;
    for (const ext of exts) {
      const candidate = win32.join(d, `${cmd}${ext}`);
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

const WINDOWS_SHIM_HINT = ' (if it is a .cmd/.bat program: on Windows those cannot run without a shell, and Kilamu never uses one; '
  + 'npm and npx are supported through node; use an .exe or `node <script>` for other tools)';

export function run(argv: string[], opts: ExecOptions): Promise<ExecResult> {
  const timeoutMs = opts.timeoutMs ?? 10 * 60_000;
  const maxBytes = opts.maxOutputBytes ?? 8 * 1024 * 1024;
  if (argv.length === 0 || !argv[0]) throw new KilamuError('UNSAFE_COMMAND', 'Empty argv');
  let [cmd, ...args] = windowsArgv(argv, { platform: process.platform, execPath: process.execPath, exists: existsSync }) as [string, ...string[]];
  if (process.platform === 'win32' && !/[\\/]/.test(cmd)) {
    const env = opts.env ?? process.env;
    const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
    const resolved = resolveWindowsProgram(cmd, pathKey ? env[pathKey] : undefined, existsSync);
    if (!resolved) {
      return Promise.resolve({
        argv, exitCode: null, signal: null, timedOut: false, durationMs: 0, stdout: '', truncated: false,
        stderr: `spawn ${cmd} ENOENT: no ${cmd}.exe or ${cmd}.com on PATH${WINDOWS_SHIM_HINT}`,
      });
    }
    cmd = resolved;
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new KilamuError('USAGE', 'timeout must be a positive number');
  const started = Date.now();
  const posix = process.platform !== 'win32';
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // Own process group so a timeout kills grandchildren too (npm → node → workers).
      detached: posix,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let bytes = 0;
    let truncated = false;
    let timedOut = false;
    let done = false;
    const collect = (sink: Buffer[]) => (chunk: Buffer) => {
      if (bytes >= maxBytes) {
        truncated = true;
        return;
      }
      const room = maxBytes - bytes;
      const piece = chunk.length > room ? chunk.subarray(0, room) : chunk;
      if (piece.length < chunk.length) truncated = true;
      bytes += piece.length;
      sink.push(piece);
    };
    child.stdout.on('data', collect(out));
    child.stderr.on('data', collect(err));
    const killTree = (signal: NodeJS.Signals) => {
      try {
        if (posix && child.pid) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch {
        // group already gone
      }
    };
    const finish = (exitCode: number | null, signal: string | null, spawnError?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(grace);
      resolvePromise({
        argv,
        exitCode,
        signal,
        timedOut,
        durationMs: Date.now() - started,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: spawnError
          ? `${Buffer.concat(err).toString('utf8')}${spawnError.message}`
          : Buffer.concat(err).toString('utf8'),
        truncated,
      });
    };
    let grace: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree('SIGTERM');
      setTimeout(() => killTree('SIGKILL'), 3000).unref();
      // If a descendant escaped the group and keeps pipes open, stop waiting.
      grace = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish(null, 'SIGKILL');
      }, 5000);
    }, timeoutMs);
    child.on('error', (e) => finish(null, null, e));
    child.on('close', (code, signal) => finish(code, signal));
  });
}

