export interface Opts {
  name: string;
}

export const fmt = (s: string): string => s.trim();

export class Formatter {
  run(s: string) { return fmt(s); }
}
