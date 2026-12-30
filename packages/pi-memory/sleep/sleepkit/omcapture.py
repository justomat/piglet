"""Capture observational-memory notes into the T0 buffer (@geraldi/pi-memory bridge).

Input on stdin is one JSON object:

    {"session": "...", "cwd": "...",
     "items": [{"text": "...", "kind": "fact", "evidence": ["om:abc"], "tags": ["om"]}]}

Every item goes through store.capture with source="agent": an observation or a
reflection is a model's reading of the session, never the human's own words, so it
gets no user exemption and cannot become a preference without explicit confirmation.
One JSON summary line is printed. The exit code is 0 unless the input is unreadable.
"""
from __future__ import annotations

import json
import sys

from . import store

MAX_ITEMS = 200


def run(payload: dict) -> dict:
    session = str(payload.get("session") or "")
    cwd = str(payload.get("cwd") or "")
    accepted, refused = [], []
    for item in list(payload.get("items") or [])[:MAX_ITEMS]:
        if not isinstance(item, dict):
            continue
        kind = item.get("kind") if item.get("kind") in store.KINDS else "fact"
        ok, out = store.capture(str(item.get("text") or ""), kind=kind, source="agent",
                                session=session, cwd=cwd,
                                evidence=[str(e) for e in item.get("evidence") or []],
                                tags=[str(t) for t in item.get("tags") or []])
        (accepted if ok else refused).append(out)
    return {"accepted": len(accepted), "refused": refused}


def main() -> int:
    try:
        payload = json.loads(sys.stdin.read() or "{}")
    except ValueError as exc:
        print(json.dumps({"error": "bad input: %s" % exc}))
        return 2
    if not isinstance(payload, dict):
        print(json.dumps({"error": "input must be a JSON object"}))
        return 2
    print(json.dumps(run(payload)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
