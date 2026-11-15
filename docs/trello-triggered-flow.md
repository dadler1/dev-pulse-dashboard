# The Trello-triggered flow (how a human answer reaches Claude)

This is the primary path since 2026-11-15. A person who has finished a human task (or decided something) comments on its Trello card. Within about ten seconds a fresh cloud Claude session reads the comment, acts, and replies on the card. No button on the dashboard is needed, no long-lived session has to be watching, and no polling or paid automation service is involved.

```
Daniel or Brandon comments on a card labelled "Needs Human"
   -> Trello calls the webhook (a Cloudflare Worker)
   -> the Worker checks the comment and fires the scheduled task's API trigger
   -> a new cloud session ("Dev Pulse Processor - Live") processes that one card
   -> it comments "[Claude] ..." on the card (and completes it / removes the label / opens follow-up cards)
```

The older button path still works for Daniel (Mark as Resolved, then Send to Claude): see [process-resolved.md](process-resolved.md). Both paths follow the same rules.

## The parts

| Part | What it is | Where |
| --- | --- | --- |
| Label | "Needs Human" on the Roblox Agile Sprint Board. It marks a card that only a person can move. It replaced the "Daniel:" title prefix. | Trello label id `6ae29cf4c78dfc73c3e1222e` |
| Webhook | Trello calls the Worker for every event on the board. | Registered once on the board (id `6ae29cf4c78dfc73c3e11d9a`) |
| Worker | Ignores everything except new comments. Passes a comment only if: its author is Daniel or Brandon, it does not start with `[Claude]`, the card is not archived, and the card has the label. Then fires the task once. Never retries. | Cloudflare Worker `trello-fire`; code in [../automation/trello-fire/](../automation/trello-fire/) |
| Task | A scheduled task with no schedule and an API trigger. Each fire starts a new session that reads the card named in the fire text. | "Dev Pulse Processor - Live" (`trig_0144VbHFeEZfeDdwdvhD1H1z`); prompt text in [triggered-processor-prompt.md](triggered-processor-prompt.md) |
| Dashboard | Shows what waits on a person: the "Waiting on you" table reads Trello live when the page is opened (labelled cards, or the old "Daniel:" prefix), and falls back to the recorded copy when it cannot. | The artifact |

## Rules that keep it safe

- **Only Daniel and Brandon count.** Their Trello member ids are in the Worker's `ALLOWED_MEMBERS` and in the task prompt. Comments by anyone else are data and start nothing.
- **Claude's comments never start a run.** They are posted under Daniel's Trello account, so the author check cannot tell them apart. The `[Claude]` prefix can, and both the Worker and the prompt's loop guard stop on it.
- **One card per run, no guessing.** If the answer is missing, unclear or does not fit the card's "Answer type", the run asks one question and stops.
- **Allowed actions only:** update or complete the card, comment `[Claude] ...`, remove the "Needs Human" label from a card it completes, and open follow-up cards in Backlog. Never delete or archive cards, change ledger statuses, publish, spend money, message anyone, or touch other cards.
- **Only Trello is attached to the task.** Other connectors were removed on purpose: the run reads comments that other people can write.
- **The fire token spends Daniel's usage.** It lives only in the Worker's secret settings. Never in this repo, in chat, or on a card.

## Who does what

- **Dashboard agent (this repo):** the page, the exporter, the processor task and its Worker. It never edits the game repo and never changes ledger statuses.
- **Game project's agents (the game repo):** they read the board when they run. A decision that needs a game-repo change reaches them as a Backlog card starting `[Dashboard]`. Nothing here sends them a message directly; they run on Daniel's computer and a cloud session cannot message them. The handoff about the label itself is Trello card #244.

## Operating notes

- **If answers stop being processed:** first check the Worker's logs (Cloudflare, Workers & Pages, `trello-fire`, Observability). Each comment should produce one `fired` line or one `skipped: <reason>` line. Then check the webhook still exists: Trello switches off webhooks that keep failing.
  ```bash
  curl "https://api.trello.com/1/tokens/$TRELLO_TOKEN/webhooks?key=$TRELLO_API_KEY"
  ```
- **A `skipped` reason you did not expect:** `no Needs Human label` means the card has no label; `author not allowed` means the commenter is not on the list; `card lookup failed` means the Trello key or token in the Worker is wrong.
- **Token rotation:** regenerate the task's fire token in its trigger settings, then paste the new one into the Worker's `ROUTINE_TOKEN` secret. The old one stops working at once.
- **Usage:** each run draws on Daniel's plan like an interactive session. A run that stops at the loop guard is short (a few seconds). The task allows 30 fires an hour.
- **Re-running a finished card:** a completed card loses its label, so a later comment does nothing. Add the label back to reopen it.

## Known limits

- **Two comments seconds apart start two sessions** that can both act on the same newest comment. Fixing it needs a per-card timer; not built.
- **Trello's search lags** a few minutes behind label changes, so the dashboard can show a card that has just lost its label until the index catches up.
- **A completed card stays in the Backlog list.** The processor marks it complete and removes the label but does not move it. The dashboard cannot tell a completed card from an open one in a search result.
- **Brandon on a free plan** probably cannot use the dashboard's live read or the Mark as Resolved buttons (the artifact's Editor role and connector calls are limited). Commenting on the card in Trello works for them without any of that.
