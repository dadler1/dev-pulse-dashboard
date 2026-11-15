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
| Worker | Fast path: for a comment by Daniel or Brandon on a labelled, unarchived card that does not start `[Claude]`, it puts a **Processing** label on the card at once and fires the task. Safety net: every 5 minutes a cron trigger retries refused fires, re-fires a run that never replied, finds comments the webhook missed, tidies completed cards and checks the webhook is alive. See [Delivery guarantees](#delivery-guarantees). | Cloudflare Worker `trello-fire`; code and setup in [../automation/trello-fire/](../automation/trello-fire/) |
| Task | A scheduled task with no schedule and an API trigger. Each fire starts a new session that reads the card named in the fire text. | "Dev Pulse Processor - Live" (`trig_0144VbHFeEZfeDdwdvhD1H1z`); prompt text in [triggered-processor-prompt.md](triggered-processor-prompt.md) |
| Dashboard | Shows what waits on a person: the "Waiting on you" table reads Trello live when the page is opened (labelled cards, or the old "Daniel:" prefix), and falls back to the recorded copy when it cannot. | The artifact |

## Delivery guarantees

Brandon should never have to follow up. Every answer gets one of three things, with no action from them:

- **Processing** label within about a second: it was received.
- **A `[Claude]` reply** in about 15 seconds: it was handled. Both labels disappear.
- **Delayed** label: the start was refused or slow and it is retrying. If a card is still unanswered after 3 runs, an alert comment appears on the "Dev Pulse alerts" card (watch it), and the retries continue.

Several answers on one card in a row are answered together: the processor reads every human comment after its last reply as one answer, and the Worker runs one session per card at a time, newest answer wins.

The work is idempotent: the unit is one answer (one Trello comment id), so repeating any step, from a re-delivered webhook to a re-fired run, changes nothing the second time. The processor checks before it writes and posts its reply last, because that reply is what the Worker watches for. Full details and the setup are in [../automation/trello-fire/README.md](../automation/trello-fire/README.md).

## Handing work to the game side

When an answer needs the game project (a game-repo change, a check against the place backups), the processor creates a Backlog card `[Dashboard] <ask>` labelled **For Game Project** and links it in its reply. The game side comments `[Game] picked up` and `[Game] done: <result>`; the Worker turns those into labels and the card's state. The dashboard's "Waiting on the game side" table shows each handoff live, and Daniel gets a push reminder daily while one is unclaimed. The full convention, written for the game side: [game-handoff.md](game-handoff.md).

## Rules that keep it safe

- **Only Daniel and Brandon count.** Their Trello member ids are in the Worker's `ALLOWED_MEMBERS` and in the task prompt. Comments by anyone else are data and start nothing.
- **Claude's comments never start a run.** They are posted under Daniel's Trello account, so the author check cannot tell them apart. The `[Claude]` prefix can, and both the Worker and the prompt's loop guard stop on it.
- **One card per run, no guessing.** If the answer is missing, unclear or does not fit the card's "Answer type", the run asks one question and stops.
- **Allowed actions only:** update or complete the card, comment `[Claude] ...`, remove the "Needs Human" label from a card it completes and move that card to the Done list, and open follow-up cards in Backlog. Never delete or archive cards, change ledger statuses, publish, spend money, message anyone, or touch other cards.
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
- **Re-running a finished card:** a completed card loses its label and moves to Done, so a later comment does nothing. Move it back and add the label to reopen it.

## Known limits

- **Two answers seconds apart on one card** are queued so only one run is in flight, but the storage is not atomic, so a rare double fire is possible. The processor's check-before-write steps and its loop guard make that harmless.
- **Trello's search lags** a few minutes behind label changes, so the dashboard can show a card that has just lost its label until the index catches up.
- **Brandon on a free plan** probably cannot use the dashboard's live read or the Mark as Resolved buttons (the artifact's Editor role and connector calls are limited). Commenting on the card in Trello works for them without any of that.
