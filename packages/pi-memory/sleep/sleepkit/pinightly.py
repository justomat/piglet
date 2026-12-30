"""Run the nightly dream pass once per daily slot (@geraldi/pi-memory).

A slot starts at --at (local time, default 03:00) each day. Callers:

- the launchd job at the slot time (runs even when Pi is closed);
- Pi at session start with --catch-up, for a slot the job missed (Mac was off);
- a timer inside Pi on systems without launchd.

A lock file and a state file under $SLEEP_HOME make sure one pass runs per slot.
With --catch-up and no state yet, the current slot is only recorded, so installing the
package does not start a pass. The model is reached through `pi -p` unless the operator
chose another transport.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import time

from . import paths

LOCK = "pi-memory-nightly.lock"
STATE = "pi-memory-nightly.json"
LOCK_STALE_S = 10 * 60


def parse_at(value: str) -> tuple[int, int]:
    hour, _, minute = (value or "").partition(":")
    h, m = int(hour), int(minute)
    if not (0 <= h < 24 and 0 <= m < 60):
        raise ValueError("bad --at %r" % value)
    return h, m


def current_slot(now: dt.datetime, at: tuple[int, int]) -> dt.datetime:
    slot = now.replace(hour=at[0], minute=at[1], second=0, microsecond=0)
    if slot > now:
        slot -= dt.timedelta(days=1)
    return slot


def slot_key(slot: dt.datetime) -> str:
    return slot.strftime("%Y-%m-%dT%H:%M")


def claim(home: str, key: str, catch_up: bool, now: dt.datetime | None = None) -> str:
    """'run', 'done', 'initialized' or 'busy'. Records the slot when it returns 'run'."""
    os.makedirs(home, exist_ok=True)
    lock = os.path.join(home, LOCK)
    state_file = os.path.join(home, STATE)
    try:
        if time.time() - os.stat(lock).st_mtime > LOCK_STALE_S:
            os.remove(lock)
    except OSError:
        pass
    try:
        fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError:
        return "busy"
    try:
        try:
            with open(state_file, encoding="utf-8") as fh:
                state = json.load(fh)
        except (OSError, ValueError):
            state = None
        if isinstance(state, dict) and state.get("lastSlot") == key:
            return "done"
        first = not isinstance(state, dict)
        new = {"lastSlot": key,
               "lastRunAt": (now or dt.datetime.now()).isoformat(timespec="seconds")
               if not (first and catch_up) else None}
        tmp = state_file + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(new, fh)
            fh.write("\n")
        os.replace(tmp, state_file)
        return "initialized" if first and catch_up else "run"
    finally:
        os.close(fd)
        try:
            os.remove(lock)
        except OSError:
            pass


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python3 pi-nightly.py")
    ap.add_argument("--config", help="JSON written by the Pi extension: at, replay, env")
    ap.add_argument("--at", default=None, help="slot time HH:MM (default: config, else 03:00)")
    ap.add_argument("--catch-up", action="store_true")
    ap.add_argument("--replay", action="store_true", help="also run the replay measurement when due")
    ap.add_argument("--log", action="store_true", help="append output to $SLEEP_HOME/logs/nightly.log")
    ap.add_argument("--dry-run", action="store_true", help="decide only; do not record or run")
    a = ap.parse_args(argv)
    cfg = {}
    if a.config:
        try:
            with open(a.config, encoding="utf-8") as fh:
                cfg = json.load(fh)
        except (OSError, ValueError):
            cfg = {}
    at = a.at or cfg.get("at") or "03:00"
    replay = a.replay or bool(cfg.get("replay"))
    key = slot_key(current_slot(dt.datetime.now(), parse_at(at)))
    home = paths.home()
    if a.log:
        log_dir = os.path.join(home, "logs")
        os.makedirs(log_dir, exist_ok=True)
        fd = os.open(os.path.join(log_dir, "nightly.log"), os.O_WRONLY | os.O_CREAT | os.O_APPEND)
        sys.stdout.flush()
        sys.stderr.flush()
        os.dup2(fd, 1)
        os.dup2(fd, 2)
        os.close(fd)
    if a.dry_run:
        print(json.dumps({"slot": key, "home": home, "dry_run": True}))
        return 0
    verdict = claim(home, key, a.catch_up)
    print(json.dumps({"ts": paths.now(), "slot": key, "verdict": verdict}), flush=True)
    if verdict != "run":
        return 0
    os.environ.setdefault("SLEEP_HOST_TRANSPORT", "pi")
    from . import cli
    return cli.main(["nightly"] + ([] if replay else ["--no-replay"]))


if __name__ == "__main__":
    sys.exit(main())
