import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Shared helpers for the zero cost practice checks: static reads of the plugin's own files, no model calls. */
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface PromptFile {
  path: string;
  frontmatter: Record<string, string>;
  body: string;
}

/** Minimal `---` frontmatter parser for the flat `key: value` headers Claude Code agent and skill files use. */
export function parseFrontmatter(path: string): PromptFile {
  // Windows checkouts may use CRLF (no .gitattributes): normalise so the checks are platform neutral.
  const text = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`${path}: missing --- frontmatter block`);
  const frontmatter: Record<string, string> = {};
  for (const line of m[1]!.split('\n')) {
    if (!line.trim()) continue;
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) throw new Error(`${path}: unparseable frontmatter line: ${line}`);
    frontmatter[kv[1]!] = kv[2]!.trim();
  }
  return { path, frontmatter, body: m[2]! };
}

export function agentFiles(): PromptFile[] {
  const dir = join(ROOT, 'agents');
  return readdirSync(dir).filter((f) => f.endsWith('.md')).sort().map((f) => parseFrontmatter(join(dir, f)));
}

export function skillFiles(): PromptFile[] {
  const dir = join(ROOT, 'skills');
  return readdirSync(dir)
    .filter((d) => existsSync(join(dir, d, 'SKILL.md')))
    .sort()
    .map((d) => parseFrontmatter(join(dir, d, 'SKILL.md')));
}

export function toolsOf(f: PromptFile): string[] {
  return (f.frontmatter.tools ?? '').split(',').map((t) => t.trim()).filter(Boolean);
}

export function readJson(rel: string): unknown {
  return JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
}
