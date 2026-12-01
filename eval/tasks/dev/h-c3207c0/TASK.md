A security review of path handling found these follow-ups:

1. `safeResolve` in src/core/paths.ts rejects legitimate names that merely start with two dots: `safeResolve(root, '..cache/x')` throws instead of returning `root/..cache/x`.
2. When a path cannot be verified because of an error other than a missing file, for example `src/a.ts/child` where `src/a.ts` is a regular file (ENOTDIR), `safeResolve` lets the raw Node errno error escape. It should throw a `KilamuError` with code `UNSAFE_PATH`.
3. The read tracking hook (`recordReadPayload` in src/context/read-hook.ts) checks the path but hashes the raw string it was given. For `<root>/lnk/../notes.md`, where `lnk` is a symlink to a directory outside the project, it records key `notes.md` but hashes the outside `notes.md` that the OS reaches through the link. It must hash the project's own `notes.md`.
4. `MemoryStore.exportMarkdown(dir)` must refuse, with `UNSAFE_PATH`, to export through a project symlink that points outside, both for `out` and `out/sub`, and must leave the outside directory empty.

Behaviour that must keep working: relative symlinks to directories inside the project (`rel-link/new.ts` resolves under the root), and a root that is itself reached through a symlink (`safeResolve(alias, 'src/a.ts')` and not-yet-created files under it are accepted and returned under the alias).
