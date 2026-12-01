The regex literal handling in the heuristic TS/JS lexer (used by `ts.extract` in src/knowledge/extractors/typescript.ts) mistakes some divisions for regex starts, and then reads a trailing line comment as code, which can blank the rest of the file. Reported cases:

1. `return i++ / 2; } // see b()` and `const h = n! / 2; return b(h); } // don`t { use b() here`: after a postfix `++` or `--`, or the TypeScript non-null `!`, the `/` is a division. The comment must stay a comment: its `b()` is not a call, its backtick and brace open nothing, and the function ends on its own line.
2. Divisions such as `n! / b(m!) / 2 + i++ / 2 + b(1) / 3` must keep the calls between them.
3. JSX self-closing tags after an expression container, such as `<Foo {...p} />` or `<Icon size={16} />`, are read as regex starts, so later calls on the line (`g(1)`, `t("back")`) are lost.
4. A variable named `of` (`x / of / b() / 2`) is treated like a keyword that precedes a regex.
5. Minified code such as `return!/'/.test(s)` must still be read as a regex.

Also, a long line of unclosed regex starts (`x = (/[(/[(/[` repeated thousands of times) takes quadratic time. Extraction time should grow roughly linearly with the line's length.
