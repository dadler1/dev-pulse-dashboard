# Dev Pulse

A private dashboard (a Claude Artifact, <https://claude.ai/artifact/2QmqgkAL5KFNcNUJuhxTf5>) that shows the progress and health of game projects. Most of it is a **snapshot, not live**: `export.py` reads a game repo and writes JSON, and a Claude session uploads it to the page. The exception is the "Waiting on you" table, which reads Trello live when the page is opened (and falls back to the snapshot).

Quick start:

```bash
python export.py        # writes out/<project-id>.json and out/projects.json
```

Then ask Claude to "refresh Dev Pulse" (the upload and the page documents need the Artifact and ArtifactData tools, which only a Claude session has). To add a game project, add an entry with its `repo` path to `projects.json` and run the export.

**How a human answer reaches Claude (primary path):** a person comments on a Trello card labelled "Needs Human"; within about ten seconds a cloud session reads it, acts, and replies `[Claude] ...` on the card. No dashboard button is needed. See [docs/trello-triggered-flow.md](docs/trello-triggered-flow.md).

Two things on the page beyond the numbers:

- **Mark as Resolved button** (editors only) on each "Needs you" item: Daniel writes his answer as a comment on the item's Trello card, then presses Mark as Resolved. That saves a record in the artifact's database; the row stays in "Waiting on you" with its status ("Resolved, waiting for Claude" with an Undo, then "Done by Claude, please confirm" with what was done, then Confirm or Not done). The page then opens the comment box; pressing **Send to Claude** there wakes a watching Claude session within seconds (no polling), which reads his comment and acts. **Until that second press the click only records his intent**; otherwise the scheduled refresh (three times a day) or a "process resolved items" message picks it up. The item leaves only when he confirms. Procedure: [docs/process-resolved.md](docs/process-resolved.md).
- **Ticket links**: rows that list work link to their Trello card; rows with no card say "no ticket card yet" and show the pack or report path. The card links live in `links/<project-id>.json`, built by `links_from_trello.py` from a recorded read of the Backlog list. The scheduled refresh keeps that file current (see docs/dashboard.md, "Trello card links").

Full details: [docs/dashboard.md](docs/dashboard.md). What moved out of the game repo: [docs/move-notes.md](docs/move-notes.md). The exporter only reads the game repo; never edit it from here.
