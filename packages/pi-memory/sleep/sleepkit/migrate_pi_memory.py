"""Migrate the npm `pi-memory` store (~/.pi/agent/memory) into Sleep tiers.

- MEMORY.md entries become approved T2 records. The person asked for the migration,
  and MEMORY.md was already their approved memory, so each entry is recorded with
  source=user and then promoted. The seeded block at the top is split into its
  bullets, and its [S#] references are resolved into evidence paths.
- Open scratchpad items (`- [ ]`) become provisional T1 warnings tagged `todo`. A
  --scratch-cwd RULE=DIR option files items whose text matches RULE under DIR.
- Daily logs are not migrated. Nothing in the old store is changed or deleted.

Run with --dry-run first. The run is idempotent: an entry that is already a T1 or T2
record is reported as a duplicate and skipped.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re

from . import store

ENTRY_RE = re.compile(r"^<!-- (\d{4}-\d{2}-\d{2}) [\d:]+ \[([0-9a-z]+)\] -->\s*$", re.M)
SOURCE_RE = re.compile(r"^\[(S\d+)\]\s+(\S+)", re.M)
TAG_RE = re.compile(r"(?<![\w/#])#([a-z][a-z0-9-]{1,31})\b")
KIND_BY_TAG = (("preference", "preference"), ("lesson", "warning"), ("bug", "warning"),
               ("convention", "procedure"), ("procedure", "procedure"))


def kind_for(tags: list[str]) -> str:
    for tag, kind in KIND_BY_TAG:
        if tag in tags:
            return kind
    return "fact"


def parse_memory(text: str) -> list[dict]:
    """Split MEMORY.md into entries: {date, session, text, evidence}."""
    sources = dict(SOURCE_RE.findall(text))
    marks = list(ENTRY_RE.finditer(text))
    out = []
    for i, m in enumerate(marks):
        body = text[m.end(): marks[i + 1].start() if i + 1 < len(marks) else len(text)].strip()
        date, session = m.group(1), m.group(2)
        if not body:
            continue
        if body.startswith("# Seeded context"):
            body = body.split("\n## Transcript sources", 1)[0]
            for bullet in re.findall(r"^- (.+)$", body, re.M):
                refs = re.findall(r"\[(S\d+)\]", bullet)
                clean = re.sub(r"\s*\[S\d+\]", "", bullet).strip()
                out.append({"date": date, "session": session, "text": clean,
                            "evidence": [sources[r] for r in refs if r in sources]})
            continue
        out.append({"date": date, "session": session, "text": body, "evidence": []})
    return out


def parse_scratchpad(text: str) -> list[dict]:
    out = []
    date = ""
    for line in text.splitlines():
        m = re.match(r"^<!-- (\d{4}-\d{2}-\d{2})", line)
        if m:
            date = m.group(1)
            continue
        m = re.match(r"^- \[ \] (.+)$", line)
        if m:
            out.append({"date": date, "text": m.group(1).strip()})
    return out


def tags_of(text: str) -> list[str]:
    seen = []
    for t in TAG_RE.findall(text):
        if t not in seen:
            seen.append(t)
    return seen


def entry_key(prefix: str, text: str) -> str:
    return "%s#%s" % (prefix, hashlib.sha1(text.encode("utf-8")).hexdigest()[:10])


def existing_keys() -> set:
    """Evidence keys already present in T1, archived T1 or T2, for a safe re-run."""
    keys = set()
    dirs = [store.paths.candidates_dir(), store.paths.archive_dir("candidates"), store.paths.memory_dir()]
    for d in dirs:
        if not os.path.isdir(d):
            continue
        for name in os.listdir(d):
            if not name.endswith(".md") or name == "MEMORY.md":
                continue
            try:
                with open(os.path.join(d, name), encoding="utf-8") as fh:
                    meta, _ = store.parse(fh.read())
            except (OSError, ValueError, UnicodeError):
                continue
            ev = meta.get("evidence") or []
            ev = ev.split("|") if isinstance(ev, str) else ev
            keys.update(k for k in ev if str(k).startswith("pi-memory:"))
    return keys


def migrate(memory_dir: str, home_cwd: str, scratch_rules: list[tuple[str, str]],
            dry_run: bool = False) -> dict:
    report = {"t2": [], "t1": [], "skipped": []}
    seen = set() if dry_run else existing_keys()
    with open(os.path.join(memory_dir, "MEMORY.md"), encoding="utf-8") as fh:
        entries = parse_memory(fh.read())
    for e in entries:
        tags = (tags_of(e["text"]) + ["migrated"])[:6]
        kind = kind_for(tags)
        key = entry_key("pi-memory:MEMORY.md@%s[%s]" % (e["date"], e["session"]), e["text"])
        evidence = [key] + e["evidence"]
        if key in seen:
            report["skipped"].append({"text": e["text"][:80], "why": "already migrated"})
            continue
        if dry_run:
            report["t2"].append({"kind": kind, "tags": tags, "text": e["text"][:80]})
            continue
        ok, cid = store.add_candidate(e["text"], kind=kind, source="user", trust="observed",
                                      session=e["session"], cwd=home_cwd, evidence=evidence,
                                      tags=tags, event_at=e["date"],
                                      notes="migrated from pi-memory MEMORY.md")
        if not ok:
            report["skipped"].append({"text": e["text"][:80], "why": cid})
            continue
        meta = (store.get_candidate(cid) or ({}, ""))[0]
        if meta.get("source") != "user":
            # The relay heuristic downgraded an entry the person already approved, often
            # because the text talks about subagents. The migration request is that
            # approval, so restore the provenance and say so on the record.
            store.set_status(cid, "provisional", {
                "source": "user", "trust": "observed",
                "relay_override": "migration approved by user; heuristic was %s" % meta.get("source")})
        ok, why = store.promote(cid, confirmed=(kind == "preference"))
        (report["t2"] if ok else report["skipped"]).append({"id": cid, "why": why, "text": e["text"][:80]})

    scratch = os.path.join(memory_dir, "SCRATCHPAD.md")
    items = []
    if os.path.isfile(scratch):
        with open(scratch, encoding="utf-8") as fh:
            items = parse_scratchpad(fh.read())
    for it in items:
        cwd = next((d for rule, d in scratch_rules if re.search(rule, it["text"], re.I)), home_cwd)
        tags = (["todo", "migrated"] + tags_of(it["text"]))[:6]
        key = entry_key("pi-memory:SCRATCHPAD.md@%s" % it["date"], it["text"])
        if key in seen:
            report["skipped"].append({"text": it["text"][:80], "why": "already migrated"})
            continue
        if dry_run:
            report["t1"].append({"cwd": cwd, "text": it["text"][:80]})
            continue
        ok, cid = store.add_candidate("Open item: " + it["text"], kind="warning", source="user",
                                      trust="observed", cwd=cwd, tags=tags, event_at=it["date"],
                                      evidence=[key],
                                      notes="migrated open scratchpad item")
        (report["t1"] if ok else report["skipped"]).append({"id": cid, "why": "" if ok else cid,
                                                             "cwd": cwd, "text": it["text"][:80]})
    return report


def main() -> int:
    ap = argparse.ArgumentParser(prog="python3 -m sleepkit.migrate_pi_memory")
    ap.add_argument("--memory-dir", default=os.environ.get("PI_MEMORY_DIR")
                    or os.path.expanduser("~/.pi/agent/memory"))
    ap.add_argument("--home-cwd", default=os.path.expanduser("~"))
    ap.add_argument("--scratch-cwd", action="append", default=[], metavar="REGEX=DIR")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    rules = [tuple(r.split("=", 1)) for r in a.scratch_cwd if "=" in r]
    rep = migrate(a.memory_dir, a.home_cwd, [(r, os.path.expanduser(d)) for r, d in rules], a.dry_run)
    print(json.dumps({"t2": len(rep["t2"]), "t1": len(rep["t1"]), "skipped": rep["skipped"],
                      "detail": rep if a.dry_run else None}, indent=1, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
