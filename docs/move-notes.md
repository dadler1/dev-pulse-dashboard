# Move notes: Dev Pulse left the roblox-game repo (2026-11-14)

Dev Pulse now lives here. The game repo was only read, never changed, by this move. Its owner can clean it up when ready.

## Obsolete copies in `C:\Users\danie\dev\roblox-game`

Safe to delete there (this repo is the maintained copy):

- `scripts/devpulse/` (whole folder: `export.py`, `build_artifact.py`, `projects.json`, `player-notes.board-game-hangout.json`, `artifact/` including `index.template.html`, `asset-urls.json`, `store/`, and the generated `out/`)
- `docs/dashboard.md` (replaced by `README.md` and `docs/dashboard.md` here)

Anything in the game repo that links to those paths (docs, scripts, PO workflow notes that say `python scripts/devpulse/export.py`) should now say `python C:\Users\danie\dev\dev-pulse\export.py`. Not checked in this move.

## Inputs that STAY in the game repo and are still read by the exporter

All paths relative to `C:\Users\danie\dev\roblox-game` (registry entry `board-game-hangout`, `repo`):

- `docs/product/ledger.json`
- `docs/product/progress.md`
- `docs/cards/` (the card packs, `*.md`)
- `docs/reviews/` (the review reports, `*.md`; git history of each is also read)
- `docs/launch-checklist.md`
- `docs/product/live-sync.json`
- `docs/product/creator-hub.json`
- `docs/product/trello-daniel.json`
- the game repo's git history (commits per week, head)

`player-notes/board-game-hangout.json` is the one input that moved: it now lives in this repo (`playerNotes` in the registry resolves against this repo).

## Note

At the time of the move the game repo's working tree had uncommitted edits to `scripts/devpulse/` copies that were byte-identical to the import, so nothing newer was lost.
