// Kilamu Code process entry (started by bin/kilamu). Plain JavaScript on purpose: it runs on any
// Node, so an unsupported version gets a clear message before any TypeScript is loaded, and the
// launcher needs no separate `node` process just to check the version.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  process.stderr.write(`kilamu: Node.js >= 22.18 is required (found ${process.versions.node})\n`);
  process.exit(1);
}
// Hide only ExperimentalWarning (type stripping, node:sqlite); every other warning is still printed.
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w.name !== 'ExperimentalWarning') process.stderr.write(`${w.name}: ${w.message}\n`);
});
const { main } = await import('./cli.ts');
process.exitCode = await main(process.argv.slice(2));
