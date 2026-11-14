# Dev Pulse: how it works

Dev Pulse is a private page (a Claude Artifact, title "Dev Pulse") that shows what work was done on a game project and whether it improves the game: requests by stage, built-not-verified, what waits on the owner, what is in flight, whether it is live, quality gates, what changed for players, lead time, launch readiness and a Game health list. Link: <https://claude.ai/artifact/2QmqgkAL5KFNcNUJuhxTf5>.

**It is a snapshot, not live.** The page cannot reach the game repo or Trello. `export.py` reads the game repo and writes one JSON file per project; that file is uploaded to the page, which shows a "taken" time at the top. Numbers are only as fresh as the last upload.

## Files in this repo

| Path | What it is |
| --- | --- |
| `export.py` | Reads each project in the registry and writes `out/<id>.json` and `out/projects.json`. Read-only on the game repo; no network; no secrets. |
| `projects.json` | The registry, one entry per game project. |
| `player-notes/<id>.json` | Plain-words sentence per requirement id (lives here, not in the game repo). |
| `build_artifact.py` | Turns `artifact/index.template.html` and `artifact/asset-urls.json` into the store documents in `artifact/store/`. |
| `artifact/` | The page template, the uploaded-file urls, and the generated store documents. |
| `out/` | Export output; regenerated, not committed. |

## Structure of the page

Front page (`#overview`): a slim header (project switcher, "as of" stamps), six headline tiles, a short "Needs you" list and six section cards. Each tile or card opens a detail view in the same page: `#progress`, `#waiting`, `#in-flight`, `#quality`, `#changes`, `#launch`, `#game-health`, plus `#about`. `#project-<id>` picks a project. The browser Back button works.

## How to refresh

Only a Claude session can finish a refresh, because uploading the files needs the Artifact tool (asset upload) and writing the page's documents needs the ArtifactData tool. The export itself is plain Python.

1. Refresh the recorded inputs in the game repo if they changed (they are not read from a live system). For board-game-hangout, in `C:\Users\danie\dev\roblox-game`: `docs/product/trello-daniel.json` (open "Daniel:" Trello cards), `docs/product/creator-hub.json` (Creator Hub numbers read by hand; no revenue numbers) and `docs/product/live-sync.json` (after a Studio-versus-git sync check). Those files are edited in the game repo, not here.
2. Run the export from this folder:

   ```bash
   python export.py            # every project
   python export.py <project-id>
   ```

   It writes `out/<project-id>.json` and `out/projects.json`.
3. Ask Claude (in any session, in this repo) to "refresh Dev Pulse". It will:
   - upload `out/projects.json` and `out/<id>.json` to the existing artifact with the Artifact tool (`action: publish`, `asset: true`, `url`, `file_path`);
   - put the new `/_blob/<id>` urls in `artifact/asset-urls.json`;
   - run `python build_artifact.py`;
   - write the generated documents in `artifact/store/` with ArtifactData (`batch`, `set`, `file_path`, each pinned with `if_version` after reading the live version). `datasets/*` take the new urls; `files/index.html` is the page and only changes if `artifact/index.template.html` changed. Do not overwrite `dash/params`: it holds the viewer's filters.
4. Open the page; the "Taken" time at the top is the new stamp. Read `data/users/me/check` (expect `passed`) and `runs` (should not exist).

## Add a project

1. Add an entry to `projects.json`: `id`, `name`, `repo` (the absolute path of the project's repo; the other paths are relative to it), and the paths of `ledger`, `progress`, `cardsDir`, `reviewsDir`, `launchChecklist`, `liveSync`, `creatorHubSnapshot`, `trelloSnapshot`; leave out anything the project does not have. `playerNotes` is the exception: it is relative to this repo (`player-notes/<id>.json`). Also add the Trello board, universe and place ids and the Creator Hub links if there are any.
2. Run `python export.py <project-id>`.
3. Upload the new file, add its url to `artifact/asset-urls.json`, run `python build_artifact.py` and write the store documents (one dataset per table per project, named `<id>__<table>`). The switcher at the top lists every project in the registry. Note: `build_artifact.py` currently opens the page on the first project in the registry.

A missing path only hides the section it feeds; the snapshot's `sections` says which are present.

## What is real and what is not

Real (from files and git): requests and stages, built-not-verified, in-flight packs, review reports and their findings, the last test total found in a review, commits per week, the launch gate list. Recorded by hand and dated: the sync check, the Trello cards, the Creator Hub overview numbers (about one daily user, so rates mean nothing yet) and the audience setting. Not available yet: D7, D30 and the other Game health numbers (Creator Hub and telemetry), mockup judge results, built dates and time to restore (needs `builtOn` and `kind` on each ledger requirement), launch gates done (the checklist has no per-gate status), and any live check of the published place.

Heuristics to know: "came back" is guessed from words in ledger notes; findings are counted from every finding row in each review (not only open ones); the player sentences come from `player-notes/<id>.json`, written from the ledger words.

## Known leftovers

The page's own "About" text (in `artifact/index.template.html`) still names the old paths `scripts/devpulse/...`. The page was left unchanged on purpose when the repo was split out; fix those three lines the next time the template is changed.
