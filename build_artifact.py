#!/usr/bin/env python3
"""Builds the Dev Pulse artifact's store documents from the template and the uploaded snapshot urls.

Usage: python build_artifact.py
Reads projects.json, artifact/index.template.html and artifact/asset-urls.json
({"projects": "/_blob/<id>", "<project-id>": "/_blob/<id>"}, filled in after each upload).
Writes artifact/store/*.json: one document per file, ready for ArtifactData `batch` with file_path.
"""
import datetime as dt
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
ART = os.path.join(HERE, "artifact")
STORE = os.path.join(ART, "store")
TABLES = {  # table id -> (title, description, JS path into the snapshot)
    "facts": ("Headline numbers", "One row of totals worked out by the export script.", "[answer.facts].filter(Boolean)"),
    "stages": ("Requests by stage", "Count of requests at each stage of the ledger.", "(answer.ledger && answer.ledger.stages) || []"),
    "trend": ("Requests added and verified per week", "Weekly counts from the ledger's dates.", "(answer.ledger && answer.ledger.trend) || []"),
    "commits": ("Commits per week", "Weekly commit counts from git history.", "(answer.git && answer.git.weeks) || []"),
    "reqs": ("Requirements", "Every requirement in the ledger with its stage, age and plain-words sentence.", "(answer.ledger && answer.ledger.requirements) || []"),
    "waiting": ("Waiting on Daniel", "Open Daniel: cards and unapproved design packs.", "(answer.waiting && answer.waiting.items) || []"),
    "flight": ("Card packs in flight", "Packs that still serve an unverified request.", "(answer.inFlight && answer.inFlight.fromPacks) || []"),
    "progress": ("PO progress note: in flight", "Rows of the In flight table in the progress note.", "(answer.inFlight && answer.inFlight.fromProgress && answer.inFlight.fromProgress.rows) || []"),
    "reviews": ("Review reports", "Code and UI reviews with last verdict and finding counts.", "(answer.reviews && answer.reviews.items) || []"),
    "select": ("Select steps", "Steps to reach players under 16 (Kids and Select), from Creator Hub, Manage audience.", "(answer.select && answer.select.steps) || []"),
    "gates": ("Launch gates", "Gate table from the launch checklist.", "(answer.launch && answer.launch.gates) || []"),
}


def dump(name, obj):
    os.makedirs(os.path.dirname(os.path.join(STORE, name)), exist_ok=True)
    with open(os.path.join(STORE, name), "w", encoding="utf-8", newline="\n") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)


def main():
    reg = json.load(open(os.path.join(HERE, "projects.json"), encoding="utf-8"))
    urls = json.load(open(os.path.join(ART, "asset-urls.json"), encoding="utf-8"))
    now = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    upd = {"at": now, "by": "export.py"}  # per project below: the snapshot's own generatedAt
    edit = {"via": "claude", "at": now}
    loaders = []
    ids = []
    dump("meta.json", {"title": "Dev Pulse", "edit": edit})
    dump("params.json", {"project": reg["projects"][0]["id"]})
    dump("ds-projects.json", {
        "title": "Projects", "description": "The project registry (projects.json).",
        "source": {"kind": "file", "url": urls["projects"], "name": "projects.json", "format": "json"}, "updated": upd, "edit": edit})
    loaders.append("dash.loader('projects', {description: 'The registry rows.', fn: ({answer}) => answer.projects || []});")
    for p in reg["projects"]:
        pid = p["id"]
        try:
            gen = json.load(open(os.path.join(HERE, "out", pid + ".json"), encoding="utf-8"))["generatedAt"]
        except (OSError, ValueError, KeyError):
            gen = now
        pupd = {"at": gen, "by": "export.py"}
        for t, (title, desc, path) in TABLES.items():
            did = pid + "__" + t
            ids.append(did)
            dump("ds-%s.json" % did, {
                "title": p["name"] + ": " + title, "description": desc,
                "source": {"kind": "file", "url": urls[pid], "name": pid + ".json", "format": "json"}, "updated": pupd, "edit": edit})
            loaders.append("dash.loader('%s', {description: 'Takes %s out of the snapshot.', fn: ({answer}) => %s});" % (did, t, path))
    # Live Trello read per project that names a board: one call dataset (read-only) and its loader.
    live_loader = open(os.path.join(ART, "trello_live_loader.js"), encoding="utf-8").read()
    handoff_loader = open(os.path.join(ART, "trello_handoffs_loader.js"), encoding="utf-8").read()
    for p in reg["projects"]:
        board = (p.get("trello") or {}).get("boardAri")
        if not board:
            continue
        did = p["id"] + "__trello_live"
        ids.append(did)
        dump("ds-%s.json" % did, {
            "title": p["name"] + ": Trello cards that need a human (live)",
            "description": "Live read of the Trello cards named Daniel: or labelled Needs Human; the Waiting table falls back to the recorded copy if this cannot load.",
            "source": {"kind": "call", "connector": "Trello", "tool": "trelloSearch",
                      "args": {"action": "search_cards", "query": "Daniel:", "boardIds": [board], "limit": 50}},
            "edit": edit})
        loaders.append(live_loader.strip().replace("%%ID%%", did))
        hid = p["id"] + "__trello_handoffs"
        ids.append(hid)
        dump("ds-%s.json" % hid, {
            "title": p["name"] + ": handoffs waiting on the game side (live)",
            "description": "Live read of the Trello cards labelled For Game Project (open, not in Done). Read-only.",
            "source": {"kind": "call", "connector": "Trello", "tool": "trelloSearch",
                      "args": {"action": "search_cards", "query": 'label:"For Game Project"', "boardIds": [board], "limit": 50}},
            "edit": edit})
        loaders.append(handoff_loader.strip().replace("%%ID%%", hid))
    html = open(os.path.join(ART, "index.template.html"), encoding="utf-8").read()
    html = html.replace("/*LOADERS*/", "\n".join(loaders)).replace("%%DEFAULT_PROJECT%%", reg["projects"][0]["id"])
    dump("file-index.json", {"text": html, "edit": edit})
    print("built %d dataset docs + page (%d bytes)" % (len(ids) + 1, len(html)))


if __name__ == "__main__":
    main()
