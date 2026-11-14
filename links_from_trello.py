#!/usr/bin/env python3
"""Builds links/<project-id>.json (Trello card links for the dashboard) from saved Trello reads.

Usage:  python links_from_trello.py <project-id> <file.json> [<file.json> ...] [--read-on YYYY-MM-DD]

Each input file is one of:
  * a saved `trelloReadCard list_by_list` result: {"cards": {"nodes": [{name, desc, url, ...}]}}
    (the Trello tool saves a big page to a file; pass that file). Descriptions are used only to find
    references; they are not stored.
  * a compact list: [{"n": 12, "name": "...", "url": "https://trello.com/c/...", "refs": ["R-0037", "ui-window-family",
    "docs/reviews/x.md", "gate:G9"]}]

A card's references come from its name and description: requirement ids (R-00NN), card packs
(docs/cards/<slug>.md -> slug), review files (docs/reviews/<file>.md) and "Launch blocker G<n>" gates.
Cards from several files are merged by card number (later files win). Only the card number, name, url and
those references are kept. export.py reads the result; a card with no reference still gets a link by number.
Nothing here talks to Trello: a Claude session reads the Backlog list (list_by_list, never list_by_board),
saves the pages and runs this script.
"""
import datetime as dt
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
R_RE = re.compile(r"\bR-\d{4}\b")
PACK_RE = re.compile(r"docs/cards/([A-Za-z0-9_.-]+?)\.md")
REVIEW_RE = re.compile(r"docs/reviews/([A-Za-z0-9_.-]+?\.md)")
GATE_RE = re.compile(r"\b[Ll]aunch blocker (G\d+)\b")
NUM_RE = re.compile(r"/c/[A-Za-z0-9]+/(\d+)-")


def classify(refs):
    out = {"requirements": [], "packs": [], "reviews": [], "gates": []}
    for r in refs:
        if R_RE.fullmatch(r):
            out["requirements"].append(r)
        elif r.startswith("gate:"):
            out["gates"].append(r[5:])
        elif r.startswith("docs/reviews/"):
            out["reviews"].append(r[len("docs/reviews/"):])
        elif r:
            out["packs"].append(r)
    return {k: sorted(set(v)) for k, v in out.items()}


def from_node(n):
    text = (n.get("name") or "") + "\n" + (n.get("desc") or "")
    url = n.get("webUrl") or n.get("url") or ""
    m = NUM_RE.search(url)
    refs = R_RE.findall(text) + PACK_RE.findall(text) + ["docs/reviews/" + x for x in REVIEW_RE.findall(text)] + ["gate:" + g for g in GATE_RE.findall(text)]
    return {"n": int(m.group(1)) if m else None, "name": n.get("name"), "url": url, "refs": refs}


def load(path):
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    if isinstance(d, dict) and "cards" in d and isinstance(d["cards"], dict):
        return [from_node(n) for n in d["cards"].get("nodes", [])]
    if isinstance(d, dict) and isinstance(d.get("cards"), list):
        return d["cards"]
    return d


def main(argv):
    if len(argv) < 3:
        sys.exit(__doc__)
    pid = argv[1]
    read_on = dt.date.today().isoformat()
    files = []
    i = 2
    while i < len(argv):
        if argv[i] == "--read-on":
            read_on = argv[i + 1]
            i += 2
        else:
            files.append(argv[i])
            i += 1
    cards = {}
    for p in files:
        for c in load(p):
            if c.get("n") is None or not c.get("url"):
                print("skipped (no card number or url):", c.get("name"))
                continue
            cards[c["n"]] = {"n": c["n"], "name": c["name"], "url": c["url"], **classify(c.get("refs", []))}
    out = {
        "project": pid,
        "readOn": read_on,
        "source": "Trello Backlog list, read with trelloReadCard list_by_list (card number, name, url; references taken from names and descriptions)",
        "cards": [cards[k] for k in sorted(cards)],
    }
    os.makedirs(os.path.join(HERE, "links"), exist_ok=True)
    dest = os.path.join(HERE, "links", pid + ".json")
    with open(dest, "w", encoding="utf-8", newline="\n") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print("%d cards -> %s" % (len(out["cards"]), dest))


if __name__ == "__main__":
    main(sys.argv)
