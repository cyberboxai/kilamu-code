import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { errorMessage } from '../../core/errors.ts';
import { installTreeSitter, missingFiles, treeSitterDir, type InstallOptions } from './install.ts';
import { PACKAGES, REGISTRY } from './manifest.ts';

/** Languages with a pinned grammar. */
export type SyntaxLanguage = 'typescript' | 'tsx' | 'javascript' | 'python';

/** The subset of web-tree-sitter's `Node` the extractors use (no type dependency on the package). */
export interface SyntaxNode {
  type: string;
  text: string;
  startIndex: number;
  startPosition: { row: number; column: number };
  endPosition: { row: number; column: number };
  namedChildren: SyntaxNode[];
  parent: SyntaxNode | null;
  childForFieldName(name: string): SyntaxNode | null;
}

export interface Capture {
  name: string;
  node: SyntaxNode;
}

export interface ParsedTree {
  root: SyntaxNode;
  /** Matches of a Tree-sitter query (compiled once per language), in document order. */
  captures(query: string): Capture[];
  /** Frees the WASM-side tree; call once the extractor is done with it. */
  dispose(): void;
}

export interface SyntaxProvider {
  parse(language: SyntaxLanguage, text: string): ParsedTree | null;
}

export type SyntaxState = 'ready' | 'installed' | 'off' | 'unavailable';
export interface SyntaxStatus {
  state: SyntaxState;
  detail?: string;
  downloaded?: string[];
  bytes?: number;
}

const GRAMMARS: Record<SyntaxLanguage, string> = {
  typescript: 'tree-sitter-typescript.wasm',
  tsx: 'tree-sitter-tsx.wasm',
  javascript: 'tree-sitter-javascript.wasm',
  python: 'tree-sitter-python.wasm',
};

interface WebTreeSitter {
  Parser: { init(opts: { locateFile: () => string }): Promise<void>; new (): { setLanguage(l: unknown): void; parse(text: string): { rootNode: SyntaxNode; delete(): void } | null } };
  Language: { load(path: string): Promise<unknown> };
  Query: new (language: unknown, source: string) => { captures(node: SyntaxNode): Capture[] };
}

const loaded = new Map<string, Promise<SyntaxProvider>>();

/**
 * Load the cached runtime and grammars (once per process and directory). Every file is checked
 * against its pinned SHA-256 first, so a modified cache is refused rather than executed.
 */
export function loadSyntax(dir: string = treeSitterDir()): Promise<SyntaxProvider> {
  let p = loaded.get(dir);
  if (!p) {
    p = (async () => {
      const missing = missingFiles(dir);
      if (missing.length) throw new Error(`missing or modified: ${missing.join(', ')}`);
      const mod = (await import(pathToFileURL(join(dir, 'web-tree-sitter.mjs')).href)) as WebTreeSitter;
      await mod.Parser.init({ locateFile: () => join(dir, 'web-tree-sitter.wasm') });
      const languages = new Map<SyntaxLanguage, unknown>();
      for (const [lang, file] of Object.entries(GRAMMARS) as Array<[SyntaxLanguage, string]>) languages.set(lang, await mod.Language.load(join(dir, file)));
      const parser = new mod.Parser();
      const queries = new Map<string, { captures(node: SyntaxNode): Capture[] }>();
      return {
        parse(language, text) {
          const l = languages.get(language);
          if (!l) return null;
          parser.setLanguage(l);
          const tree = parser.parse(text);
          if (!tree) return null;
          const root = tree.rootNode;
          return {
            root,
            captures(source) {
              const key = `${language}\0${source}`;
              let q = queries.get(key);
              if (!q) queries.set(key, (q = new mod.Query(l, source)));
              return q.captures(root);
            },
            dispose: () => tree.delete(),
          };
        },
      };
    })();
    p.catch(() => loaded.delete(dir)); // a failed load may succeed after an install
    loaded.set(dir, p);
  }
  return p;
}

/** `KILAMU_TREESITTER` (off|auto) overrides `indexing.treeSitter`. */
export function syntaxMode(configured: 'auto' | 'off', env: NodeJS.ProcessEnv = process.env): 'auto' | 'off' {
  const v = env.KILAMU_TREESITTER;
  return v === 'off' || v === 'auto' ? v : configured;
}

/**
 * Tree-sitter for an index run: off by setting, ready from the cache, or installed now (download on
 * first use). Any failure leaves the run on the heuristic extractors, with the reason in the status.
 */
export async function prepareSyntax(mode: 'auto' | 'off', opts: InstallOptions = {}): Promise<{ provider: SyntaxProvider | null; status: SyntaxStatus }> {
  if (mode === 'off') return { provider: null, status: { state: 'off' } };
  const dir = opts.dir ?? treeSitterDir();
  let status: SyntaxStatus = { state: 'ready' };
  try {
    if (missingFiles(dir).length) {
      const r = await installTreeSitter({ ...opts, dir });
      status = { state: 'installed', downloaded: r.downloaded, bytes: r.bytes };
    }
    return { provider: await loadSyntax(dir), status };
  } catch (e) {
    return { provider: null, status: { state: 'unavailable', detail: errorMessage(e) } };
  }
}

/** `kilamu doctor` row: the cache state only; never touches the network. */
export function syntaxDiagnostic(configured: 'auto' | 'off', env: NodeJS.ProcessEnv = process.env): { name: string; status: 'ok' | 'warn'; detail: string } {
  if (syntaxMode(configured, env) === 'off') return { name: 'tree-sitter', status: 'ok', detail: 'off (indexing.treeSitter or KILAMU_TREESITTER); heuristic parsers are used' };
  const dir = treeSitterDir(env);
  const all = PACKAGES.flatMap((p) => p.files.map((f) => f.to));
  const missing = missingFiles(dir);
  const pins = PACKAGES.map((p) => `${p.name}@${p.version}`).join(', ');
  if (missing.length === 0) return { name: 'tree-sitter', status: 'ok', detail: `ready in ${dir} (${pins})` };
  if (missing.length === all.length) return { name: 'tree-sitter', status: 'ok', detail: `not downloaded yet: the next \`kilamu index\` fetches ${pins} from ${REGISTRY} (pinned, integrity-checked)` };
  return { name: 'tree-sitter', status: 'warn', detail: `${missing.length} cached file(s) missing or failing their pins in ${dir}; the next index run re-downloads them` };
}
