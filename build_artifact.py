#!/usr/bin/env python3
"""Builds the Dev Pulse artifact's store documents from the template and the uploaded snapshot urls.

Usage: python scripts/devpulse/build_artifact.py
Reads scripts/devpulse/projects.json, artifact/index.template.html and artifact/asset-urls.json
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
    upd = {"at": now, "by": "scripts/devpulse/export.py"}  # per project below: the snapshot's own generatedAt
    edit = {"via": "claude", "at": now}
    loaders = []
    ids = []
    dump("meta.json", {"title": "Dev Pulse", "edit": edit})
    dump("params.json", {"project": reg["projects"][0]["id"]})
    dump("ds-projects.json", {
        "title": "Projects", "description": "The project registry (scripts/devpulse/projects.json).",
        "source": {"kind": "file", "url": urls["projects"], "name": "projects.json", "format": "json"}, "updated": upd, "edit": edit})
    loaders.append("dash.loader('projects', {description: 'The registry rows.', fn: ({answer}) => answer.projects || []});")
    for p in reg["projects"]:
        pid = p["id"]
        try:
            gen = json.load(open(os.path.join(HERE, "out", pid + ".json"), encoding="utf-8"))["generatedAt"]
        except (OSError, ValueError, KeyError):
            gen = now
        pupd = {"at": gen, "by": "scripts/devpulse/export.py"}
        for t, (title, desc, path) in TABLES.items():
            did = pid + "__" + t
            ids.append(did)
            dump("ds-%s.json" % did, {
                "title": p["name"] + ": " + title, "description": desc,
                "source": {"kind": "file", "url": urls[pid], "name": pid + ".json", "format": "json"}, "updated": pupd, "edit": edit})
            loaders.append("dash.loader('%s', {description: 'Takes %s out of the snapshot.', fn: ({answer}) => %s});" % (did, t, path))
    html = open(os.path.join(ART, "index.template.html"), encoding="utf-8").read()
    html = html.replace("/*LOADERS*/", "\n".join(loaders)).replace("%%DEFAULT_PROJECT%%", reg["projects"][0]["id"])
    dump("file-index.json", {"text": html, "edit": edit})
    print("built %d dataset docs + page (%d bytes)" % (len(ids) + 1, len(html)))


if __name__ == "__main__":
    main()
