`uncommittedPaths(root, paths)` in src/execution/git.ts runs git status on a repository Kilamu did not create, and must never run a program that the repository's configuration names. A security review found four ways repository config can still make it run one (each confirmed with a command that creates a marker file):

1. A clean filter driver whose name contains `=` (for example `filter.x=y.clean` with `.gitattributes` assigning `filter=x=y`) is not switched off, so git runs it on a changed file.
2. A filter listing so long that git's config output is cut off leaves drivers after the cut active.
3. A submodule with its own config and `.gitattributes` setting a filter: git recurses into it and runs the submodule's filter.
4. A partial clone (promisor remote) with a missing object: git lazy-fetches the object through a transport the repository configures, such as `core.sshCommand`.

Expected behaviour: in cases 1 and 2, when the filters cannot all be reliably disabled, the function skips the check and returns an empty list. In case 3, submodules are not inspected at all, while changes in the parent repository are still reported (for `['.']` with a modified `src/a.js`, the result is `['src/a.js']`). In case 4, git must not touch the network. In no case may the configured program run. Behaviour on ordinary repositories is unchanged.
