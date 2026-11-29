// Warning filter for Kilamu processes (ADR-018). Plain JavaScript, loaded by src/entry.mjs before
// any TypeScript. Hides only ExperimentalWarning (type stripping, node:sqlite); everything else is
// printed in Node's own format. NODE_NO_WARNINGS=1 / --no-warnings silence all warnings and
// --trace-warnings prints stacks, like Node's default handler. (--redirect-warnings is not supported.)

/**
 * @param {{ env: Record<string, string | undefined>, execArgv: string[], pid: number, write: (s: string) => void }} ctx
 * @returns {((w: Error & { code?: string }) => void) | null} the listener, or null when warnings are silenced
 */
export function warningListener({ env, execArgv, pid, write }) {
  const nodeOptions = ` ${env.NODE_OPTIONS ?? ''} `;
  const hasFlag = (f) => execArgv.includes(f) || nodeOptions.includes(` ${f} `);
  if (env.NODE_NO_WARNINGS === '1' || hasFlag('--no-warnings')) return null;
  const trace = hasFlag('--trace-warnings');
  let hinted = false;
  return (w) => {
    if (w.name === 'ExperimentalWarning') return;
    const head = `(node:${pid}) ${w.code ? `[${w.code}] ` : ''}`;
    if (trace && w.stack) {
      write(`${head}${w.stack}\n`);
      return;
    }
    write(`${head}${w.name}: ${w.message}\n`);
    if (!hinted) {
      hinted = true;
      write('(Use `node --trace-warnings ...` to show where the warning was created)\n');
    }
  };
}

/** Replace Node's default warning output with `warningListener`. */
export function installWarningFilter() {
  process.removeAllListeners('warning');
  const listener = warningListener({ env: process.env, execArgv: process.execArgv, pid: process.pid, write: (s) => process.stderr.write(s) });
  if (listener) process.on('warning', listener);
}
