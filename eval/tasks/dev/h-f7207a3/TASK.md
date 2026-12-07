A review of the heuristic TypeScript/JavaScript call graph (CALLS edges from `ts.extract` in src/knowledge/extractors/typescript.ts) found:

1. Nested functions are treated as file-level. A call to a function nested in another should resolve nowhere (`return inner()` in `outer` must not produce an edge). Inside its parent it also shadows an import of the same name, so the parent's `validate(x)` must not link to the imported `validate`, while another top-level function's call still does.
2. In code without semicolons, an expression-bodied arrow (`export const double = (x) => x * 2`, or a class field `handler = (x) => x + 1`) runs on to later lines, so later top-level calls and decorators are attributed to it instead of ending on its line.
3. Member declarations are taken for calls: methods, getters and setters in object literals and class expressions, members of type literals and interfaces, and generators written `function *sum` or `function* sum`.
4. JSX text (`<p>Use sum(a, b)</p>`) is taken for code; calls inside `{...}` still count.
5. Template literals nested inside `${}` are lexed wrongly, so text inside them looks like calls.
6. Re-exports (`export { refund } from './billing'`) create local bindings. An aliased import (`import { charge as bill }`) must resolve `bill()` to `charge` in billing.
7. Call edges carry less confidence than plain imports, so impact results reach a calling file through its import. For `mid` calling `core`, `impact('core')` should report `src/mid.ts` via exactly `symbol:src/mid.ts#mid -CALLS-> symbol:src/core.ts#core`, and files further up through a CALLS step.
