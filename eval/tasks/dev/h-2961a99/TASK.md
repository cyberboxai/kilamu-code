The opt-in read tracking hook (`recordReadPayload` in src/context/read-hook.ts) misbehaves on special files, symlinks and secrets:

1. If Claude reads a FIFO inside the project, or a symlink to a device such as /dev/zero, the hook blocks or streams data until it is killed, because those report size 0 and get hashed. Only regular files should ever be read for hashing. A FIFO should still be recorded under its key with a null hash, and the call must return immediately.
2. A symlink inside the project that resolves outside it (to an outside file, or to /dev/zero) is recorded. The call should return null and record nothing.
3. Sensitive paths such as `.env` are recorded, together with a hash of the secret. The call should return null and record nothing.
4. Read offsets are 1-based, but offset 0 or 1 without a limit is recorded under a separate ranged key, so it is not counted as a repeat of a full read. It should use the same key as a full read (for example `a.ts`). Other ranged reads keep their existing key format, such as `a.ts#L20+10` for offset 20 and limit 10.

Files larger than `READ_HASH_MAX_BYTES` are still recorded, without a hash.
