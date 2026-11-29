// Kilamu Code process entry (started by bin/kilamu). Plain JavaScript on purpose: it runs on any
// Node, so an unsupported version gets a clear message before any TypeScript is loaded, and the
// launcher needs no separate `node` process just to check the version (ADR-018).
import { installWarningFilter } from './warnings.mjs';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  process.stderr.write(`kilamu: Node.js >= 22.18 is required (found ${process.versions.node})\n`);
  process.exit(1);
}

installWarningFilter();

import('./cli.ts')
  .then(({ main }) => main(process.argv.slice(2)))
  .then((code) => {
    process.exitCode = code;
  });
