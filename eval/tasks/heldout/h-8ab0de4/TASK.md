Sensitive files can be reached through an innocent-looking symlink. Context packs, memory sources and the read tracking hook judge whether a path is sensitive only by the name used, so a symlink `src/notes.md` pointing to `.env` passes, and the secret can end up in a context pack or back a memory. `readProjectFile` already checks both the name and the resolved target, but the other callers do not.

Expected behaviour:

1. `buildContextPack` with `includeContent: true` and a seed `src/notes.md` that links to `.env` omits it with `{ ref: 'src/notes.md', reason: 'rejected: sensitive path' }`, and the secret never appears in the pack.
2. `recordReadPayload` returns null for such a link and records nothing.
3. `MemoryStore.add` with a source `notes.md` that links to `.env` throws a `KilamuError` with code `SENSITIVE_PATH`.

Please add and export a shared helper from src/core/paths.ts and use it in these places:

`isSensitiveResolved(root: string, abs: string): boolean`

`abs` is an absolute path already known to be inside `root`. It returns true when the path relative to `root` is sensitive by name (as `isSensitivePath` judges it), or when the path exists and its real path, relative to the real path of `root`, is sensitive. Otherwise it returns false, including for files that do not exist yet.
