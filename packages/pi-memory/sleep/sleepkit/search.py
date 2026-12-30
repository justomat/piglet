"""Ranked keyword search over Sleep memory (@geraldi/pi-memory).

Searches approved T2 records, provisional T1 records and, on request, archived or
refused T1 records. Read-only: unlike `inject`, a search does not stamp records as
served. Ranking is BM25 over words, with extra weight for tag matches and a small
boost for approved memory, so the result order is stable and explainable.

    python3 -m sleepkit.search "verdaccio registry" [--tier t2|t1|all] [--project DIR]
                                [--tag TAG] [--limit N] [--archive] [--json]
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re

from . import paths, store

WORD = re.compile(r"[^\W_]{2,}", re.U)
STOP = set("a an and are as at be but by can do for from has have how i in into is it its "
           "me my not of on or so that the this to was what when where which who will with you your".split())
TIER_WEIGHT = {"t2": 1.25, "t1": 1.0, "archived": 0.8}


def words(text: str) -> list[str]:
    return [w for w in WORD.findall((text or "").casefold()) if w not in STOP]


def _within(cwd: str, project: str) -> bool:
    if not project:
        return True
    if not cwd:
        return False
    try:
        a = os.path.realpath(os.path.abspath(cwd))
        b = os.path.realpath(os.path.abspath(project))
        # A record is relevant to a project when one contains the other: a home-wide
        # memory (cwd=~) applies inside every project under it.
        return os.path.commonpath([a, b]) in (a, b)
    except ValueError:
        return False


def _as_list(v) -> list[str]:
    if isinstance(v, list):
        return [str(x) for x in v if x]
    return [x for x in str(v or "").split("|") if x]


def _load_dir(directory: str, tier: str, statuses: tuple | None) -> list[dict]:
    out = []
    if not os.path.isdir(directory):
        return out
    for name in os.listdir(directory):
        if not name.endswith(".md") or name == "MEMORY.md":
            continue
        try:
            with open(os.path.join(directory, name), encoding="utf-8") as fh:
                meta, body = store.parse(fh.read())
        except (OSError, ValueError, UnicodeError):
            continue
        status = str(meta.get("status") or "")
        if not body.strip() or status == "retracted":
            continue
        if statuses is not None and status not in statuses:
            continue
        out.append({
            "id": str(meta.get("id") or name[:-3]),
            "ref": name[:-3],
            "tier": tier,
            "status": status,
            "kind": str(meta.get("kind") or "fact"),
            "source": str(meta.get("source") or ""),
            "date": str(meta.get("event_at") or meta.get("ts") or "")[:10],
            "cwd": str(meta.get("cwd") or ""),
            "tags": _as_list(meta.get("tags")),
            "path": os.path.join(directory, name),
            "body": body.strip(),
        })
    return out


def corpus(tier: str = "all", archive: bool = False) -> list[dict]:
    recs = []
    if tier in ("all", "t2"):
        recs += _load_dir(paths.memory_dir(), "t2", None)
    if tier in ("all", "t1"):
        recs += _load_dir(paths.candidates_dir(), "t1", ("provisional",) if not archive else None)
        if archive:
            recs += _load_dir(paths.archive_dir("candidates"), "archived", None)
    # A promoted T1 file and its T2 copy share an id: keep the approved one.
    seen, out = set(), []
    for r in sorted(recs, key=lambda r: {"t2": 0, "t1": 1, "archived": 2}[r["tier"]]):
        if r["id"] in seen:
            continue
        seen.add(r["id"])
        out.append(r)
    return out


def search(query: str, tier: str = "all", project: str = "", tag: str = "",
           limit: int = 8, archive: bool = False) -> list[dict]:
    q = list(dict.fromkeys(words(query)))
    tag = tag.strip().lstrip("#").casefold()
    recs = [r for r in corpus(tier, archive)
            if _within(r["cwd"], project) and (not tag or tag in [t.casefold() for t in r["tags"]])]
    if not recs:
        return []
    docs = [words(r["body"]) for r in recs]
    avg = sum(len(d) for d in docs) / len(docs) or 1.0
    df = {w: sum(1 for d in docs if w in d) for w in q}
    n = len(recs)
    scored = []
    for r, d in zip(recs, docs):
        if not q:
            score = 1.0  # tag- or project-only listing
        else:
            score = 0.0
            tf = {}
            for w in d:
                if w in df:
                    tf[w] = tf.get(w, 0) + 1
            tags = {t.casefold() for t in r["tags"]}
            for w in q:
                idf = math.log(1 + (n - df[w] + 0.5) / (df[w] + 0.5))
                f = tf.get(w, 0)
                if f:
                    score += idf * f * 2.2 / (f + 1.2 * (0.25 + 0.75 * len(d) / avg))
                if w in tags:
                    score += idf
            if score <= 0:
                continue
        scored.append((score * TIER_WEIGHT[r["tier"]], r))
    scored.sort(key=lambda p: p[1]["date"], reverse=True)   # ties: newest first
    scored.sort(key=lambda p: -p[0])
    out = []
    for score, r in scored[:max(1, limit)]:
        hit = {k: r[k] for k in ("id", "ref", "tier", "status", "kind", "source", "date", "cwd", "tags", "path")}
        hit["score"] = round(score, 3)
        hit["text"] = r["body"] if len(r["body"]) <= 1200 else r["body"][:1199].rstrip() + "…"
        out.append(hit)
    return out


def format_hits(hits: list[dict], query: str) -> str:
    if not hits:
        return "No memory matches %r." % query
    lines = []
    for h in hits:
        tags = (" #" + " #".join(h["tags"])) if h["tags"] else ""
        lines.append("[%s %s %s] %s %s%s\n%s\n(file: %s)" % (
            h["tier"].upper(), h["kind"], h["date"] or "undated", h["ref"],
            ("status=" + h["status"]) if h["tier"] != "t2" else "approved", tags, h["text"], h["path"]))
    return "\n\n".join(lines)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python3 -m sleepkit.search")
    ap.add_argument("query", nargs="*")
    ap.add_argument("--tier", choices=("all", "t2", "t1"), default="all")
    ap.add_argument("--project", default="")
    ap.add_argument("--tag", default="")
    ap.add_argument("--limit", type=int, default=8)
    ap.add_argument("--archive", action="store_true", help="also search refused and archived T1 records")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    query = " ".join(a.query)
    hits = search(query, a.tier, a.project, a.tag, a.limit, a.archive)
    print(json.dumps(hits, ensure_ascii=False) if a.json else format_hits(hits, query))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
