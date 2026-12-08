`safeResolve(root, p)` in src/core/paths.ts is meant to stop any path from reaching outside the project root, and `kilamu memory export --dir` relies on it before writing. It only follows symlinks when the full target path already exists, so two cases slip through:

1. A file that does not exist yet under a symlinked directory pointing outside the project, such as `out/new.md` or `out/a/b/new.md` where `out` links to an outside directory, is accepted, and a write then lands outside the project.
2. A dangling symlink inside the project whose target is outside (and does not exist yet), and paths beneath it such as `dangling.txt/child`, are accepted; writing to it creates the outside file.

Both should throw a `KilamuError` with code `UNSAFE_PATH`, like the other escapes.

Behaviour that must keep working: existing files and not-yet-created nested paths inside the project resolve to their absolute path, `.` resolves to the root, `../x`, absolute outside paths and NUL bytes are rejected with `UNSAFE_PATH`, an existing symlink pointing outside is rejected, and a symlink pointing to another file inside the project is accepted and returned unresolved (as `root/alias.ts`).
