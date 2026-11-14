# Dev Pulse

A private dashboard (a Claude Artifact, <https://claude.ai/artifact/2QmqgkAL5KFNcNUJuhxTf5>) that shows the progress and health of game projects. It is a **snapshot, not live**: `export.py` reads a game repo and writes JSON, and a Claude session uploads it to the page.

Quick start:

```bash
python export.py        # writes out/<project-id>.json and out/projects.json
```

Then ask Claude to "refresh Dev Pulse" (the upload and the page documents need the Artifact and ArtifactData tools, which only a Claude session has). To add a game project, add an entry with its `repo` path to `projects.json` and run the export.

Full details: [docs/dashboard.md](docs/dashboard.md). What moved out of the game repo: [docs/move-notes.md](docs/move-notes.md). The exporter only reads the game repo; never edit it from here.
