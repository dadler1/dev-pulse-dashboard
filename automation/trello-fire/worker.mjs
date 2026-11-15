// Trello -> Claude Code scheduled task bridge. Cloudflare Worker (module syntax).
//
// Trello calls this URL when something happens on the board (a webhook). For a new comment by an
// allowed person on a card that has the "Needs Human" label, and that does not start with
// "[Claude]", it POSTs to the task's API trigger so a fresh cloud session processes the card.
// See README.md for setup. Nothing here is live until you deploy it and register the webhook.

export default {
  async fetch(request, env, ctx) {
    // Trello checks the URL with HEAD when you register the webhook; it must answer 200.
    if (request.method === 'HEAD' || request.method === 'GET') return new Response('ok');
    if (request.method !== 'POST') return new Response('method not allowed', { status: 405 });

    const body = await request.text();
    if (!(await validSignature(request, body, env))) return new Response('bad signature', { status: 401 });

    let payload;
    try { payload = JSON.parse(body); } catch (e) { return new Response('ok'); }

    // Answer Trello at once; the rest runs after the response.
    ctx.waitUntil(handle(payload, env).catch((e) => console.log('handler error', String(e))));
    return new Response('ok');
  },
};

export async function handle(payload, env, fetchFn = fetch) {
  const a = payload && payload.action;
  if (!a || a.type !== 'commentCard') return skip('not a comment');

  const text = String((a.data && a.data.text) || '');
  if (/^\s*\[claude\]/i.test(text)) return skip('comment by Claude');

  const allowed = String(env.ALLOWED_MEMBERS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!allowed.includes(String(a.idMemberCreator))) return skip('author not allowed');

  const card = a.data && a.data.card;
  if (!card || !card.id || !card.shortLink) return skip('no card in event');

  // Trello can deliver an event more than once; the trigger has no duplicate protection.
  if (env.SEEN) {
    if (await env.SEEN.get('a:' + a.id)) return skip('duplicate event');
    await env.SEEN.put('a:' + a.id, '1', { expirationTtl: 86400 });
  }

  // The comment event does not carry labels, so ask Trello for the card.
  const r = await fetchFn(`https://api.trello.com/1/cards/${card.id}?fields=closed,idLabels`, {
    headers: { authorization: `OAuth oauth_consumer_key="${env.TRELLO_API_KEY}", oauth_token="${env.TRELLO_TOKEN}"` },
  });
  if (!r.ok) return skip('card lookup failed: ' + r.status);
  const c = await r.json();
  if (c.closed) return skip('card is archived');
  if (!Array.isArray(c.idLabels) || !c.idLabels.includes(env.LABEL_ID)) return skip('no Needs Human label');

  // Fire once. No retry on failure: a retry could start a second session.
  const f = await fetchFn(`https://api.anthropic.com/v1/claude_code/routines/${env.ROUTINE_ID}/fire`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${env.ROUTINE_TOKEN}`,
      'anthropic-beta': 'experimental-cc-routine-2026-04-01',
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ text: `card: https://trello.com/c/${card.shortLink}` }),
  });
  console.log('fired', card.shortLink, 'status', f.status);
  return { fired: f.status };
}

function skip(why) { console.log('skipped:', why); return { skipped: why }; }

// Trello signs each call: base64(HMAC-SHA1(secret, body + callbackURL)) in X-Trello-Webhook.
export async function validSignature(request, body, env) {
  const sent = request.headers.get('x-trello-webhook');
  if (!sent || !env.TRELLO_SECRET || !env.CALLBACK_URL) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.TRELLO_SECRET),
    { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body + env.CALLBACK_URL));
  const expected = btoa(String.fromCharCode(...new Uint8Array(sig)));
  if (expected.length !== sent.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ sent.charCodeAt(i);
  return diff === 0;
}
