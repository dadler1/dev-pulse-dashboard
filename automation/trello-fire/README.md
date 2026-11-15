# Trello to Claude bridge

A Cloudflare Worker between Trello and the scheduled task "Dev Pulse Processor - Live". It does two jobs:

- **Fast path (webhook).** When Daniel or Brandon comments on a card labelled "Needs Human", it puts a **Processing** label on the card within about a second, then fires the task.
- **Safety net (cron, every 5 minutes).** It retries a fire that was refused, re-fires a run that never replied, finds comments the webhook missed, tidies completed cards, and checks the webhook is still alive. The webhook is only the fast path; if Trello, the network or the task is down, every answer is still processed once things recover.

`test.mjs` simulates Trello, the task's fire endpoint, outages and a clock (checks; `node automation/trello-fire/test.mjs`, Node 20 or newer). Nothing here has been run against the real services. Details marked *unverified* come from memory of those services' docs.

## What Brandon sees

| On the card | Meaning | What to do |
| --- | --- | --- |
| Label **Processing** | Your answer was received. Claude is working on it. | Nothing. A reply follows in about 15 seconds. |
| Label **Delayed** (with Processing) | The start was refused or slow. It is retrying by itself. | Nothing. No need to follow up; the reply will come, or Daniel is alerted. |
| A `[Claude] ...` comment | The reply. Both labels disappear. | Move to the next card. |

## Why it is safe to repeat (idempotent)

The unit of work is **one answer = one Trello comment id**.

- A job record per comment id means a re-delivered event, or the webhook plus the catch-up scan, never fires twice for one answer.
- A run is started again only when it provably did not start (rate limit, 5xx, network), or when no reply appeared after 3 minutes. At most 3 runs per answer, then an alert.
- One run in flight per card, newest answer wins. A second answer waits for the first run's reply and is dropped if that reply already covers it; an older answer that never started is merged into the newest.
- Labels: adding one that is there, or removing one that is not, is ignored. Housekeeping (label off, move to Done) acts only on a card that is complete, labelled, and whose last comment is Claude's reply, so repeating it changes nothing.
- The task's own guard (newest comment starts `[Claude]`, so stop) makes a duplicate run harmless.
- The Worker never posts comments on answer cards. A comment would change which comment is newest and could stop the task. It uses labels, and an alerts card.
- The hourly cap: it stays at 28 fires an hour (the task allows 30) and queues the rest for the next hour.

## Settings the Worker reads

Add each under the Worker's **Settings**, then **Variables and Secrets**. Mark the secrets.

| Name | Value | Secret? |
| --- | --- | --- |
| `TRELLO_API_KEY` | your Trello API key | yes |
| `TRELLO_TOKEN` | a Trello token with **read and write** access (see below) | yes |
| `TRELLO_SECRET` | your Trello secret, used to check calls really come from Trello | yes |
| `ROUTINE_TOKEN` | the task's fire token | yes |
| `ROUTINE_ID` | `trig_0144VbHFeEZfeDdwdvhD1H1z` | no |
| `CALLBACK_URL` | `https://trello-fire.daniel-adler-raz.workers.dev` | no |
| `ALLOWED_MEMBERS` | `5fdec14aebf8fd74cdc04218,61f9d494d8d181848ea421ea` (Daniel, Brandon) | no |
| `LABEL_ID` | `6ae29cf4c78dfc73c3e1222e` ("Needs Human") | no |
| `PROCESSING_LABEL_ID` | the id of the new "Processing" label | no |
| `DELAYED_LABEL_ID` | the id of the new "Delayed" label | no |
| `DONE_LIST_ID` | `6ae29cf4c78dfc73c3e11d91` | no |
| `BOARD_ID` | `6ae29cf4c78dfc73c3e11d9a` | no |
| `ALERT_CARD_ID` | `6af985f210a35c810d376fc1` (the "Dev Pulse alerts" card) | no |
| `HANDOFF_LABEL_ID` | the id of the "For Game Project" label (handoffs to the game side) | no |
| `HANDOFF_PICKED_LABEL_ID` | the id of the "Game picked up" label | no |
| `NTFY_TOPIC` | optional: a hard-to-guess topic name for push reminders through ntfy.sh (install the ntfy app and subscribe to it). Without it, reminders go to the alerts card. | no |
| `DIAG_KEY` | optional: any random string; turns on the self-test below | yes |

The write token: open `https://trello.com/1/authorize?expiration=never&scope=read,write&response_type=token&name=DevPulseBridge&key=YOUR_KEY`, click Allow, and use the new token. The old read-only token cannot add labels or re-register the webhook. After switching, revoke the old one.

## One-time setup in Cloudflare (labels in Trello first)

1. **Trello:** create two labels on the Roblox Agile Sprint Board named exactly `Processing` and `Delayed`. Tell me, and I will read their ids from here. Click **Watch** on the "Dev Pulse alerts" card so Trello notifies you.
2. **Storage:** in Cloudflare, create a **KV namespace** (name it `dev-pulse-state`). On the Worker, add a **binding** to it with the variable name `STATE`. *Unverified:* the exact menu names. Without it the Worker still fires once per comment, but cannot retry, dedupe or reconcile.
3. **Schedule:** on the Worker, add a **Cron Trigger** with `*/5 * * * *`.
4. **Code:** replace the Worker's code with the contents of `worker.mjs` (it has no extra exports, so it deploys as is), then add the new settings above, and deploy.
5. **Webhook:** no change. The existing registration keeps working. The Worker re-registers it itself if it ever goes missing.

## Handoffs to the game side

The processor creates cards labelled **For Game Project** for work only the game project can do ([../../docs/game-handoff.md](../../docs/game-handoff.md)). The Worker mirrors the game side's `[Game] picked up` and `[Game] done` comments onto labels, the board and the card's done state (never starting a processor run), and once an hour reminds about handoffs nobody picked up (once per card per day of age, after the first day) and nudges picked-up ones still open after 7 days (weekly). A reminder is recorded only after it is sent, so a push outage delays it and never loses it.

## Self-test

With the `DIAG_KEY` setting added, open `https://<worker>.workers.dev/?diag=<DIAG_KEY>` in a browser. It reports, for every setting, whether it is missing or has a stray space or line break (never the value), the HTTP status of each Trello call (200 working, 401 bad key or token, 404 wrong id), whether the three label ids exist on the board, the webhook's state, and whether the KV binding works. Remove `DIAG_KEY` when done to turn it off.

## Lessons from the first deploy

- **Cloudflare Workers throw "Illegal invocation" if `fetch` is stored on an object and called as `obj.f(...)`.** Every Trello and fire request failed with status 0 until `mk` wrapped it as a plain function. The simulated tests cannot catch this, so after any deploy open the self-test page and check it shows 200s.
- **A Trello webhook belongs to the token that created it.** Revoking a token deletes its webhooks; register the new one under the new token first (the Worker's hourly health check also re-registers it).
- **Cutover done:** the Worker has run on the new read+write token since 2026-11-15; the old token is revoked and `DIAG_KEY` removed.

## Limits to know

- **Several answers on one card** are folded together: one run at a time per card, and the newest answer wins. The task reads every human comment after its last reply and answers them in one reply. An answer that arrives while a run is in flight waits; if that run's reply does not cover it, the next run starts the moment the reply appears.
- **Why a duplicate run cannot start:** KV is not atomic and can show a stale value for about a minute at another location, so it cannot be the lock. The lock is Trello itself: the Worker claims a card by adding the "Processing" label, and Trello refuses to add a label the card already has (HTTP 400), so when two deliveries (or the webhook and the scan) race, exactly one wins. The catch-up scan also ignores comments under 3 minutes old, so it only ever finds answers the webhook truly missed (those wait 3 to 8 minutes).
- **The task's own cap is 30 fires an hour** (100 for the account). The Worker holds the 29th and later until the next hour.
- **Free tiers:** I believe Workers, KV and cron triggers have free allowances far above this use, but I have not verified current limits.
- **The webhook receives every board event,** not only comments. Each non-comment event is ignored in a few milliseconds.
