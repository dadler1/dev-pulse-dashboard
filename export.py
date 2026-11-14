#!/usr/bin/env python3
"""Dev Pulse export: reads a project's repo files and writes one JSON snapshot.

Usage:  python export.py [project-id ...]
Reads projects.json (the registry, next to this file) and, for each project, the
ledger, progress note, card packs, reviews, launch checklist, git history and
two recorded files (live-sync, Trello 'Daniel:' cards). Every project path is
resolved against that project's `repo` (an absolute path, or relative to this
folder), except `playerNotes`, which is resolved against this folder
(player-notes/<id>.json). Writes out/<project-id>.json and out/projects.json
here. Also reads links/<id>.json (Trello card links, written by links_from_trello.py) and
resolved/<id>.json (items Daniel has confirmed after a Resolved click and Claude's processing); both live
in this repo. Read-only on the project repo; no network; no secrets. A path that is missing from the registry or the disk only hides the
section it feeds (the snapshot's `sections` says which are present).
"""
import datetime as dt
import glob
import json
import os
import re
import statistics
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REGISTRY = os.path.join(HERE, "projects.json")
OUT_DIR = os.path.join(HERE, "out")
STAGES = ["new", "clarified", "ticketed", "built", "verified"]
DATE_RE = re.compile(r"20\d\d-\d\d-\d\d")
NOW = dt.datetime.now(dt.timezone.utc)
TODAY = NOW.date()


def read_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def read_text(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except OSError:
        return None


def parse_date(s):
    try:
        return dt.date.fromisoformat(s)
    except (TypeError, ValueError):
        return None


def week_start(d):
    return d - dt.timedelta(days=d.weekday())


def clip(s, n):
    s = re.sub(r"\s+", " ", (s or "").strip())
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def git(repo, *args):
    try:
        r = subprocess.run(["git", "-C", repo] + list(args), capture_output=True, text=True, encoding="utf-8", timeout=60)
        return r.stdout if r.returncode == 0 else ""
    except (OSError, subprocess.SubprocessError):
        return ""


def git_section(repo):
    log = git(repo, "log", "--format=%cs")
    days = [parse_date(x) for x in log.split() if x]
    days = [d for d in days if d]
    if not days:
        return None
    weeks = {}
    for d in days:
        w = week_start(d)
        weeks[w] = weeks.get(w, 0) + 1
    ws = week_start(min(days))
    last = week_start(max(days))
    series = []
    while ws <= last:
        series.append({"week": ws.isoformat(), "commits": weeks.get(ws, 0)})
        ws += dt.timedelta(days=7)
    return {
        "head": git(repo, "rev-parse", "--short", "HEAD").strip(),
        "headDate": git(repo, "log", "-1", "--format=%cI").strip(),
        "commitsTotal": len(days),
        "weeks": series,
    }


# ---------- ledger ----------
CAME_BACK = re.compile(r"\b(FAILED|REPEAT|reopen\w*|came back|back to `?(ticketed|clarified))", re.I)


def ledger_section(path, notes_path):
    led = read_json(path)
    if not led:
        return None
    pn = read_json(notes_path) or {}
    notes = pn.get("notes", {})
    behind = set(pn.get("behindTheScenes", []))
    reqs = []
    for r in led.get("requirements", []):
        asked = parse_date(r.get("date"))
        ver = parse_date(r.get("verifiedOn"))
        age = (TODAY - asked).days if asked else None
        lead = (ver - asked).days if (ver and asked) else None
        said = notes.get(r["id"]) if r["id"] in notes else None
        reqs.append({
            "id": r["id"],
            "date": r.get("date"),
            "words": clip(r.get("words", ""), 220),
            "player": said if said else (None if r["id"] in behind else clip(r.get("words", ""), 120)),
            "behind": r["id"] in behind,
            "lane": r.get("lane"),
            "status": r.get("status"),
            "tickets": r.get("tickets", []),
            "verifiedOn": r.get("verifiedOn"),
            "ageDays": age,
            "leadDays": lead,
            "changeWeek": (week_start(ver) if ver else week_start(asked)).isoformat() if (ver or asked) else None,
            "changeBasis": "verified" if ver else "asked",
            "cameBack": bool(CAME_BACK.search(r.get("notes", "") or "")),
            "evidence": len(r.get("evidence", [])),
        })
    stages = [{"stage": s, "count": sum(1 for x in reqs if x["status"] == s)} for s in STAGES]
    # scope versus throughput per week
    added, verified = {}, {}
    for x in reqs:
        d = parse_date(x["date"])
        if d:
            w = week_start(d)
            added[w] = added.get(w, 0) + 1
        v = parse_date(x["verifiedOn"])
        if v:
            w = week_start(v)
            verified[w] = verified.get(w, 0) + 1
    all_w = sorted(set(added) | set(verified))
    trend = []
    if all_w:
        w = all_w[0]
        while w <= max(all_w[-1], week_start(TODAY)):
            trend.append({"week": w.isoformat(), "added": added.get(w, 0), "verified": verified.get(w, 0)})
            w += dt.timedelta(days=7)
    leads = [x["leadDays"] for x in reqs if x["leadDays"] is not None]
    reached = [x for x in reqs if x["status"] in ("built", "verified")]
    return {
        "requirements": reqs,
        "stages": stages,
        "trend": trend,
        "trendNote": "Requirements are counted in the week Daniel asked; verified in the week the ledger says verifiedOn. Many requirements dated 2026-11-04 were back-filled from the batch playtest pack, so that week's 'added' is high.",
        "leadTime": {
            "n": len(leads),
            "medianDays": statistics.median(leads) if leads else None,
            "maxDays": max(leads) if leads else None,
            "verifiedTotal": sum(1 for x in reqs if x["status"] == "verified"),
            "recorded": "verifiedOn and verifiedBy are in the ledger; a built date is not recorded",
        },
        "cameBack": {
            "reachedBuilt": len(reached),
            "reopened": sum(1 for x in reqs if x["cameBack"] and x["status"] in ("built", "verified", "ticketed", "clarified")),
            "ids": [x["id"] for x in reqs if x["cameBack"]],
            "how": "Heuristic: ledger notes that say FAILED, REPEAT, reopened, came back or back to ticketed/clarified.",
        },
    }


# ---------- card packs ----------
STEP_KEYS = [
    ("designed", re.compile(r"^Designed", re.I)),
    ("approved", re.compile(r"^Approved by Daniel", re.I)),
    ("built", re.compile(r"^Built", re.I)),
    ("review", re.compile(r"^Code review", re.I)),
    ("verified", re.compile(r"^Verified", re.I)),
]


def packs_section(cards_dir):
    if not cards_dir or not os.path.isdir(cards_dir):
        return None
    packs = []
    for f in sorted(glob.glob(os.path.join(cards_dir, "*.md"))):
        t = read_text(f) or ""
        m = re.search(r"^## Status\s*\n(.*?)(?=\n## |\Z)", t, re.S | re.M)
        if not m:
            continue
        title = re.search(r"^#\s+(.+)$", t, re.M)
        steps = {}
        for line in m.group(1).splitlines():
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            if len(cells) < 2 or "[" not in cells[1]:
                continue
            for key, rx in STEP_KEYS:
                if key not in steps and rx.match(cells[0]):
                    done = "[x]" in cells[1].lower()
                    dm = DATE_RE.search(cells[1])
                    steps[key] = {"done": done, "date": dm.group(0) if dm else None, "note": clip(re.sub(r"^\[[ xX]\]\s*", "", cells[1]), 200)}
        if "designed" not in steps:
            continue
        slug = os.path.splitext(os.path.basename(f))[0]
        packs.append({"slug": slug, "title": clip(title.group(1) if title else slug, 90), "steps": steps})
    return packs


def link_packs(packs, led_raw):
    """Map pack slug -> statuses of the ledger requirements it serves (None if the ledger does not know it)."""
    link = {}
    for slug, t in (led_raw or {}).get("tickets", {}).items():
        sts = [r["status"] for r in led_raw["requirements"] if r["id"] in t.get("requirements", [])]
        link[slug] = sts
        pk = os.path.splitext(os.path.basename(t.get("pack", "")))[0]
        if pk:
            link.setdefault(pk, sts)
    return link


def tracked(p, link):
    """True if this pack is current work: it serves an unverified requirement, or is an unlinked pack designed in the last 21 days."""
    if p["slug"] in link:
        sts = link[p["slug"]]
        return bool(sts) and not all(x == "verified" for x in sts)
    d = parse_date(p["steps"].get("designed", {}).get("date"))
    return bool(d and (TODAY - d).days <= 21 and not p["steps"].get("verified", {}).get("done"))


def waiting_from_packs(packs, link):
    out = []
    for p in packs or []:
        s = p["steps"]
        if not tracked(p, link) or s.get("built", {}).get("done"):
            continue
        if any(x in ("built", "verified") for x in link.get(p["slug"], [])):
            continue
        if s.get("designed", {}).get("done") and "approved" in s and not s["approved"]["done"]:
            since = parse_date(s["designed"].get("date"))
            out.append({
                "id": p["slug"],
                "kind": "approval",
                "title": "Approve the design: " + p["title"],
                "source": "docs/cards/%s.md (Approved by Daniel row not ticked)" % p["slug"],
                "since": s["designed"].get("date"),
                "ageDays": (TODAY - since).days if since else None,
            })
    return out


def inflight_from_packs(packs, link):
    out = []
    for p in packs or []:
        s = p["steps"]
        if not tracked(p, link):
            continue
        sts = link.get(p["slug"], [])
        if sts and all(x in ("built", "verified") for x in sts):
            out.append({"slug": p["slug"], "title": p["title"], "state": "Built, waiting for the verifier", "blockedOn": "Verifier run", "stage": 3,
                        "requirements": ", ".join(sts)})
            continue
        appr = s.get("approved", {}).get("done")
        built = s.get("built", {}).get("done")
        review = s.get("review", {}).get("done")
        bn = s.get("built", {}).get("note", "")
        partial = bool(re.search(r"\bP\d\b", bn)) and not built
        if not appr:
            state, blocks = "Designed, waiting for your approval", "Your approval"
        elif partial:
            state, blocks = "Building in phases", clip(bn, 170)
        elif not built:
            state, blocks = "Approved, queued to build", "A builder session"
        elif not review:
            state, blocks = "Built, waiting for code review", "Review"
        else:
            state, blocks = "Reviewed, waiting for the verifier", "Verifier run"
        out.append({"slug": p["slug"], "title": p["title"], "state": state, "blockedOn": blocks,
                    "stage": 0 if not appr else (1 if not built else (2 if not review else 3)), "requirements": ", ".join(sts)})
    return out


def progress_table(path):
    t = read_text(path)
    if not t:
        return None
    m = re.search(r"^## In flight[^\n]*\n(.*?)(?=\n## |\Z)", t, re.S | re.M)
    rows = []
    if m:
        for line in m.group(1).splitlines():
            if line.startswith("|") and not line.startswith("| ---") and not line.startswith("| Work"):
                c = [x.strip() for x in line.strip().strip("|").split("|")]
                if len(c) >= 4:
                    rows.append({"id": clip(c[0], 60), "work": clip(c[0], 110), "requirements": clip(c[1], 70), "owner": clip(c[2], 90), "note": clip(c[3], 260)})
    upd = re.search(r"Last updated:\s*([^\n.]+)", t)
    return {"rows": rows, "lastUpdatedLine": clip(upd.group(1), 120) if upd else None}


# ---------- reviews ----------
SEV = re.compile(r"^\|\s*(Blocker|Major|Minor)\s*\|", re.M)
CHECKS = re.compile(r"([0-9][0-9,]{3,}) checks, ([0-9]+) failed")


def reviews_section(repo, reviews_dir):
    if not reviews_dir or not os.path.isdir(reviews_dir):
        return None
    items = []
    tests = None
    for f in sorted(glob.glob(os.path.join(reviews_dir, "*.md"))):
        name = os.path.basename(f)
        t = read_text(f) or ""
        mtime = dt.datetime.fromtimestamp(os.path.getmtime(f), dt.timezone.utc).date()
        cdate = parse_date(git(repo, "log", "-1", "--format=%cs", "--", f).strip()) or mtime
        for cm in CHECKS.finditer(t):
            if "check.sh" not in t[max(0, cm.start() - 160): cm.start()]:
                continue
            n = int(cm.group(1).replace(",", ""))
            if tests is None or (cdate, n) >= (tests["_d"], tests["checks"]):
                tests = {"_d": cdate, "checks": n, "failed": int(cm.group(2)), "source": "docs/reviews/" + name}
        kind = "code" if name.endswith("-code.md") else ("ui" if name.endswith("-ui.md") else None)
        if not kind:
            continue
        verdicts = re.findall(r"\*{0,2}Verdict\b[^\n]*", t)
        if not verdicts:
            continue
        last = verdicts[-1].lower()
        ok = (re.search(r"\b(ready|pass)\b", last) is not None) and not re.search(r"fix first|needs fixes|not ready", last)
        sev = {"Blocker": 0, "Major": 0, "Minor": 0}
        for s in SEV.findall(t):
            sev[s] += 1
        items.append({"file": name, "kind": kind, "date": cdate.isoformat(), "verdict": "READY" if ok else "NEEDS FIXES", **sev})
    if tests:
        tests["date"] = tests.pop("_d").isoformat()
    return {
        "items": items,
        "tests": tests,
        "totals": {
            "reviews": len(items),
            "ready": sum(1 for i in items if i["verdict"] == "READY"),
            "needsFixes": sum(1 for i in items if i["verdict"] != "READY"),
            "blockers": sum(i["Blocker"] for i in items),
            "majors": sum(i["Major"] for i in items),
            "minors": sum(i["Minor"] for i in items),
            "note": "Findings are counted from every finding row in each report, including rows a re-review shows as fixed; the verdict is the report's last Verdict line.",
        },
    }


# ---------- launch checklist ----------
def launch_section(path):
    t = read_text(path)
    if not t:
        return None
    m = re.search(r"^### 1b\. All gates\s*\n(.*?)(?=\n## |\n### |\Z)", t, re.S | re.M)
    gates = []
    if m:
        for line in m.group(1).splitlines():
            c = [x.strip() for x in line.strip().strip("|").split("|")]
            if len(c) >= 7 and re.match(r"^G\d+$", c[0]):
                gates.append({"id": c[0], "gate": clip(c[1], 160), "class": c[2], "verify": clip(c[-1], 100)})
    asof = re.search(r"Written (20\d\d-\d\d-\d\d)", t)
    return {
        "gates": gates,
        "writtenOn": asof.group(1) if asof else None,
        "statusRecorded": False,
        "note": "The checklist lists gates, their class and how to verify them; it does not record done or open per gate. Nothing here is shown as done.",
    }


# ---------- Trello card links ----------
R_ID = re.compile(r"\bR-\d{4}\b")
REVIEW_SUFFIX = re.compile(r"-(code|ui|verify|review|calibration)$")


class Links:
    """Index of the project's Trello cards (links/<id>.json) by requirement, pack, review file and gate."""

    def __init__(self, data):
        self.cards = (data or {}).get("cards", [])
        self.read_on = (data or {}).get("readOn")
        self.by_n, self.by_req, self.by_pack, self.by_review, self.by_gate = {}, {}, {}, {}, {}
        for c in self.cards:
            ref = {"n": c["n"], "name": clip(c.get("name"), 90), "url": c.get("url")}
            self.by_n[c["n"]] = ref
            for r in c.get("requirements", []):
                self.by_req.setdefault(r, []).append(ref)
            for p in c.get("packs", []):
                self.by_pack.setdefault(p, []).append(ref)
            for r in c.get("reviews", []):
                self.by_review.setdefault(r, []).append(ref)
            for g in c.get("gates", []):
                self.by_gate.setdefault(g, []).append(ref)

    @staticmethod
    def _uniq(lst, cap=4):
        seen, out = set(), []
        for x in lst:
            if x["n"] not in seen:
                seen.add(x["n"])
                out.append(x)
        return out[:cap]

    def for_reqs(self, ids, packs=()):
        """Cards that name one of the requirements; else the cards of its pack when the pack has at most 3 cards."""
        direct = [c for i in ids for c in self.by_req.get(i, [])]
        if direct:
            return self._uniq(direct)
        via = [c for p in packs for c in self.by_pack.get(p, [])]
        return self._uniq(via) if via and len({c["n"] for c in via}) <= 3 else []

    def for_pack(self, slug):
        cs = self._uniq(self.by_pack.get(slug, []), cap=99)
        return cs[:4] if len(cs) <= 4 else cs[:3]

    def for_review(self, name):
        direct = self.by_review.get(name, [])
        if direct:
            return self._uniq(direct)
        return self.for_pack(REVIEW_SUFFIX.sub("", os.path.splitext(name)[0]))

    def for_gate(self, gid):
        return self._uniq(self.by_gate.get(gid, []))


def attach_links(snap, links, led_raw):
    """Adds `cards` (Trello links) and `path` (plain text for rows with no card) to every row that lists work."""
    tickets = (led_raw or {}).get("tickets", {})
    pack_of_req = {}
    for slug, t in tickets.items():
        pk = os.path.splitext(os.path.basename(t.get("pack", "")))[0] or slug
        for r in t.get("requirements", []):
            pack_of_req.setdefault(r, []).append((pk, t.get("pack")))
    if snap["ledger"]:
        for r in snap["ledger"]["requirements"]:
            packs = pack_of_req.get(r["id"], [])
            r["cards"] = links.for_reqs([r["id"]], [p for p, _ in packs])
            r["path"] = (packs[0][1] if packs and packs[0][1] else "docs/product/ledger.json (%s)" % r["id"])
    for w in snap["waiting"]["items"]:
        m = re.match(r"trello-(\d+)$", w["id"])
        if m:
            c = links.by_n.get(int(m.group(1))) or {"n": int(m.group(1)), "name": clip(w["title"], 90), "url": w.get("url")}
            w["cards"] = [c]
            w["path"] = ""
        else:
            w["cards"] = links.for_pack(w["id"])
            w["path"] = "docs/cards/%s.md" % w["id"]
    for f in snap["inFlight"]["fromPacks"]:
        f["cards"] = links.for_pack(f["slug"])
        f["path"] = "docs/cards/%s.md" % f["slug"]
    prog = snap["inFlight"]["fromProgress"]
    for r in (prog or {}).get("rows", []):
        ids = R_ID.findall(r.get("requirements", "") + " " + r.get("work", ""))
        r["cards"] = links.for_reqs(ids)
        r["path"] = "docs/product/progress.md"
    for r in (snap["reviews"] or {}).get("items", []):
        r["cards"] = links.for_review(r["file"])
        r["path"] = "docs/reviews/" + r["file"]
    for g in (snap["launch"] or {}).get("gates", []):
        g["cards"] = links.for_gate(g["id"])
        g["path"] = "docs/launch-checklist.md (%s)" % g["id"]


def link_coverage(snap):
    """Rows per table with and without a Trello card, for the export's printout and the page's About text."""
    tabs = {"reqs": (snap["ledger"] or {}).get("requirements", []), "waiting": snap["waiting"]["items"],
            "flight": snap["inFlight"]["fromPacks"], "progress": (snap["inFlight"]["fromProgress"] or {}).get("rows", []),
            "reviews": (snap["reviews"] or {}).get("items", []), "gates": (snap["launch"] or {}).get("gates", [])}
    return {k: {"rows": len(v), "withCard": sum(1 for r in v if r.get("cards")), "noCard": sum(1 for r in v if not r.get("cards"))} for k, v in tabs.items()}


def build_facts(snap, led, rev, launch, live, tr, g, waiting, hub=None):
    f = {"id": snap["project"]["id"], "projectName": snap["project"]["name"], "generatedAt": snap["generatedAt"], "generatedDate": snap["generatedAt"][:10]}
    if g:
        f.update(commitsTotal=g["commitsTotal"], head=g["head"], headDate=g["headDate"])
    if led:
        st = {x["stage"]: x["count"] for x in led["stages"]}
        f.update(reqTotal=len(led["requirements"]), reqVerified=st.get("verified", 0), reqBuilt=st.get("built", 0),
                 reqToBuild=st.get("new", 0) + st.get("clarified", 0) + st.get("ticketed", 0))
        f["trendNote"] = led["trendNote"]
        cb = led["cameBack"]
        f.update(cameBackReopened=cb["reopened"], cameBackBase=cb["reachedBuilt"],
                 cameBackPct=round(100.0 * cb["reopened"] / cb["reachedBuilt"]) if cb["reachedBuilt"] else None)
        lt = led["leadTime"]
        f.update(leadN=lt["n"], leadMedianDays=lt["medianDays"], leadMaxDays=lt["maxDays"], leadVerifiedTotal=lt["verifiedTotal"])
        built = [x for x in led["requirements"] if x["status"] == "built"]
        f.update(builtOldestAgeDays=max([x["ageDays"] for x in built if x["ageDays"] is not None], default=None))
    if rev:
        t = rev["totals"]
        f.update(reviewsRun=t["reviews"], reviewsReady=t["ready"], reviewsNeedFixes=t["needsFixes"], blockersFound=t["blockers"],
                 majorsFound=t["majors"], minorsFound=t["minors"])
        if rev["tests"]:
            f.update(testChecks=rev["tests"]["checks"], testFailed=rev["tests"]["failed"], testSource=rev["tests"]["source"], testDate=rev["tests"]["date"])
    if launch:
        cl = {}
        for gt in launch["gates"]:
            cl[gt["class"].split(" (")[0]] = cl.get(gt["class"].split(" (")[0], 0) + 1
        f.update(gatesTotal=len(launch["gates"]), gatesBlocker=sum(v for k, v in cl.items() if k.startswith("Blocker")),
                 gatesBeforeAds=cl.get("Before ads", 0) + cl.get("Before ads aimed at 13-15", 0), gatesNice=cl.get("Nice", 0), launchWrittenOn=launch["writtenOn"])
    if live:
        f.update(syncCheckedOn=live.get("checkedOn"), syncResult=live.get("result"),
                 syncPublished={True: "yes", False: "no", None: "not confirmed"}[live.get("published")], syncNote=live.get("publishedNote") or live.get("how"))
    if hub:
        f.update(hubReadOn=hub.get("readOn"), hubSource=hub.get("source"), hubWindow=hub.get("window"), hubVisits=hub.get("visits"),
                 hubD1=hub.get("day1Retention"), hubNewUsers=hub.get("newUsers"), hubPlaytime=hub.get("averagePlaytime"),
                 hubDau=hub.get("dailyActiveUsers"), hubAudience=hub.get("audienceReach"), hubAudienceNote=hub.get("audienceNote"),
                 hubSmallData=hub.get("smallData"), hubTitle=hub.get("hubTitle"))
        sel = hub.get("select") or {}
        f.update(selectEngaged=sel.get("engaged"), selectTarget=sel.get("target"), selectAsOf=sel.get("asOf"), selectSource=sel.get("source"),
                 selectOpenSteps=sum(1 for x in sel.get("steps", []) if x.get("status") != "Complete"),
                 selectOpenText="; ".join(x["step"] for x in sel.get("steps", []) if x.get("status") != "Complete"))
    f.update(waitingTotal=len(waiting), trelloReadOn=tr.get("readOn") if tr else None)
    f.update(waitingOldestDays=max([w["ageDays"] for w in waiting if w["ageDays"] is not None], default=None))
    return f


def export_project(reg, p):
    repo = os.path.normpath(os.path.join(HERE, p.get("repo", ".")))  # absolute `repo` wins over HERE
    rp = lambda k: os.path.join(repo, p[k]) if p.get(k) else None
    own = lambda k: os.path.join(HERE, p[k]) if p.get(k) else None  # files that live in this repo
    snap = {
        "schema": 1,
        "project": {k: p.get(k) for k in ("id", "name", "robloxUniverseId", "robloxPlaceId", "creatorHubUrl", "notes", "trello")},
        "generatedAt": NOW.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "generatedBy": "export.py",
        "sections": {},
    }
    g = git_section(repo)
    led = ledger_section(rp("ledger"), own("playerNotes")) if p.get("ledger") else None
    packs = packs_section(rp("cardsDir"))
    rev = reviews_section(repo, rp("reviewsDir"))
    launch = launch_section(rp("launchChecklist")) if p.get("launchChecklist") else None
    prog = progress_table(rp("progress")) if p.get("progress") else None
    live = read_json(rp("liveSync")) if p.get("liveSync") else None
    tr = read_json(rp("trelloSnapshot")) if p.get("trelloSnapshot") else None
    hub = read_json(rp("creatorHubSnapshot")) if p.get("creatorHubSnapshot") else None

    links = Links(read_json(os.path.join(HERE, "links", p["id"] + ".json")))
    done = {x["id"] for x in (read_json(os.path.join(HERE, "resolved", p["id"] + ".json")) or {}).get("items", []) if x.get("status") == "confirmed"}
    waiting = []
    if tr:
        for c in tr.get("cards", []):
            d = parse_date(c.get("lastActivity"))
            waiting.append({"id": "trello-%s" % c.get("n"), "kind": c.get("kind", "task"), "title": c["title"], "source": "Trello card %s (recorded %s)" % (c.get("n"), tr.get("readOn")),
                            "url": c.get("url"), "since": c.get("lastActivity"), "ageDays": (TODAY - d).days if d else None})
    led_raw = read_json(rp("ledger")) if p.get("ledger") else None
    link = link_packs(packs, led_raw)
    waiting += waiting_from_packs(packs, link)
    waiting = [w for w in waiting if w["id"] not in done]  # confirmed by Daniel after a Resolved click: dropped from the list
    waiting.sort(key=lambda w: -(w["ageDays"] if w["ageDays"] is not None else -1))

    snap["git"] = g
    snap["ledger"] = led
    snap["packs"] = packs
    snap["inFlight"] = {"fromPacks": inflight_from_packs(packs, link), "fromProgress": prog}
    snap["waiting"] = {"items": waiting, "trelloReadOn": tr.get("readOn") if tr else None}
    snap["live"] = live
    snap["resolvedConfirmed"] = sorted(done)
    snap["reviews"] = rev
    snap["launch"] = launch
    snap["select"] = hub.get("select") if hub else None
    attach_links(snap, links, led_raw)
    snap["linkCoverage"] = link_coverage(snap)
    snap["facts"] = build_facts(snap, led, rev, launch, live, tr, g, waiting, hub)
    snap["facts"].update(linksReadOn=links.read_on, linksCards=len(links.cards))
    fl = snap["inFlight"]["fromPacks"]
    snap["facts"].update(
        flightTotal=len(fl),
        flightBuilt=sum(1 for x in fl if x["state"].startswith("Built")),
        flightQueued=sum(1 for x in fl if x["state"].startswith("Approved")),
        flightPhases=sum(1 for x in fl if x["state"].startswith("Building")),
        flightDesign=sum(1 for x in fl if x["state"].startswith("Designed")),
    )
    snap["sections"] = {k: (v is not None and v != []) for k, v in {
        "git": g, "ledger": led, "packs": packs, "reviews": rev, "launch": launch, "progress": prog, "live": live, "waiting": waiting}.items()}
    os.makedirs(OUT_DIR, exist_ok=True)
    out = os.path.join(OUT_DIR, p["id"] + ".json")
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        json.dump(snap, f, ensure_ascii=False, indent=1)
    return out, os.path.getsize(out), snap


def write_projects(reg):
    rows = [{"id": p["id"], "name": p["name"], "creatorHubUrl": p.get("creatorHubUrl"), "creatorHubExploreUrl": p.get("creatorHubExploreUrl"), "creatorHubAudienceUrl": p.get("creatorHubAudienceUrl"), "robloxUniverseId": p.get("robloxUniverseId"),
             "robloxPlaceId": p.get("robloxPlaceId"), "trelloBoard": (p.get("trello") or {}).get("board"), "notes": p.get("notes")} for p in reg["projects"]]
    os.makedirs(OUT_DIR, exist_ok=True)
    with open(os.path.join(OUT_DIR, "projects.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump({"generatedAt": NOW.strftime("%Y-%m-%dT%H:%M:%SZ"), "projects": rows}, f, ensure_ascii=False, indent=1)


def main():
    reg = read_json(REGISTRY)
    if not reg:
        sys.exit("cannot read " + REGISTRY)
    write_projects(reg)
    want = set(sys.argv[1:])
    for p in reg["projects"]:
        if want and p["id"] not in want:
            continue
        out, size, snap = export_project(reg, p)
        led = snap["ledger"]
        print("%s -> %s (%d bytes); requirements %s; commits %s; reviews %s" % (
            p["id"], out, size, len(led["requirements"]) if led else "-",
            snap["git"]["commitsTotal"] if snap["git"] else "-",
            snap["reviews"]["totals"]["reviews"] if snap["reviews"] else "-"))
        print("  Trello links (rows with / without a card): " + ", ".join("%s %d/%d" % (k, v["withCard"], v["noCard"]) for k, v in snap["linkCoverage"].items()))


if __name__ == "__main__":
    main()
