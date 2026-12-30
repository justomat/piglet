"""Render approved (T2) memory for a Pi system prompt (@geraldi/pi-memory).

Upstream Sleep leaves T2 to the host: Claude Code loads a MEMORY.md on its own. Pi does
not, so the extension asks this module for a compact block once per change of the T2
directory. Retracted records are excluded by store.permanent_records.

Prints one JSON object: {"dir", "total", "shown", "text"}. `text` is "" when there is no
active T2 memory.
"""
from __future__ import annotations

import argparse
import json
import os
import re

from . import paths, store

KIND_PRIORITY = {"preference": 0, "procedure": 1, "warning": 2, "fact": 3}

HEADER = ("Approved long-term memory (T2). Each line is a record a person approved. "
          "Newer lines win when two conflict. The full record is the file named in brackets, "
          "under {dir}.")


def _one_line(body: str, limit: int) -> str:
    text = re.sub(r"\s+", " ", body or "").strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def render(memory_dir: str | None = None, max_chars: int = 16000, per_record: int = 400) -> dict:
    mdir = memory_dir or paths.memory_dir()
    rows = []
    if os.path.isdir(mdir):
        for name in os.listdir(mdir):
            if not name.endswith(".md") or name == "MEMORY.md":
                continue
            try:
                with open(os.path.join(mdir, name), encoding="utf-8") as fh:
                    meta, body = store.parse(fh.read())
            except (OSError, ValueError, UnicodeError):
                continue
            if meta.get("status") == "retracted" or not body.strip():
                continue
            when = str(meta.get("event_at") or meta.get("ts") or "")[:10]
            order = str(meta.get("promoted_at") or meta.get("ts") or "")
            rows.append((when, order, name[:-3], body, str(meta.get("kind") or "fact")))
    rows.sort(key=lambda r: (r[0], r[1], r[2]), reverse=True)
    # Choose what fits by kind first: a standing preference outlives any single fact,
    # so it must not be pushed out by a busy week. Then show the chosen lines newest first.
    chosen, used = set(), 0
    for i in sorted(range(len(rows)), key=lambda i: (KIND_PRIORITY.get(rows[i][4], 3), i)):
        when, _order, slug, body, _kind = rows[i]
        size = len("- [%s] %s%s" % (slug, (when + " ") if when else "", _one_line(body, per_record))) + 1
        if used + size > max_chars:
            continue
        chosen.add(i)
        used += size
    lines = []
    for i, (when, _order, slug, body, _kind) in enumerate(rows):
        if i in chosen:
            lines.append("- [%s] %s%s" % (slug, (when + " ") if when else "", _one_line(body, per_record)))
    if not lines:
        return {"dir": mdir, "total": len(rows), "shown": 0, "text": ""}
    parts = [HEADER.format(dir=mdir), ""] + lines
    if len(lines) < len(rows):
        parts += ["", "%d other records are not shown. Use memory_search (or `python3 -m sleepkit.search`) to find them."
                  % (len(rows) - len(lines))]
    return {"dir": mdir, "total": len(rows), "shown": len(lines), "text": "\n".join(parts)}


def main() -> int:
    ap = argparse.ArgumentParser(prog="python3 -m sleepkit.t2context")
    ap.add_argument("--max-chars", type=int, default=int(os.environ.get("PI_MEMORY_T2_MAX_CHARS") or 16000))
    ap.add_argument("--per-record", type=int, default=400)
    a = ap.parse_args()
    print(json.dumps(render(max_chars=a.max_chars, per_record=a.per_record)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
