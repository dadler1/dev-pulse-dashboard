# Dev Pulse

A private dashboard (a Claude Artifact, <https://claude.ai/artifact/2QmqgkAL5KFNcNUJuhxTf5>) that shows the progress and health of game projects, and the human tasks that block them. It also runs the workflow that lets a person answer a task on Trello and have Claude act on it.

## What is live and what is a snapshot

- **Snapshot:** progress, requests, reviews, launch readiness and game health. `export.py` reads a game repo and writes JSON; a Claude session uploads it to the page. Numbers are only as fresh as the last upload.
- **Live:** the **"Waiting on you"** table. When the page is opened, it reads the Trello board in the viewer's browser (cards labelled "Needs Human", or still named "Daniel:") through that viewer's own Trello connector. If that fails or returns nothing, it shows the recorded copy and says so above the table. "Days waiting" counts from when the card was created; amber after 3 days, red after 7.

## How a human task gets answered

1. A person who can only be waited on (Daniel, Brandon) has a Trello card with the label **Needs Human**. The dashboard lists it with an **Answer on Trello** link.
2. They comment on the card from their own Trello account.
3. Trello calls a small Cloudflare Worker, which checks the comment and fires a scheduled Claude task ("Dev Pulse Processor - Live").
4. A fresh cloud session reads that one card, acts within strict rules, and replies on the card with a comment starting `[Claude]`. When it completes a card it removes the label and moves the card to Done. If the answer is missing or unclear it asks one question instead of guessing.

This takes about ten seconds and needs no button, no long-lived session and no polling. How it is wired, who may trigger it, how to operate it and its known limits: [docs/trello-triggered-flow.md](docs/trello-triggered-flow.md). The older button path (Mark as Resolved, then Send to Claude) still exists for rows with no Trello card, such as design packs: [docs/process-resolved.md](docs/process-resolved.md).

## Who does what

- **Dashboard agent (this repo):** the page, the exporter, the processor task and the Worker. It reads and writes Trello and the dashboard database. **Its only access to the game project is the exporter reading the game repo's text files and git history, read-only.** It never edits the game repo, never touches Studio or a Roblox API key, and never changes ledger statuses.
- **Game project agents (the game repo, on Daniel's computer):** they own the game. A decision that needs a game-repo change reaches them as a Backlog card starting `[Dashboard]` and labelled **For Game Project**; cloud sessions cannot message them directly. The dashboard lists these, and Daniel gets a reminder while one is unclaimed: [docs/game-handoff.md](docs/game-handoff.md).

## Repository map

| Path | What it is |
| --- | --- |
| `export.py`, `projects.json` | Reads each game project in the registry and writes `out/<id>.json`. Read-only on the game repo. |
| `artifact/index.template.html`, `trello_live_loader.js` | The page and the live Trello loader. `build_artifact.py` turns them into the store documents in `artifact/store/` (not committed). |
| `automation/trello-fire/` | The Cloudflare Worker, its tests and setup notes. |
| `docs/` | `dashboard.md` (how the page works and how to refresh), `trello-triggered-flow.md`, `process-resolved.md`, `triggered-processor-prompt.md`, `move-notes.md`. |
| `links/`, `resolved/`, `player-notes/` | Trello card links per project, items a person has confirmed, and plain-words player notes. |

## Refreshing the snapshot

```bash
python export.py        # writes out/<project-id>.json and out/projects.json
```

Then ask a Claude session to "refresh Dev Pulse": uploading the files and writing the page documents needs the Artifact and ArtifactData tools. The export reads the game repo on Daniel's computer, so a refresh is a desktop-session job. Changing the page: edit `artifact/index.template.html`, run `python build_artifact.py`, and write `artifact/store/file-index.json` to the artifact's `files/index.html` document with the current version pinned. To add a game project, add an entry with its `repo` path to `projects.json` and run the export. Full details: [docs/dashboard.md](docs/dashboard.md).

## Secrets

None are stored here. The Trello key, token and secret and the processor task's fire token live only in the Worker's secret settings in Cloudflare. Never put them in this repo, in chat, or on a card.

## Known limits

- Brandon is on a free Claude plan, so the page's live Trello read and the Mark as Resolved buttons probably do not work for them. Commenting on a labelled card in Trello works without any of that.
- Two comments seconds apart can start two sessions that act on the same comment.
- Trello's search lags a few minutes behind label changes.
