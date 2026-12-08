"""Loop lock: one primary loop authority per worktree, so two orchestrator loops never fight over one repo.

Idea adapted (no code was copied) from oh-my-claudecode ("choose one primary loop authority per session"). OMC's named profiles rely
on Linux ``flock``; this lock uses exclusive file creation (O_CREAT | O_EXCL), which works on every platform
Python supports. See THIRD_PARTY_NOTICES.md. Standard library only. Off unless ``features.loop_lock``.

The lock is ``<data dir>/state/loop.lock`` (one data dir per worktree). It records owner, host, an optional pid,
a token and a heartbeat time. A lock is stale when its heartbeat is older than its ttl, or when it names a pid
on this host that is no longer running. Breaking a stale lock is serialised by a second exclusive file, so two
processes that both see the same stale lock cannot both take it.

Commands (``kilamu-lock``):
  acquire --owner NAME [--ttl SECONDS] [--pid PID]   print the token; exit 1 while someone else holds it
  heartbeat --token T                                refresh the heartbeat of a lock you hold
  release --token T | --force                        remove the lock (a wrong token is refused)
  status [--json]
Exit codes: 0 ok, 1 held by another owner or wrong token, 2 usage error, 3 feature off.
"""
from __future__ import annotations

import argparse
import json
import os
import secrets
import socket
import sys
import time
from pathlib import Path
from typing import Any

import kilamu_common as kc

FLAG = "loop_lock"
DEFAULT_TTL = 1800
WRITE_GRACE = 5.0      # a lock file that is empty or unreadable for less than this is being written: held
BREAKER_GRACE = 30.0   # a breaker left behind by a crashed process is removed after this


def lock_path(root: Path) -> Path:
    return kc.state_dir(root) / "loop.lock"


def pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def read(path: Path) -> dict[str, Any] | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def stale_reason(path: Path, info: dict[str, Any] | None, now: float) -> str | None:
    """Why the lock at ``path`` is stale, or None while it is held."""
    if info is None:
        try:
            age = now - path.stat().st_mtime
        except FileNotFoundError:
            return "gone"
        return f"unreadable for {age:.0f}s" if age > WRITE_GRACE else None
    beat = info.get("heartbeat")
    ttl = info.get("ttl")
    if not isinstance(beat, (int, float)) or not isinstance(ttl, (int, float)):
        return "malformed"
    if now - beat > ttl:
        return f"no heartbeat for {now - beat:.0f}s (ttl {ttl:.0f}s)"
    pid = info.get("pid")
    if isinstance(pid, int) and info.get("host") == socket.gethostname() and not pid_alive(pid):
        return f"pid {pid} is not running"
    return None


def _create(path: Path, info: dict[str, Any]) -> bool:
    try:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        return False
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(json.dumps(info))
    return True


def _break_stale(path: Path, seen: dict[str, Any] | None, now: float) -> None:
    """Remove the lock only if it is still the stale lock we looked at, under an exclusive breaker file."""
    breaker = path.with_name(path.name + ".break")
    try:
        fd = os.open(breaker, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        try:
            if now - breaker.stat().st_mtime > BREAKER_GRACE:
                breaker.unlink(missing_ok=True)
        except FileNotFoundError:
            pass
        return
    os.close(fd)
    try:
        current = read(path)
        same = (current is None and seen is None) or (current is not None and seen is not None and current.get("token") == seen.get("token"))
        if same and stale_reason(path, current, time.time()) is not None:
            path.unlink(missing_ok=True)
    finally:
        breaker.unlink(missing_ok=True)


def acquire(root: Path, owner: str, ttl: float = DEFAULT_TTL, pid: int | None = None) -> tuple[bool, dict[str, Any]]:
    if not owner.strip():
        raise ValueError("owner is required")
    path = lock_path(root)
    now = time.time()
    info = {"owner": owner.strip()[:80], "host": socket.gethostname(), "pid": pid, "token": secrets.token_hex(16),
            "acquiredAt": now, "heartbeat": now, "ttl": float(ttl)}
    for _ in range(3):
        if _create(path, info):
            return True, info
        current = read(path)
        if stale_reason(path, current, time.time()) is None:
            return False, current or {"owner": "unknown (being written)"}
        _break_stale(path, current, time.time())
    current = read(path)
    return False, current or {"owner": "unknown"}


def heartbeat(root: Path, token: str) -> bool:
    path = lock_path(root)
    info = read(path)
    if not info or info.get("token") != token:
        return False
    info["heartbeat"] = time.time()
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(info), encoding="utf-8")
    os.replace(tmp, path)
    return True


def release(root: Path, token: str | None, force: bool = False) -> bool:
    path = lock_path(root)
    info = read(path)
    if not path.exists():
        return True
    if not force and (not info or info.get("token") != token):
        return False
    path.unlink(missing_ok=True)
    return True


def status(root: Path) -> dict[str, Any]:
    path = kc.data_dir(root) / "state" / "loop.lock"
    if not path.exists():
        return {"held": False}
    info = read(path)
    reason = stale_reason(path, info, time.time())
    public = {k: v for k, v in (info or {}).items() if k != "token"}
    return {"held": reason is None, "stale": reason, **public}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="kilamu-lock", description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("acquire"); a.add_argument("--owner", required=True)
    a.add_argument("--ttl", type=float, default=DEFAULT_TTL); a.add_argument("--pid", type=int)
    h = sub.add_parser("heartbeat"); h.add_argument("--token", required=True)
    r = sub.add_parser("release"); g = r.add_mutually_exclusive_group(required=True)
    g.add_argument("--token"); g.add_argument("--force", action="store_true")
    s = sub.add_parser("status"); s.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)
    root = kc.project_root()
    if not kc.flag_enabled(FLAG, root):
        print(kc.disabled_message(FLAG), file=sys.stderr)
        return kc.EXIT_DISABLED
    try:
        if args.cmd == "acquire":
            if args.ttl <= 0:
                raise ValueError("--ttl must be positive")
            ok, info = acquire(root, args.owner, args.ttl, args.pid)
            if ok:
                print(info["token"])
                return 0
            print(f"kilamu-lock: held by {info.get('owner')} (pid {info.get('pid')}, host {info.get('host')}); "
                  "one loop per worktree", file=sys.stderr)
            return 1
        if args.cmd == "heartbeat":
            return 0 if heartbeat(root, args.token) else 1
        if args.cmd == "release":
            ok = release(root, args.token, args.force)
            if not ok:
                print("kilamu-lock: wrong token; the lock belongs to another loop (use --force only if you are sure)", file=sys.stderr)
            return 0 if ok else 1
        st = status(root)
        print(json.dumps(st, indent=2) if args.json else (f"held by {st.get('owner')}" if st["held"] else f"free{' (stale: ' + st['stale'] + ')' if st.get('stale') else ''}"))
        return 0
    except ValueError as e:
        print(f"kilamu-lock: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
