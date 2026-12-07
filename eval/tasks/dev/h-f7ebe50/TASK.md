In the TypeScript extractor (`ts.extract` in src/knowledge/extractors/typescript.ts), an expression-bodied arrow function whose body contains a regex literal with an unbalanced bracket character runs past its terminating semicolon.

For example, take a file where line 2 is

const removeBrackets = (v) => v.replace(/[<[].+/, '').trim();

followed by a top-level `connect();` call (with `connect` imported from './registry'), a constant holding a regex such as `/\[([^\]]+)\]/g`, and a class whose field is `getImports = (id) => this.imports.get(id);`. The `removeBrackets` symbol is given a range that extends over the following lines, and the top-level `connect()` call is reported as a CALLS edge from `removeBrackets`. The class field arrow suffers in the same way.

Expected behaviour: an expression-bodied arrow ends at its own top-level semicolon. In the example, `removeBrackets` spans only line 2, `C.getImports` spans only its own line, and no CALLS edges are produced for the top-level code.
