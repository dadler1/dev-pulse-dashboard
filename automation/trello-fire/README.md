# Trello to Claude bridge (draft, not deployed)

A small Cloudflare Worker. Trello calls it when something happens on the Roblox Agile Sprint Board. For a new comment by Daniel or Brandon on a card labelled "Needs Human" (and not starting `[Claude]`), it fires the "Dev Pulse Processor - Live" scheduled task, which starts a fresh cloud session that processes the card. It replaces the polling Make scenario: it reacts at once and has no credit meter.

`test.mjs` simulates Trello events and passes (`node automation/trello-fire/test.mjs`). Nothing here has been run against the real Trello or Cloudflare. Details marked *unverified* come from memory of those services' docs; check them as you go.

## What you need

| Item | Where it comes from |
| --- | --- |
| Trello API key, token and secret | trello.com/power-ups/admin: make a Power-Up (any name), generate an API key, then the token link on that page. The same page shows the secret. Read access is enough. *Unverified:* exact page layout. |
| Cloudflare account | Free tier, personal email works. *Unverified:* current free limits (I believe they are far above this workload). |
| The task's fire token | The trigger's token, regenerated. Never put it in chat or this repo. |

## Settings the Worker reads

Add each as a Worker setting. Mark the secrets as encrypted/secret.

| Name | Value | Secret? |
| --- | --- | --- |
| `TRELLO_API_KEY` | your Trello API key | yes |
| `TRELLO_TOKEN` | your Trello token | yes |
| `TRELLO_SECRET` | your Trello secret, used to check that calls really come from Trello | yes |
| `ROUTINE_TOKEN` | the task's fire token | yes |
| `ROUTINE_ID` | `trig_0144VbHFeEZfeDdwdvhD1H1z` | no |
| `LABEL_ID` | `6ae29cf4c78dfc73c3e1222e` (the "Needs Human" label) | no |
| `ALLOWED_MEMBERS` | `5fdec14aebf8fd74cdc04218,61f9d494d8d181848ea421ea` (Daniel, Brandon) | no |
| `CALLBACK_URL` | the Worker's public URL, exactly as you register it with Trello | no |

Optional: a KV namespace bound as `SEEN`. It lets the Worker ignore an event Trello delivers twice. Without it duplicates can start two sessions.

## Steps

1. Create a Worker in Cloudflare, paste `worker.mjs` as its code, and add the settings above. Note its URL.
2. Register the webhook with Trello. The board id is `6ae29cf4c78dfc73c3e11d9a`:
   ```bash
   curl -X POST "https://api.trello.com/1/webhooks/?key=$TRELLO_API_KEY&token=$TRELLO_TOKEN" \
     -d "callbackURL=$CALLBACK_URL" -d "idModel=6ae29cf4c78dfc73c3e11d9a" -d "description=Dev Pulse processor"
   ```
   Trello checks the URL first (a HEAD request), then sends every board event to it. The Worker ignores everything except comments.
3. Turn off the Make scenario so nothing fires twice.
4. Test on a card that has the label: comment on it, and check that one session starts and Claude replies. Then check that Claude's own `[Claude]` reply does not start another.

## Known limits

- **No waiting period.** Two comments a few seconds apart start two sessions at once, and both could act on the same newest comment. Fixing this properly needs a Durable Object (a timer per card). Not done.
- **Trello switches off webhooks that keep failing.** If answers stop being processed, check that the webhook still exists (`GET https://api.trello.com/1/tokens/$TRELLO_TOKEN/webhooks?key=$TRELLO_API_KEY`).
- **Every board event reaches the Worker,** not only comments. That is a lot of requests for a busy board, but each is cheap.
- **Signature and registration details are *unverified*.** The signature check follows Trello's documented scheme as I remember it (HMAC-SHA1 of body plus callback URL, base64). If real calls come back "bad signature", compare against Trello's webhook docs.
- **The fire token spends your usage.** Anyone with it can start runs. Regenerate it if it leaks.
