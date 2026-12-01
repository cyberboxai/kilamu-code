In the TypeScript extractor (`ts.extract` in src/knowledge/extractors/typescript.ts), a function whose parameter list contains a default value with a multi-line block body gets a range that ends too early. For example, in this file without semicolons:

function withDefaultBody(cb = () => {
  const x = 1
  return x
}, o: { a: 1 } = { a: 1 }) {
  return use(cb, o)
}
function use(a: unknown, b: unknown) { return 1 }

`withDefaultBody` is indexed as ending inside its parameter list instead of on line 6, so the call to `use` on line 5 is lost.

Expected behaviour: `withDefaultBody` spans lines 1 to 6, and the extractor reports exactly one CALLS edge, from `withDefaultBody` to `use` at line 5. Signature shapes that already work, including bodiless signatures without semicolons, generic function types, type predicates, class property arrows, bodies on the next line, and plain JavaScript destructured defaults such as `function a({ x } = {}, cb = () => {}) {`, must keep their current ranges and calls.
