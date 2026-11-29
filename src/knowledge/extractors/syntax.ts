import type { SymbolRecord } from '../../core/types.ts';
import type { ParsedTree, SyntaxNode } from '../treesitter/runtime.ts';
import type { CallSite } from './calls.ts';
import { clip, type ResultBuilder } from './common.ts';

/**
 * Declarations and call sites from a Tree-sitter syntax tree (ADR-019). Names follow the heuristic
 * extractors (`fn`, `Class`, `Class.method`; plus `Class.constructor`), so the rest of the pipeline
 * (heritage, ORM, impact) is unchanged. What the tree adds: exact ranges, and call sites that strings,
 * comments, regex literals, templates and JSX cannot fake, each with its exact caller.
 *
 * Cost model: queries run inside the WASM engine and return only nodes of interest, in document order.
 * In web-tree-sitter each `.parent` re-descends from the root, so per-capture parent walks are
 * O(depth²); context (enclosing owner, function scope, Python qualification) comes from stacks over
 * the ordered captures instead, keeping the work linear in the number of captures.
 */
export interface Declaration {
  name: string;
  kind: SymbolRecord['kind'];
  lineStart: number;
  lineEnd: number;
  signature: string;
  exported: boolean;
}

export interface SyntaxFacts {
  declarations: Declaration[];
  sites: CallSite[];
  /**
   * Declared function/class name → the innermost enclosing declared callable of each declaration with
   * that name (null at file level). A set, because a file-level `helper` and a `helper` nested in `f`
   * are both declared as `helper`.
   */
  nesting: Map<string, Set<string | null>>;
}

interface Open {
  start: number;
  end: number;
  name: string;
}

/** Innermost open entry containing `at`; expired entries are dropped from the top. Siblings stay until they end. */
function innermost(stack: Open[], at: number): Open | null {
  while (stack.length && stack[stack.length - 1]!.end <= at) stack.pop();
  for (let i = stack.length - 1; i >= 0; i--) {
    const e = stack[i]!;
    if (e.start <= at && at < e.end) return e;
  }
  return null;
}

const startLine = (n: SyntaxNode): number => n.startPosition.row + 1;
const endLine = (n: SyntaxNode): number => n.endPosition.row + 1;
const nest = (m: Map<string, Set<string | null>>, name: string, parent: string | null): void => {
  const set = m.get(name);
  if (set) set.add(parent);
  else m.set(name, new Set([parent]));
};
const nameOf = (n: SyntaxNode | null | undefined): string | null => n?.childForFieldName('name')?.text ?? null;
const PLAIN_NAMES = new Set(['identifier', 'property_identifier', 'private_property_identifier', 'type_identifier']);

/**
 * Signature: the declaration's own line (its name's row, so a decorator above it is skipped), sliced
 * from the declaration's column when it starts on that row, and capped before clipping so minified
 * one-line files stay linear.
 */
function sig(lines: readonly string[], span: SyntaxNode, decl: SyntaxNode = span): string {
  const nameNode = decl.childForFieldName('name') ?? decl;
  const row = nameNode.startPosition.row;
  const col = row === span.startPosition.row ? span.startPosition.column : 0;
  return clip((lines[row] ?? '').slice(col, col + 400).trim());
}

// ------------------------------------------------------------------------------------------ TS / JS

const JS_FUNCTION_VALUES = new Set(['arrow_function', 'function_expression', 'function', 'generator_function']);
const JS_CLASSES = new Set(['class_declaration', 'abstract_class_declaration']);

/** Declarations the TS/JS heuristic extractor also emits; the tree replaces exactly these kinds. */
export const JS_DECLARATION_KINDS: ReadonlySet<SymbolRecord['kind']> = new Set(['function', 'class', 'method', 'interface', 'type', 'variable']);

const JS_QUERY_BASE = `
[(arrow_function) (function_expression) (generator_function) (function_declaration) (generator_function_declaration) (method_definition)] @scope
(call_expression function: (identifier) @call)
(call_expression function: (member_expression object: [(identifier) (this)] property: [(property_identifier) (private_property_identifier)]) @member)
(new_expression constructor: (identifier) @call)
(new_expression constructor: (member_expression object: (identifier) property: (property_identifier)) @member)
[(function_declaration) (generator_function_declaration)] @function
(class_declaration) @class
[(method_definition) (field_definition)] @member_decl
(program [(lexical_declaration) (variable_declaration)] @variables)
(export_statement declaration: [(lexical_declaration) (variable_declaration)] @variables)
(export_statement !source (export_clause (export_specifier name: (identifier) @export_name)))
`;
const TS_QUERY_EXTRA = `
(function_signature) @function
(abstract_class_declaration) @class
(interface_declaration) @interface
[(type_alias_declaration) (enum_declaration)] @type
[(method_signature) (abstract_method_signature) (public_field_definition)] @member_decl
(ambient_declaration [(lexical_declaration) (variable_declaration)] @variables)
`;
/** Query text per grammar: the TypeScript and TSX grammars have node types plain JavaScript lacks. */
export const jsQuery = (typescript: boolean): string => (typescript ? JS_QUERY_BASE.replace('(field_definition)', '') + TS_QUERY_EXTRA : JS_QUERY_BASE);

export function jsSyntaxFacts(tree: ParsedTree, lines: readonly string[], typescript: boolean): SyntaxFacts {
  const declarations: Declaration[] = [];
  const sites: CallSite[] = [];
  const exportedNames = new Set<string>();
  const owners: Open[] = [];
  const scopes: Open[] = [];
  const nesting = new Map<string, Set<string | null>>();
  /** `export …` or `export declare …` around a declaration (one or two parent hops; declarations are few). */
  const exportOf = (n: SyntaxNode): SyntaxNode | null => {
    const p = n.parent;
    if (p?.type === 'export_statement') return p;
    if (p?.type === 'ambient_declaration' && p.parent?.type === 'export_statement') return p.parent;
    return null;
  };
  const add = (name: string, kind: SymbolRecord['kind'], n: SyntaxNode) => {
    const span = exportOf(n) ?? n;
    declarations.push({ name, kind, lineStart: startLine(span), lineEnd: endLine(span), signature: sig(lines, span, n), exported: span !== n });
    if (kind === 'function' || kind === 'class') nest(nesting, name, innermost(owners, n.startIndex)?.name ?? null);
    if (kind === 'function') owners.push({ start: n.startIndex, end: n.endIndex, name });
  };
  const site = (line: number, qualifier: string | undefined, name: string, at: number) =>
    sites.push({ line, qualifier, name, owner: innermost(owners, at)?.name ?? null });

  for (const { name: cap, node } of tree.captures(jsQuery(typescript))) {
    switch (cap) {
      case 'scope':
        innermost(scopes, node.startIndex);
        scopes.push({ start: node.startIndex, end: node.endIndex, name: '' });
        break;
      case 'call':
        site(startLine(node), undefined, node.text, node.startIndex);
        break;
      case 'member': {
        const prop = node.childForFieldName('property');
        const obj = node.childForFieldName('object');
        if (prop?.text && obj?.text) site(startLine(prop), obj.text, prop.text, node.startIndex);
        break;
      }
      case 'function': case 'class': case 'interface': case 'type': {
        const name = nameOf(node);
        if (name) add(name, cap, node);
        break;
      }
      case 'member_decl': {
        const owner = node.parent?.type === 'class_body' ? node.parent.parent : null;
        const cls = owner && JS_CLASSES.has(owner.type) ? nameOf(owner) : null;
        const nameNode = node.childForFieldName('name') ?? node.childForFieldName('property');
        if (!cls || !nameNode || !PLAIN_NAMES.has(nameNode.type)) break; // computed and string names are skipped
        if (node.type === 'public_field_definition' || node.type === 'field_definition') {
          const value = node.childForFieldName('value');
          if (!value || !JS_FUNCTION_VALUES.has(value.type)) break;
        }
        const name = `${cls}.${nameNode.text}`;
        declarations.push({ name, kind: 'method', lineStart: startLine(node), lineEnd: endLine(node), signature: sig(lines, node), exported: false });
        owners.push({ start: node.startIndex, end: node.endIndex, name });
        break;
      }
      case 'variables': {
        const exp = exportOf(node);
        if (!exp && innermost(scopes, node.startIndex)) break; // inside a function body
        const declarators = node.namedChildren.filter((d) => d.type === 'variable_declarator');
        const span = exp ?? node;
        for (const d of declarators) {
          const id = d.childForFieldName('name');
          if (id?.type !== 'identifier') continue;
          const value = d.childForFieldName('value');
          if (value && JS_FUNCTION_VALUES.has(value.type)) {
            const range = declarators.length === 1 ? span : d;
            declarations.push({ name: id.text, kind: 'function', lineStart: startLine(range), lineEnd: endLine(range), signature: sig(lines, range, d), exported: Boolean(exp) });
            nest(nesting, id.text, null); // file-level by construction (program or export)
            owners.push({ start: d.startIndex, end: d.endIndex, name: id.text });
          } else if (exp) {
            declarations.push({ name: id.text, kind: 'variable', lineStart: startLine(span), lineEnd: startLine(span), signature: sig(lines, span, d), exported: true });
          }
        }
        break;
      }
      case 'export_name':
        exportedNames.add(node.text);
        break;
    }
  }
  for (const d of declarations) if (exportedNames.has(d.name)) d.exported = true;
  return { declarations, sites, nesting };
}

// ------------------------------------------------------------------------------------------- Python

/** Declarations the Python heuristic extractor also emits; the tree replaces exactly these kinds. */
export const PY_DECLARATION_KINDS: ReadonlySet<SymbolRecord['kind']> = new Set(['function', 'class', 'method']);

const PY_QUERY = `
(decorated_definition) @decorated
[(function_definition) (class_definition)] @decl
(call function: (identifier) @call)
(call function: (attribute object: (identifier) attribute: (identifier)) @attr)
`;

interface PyOpen extends Open {
  kind: 'class' | 'def';
  /** Qualified name, or '' for a def that is not a symbol (nested in a def). */
  qualified: string;
}

/**
 * Like the heuristic extractor: names are qualified by enclosing classes and defs; functions nested
 * in functions are not symbols (their calls belong to the enclosing symbol); classes always are; a
 * decorated definition starts at its first decorator, and decorator calls belong to the decorated function.
 */
export function pySyntaxFacts(tree: ParsedTree, lines: readonly string[]): SyntaxFacts {
  const declarations: Declaration[] = [];
  const sites: CallSite[] = [];
  const open: PyOpen[] = [];
  const handled = new Set<number>();
  const nesting = new Map<string, Set<string | null>>(); // qualified names; nested defs are not symbols

  const enclosing = (at: number): PyOpen[] => {
    innermost(open, at);
    return open.filter((e) => e.start <= at && at < e.end);
  };
  const declare = (def: SyntaxNode, span: SyntaxNode) => {
    handled.add(def.startIndex);
    const name = nameOf(def);
    if (!name) return;
    const chain = enclosing(span.startIndex);
    const parent = chain[chain.length - 1];
    const isClass = def.type === 'class_definition';
    const qualified = [...chain.map((e) => e.name), name].join('.');
    const declared = isClass || parent?.kind !== 'def';
    if (declared) {
      const kind = isClass ? 'class' : parent?.kind === 'class' ? 'method' : 'function';
      declarations.push({ name: qualified, kind, lineStart: startLine(span), lineEnd: endLine(def), signature: sig(lines, def), exported: !name.startsWith('_') });
      if (kind !== 'method') nest(nesting, qualified, chain.length ? chain[chain.length - 1]!.qualified || null : null);
    }
    open.push({ start: span.startIndex, end: span.endIndex, name, kind: isClass ? 'class' : 'def', qualified: declared && !isClass ? qualified : '' });
  };
  /** Innermost enclosing symbol function/method (classes and undeclared nested defs are skipped). */
  const ownerAt = (at: number): string | null => {
    const chain = enclosing(at);
    for (let i = chain.length - 1; i >= 0; i--) if (chain[i]!.kind === 'def' && chain[i]!.qualified) return chain[i]!.qualified;
    return null;
  };

  for (const { name: cap, node } of tree.captures(PY_QUERY)) {
    if (cap === 'decorated') {
      const def = node.childForFieldName('definition');
      if (def) declare(def, node);
    } else if (cap === 'decl') {
      if (!handled.has(node.startIndex)) declare(node, node);
    } else if (cap === 'call') {
      sites.push({ line: startLine(node), qualifier: undefined, name: node.text, owner: ownerAt(node.startIndex) });
    } else if (cap === 'attr') {
      const attr = node.childForFieldName('attribute');
      const obj = node.childForFieldName('object');
      if (attr?.text && obj?.text) sites.push({ line: startLine(attr), qualifier: obj.text, name: attr.text, owner: ownerAt(node.startIndex) });
    }
  }
  return { declarations, sites, nesting };
}

/**
 * Swap the heuristic declarations of `kinds` for the tree's (same names, exact ranges). When the tree
 * has syntax errors (`partial`), heuristic declarations the tree did not produce are kept (and the
 * extractors add the line scanner's calls to the tree's), so damaged or unsupported syntax (Flow
 * annotations, say) loses no declaration or call. Edges from or to a symbol of this file
 * that no longer exists (a class the heuristic saw inside a template string) are dropped.
 */
export function replaceDeclarations(b: ResultBuilder, declarations: readonly Declaration[], kinds: ReadonlySet<SymbolRecord['kind']>, partial = false): void {
  const fromTree = new Set(declarations.map((d) => `${d.kind}\0${d.name}`));
  for (let i = b.symbols.length - 1; i >= 0; i--) {
    const s = b.symbols[i]!;
    if (kinds.has(s.kind) && !(partial && !fromTree.has(`${s.kind}\0${s.name}`))) b.symbols.splice(i, 1);
  }
  for (const d of declarations) b.symbol(d.name, d.kind, d.lineStart, d.lineEnd, d.signature, d.exported);
  const prefix = `symbol:${b.rel}#`;
  const names = new Set(b.symbols.map((s) => s.name));
  const dangling = (ref: string) => ref.startsWith(prefix) && !names.has(ref.slice(prefix.length));
  for (let i = b.edges.length - 1; i >= 0; i--) {
    const e = b.edges[i]!;
    if (dangling(e.src) || dangling(e.dst)) b.edges.splice(i, 1);
  }
}
