# Handoffs to the game side: the convention

Dev Pulse never edits the game repo and never touches Studio or a Roblox key. When an answer needs the game project to act, the Dev Pulse processor hands the work over on Trello. This page is what the game side (the Product owner) needs to know. It is written so it can be pasted into the game repo's charter or workflow doc.

## How a handoff arrives

A card appears in the Backlog list:

- Name starts `[Dashboard]`, followed by the ask in plain words.
- Label **For Game Project**.
- Description: `Handoff from card #N, comment <id>, answered by <person> on <date>`, then `Ask:`, `Why:` (the person's own words), `Done when:`, `Commands:` (`allowed` or `not allowed`: whether the handling session may run checks, scripts or tools, or only read and reply; the poller's headless session should follow it), `Urgency:`.

It also shows in the dashboard's **Waiting on the game side** table (live from Trello), with days waiting. If nobody picks it up within a day, Daniel gets a push reminder every day. An urgent handoff also gets a Needs Human card for a person, because only a person can start the game side.

## What the game side does

1. **Look for them.** At the start of a session, and whenever it is convenient, search the board for the label **For Game Project**.
2. **Say you started.** Comment `[Game] picked up` on the card. The Worker adds the label **Game picked up**, so the dashboard shows it as picked up and the daily reminders stop (a weekly nudge starts if it stays open for 7 days).
3. **Do the work** under the game project's own rules (the Product owner's charter, the verifier, the ledger). Dev Pulse has no say in how.
4. **Report.** Comment `[Game] done: <result>`. The Worker removes both labels, marks the card complete and moves it to Done. Any other comment starting `[Game]` is just an update and changes nothing.
5. **If you need a human decision,** create a separate card with the label **Needs Human** and a plain title (not `Daniel:`). Daniel or Brandon answer it by commenting; the Dev Pulse processor acts on that answer.

Only Daniel's and Brandon's Trello accounts count. The game side posts under Daniel's account, so every comment it writes must start with `[Game]` (or `[Claude]` if a Claude session wrote it for the dashboard). A comment with neither prefix, on a Needs Human card, is read as an answer.

## What the game side must never expect from Dev Pulse

- Dev Pulse will not message a running game session, run Studio tools, or hold a Roblox key.
- Dev Pulse reads the game repo only through the exporter (read-only text files and git history, on Daniel's computer).

## Open on the game side

- The Product owner's charter and `docs/workflow.md` still say "`Daniel: <task>`". They should now say: label a human-only card **Needs Human** and give it a plain title.
- Decide who looks for handoffs and when (the Product owner at session start is the natural owner).
