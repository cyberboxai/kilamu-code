In the TypeScript extractor (`ts.extract` in src/knowledge/extractors/typescript.ts), bodiless signatures in code without semicolons swallow what follows. An overload `export function over(a: string): { x: 1 }`, a `declare function ext(o: { a: 1 }): void`, or `abstract one(o: { a: 1 }): Promise<void>` in an abstract class, written without a trailing semicolon, gets a range that runs into the next declaration, so its calls (for example a field initialiser `field = helper(2)` on the next line) are attributed to the signature. A signature whose next line does not continue it should end on its own line, while the implementation after it keeps its full range and calls. Signatures ending in `;` must keep working.

These signature shapes must also get their full range:

1. a generic constraint containing a function type: `function memo<F extends (...a: any[]) => any>(fn: F, opts: { max?: number } = {}): F {`
2. a type predicate with an object type: `function isBox(x: unknown): x is { box: true } {`
3. a class property arrow whose body brace is on the next line: `handler = (e: { key: string }): void =>` followed by `{`
4. a multi-line parameter list with the return type and the `{` on separate lines
5. plain JavaScript such as `const loose = x => {`, and `function a({ x } = {}, cb = () => {}) {`, which must span to its real closing brace with its call to `b` found.
