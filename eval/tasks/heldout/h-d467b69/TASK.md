Without Tree-sitter, the TypeScript extractor (`ts.extract` in src/knowledge/extractors/typescript.ts) takes the first `{` on a declaration line as the start of the function body. In TypeScript that brace is often an object type in a parameter, a generic constraint or the return type, so the range ends on the signature line and the calls in the real body are lost or attributed to the wrong function. About one in eight callables in this repository are affected.

Examples that must get their full range:

1. `function parse(argv: string[], opts: { strict?: boolean } = {}): { sub: string; rest: string[] } {`
2. `function tail<T extends { length: number }>(xs: T[]): Promise<{ n: number }> | T[] {`
3. an async arrow `const run = async (o: { argv: string[] }): Promise<{ ok: boolean }> => {`
4. a static method `static open(root?: string, opts: { create?: boolean } = {}): App {`
5. a getter `get info(): { name: string } {`
6. `function factory(): () => { a: number } {`

An overload signature ending in `;` has no body and must not swallow the next declaration, and a one-line function such as `function make(r?: string): App { return new App(); }` stays on its line.

Expected behaviour: each callable spans from its declaration line to the closing brace of its real body, and calls inside those bodies (for example `parse` calling `tail`, `run` calling `parse`, `App.open` calling `make`, `App.info` and `factory` calling `tail`) are attributed to it.
