# Dev Pulse dashboard

A private page (a Claude Artifact, title "Dev Pulse") that shows what work was done and whether it improves the game: requests by stage, built-not-verified, what waits on Daniel, what is in flight, whether it is live, quality gates, what changed for players, lead time, launch readiness and a Game health list. Link: <https://claude.ai/artifact/2QmqgkAL5KFNcNUJuhxTf5>.

**It is a snapshot, not live.** The data lives in this repo and in Trello, which the page cannot reach. `scripts/devpulse/export.py` reads the repo and writes one JSON file per project; that file is uploaded to the page, which shows a "taken" time at the top. Numbers are only as fresh as the last upload.

## Structure

Front page (`#overview`): a slim header (project switcher, "as of" stamps), six headline tiles, a short "Needs you" list and six section cards. Each tile or card opens a detail view in the same page: `#progress`, `#waiting`, `#in-flight`, `#quality`, `#changes`, `#launch`, `#game-health`, plus `#about` (how it works). `#project-<id>` picks a project. The browser Back button works. Refreshing is unchanged.

## How to refresh

1. Refresh the two recorded inputs if they changed (they are not read from a live system):
   - `docs/product/trello-daniel.json`: the open "Daniel:" Trello cards. Re-read them (`trelloSearch`, query `Daniel:`, small limit, never a whole board) and edit the file.
   - `docs/product/creator-hub.json`: the Creator Hub numbers (retention, visits, playtime, daily users from the experience Overview; audience reach and the Select steps from Manage audience), read by hand. No revenue or sales numbers go in it.
   - `docs/product/live-sync.json`: edit after a Studio-versus-git sync check (date, result, published yes/no/not confirmed).
2. Run the export:

   ```bash
   python scripts/devpulse/export.py
   ```

   It writes `scripts/devpulse/out/<project-id>.json` and `out/projects.json` (the two uploaded files; `out/` is not committed, it is regenerated).
3. Ask Claude (in any session) to "refresh Dev Pulse": it uploads the files with the Artifact tool (`action: publish`, `asset: true`, `url`, `file_path`), puts the new `/_blob/<id>` urls in `scripts/devpulse/artifact/asset-urls.json`, runs `python scripts/devpulse/build_artifact.py`, and writes the documents in `scripts/devpulse/artifact/store/` to the artifact with `ArtifactData` (`batch`, `set`, `file_path`). The page itself changes only if `artifact/index.template.html` changed.
4. Open the page; the "Taken" time at the top is the new stamp.

## What is real and what is not

Real (from files and git): requests and stages, built-not-verified, in-flight packs, review reports and their findings, the last test total found in a review, commits per week, the launch gate list. Recorded by hand and dated: the sync check and the Trello cards. Recorded by hand and dated: the Creator Hub overview numbers (about one daily user, so rates mean nothing yet) and the audience setting. Not available yet: D7, D30 and the other Game health numbers (Creator Hub and telemetry), mockup judge results, built dates and time to restore (needs `builtOn` and `kind` on each ledger requirement), launch gates done (the checklist has no per-gate status), and any live check of the published place.

Heuristics to know: "came back" is guessed from words in ledger notes; findings are counted from every finding row in each review (not only open ones); the player sentences are written in `scripts/devpulse/player-notes.<project>.json` from the ledger words.

## Add a project

1. Add an entry to `scripts/devpulse/projects.json` (id, name, `repo` path, and the paths of `ledger`, `progress`, `cardsDir`, `reviewsDir`, `launchChecklist`, `liveSync`, `trelloSnapshot`, `playerNotes`; leave out anything the project does not have; Trello board, universe and place ids, Creator Hub link).
2. Run `python scripts/devpulse/export.py <project-id>`.
3. Upload the new file, add its url to `asset-urls.json`, run `build_artifact.py`, and write the store documents (the script creates one dataset per table per project, `<id>__<table>`). The switcher at the top lists every project in the registry.

Files: `scripts/devpulse/` (`projects.json`, `export.py`, `build_artifact.py`, `artifact/index.template.html`, `player-notes.*.json`), `docs/product/live-sync.json`, `docs/product/trello-daniel.json`.
