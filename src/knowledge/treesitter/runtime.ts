import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { errorMessage } from '../../core/errors.ts';
import { installTreeSitter, missingFiles, readVerified, recentFailure, treeSitterDir, type InstallOptions } from './install.ts';
import { PACKAGES, REGISTRY } from './manifest.ts';

/** Languages with a pinned grammar. */
export type SyntaxLanguage = 'typescript' | 'tsx' | 'javascript' | 'python';

/** The subset of web-tree-sitter's `Node` the extractors use (no type dependency on the package). */
export interface SyntaxNode {
  type: string;
  text: string;
  startIndex: number;
  endIndex: number;
  hasError: boolean;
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
  Parser: { init(opts: { wasmBinary: Uint8Array; locateFile: () => string }): Promise<void>; new (): { setLanguage(l: unknown): void; parse(text: string): { rootNode: SyntaxNode; delete(): void } | null } };
  Language: { load(bytes: Uint8Array): Promise<unknown> };
  Query: new (language: unknown, source: string) => { captures(node: SyntaxNode): Capture[] };
}

const loaded = new Map<string, Promise<SyntaxProvider>>();

/**
 * Load the cached runtime and grammars (once per process and directory). Every file is read once,
 * checked against its pinned SHA-256 in memory, and only those bytes run: the JS is imported from a
 * fresh private copy, the WASM runtime and grammars are passed as buffers. A file swapped on disk
 * after the check is never executed. The grammars are code too (Emscripten side modules can carry JS
 * the runtime evaluates), which is why they get the same treatment.
 */
export function loadSyntax(dir: string = treeSitterDir()): Promise<SyntaxProvider> {
  let p = loaded.get(dir);
  if (!p) {
    p = (async () => {
      const files = readVerified(dir);
      const priv = mkdtempSync(join(tmpdir(), 'kilamu-ts-')); // 0700, ours alone
      let mod: WebTreeSitter;
      try {
        const js = join(priv, 'web-tree-sitter.mjs');
        // The verified bytes, minus the trailing sourceMappingURL comment (the map is not cached).
        const source = files.get('web-tree-sitter.mjs')!.toString('utf8').replace(/\n\/\/# sourceMappingURL=\S+\s*$/, '\n');
        writeFileSync(js, source, { flag: 'wx', mode: 0o600 });
        mod = (await import(pathToFileURL(js).href)) as WebTreeSitter;
      } finally {
        rmSync(priv, { recursive: true, force: true });
      }
      // With wasmBinary the runtime never reads its .wasm from disk; locateFile only names it.
      await mod.Parser.init({ wasmBinary: new Uint8Array(files.get('web-tree-sitter.wasm')!), locateFile: () => join(dir, 'web-tree-sitter.wasm') });
      const languages = new Map<SyntaxLanguage, unknown>();
      for (const [lang, file] of Object.entries(GRAMMARS) as Array<[SyntaxLanguage, string]>) languages.set(lang, await mod.Language.load(new Uint8Array(files.get(file)!)));
      let parser = new mod.Parser();
      const queries = new Map<string, { captures(node: SyntaxNode): Capture[] }>();
      return {
        parse(language, text) {
          const l = languages.get(language);
          if (!l) return null;
          let tree: { rootNode: SyntaxNode; delete(): void } | null;
          try {
            parser.setLanguage(l);
            tree = parser.parse(text);
          } catch {
            parser = new mod.Parser(); // a failed parse (e.g. WASM memory) must not poison later files
            return null;
          }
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
      const failed = recentFailure(dir);
      if (failed) return { provider: null, status: { state: 'unavailable', detail: `the last download failed at ${failed.toISOString()}; retrying after 10 minutes` } };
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
  try {
    return cacheDiagnostic(treeSitterDir(env));
  } catch (e) {
    return { name: 'tree-sitter', status: 'warn', detail: `cache could not be checked: ${errorMessage(e)}` };
  }
}

function cacheDiagnostic(dir: string): { name: string; status: 'ok' | 'warn'; detail: string } {
  const all = PACKAGES.flatMap((p) => p.files.map((f) => f.to));
  const missing = missingFiles(dir);
  const pins = PACKAGES.map((p) => `${p.name}@${p.version}`).join(', ');
  if (missing.length === 0) {
    try {
      readVerified(dir);
    } catch (e) {
      return { name: 'tree-sitter', status: 'warn', detail: errorMessage(e) };
    }
    return { name: 'tree-sitter', status: 'ok', detail: `ready in ${dir} (${pins})` };
  }
  if (recentFailure(dir)) return { name: 'tree-sitter', status: 'warn', detail: `the last download failed; heuristic parsers are used until a retry succeeds (after 10 minutes)` };
  if (missing.length === all.length) return { name: 'tree-sitter', status: 'ok', detail: `not downloaded yet: the next \`kilamu index\` fetches ${pins} from ${REGISTRY} (pinned, integrity-checked)` };
  return { name: 'tree-sitter', status: 'warn', detail: `${missing.length} cached file(s) missing or failing their pins in ${dir}; the next index run re-downloads them` };
}
