# Dev Pulse: how it works

Dev Pulse is a private page (a Claude Artifact, title "Dev Pulse") that shows what work was done on a game project and whether it improves the game: requests by stage, built-not-verified, what waits on the owner, what is in flight, whether it is live, quality gates, what changed for players, lead time, launch readiness and a Game health list. Link: <https://claude.ai/artifact/2QmqgkAL5KFNcNUJuhxTf5>.

**It is mostly a snapshot, not live.** The page cannot reach the game repo. The one live part is the "Waiting on you" table: in each viewer's browser it reads the Trello board (cards labelled "Needs Human", or named "Daniel:") through that viewer's own Trello connector, and shows the recorded copy below instead if that fails or returns nothing. Brandon, on a free plan, probably sees the recorded copy. See [trello-triggered-flow.md](trello-triggered-flow.md). The rest is as follows. `export.py` reads the game repo and writes one JSON file per project; that file is uploaded to the page, which shows a "taken" time at the top. Numbers are only as fresh as the last upload.

## Files in this repo

| Path | What it is |
| --- | --- |
| `export.py` | Reads each project in the registry and writes `out/<id>.json` and `out/projects.json`. Read-only on the game repo; no network; no secrets. |
| `projects.json` | The registry, one entry per game project. |
| `links/<id>.json`, `links_from_trello.py` | Trello card links for the Ticket columns, and the script that builds that file from saved Trello reads. |
| `resolved/<id>.json` | Mirror of items Daniel has confirmed after a Resolved click; the export drops them from "Waiting on you". |
| `player-notes/<id>.json` | Plain-words sentence per requirement id (lives here, not in the game repo). |
| `build_artifact.py` | Turns `artifact/index.template.html` and `artifact/asset-urls.json` into the store documents in `artifact/store/`. |
| `artifact/` | The page template, the uploaded-file urls, and the generated store documents. |
| `out/` | Export output; regenerated, not committed. |

## Structure of the page

Front page (`#overview`): a slim header (project switcher, "as of" stamps), six headline tiles, a short "Needs you" list and six section cards. Each tile or card opens a detail view in the same page: `#progress`, `#waiting`, `#in-flight`, `#quality`, `#changes`, `#launch`, `#game-health`, plus `#about`. `#project-<id>` picks a project. The browser Back button works.

## How to refresh

Only a Claude session can finish a refresh, because uploading the files needs the Artifact tool (asset upload) and writing the page's documents needs the ArtifactData tool. The export itself is plain Python.

1. Refresh the recorded inputs in the game repo if they changed (they are not read from a live system). For board-game-hangout, in `C:\Users\danie\dev\roblox-game`: `docs/product/trello-daniel.json` (open "Daniel:" Trello cards), `docs/product/creator-hub.json` (Creator Hub numbers read by hand; no revenue numbers) and `docs/product/live-sync.json` (after a Studio-versus-git sync check). Dev Pulse only reads these files. The game project keeps them current; a Dev Pulse session never writes to the game repo.
2. Run the export from this folder:

   ```bash
   python export.py            # every project
   python export.py <project-id>
   ```

   It writes `out/<project-id>.json` and `out/projects.json`.
3. Ask Claude (in any session, in this repo) to "refresh Dev Pulse". It will first refresh `links/<id>.json` (see "Trello card links" below) and process any pending Resolved items ([process-resolved.md](process-resolved.md)), then:
   - upload `out/projects.json` and `out/<id>.json` to the existing artifact with the Artifact tool (`action: publish`, `asset: true`, `url`, `file_path`);
   - put the new `/_blob/<id>` urls in `artifact/asset-urls.json`;
   - run `python build_artifact.py`;
   - write the generated documents in `artifact/store/` with ArtifactData (`batch`, `set`, `file_path`, each pinned with `if_version` after reading the live version). `datasets/*` take the new urls; `files/index.html` is the page and only changes if `artifact/index.template.html` changed. Do not overwrite `dash/params`: it holds the viewer's filters, and never touch the `resolved` collection except as process-resolved.md says.
4. Open the page; the "Taken" time at the top is the new stamp. Read `data/users/me/check` (expect `passed`) and `runs` (should not exist).

## Trello card links

Each row that lists work has a Ticket column: `#number` links to the Trello card, or the row says "no ticket card yet" and shows the pack or report path as copyable text. The cards come from `links/<project-id>.json` (card number, name, url, and the requirement ids, pack slugs, review files and gates the card names). Keep it current in each refresh:

1. Read the project's Backlog list with `trelloReadCard` `action: list_by_list`, `listId` the Backlog list ARI (for board-game-hangout `ari:cloud:trello::list/workspace/6ae29c8cabaec82fecd99b93/6ae29cf4c78dfc73c3e11d8d`), `limit: 25`, following `pageInfo.endCursor` until `hasNextPage` is false. Never `list_by_board`. The long descriptions make big pages: the tool saves such a page to a file; a subagent can do the paging and keep the text out of the main session.
2. Run `python links_from_trello.py <project-id> <saved page file> ... --read-on <date>`. It keeps only number, name, url and the references found in names and descriptions, and writes `links/<project-id>.json`.
3. Run the export (rows are matched by requirement id, pack slug, review file name and gate id; a card that names none of those shows as "no ticket card yet", and nothing is guessed).

## The Mark as Resolved button

For each item in "Needs you" and "Waiting on you", an editor of the artifact (Daniel and Brandon) sees a **Mark as Resolved** button. The workflow, for either of them: answer on the Trello card (a comment), then press it. The page writes `resolved/<project>__<item>` in the artifact's database (status `pending`; only an editor can write there). **This only records intent, and the item never disappears.** In "Waiting on you" the row stays with its status:

1. **Resolved, waiting for Claude**: the item also shows in the "Resolved, not yet confirmed" block on the front page. **Undo** (pressed by mistake) deletes the record.
2. A Claude session processes pending records ([process-resolved.md](process-resolved.md)): it reads Daniel's or Brandon's own comment on the card (nobody else's; see process-resolved.md, "Whose answers count"), does what it asks and records a one-line account. The row shows **Done by Claude, please confirm** with that account.
3. Daniel or Brandon presses **Confirm** (status `confirmed`; the item leaves the table, and the account stays in the "Confirmed in the last 7 days" lines) or **Not done** (back to pending for Claude).
4. If the comment is unclear Claude records a question (`needs_answer`): the row shows **Claude has a question** and stays open.

Pressing the button also opens the claude.ai comment box on the list: Daniel presses **Send to Claude** there, which wakes a watching session within seconds (no polling; see [process-resolved.md](process-resolved.md), "How a session gets started"). Without that second press, processing happens in the scheduled refresh (three times a day) or when Daniel tells a session "process resolved items". The page cannot send the comment itself: this artifact only has the comment-box capability. The export drops only confirmed items (`resolved/<id>.json`, copied from the confirmed records during a refresh).

## The "Waiting on you" count

The number on the front page (tile, "See all N", the oldest-waiting days and the tile's status pill) is worked out in the page, not copied from the snapshot: the snapshot's waiting items without those confirmed in the `resolved` records, plus any in-progress item the snapshot no longer lists. It equals the number of rows in the Waiting table and drops the moment an item is confirmed, with no refresh. These cells carry no data-source mark because the page computes them from the snapshot and the shared records. The snapshot's own `waitingTotal` still drives the other facts.

## Add a project

1. Add an entry to `projects.json`: `id`, `name`, `repo` (the absolute path of the project's repo; the other paths are relative to it), and the paths of `ledger`, `progress`, `cardsDir`, `reviewsDir`, `launchChecklist`, `liveSync`, `creatorHubSnapshot`, `trelloSnapshot`; leave out anything the project does not have. `playerNotes` is the exception: it is relative to this repo (`player-notes/<id>.json`). Also add the Trello board, universe and place ids and the Creator Hub links if there are any.
2. Run `python export.py <project-id>`.
3. Upload the new file, add its url to `artifact/asset-urls.json`, run `python build_artifact.py` and write the store documents (one dataset per table per project, named `<id>__<table>`). The switcher at the top lists every project in the registry. Note: `build_artifact.py` currently opens the page on the first project in the registry.

A missing path only hides the section it feeds; the snapshot's `sections` says which are present.

## What is real and what is not

Real (from files and git): requests and stages, built-not-verified, in-flight packs, review reports and their findings, the last test total found in a review, commits per week, the launch gate list. Recorded by hand and dated: the sync check, the Trello cards, the Creator Hub overview numbers (about one daily user, so rates mean nothing yet) and the audience setting. Not available yet: D7, D30 and the other Game health numbers (Creator Hub and telemetry), mockup judge results, built dates and time to restore (needs `builtOn` and `kind` on each ledger requirement), launch gates done (the checklist has no per-gate status), and any live check of the published place.

Heuristics to know: "came back" is guessed from words in ledger notes; findings are counted from every finding row in each review (not only open ones); the player sentences come from `player-notes/<id>.json`, written from the ledger words.
