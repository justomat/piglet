#!/usr/bin/env python3
"""Scheduler entry for the @geraldi/pi-memory daily dream pass (Windows, macOS, Linux).

    python3 pi-nightly.py --config <SLEEP_HOME>/pi-memory-nightly.config.json [--log] [--catch-up]

launchd, systemd, cron and Task Scheduler start jobs with a minimal environment and no
working directory. The config file, written by the Pi extension, carries PATH, PI_BIN and
SLEEP_HOME (never credentials). They are applied before sleepkit is imported, because
sleepkit.paths reads SLEEP_HOME at import time.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))


def _apply_config(argv):
    if "--config" not in argv:
        return
    i = argv.index("--config")
    if i + 1 >= len(argv):
        return
    try:
        with open(argv[i + 1], encoding="utf-8") as fh:
            cfg = json.load(fh)
    except (OSError, ValueError):
        return
    for key, value in (cfg.get("env") or {}).items():
        if isinstance(value, str) and value:
            os.environ[key] = value


if __name__ == "__main__":
    args = sys.argv[1:]
    _apply_config(args)
    sys.path.insert(0, HERE)
    from sleepkit import pinightly  # noqa: E402

    sys.exit(pinightly.main(args))
