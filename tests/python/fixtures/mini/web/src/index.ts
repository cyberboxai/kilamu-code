import { fmt } from './format.js';
import type { Opts } from './format.js';

export function start(opts: Opts): string {
  return fmt(opts.name);
}
