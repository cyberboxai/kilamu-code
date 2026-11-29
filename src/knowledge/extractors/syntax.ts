import type { SymbolRecord } from '../../core/types.ts';
import type { ParsedTree, SyntaxNode } from '../treesitter/runtime.ts';
import type { CallSite } from './calls.ts';
import { clip, type ResultBuilder } from './common.ts';

/**
 * Declarations and call sites from a Tree-sitter syntax tree (ADR-019). Names follow the heuristic
 * extractors exactly (`fn`, `Class`, `Class.method`), so the rest of the pipeline (heritage, ORM,
 * impact) is unchanged. What the tree adds: exact ranges, and call sites that strings, comments,
 * regex literals, templates and JSX cannot fake.
 *
 * Queries run inside the WASM engine and return only the nodes of interest; walking every node from
 * JS costs about 2 µs per node in boundary crossings, so the extractors never do that.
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
}

const startLine = (n: SyntaxNode): number => n.startPosition.row + 1;
const endLine = (n: SyntaxNode): number => n.endPosition.row + 1;
const sig = (lines: readonly string[], n: SyntaxNode): string => clip((lines[n.startPosition.row] ?? '').trim());
const nameOf = (n: SyntaxNode | null | undefined): string | null => n?.childForFieldName('name')?.text ?? null;
const key = (n: SyntaxNode): string => `${n.type}:${n.startIndex}`;

/** Name of the innermost declared function/method around `n`, or null at top level (captures arrive in document order). */
function ownerOf(n: SyntaxNode, owners: ReadonlyMap<string, string>): string | null {
  for (let p = n.parent; p; p = p.parent) {
    const o = owners.get(key(p));
    if (o) return o;
  }
  return null;
}

// ------------------------------------------------------------------------------------------ TS / JS

const JS_FUNCTION_VALUES = new Set(['arrow_function', 'function_expression', 'function', 'generator_function']);
const JS_FUNCTION_SCOPES = new Set([...JS_FUNCTION_VALUES, 'function_declaration', 'generator_function_declaration', 'method_definition']);
const JS_CLASSES = new Set(['class_declaration', 'abstract_class_declaration']);

/** Declarations the TS/JS heuristic extractor also emits; the tree replaces exactly these kinds. */
export const JS_DECLARATION_KINDS: ReadonlySet<SymbolRecord['kind']> = new Set(['function', 'class', 'method', 'interface', 'type', 'variable']);

/** Base query for the JavaScript grammar; TypeScript adds its own node types (see `jsQuery`). */
const JS_QUERY_BASE = `
(call_expression function: (identifier) @call)
(call_expression function: (member_expression object: [(identifier) (this)] property: (property_identifier)) @member)
(new_expression constructor: (identifier) @call)
[(function_declaration) (generator_function_declaration)] @function
(class_declaration) @class
[(method_definition) (field_definition)] @member_decl
(program [(lexical_declaration) (variable_declaration)] @variables)
(export_statement declaration: [(lexical_declaration) (variable_declaration)] @variables)
(export_statement (export_clause (export_specifier name: (identifier) @export_name)))
`;
const TS_QUERY_EXTRA = `
(function_signature) @function
(abstract_class_declaration) @class
(interface_declaration) @interface
[(type_alias_declaration) (enum_declaration)] @type
[(method_signature) (abstract_method_signature) (public_field_definition)] @member_decl
`;
/** Query text per grammar: the TypeScript and TSX grammars have node types plain JavaScript lacks. */
export const jsQuery = (typescript: boolean): string => (typescript ? JS_QUERY_BASE.replace('(field_definition)', '') + TS_QUERY_EXTRA : JS_QUERY_BASE);

/** Inside a function body (any function-like ancestor below the program). */
function inFunction(n: SyntaxNode): boolean {
  for (let p = n.parent; p; p = p.parent) if (JS_FUNCTION_SCOPES.has(p.type)) return true;
  return false;
}

export function jsSyntaxFacts(tree: ParsedTree, lines: readonly string[], typescript: boolean): SyntaxFacts {
  const declarations: Declaration[] = [];
  const sites: CallSite[] = [];
  const exportedNames = new Set<string>();
  const owners = new Map<string, string>();
  const exportOf = (n: SyntaxNode): SyntaxNode | null => (n.parent?.type === 'export_statement' ? n.parent : null);
  const add = (name: string, kind: SymbolRecord['kind'], n: SyntaxNode) => {
    const span = exportOf(n) ?? n;
    declarations.push({ name, kind, lineStart: startLine(span), lineEnd: endLine(span), signature: sig(lines, span), exported: span !== n });
    if (kind === 'function') owners.set(key(n), name);
  };
  for (const { name: cap, node } of tree.captures(jsQuery(typescript))) {
    switch (cap) {
      case 'call':
        sites.push({ line: startLine(node), qualifier: undefined, name: node.text, owner: ownerOf(node, owners) });
        break;
      case 'member': {
        const prop = node.childForFieldName('property')!;
        sites.push({ line: startLine(prop), qualifier: node.childForFieldName('object')!.text, name: prop.text, owner: ownerOf(node, owners) });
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
        const name = (node.childForFieldName('name') ?? node.childForFieldName('property'))?.text;
        if (!cls || !name) break;
        if (node.type === 'public_field_definition' || node.type === 'field_definition') {
          const value = node.childForFieldName('value');
          if (!value || !JS_FUNCTION_VALUES.has(value.type)) break;
        }
        declarations.push({ name: `${cls}.${name}`, kind: 'method', lineStart: startLine(node), lineEnd: endLine(node), signature: sig(lines, node), exported: false });
        owners.set(key(node), `${cls}.${name}`);
        break;
      }
      case 'variables': {
        const exp = exportOf(node);
        if (!exp && inFunction(node)) break;
        const single = node.namedChildren.filter((d) => d.type === 'variable_declarator').length === 1;
        const span = exp ?? node;
        for (const d of node.namedChildren) {
          if (d.type !== 'variable_declarator') continue;
          const id = d.childForFieldName('name');
          if (id?.type !== 'identifier') continue;
          const value = d.childForFieldName('value');
          if (value && JS_FUNCTION_VALUES.has(value.type)) {
            const range = single ? span : d;
            declarations.push({ name: id.text, kind: 'function', lineStart: startLine(range), lineEnd: endLine(range), signature: sig(lines, span), exported: Boolean(exp) });
            owners.set(key(d), id.text);
          } else if (exp) {
            declarations.push({ name: id.text, kind: 'variable', lineStart: startLine(span), lineEnd: startLine(span), signature: sig(lines, span), exported: true });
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
  return { declarations, sites };
}

// ------------------------------------------------------------------------------------------- Python

/** Declarations the Python heuristic extractor also emits; the tree replaces exactly these kinds. */
export const PY_DECLARATION_KINDS: ReadonlySet<SymbolRecord['kind']> = new Set(['function', 'class', 'method']);

const PY_QUERY = `
(call function: (identifier) @call)
(call function: (attribute object: (identifier) attribute: (identifier)) @attr)
[(function_definition) (class_definition)] @decl
`;

/**
 * Like the heuristic extractor: names are qualified by enclosing classes and defs; functions nested
 * in functions are not symbols; classes always are; a decorated definition starts at its first decorator.
 */
export function pySyntaxFacts(tree: ParsedTree, lines: readonly string[]): SyntaxFacts {
  const declarations: Declaration[] = [];
  const sites: CallSite[] = [];
  const owners = new Map<string, string>();
  for (const { name: cap, node } of tree.captures(PY_QUERY)) {
    if (cap === 'call') {
      sites.push({ line: startLine(node), qualifier: undefined, name: node.text, owner: ownerOf(node, owners) });
      continue;
    }
    if (cap === 'attr') {
      const attr = node.childForFieldName('attribute')!;
      sites.push({ line: startLine(attr), qualifier: node.childForFieldName('object')!.text, name: attr.text, owner: ownerOf(node, owners) });
      continue;
    }
    const name = nameOf(node);
    if (!name) continue;
    const chain: string[] = [];
    let innermost: string | null = null;
    for (let p = node.parent; p; p = p.parent) {
      if (p.type !== 'class_definition' && p.type !== 'function_definition') continue;
      innermost ??= p.type;
      const n = nameOf(p);
      if (n) chain.unshift(n);
    }
    if (node.type === 'function_definition' && innermost === 'function_definition') continue;
    const span = node.parent?.type === 'decorated_definition' ? node.parent : node;
    const kind = node.type === 'class_definition' ? 'class' : innermost === 'class_definition' ? 'method' : 'function';
    const qualified = [...chain, name].join('.');
    declarations.push({ name: qualified, kind, lineStart: startLine(span), lineEnd: endLine(node), signature: sig(lines, node), exported: !name.startsWith('_') });
    // Decorators run at definition time: a decorator call is attributed to the decorated function, like the heuristic.
    if (kind !== 'class') owners.set(key(span), qualified);
  }
  return { declarations, sites };
}

/** Swap the heuristic declarations of `kinds` for the tree's (same names, exact ranges). */
export function replaceDeclarations(b: ResultBuilder, declarations: readonly Declaration[], kinds: ReadonlySet<SymbolRecord['kind']>): void {
  for (let i = b.symbols.length - 1; i >= 0; i--) if (kinds.has(b.symbols[i]!.kind)) b.symbols.splice(i, 1);
  for (const d of declarations) b.symbol(d.name, d.kind, d.lineStart, d.lineEnd, d.signature, d.exported);
}
