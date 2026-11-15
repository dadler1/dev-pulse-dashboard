// Trello -> Claude Code task bridge, with acknowledgement, retry and reconciliation. Cloudflare Worker (module syntax).
//
// FAST PATH: Trello calls this Worker (webhook) when a comment is added. For an answer by an allowed person on a card that has the
//   "Needs Human" label, the Worker (1) puts a "Processing" label on the card at once, (2) fires the scheduled task.
// SAFETY NET: a cron trigger runs `scheduled` every few minutes. It retries fires that were refused (rate cap, outage), re-fires a
//   run that never replied, finds answers the webhook missed, finishes housekeeping on completed cards, and checks the webhook is alive.
//   The webhook is only the fast path: if it, Trello's delivery, or the task is down, the reconciler still gets every answer processed.
//
// IDEMPOTENCY: the unit of work is one answer = one Trello comment id. Everything here is safe to repeat:
//   * a job per comment id (KV) means a re-delivered event, or a webhook plus the catch-up scan, never fires twice for one answer;
//   * label changes ignore "already there / not there"; housekeeping only acts on a card that is complete, labelled and last replied to;
//   * a fire is retried only when it provably did not start (429, 5xx, network), or when no reply appeared after a quiet period;
//   * the task's own loop guard (newest comment is "[Claude]" -> stop) makes a duplicate run harmless.
// The Worker never posts comments on answer cards: a comment would change which comment is newest and could stop the task.
// It signals state with labels ("Processing", "Delayed") and reports problems on a separate alerts card.

const STALE_MS = 3 * 60 * 1000;        // a fired run with no reply after this is checked, then re-fired
const MAX_FIRES = 3;                   // runs started for one answer before we alert
const MAX_TRIES = 6;                   // refused attempts for one answer before we alert
const RATE_PER_HOUR = 28;              // the task allows 30 fires an hour; stay under it
const SCAN_GRACE_MS = 3 * 60 * 1000;   // the catch-up scan ignores comments newer than this: the webhook is still handling them (and KV can take a minute to show a new write at another location)
const REMIND_MS = 24 * 3600 * 1000;    // an unclaimed handoff to the game side is reminded about once a day after this age
const STUCK_MS = 7 * 24 * 3600 * 1000; // a picked-up handoff still open after this age gets one nudge a week
const SCAN_LIMIT = 10;                 // comments examined per reconcile run (stays under the subrequest cap)
const HEALTH_MS = 60 * 60 * 1000;      // webhook health check interval
const JOB_TTL = 3 * 24 * 3600;         // seconds a job record is kept

export default {
  async fetch(request, env, ctx) {
    // Self-test: GET /?diag=<DIAG_KEY> (only when the DIAG_KEY setting exists) reports which settings and calls work. No secret is shown.
    if (request.method === 'GET') {
      const u = new URL(request.url);
      if (env.DIAG_KEY && u.searchParams.get('diag') === env.DIAG_KEY) return diag(env);
    }
    // Trello checks the URL with HEAD when you register the webhook; it must answer 200.
    if (request.method === 'HEAD' || request.method === 'GET') return new Response('ok');
    if (request.method !== 'POST') return new Response('method not allowed', { status: 405 });
    const body = await request.text();
    if (!(await validSignature(request, body, env))) return new Response('bad signature', { status: 401 });
    let payload;
    try { payload = JSON.parse(body); } catch (e) { return new Response('ok'); }
    // Answer Trello at once; the work runs after the response. Errors are logged, never thrown back at Trello.
    ctx.waitUntil(onEvent(mk(env), payload).catch((e) => console.log('event error', String(e))));
    return new Response('ok');
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(reconcile(mk(env)).catch((e) => console.log('reconcile error', String(e))));
  },
};

// fetch must be called as a plain function in Workers; stored on an object and called as C.f(...) it throws "Illegal invocation".
const mk = (env, f = (...args) => fetch(...args), now = () => Date.now()) => ({ env, f, now });
const log = (...a) => console.log(...a);
const isGame = (t) => /^\s*\[game\]/i.test(String(t || ''));
const isClaude = (t) => /^\s*\[claude\]/i.test(String(t || ''));
const allowed = (env, id) => String(env.ALLOWED_MEMBERS || '').split(',').map((s) => s.trim()).filter(Boolean).includes(String(id));

// ---------- storage (Workers KV bound as STATE; without it the Worker still fires once but cannot retry or dedupe) ----------
function store(C) {
  const kv = C.env.STATE;
  if (!kv) return { get: async () => null, put: async () => {}, list: async () => [] };
  return {
    get: async (k) => { const v = await kv.get(k); if (v === null || v === undefined) return null; try { return JSON.parse(v); } catch (e) { return null; } },
    put: (k, v, ttl) => kv.put(k, JSON.stringify(v), ttl ? { expirationTtl: ttl } : undefined),
    list: async (prefix) => { const o = await kv.list({ prefix }); return o.keys.map((x) => x.name); },
  };
}
const getJob = (C, id) => store(C).get('job:' + id);
const putJob = (C, j) => store(C).put('job:' + j.id, j, JOB_TTL);

// ---------- Trello ----------
async function trello(C, method, path, query = {}) {
  const u = new URL('https://api.trello.com/1' + path);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
  try {
    return await C.f(u.toString(), { method, headers: { authorization: `OAuth oauth_consumer_key="${C.env.TRELLO_API_KEY}", oauth_token="${C.env.TRELLO_TOKEN}"` } });
  } catch (e) { log('Trello request could not be sent:', String(e)); return { ok: false, status: 0, json: async () => null, text: async () => 'could not send: ' + String(e) }; }
}
async function trelloJson(C, method, path, query) { const r = await trello(C, method, path, query); return r.ok ? r.json() : null; }
async function cardInfo(C, id) {
  const r = await trello(C, 'GET', `/cards/${id}`, { fields: 'closed,idLabels,idList,dueComplete,shortLink' });
  if (!r.ok) { log('card lookup failed for', id, 'HTTP status', r.status, '(0 = the request could not be sent; 401 = bad key or token; 404 = no such card)'); return null; }
  return r.json();
}
const comments = async (C, id) => (await trelloJson(C, 'GET', `/cards/${id}/actions`, { filter: 'commentCard', limit: 10 })) || [];
// Adding a label that is already there, or removing one that is not, is fine: both are ignored.
async function label(C, cardId, labelId, on) {
  if (!labelId) return;
  if (on) await trello(C, 'POST', `/cards/${cardId}/idLabels`, { value: labelId });
  else await trello(C, 'DELETE', `/cards/${cardId}/idLabels/${labelId}`);
}
// Claiming a card: Trello refuses (HTTP 400) to add a label the card already has, so adding "Processing" is an atomic claim that is
// checked in Trello itself, not in KV (KV is not atomic and can show a stale value for a minute at another location). Two deliveries
// of one comment, or a webhook and the scan, race for it and exactly one wins. If Trello ever accepted the repeat, this still works as before.
async function claim(C, cardId, labelId) {
  if (!labelId) return true;
  const r = await trello(C, 'POST', `/cards/${cardId}/idLabels`, { value: labelId });
  return !!(r && r.ok);
}
async function alert(C, text) {
  log('ALERT', text);
  if (!C.env.ALERT_CARD_ID) return;
  const key = 'alert:' + [...text].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const st = store(C);
  if (await st.get(key)) return;                         // the same alert at most once an hour
  await st.put(key, 1, 3600);
  await trello(C, 'POST', `/cards/${C.env.ALERT_CARD_ID}/actions/comments`, { text: '[Claude] [alert] ' + text });
}

// ---------- the answer pipeline ----------
async function onEvent(C, payload) {
  const a = payload && payload.action;
  if (!a || a.type !== 'commentCard') return skip('not a comment');
  return onComment(C, a);
}

async function onComment(C, a) {
  const card = a.data && a.data.card;
  if (!card || !card.id) return skip('no card in event');
  const text = String((a.data && a.data.text) || '');
  if (isClaude(text)) return settle(C, card.id);          // a reply: close the job and tidy up
  if (isGame(text)) return onGame(C, card.id, text, a);   // the game side reporting on a handoff card: never an answer
  if (!allowed(C.env, a.idMemberCreator)) return skip('author not allowed');
  if (await getJob(C, a.id)) return skip('duplicate event or already handled');
  const info = await cardInfo(C, card.id);
  if (!info || info.closed) return skip('card archived or unreadable');
  if (!Array.isArray(info.idLabels) || !info.idLabels.includes(C.env.LABEL_ID)) return skip('no Needs Human label');
  const job = { id: a.id, cardId: card.id, shortLink: card.shortLink || info.shortLink, answerAt: a.date, status: 'queued', fires: 0, tries: 0, lastFire: 0, nextTry: 0, created: C.now() };
  await putJob(C, job);                                   // record BEFORE acting, so a crash here is picked up by the reconciler
  const st = store(C); const idx = (await st.get('card:' + card.id)) || [];
  if (!idx.includes(job.id)) await st.put('card:' + card.id, idx.concat(job.id), JOB_TTL);
  if (!(await claim(C, card.id, C.env.PROCESSING_LABEL_ID))) return { held: 'card already claimed by another run or delivery' }; // the label is also the instant acknowledgement
  if (!C.env.STATE) return tryFire(C, job);               // no storage: cannot track per-card state, so just fire once
  return nextForCard(C, card.id);
}

async function tryFire(C, job) {
  const env = C.env, now = C.now(), st = store(C);
  const hk = 'rate:' + Math.floor(now / 3600000), used = (await st.get(hk)) || 0;
  if (used >= RATE_PER_HOUR) {                            // stay under the task's hourly cap: wait for the next hour
    job.status = 'queued'; job.nextTry = (Math.floor(now / 3600000) + 1) * 3600000 + 5000; await putJob(C, job);
    await label(C, job.cardId, env.DELAYED_LABEL_ID, true);
    return { queued: 'rate cap' };
  }
  let r = null;
  try {
    r = await C.f(`https://api.anthropic.com/v1/claude_code/routines/${env.ROUTINE_ID}/fire`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.ROUTINE_TOKEN}`, 'anthropic-beta': 'experimental-cc-routine-2026-04-01', 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ text: `card: https://trello.com/c/${job.shortLink}` }),
    });
  } catch (e) { log('fire request could not be sent:', String(e)); r = null; }
  job.tries = (job.tries || 0) + 1;
  if (r && r.ok) {
    job.status = 'fired'; job.fires = (job.fires || 0) + 1; job.lastFire = now; job.nextTry = 0;
    await st.put(hk, used + 1, 7200);
    await putJob(C, job);
    log('fired', job.shortLink, r.status);
    return { fired: r.status };
  }
  const status = r ? r.status : 0;
  job.status = 'queued';
  if (status === 429) { const ra = Number(r.headers && r.headers.get && r.headers.get('retry-after')); job.nextTry = now + (ra > 0 ? ra * 1000 : 60000); }
  else if (status >= 400 && status < 500) { job.nextTry = now + 15 * 60000; await alert(C, `The task refused a fire (HTTP ${status}) for card ${job.shortLink}. Check the fire token and task id in the Worker settings.`); }
  else job.nextTry = now + Math.min(60000 * 2 ** (job.tries - 1), 15 * 60000);   // network or 5xx: back off
  if (job.tries >= MAX_TRIES && !job.alertedTries) { job.alertedTries = true; await alert(C, `Could not start processing card ${job.shortLink} after ${job.tries} tries (last status ${status}). It keeps retrying.`); }
  await putJob(C, job);
  await label(C, job.cardId, env.DELAYED_LABEL_ID, true);
  return { queued: status };
}

// One run in flight per card, and the newest answer wins. A run reads every human comment after the last "[Claude]" reply on the card
// and answers them together, so an older answer that has not started is folded into the newest one instead of getting its own run.
// A newer answer that arrives while a run is in flight waits: if that run's reply covers it, nothing more starts; if the reply came
// before it, settle() starts the next run the moment the reply appears.
async function nextForCard(C, cardId) {
  const st = store(C), now = C.now(), jobs = [];
  for (const id of (await st.get('card:' + cardId)) || []) { const j = await getJob(C, id); if (j && j.status !== 'done' && j.status !== 'merged') jobs.push(j); }
  if (!jobs.length) return { idle: true };
  if (jobs.some((j) => j.status === 'fired' && now - j.lastFire <= STALE_MS)) return { waiting: 'a run is in flight' };
  jobs.sort((x, y) => Date.parse(y.answerAt) - Date.parse(x.answerAt));
  const [newest, ...older] = jobs;
  if (await replied(C, newest)) return settle(C, cardId);          // already answered: nothing to start
  for (const j of older) if (j.status === 'queued' || j.status === 'fired') { j.status = 'merged'; await putJob(C, j); }
  if (newest.status === 'alerted' || (newest.status === 'fired' && newest.fires >= MAX_FIRES)) return { waiting: 'alerted' };
  if (newest.status === 'queued' && newest.nextTry > now) return { waiting: 'retry not due' };
  await label(C, cardId, C.env.PROCESSING_LABEL_ID, true);          // idempotent: shows Brandon this answer is being worked on
  return tryFire(C, newest);
}

const replied = async (C, job) => (await comments(C, job.cardId)).some((c) => isClaude(c.data && c.data.text) && Date.parse(c.date) > Date.parse(job.answerAt));

// A reply has appeared: close any job it answers, then remove the working labels and finish housekeeping.
async function settle(C, cardId) {
  const st = store(C); const idx = (await st.get('card:' + cardId)) || []; const left = [];
  for (const id of idx) {
    const job = await getJob(C, id);
    if (!job || job.status === 'done' || job.status === 'merged') continue;
    if (await replied(C, job)) { job.status = 'done'; await putJob(C, job); } else left.push(id);
  }
  await st.put('card:' + cardId, left, JOB_TTL);
  if (left.length === 0) { await label(C, cardId, C.env.PROCESSING_LABEL_ID, false); await label(C, cardId, C.env.DELAYED_LABEL_ID, false); }
  else await nextForCard(C, cardId);                       // an answer arrived after that reply: start the next run now
  return housekeeping(C, cardId);
}

// A completed card that still carries the label, and whose last comment is Claude's reply, loses the label and moves to Done.
// The task does this too; doing it here as well means a run that died after replying still ends in the right state.
async function housekeeping(C, cardId) {
  const env = C.env;
  const info = await cardInfo(C, cardId);
  if (!info || info.closed || !info.dueComplete || !Array.isArray(info.idLabels) || !info.idLabels.includes(env.LABEL_ID)) return { housekeeping: 'nothing to do' };
  const cs = await comments(C, cardId);
  if (!cs.length || !isClaude(cs[0].data && cs[0].data.text)) return { housekeeping: 'not replied yet' };
  await label(C, cardId, env.LABEL_ID, false);
  if (env.DONE_LIST_ID && info.idList !== env.DONE_LIST_ID) await trello(C, 'PUT', `/cards/${cardId}`, { idList: env.DONE_LIST_ID });
  return { housekeeping: 'done' };
}

// ---------- handoffs to the game side ----------
// The processor creates a card with the "For Game Project" label for work only the game project can do. The game side reports on that
// card with comments that start "[Game]": "[Game] picked up" and "[Game] done ...". The Worker mirrors those onto labels and the
// board (labels are what the dashboard reads), and reminds when a handoff waits. Everything here is safe to repeat.
async function onGame(C, cardId, text, a) {
  const env = C.env;
  if (!env.HANDOFF_LABEL_ID) return skip('handoffs not configured');
  if (!allowed(env, a.idMemberCreator)) return skip('author not allowed');
  const info = await cardInfo(C, cardId);
  if (!info || info.closed || !Array.isArray(info.idLabels) || !info.idLabels.includes(env.HANDOFF_LABEL_ID)) return skip('not an open handoff card');
  const word = text.replace(/^\s*\[game\]\s*/i, '').toLowerCase();
  if (/^picked up\b/.test(word)) { await label(C, cardId, env.HANDOFF_PICKED_LABEL_ID, true); return { handoff: 'picked up' }; }
  if (/^done\b/.test(word)) {
    await label(C, cardId, env.HANDOFF_LABEL_ID, false); await label(C, cardId, env.HANDOFF_PICKED_LABEL_ID, false);
    await trello(C, 'PUT', `/cards/${cardId}`, { dueComplete: true, idList: env.DONE_LIST_ID || undefined });
    return { handoff: 'done' };
  }
  return { handoff: 'update' };
}

// A Trello card id starts with its creation time (seconds, hex).
const createdMs = (id) => (/^[0-9a-f]{24}$/i.test(String(id)) ? parseInt(String(id).slice(0, 8), 16) * 1000 : NaN);

async function notify(C, text) {
  const topic = C.env.NTFY_TOPIC;
  if (topic) {
    try { const r = await C.f(`https://ntfy.sh/${encodeURIComponent(topic)}`, { method: 'POST', headers: { title: 'Dev Pulse handoff' }, body: text }); if (r && r.ok) return true; } catch (e) { log('push failed', String(e)); }
    return false;
  }
  await alert(C, text); return true;                                // no push channel set: use the alerts card
}

// Hourly: remind about handoffs nobody has picked up (one reminder per card per day of age), and nudge stale picked-up ones (weekly).
async function handoffs(C) {
  const st = store(C), env = C.env;
  if (!env.BOARD_ID || !env.HANDOFF_LABEL_ID) return;
  const last = await st.get('meta:lastHandoff');
  if (last && C.now() - last < HEALTH_MS) return;
  await st.put('meta:lastHandoff', C.now(), 7200);
  const cards = await trelloJson(C, 'GET', `/boards/${env.BOARD_ID}/cards`, { filter: 'open', fields: 'name,idLabels,shortLink' });
  if (!Array.isArray(cards)) return;
  for (const c of cards) {
    if (!Array.isArray(c.idLabels) || !c.idLabels.includes(env.HANDOFF_LABEL_ID)) continue;
    const born = createdMs(c.id); if (isNaN(born)) continue;
    const age = C.now() - born, picked = env.HANDOFF_PICKED_LABEL_ID && c.idLabels.includes(env.HANDOFF_PICKED_LABEL_ID);
    const unit = picked ? STUCK_MS : REMIND_MS;
    if (age < unit) continue;
    const key = `remind:${c.id}:${picked ? 'w' : 'd'}${Math.floor(age / unit)}`;   // once per card per day (unclaimed) or week (picked up)
    if (await st.get(key)) continue;
    const days = Math.floor(age / 86400000);
    const msg = picked ? `The game side picked up "${c.name}" but it is still open after ${days} days: https://trello.com/c/${c.shortLink}` : `Nobody on the game side has picked up "${c.name}" (waiting ${days} days): https://trello.com/c/${c.shortLink}`;
    if (await notify(C, msg)) await st.put(key, 1, 8 * 86400);       // recorded after sending: a failed send is retried next hour
  }
}

// ---------- reconciler (cron) ----------
async function reconcile(C) {
  if (!C.env.STATE) return log('reconcile skipped: no STATE storage bound, so nothing can be tracked or deduplicated');
  const st = store(C);
  for (const key of await st.list('job:')) {              // 1. move every open job forward
    const job = await st.get(key);
    if (job && job.status !== 'done') await advance(C, job).catch((e) => log('advance error', String(e)));
  }
  await scan(C).catch((e) => log('scan error', String(e)));       // 2. find answers the webhook missed
  await health(C).catch((e) => log('health error', String(e)));   // 3. is the webhook still there?
  await handoffs(C).catch((e) => log('handoff error', String(e))); // 4. handoffs waiting on the game side
}

async function advance(C, job) {
  const now = C.now();
  if (job.status === 'queued' && job.nextTry <= now) {
    if (await replied(C, job)) return settle(C, job.cardId);       // someone already answered it
    return nextForCard(C, job.cardId);
  }
  if (job.status === 'fired' && now - job.lastFire > STALE_MS) {
    if (await replied(C, job)) return settle(C, job.cardId);
    if (job.fires < MAX_FIRES) { await label(C, job.cardId, C.env.DELAYED_LABEL_ID, true); return nextForCard(C, job.cardId); }
    job.status = 'alerted'; await putJob(C, job);
    await label(C, job.cardId, C.env.DELAYED_LABEL_ID, true);
    return alert(C, `Card ${job.shortLink}: ${job.fires} runs started and none replied. Look at the task's history. It will keep checking for a reply.`);
  }
  if (job.status === 'alerted' && (await replied(C, job))) return settle(C, job.cardId);
}

async function scan(C) {
  const st = store(C), env = C.env;
  if (!env.BOARD_ID) return;
  const cutoff = C.now() - SCAN_GRACE_MS;                  // the webhook gets a head start on anything newer than this
  const meta = (await st.get('meta:lastScan')) || new Date(C.now() - 15 * 60000).toISOString();
  const acts = await trelloJson(C, 'GET', `/boards/${env.BOARD_ID}/actions`, { filter: 'commentCard', since: meta, limit: 50 });
  const ripe = Array.isArray(acts) ? acts.filter((a) => Date.parse(a.date) <= cutoff) : [];
  if (!Array.isArray(acts) || !ripe.length) { if (Array.isArray(acts)) await st.put('meta:lastScan', new Date(cutoff).toISOString()); return; }
  const ordered = ripe.slice().sort((x, y) => Date.parse(x.date) - Date.parse(y.date));
  const batch = ordered.slice(0, SCAN_LIMIT); let last = meta;
  for (const a of batch) { await onComment(C, a); last = a.date; }
  // More than one batch: continue from the last one handled. Otherwise move past everything seen.
  await st.put('meta:lastScan', ordered.length > SCAN_LIMIT ? last : new Date(cutoff).toISOString());
}

async function health(C) {
  const st = store(C), env = C.env;
  if (!env.BOARD_ID || !env.CALLBACK_URL) return;
  const last = await st.get('meta:lastHealth');
  if (last && C.now() - last < HEALTH_MS) return;
  await st.put('meta:lastHealth', C.now(), 7200);
  const hooks = await trelloJson(C, 'GET', `/tokens/${env.TRELLO_TOKEN}/webhooks`);
  if (!Array.isArray(hooks)) return alert(C, 'Could not list Trello webhooks. Check the Trello token in the Worker settings.');
  const mine = hooks.find((h) => h.callbackURL === env.CALLBACK_URL);
  if (!mine) { await trello(C, 'POST', '/webhooks', { callbackURL: env.CALLBACK_URL, idModel: env.BOARD_ID, description: 'Dev Pulse processor' }); return alert(C, 'The Trello webhook was missing, so I registered it again.'); }
  if (mine.active === false) { await trello(C, 'PUT', `/webhooks/${mine.id}`, { active: true }); return alert(C, 'The Trello webhook had been switched off, so I switched it back on.'); }
}

// ---------- self-test (reports statuses and lengths, never values) ----------
async function diag(env, C = mk(env)) {
  const names = ['TRELLO_API_KEY', 'TRELLO_TOKEN', 'TRELLO_SECRET', 'ROUTINE_TOKEN', 'ROUTINE_ID', 'CALLBACK_URL', 'ALLOWED_MEMBERS', 'LABEL_ID', 'PROCESSING_LABEL_ID', 'DELAYED_LABEL_ID', 'DONE_LIST_ID', 'BOARD_ID', 'ALERT_CARD_ID', 'HANDOFF_LABEL_ID', 'HANDOFF_PICKED_LABEL_ID', 'NTFY_TOPIC'];
  const out = { note: 'Statuses and lengths only. 200 = working, 401 = bad key or token, 404 = wrong id, 0 = request could not be sent.', settings: {}, trello: {}, kv: null };
  for (const n of names) { const v = env[n]; const str = v === undefined || v === null ? '' : String(v); out.settings[n] = !str ? 'MISSING' : (str !== str.trim() ? `set, length ${str.length}, HAS A LEADING/TRAILING SPACE OR LINE BREAK` : `set, length ${str.length}`); }
  const probe = async (label, path, q) => {
    const r = await trello(C, 'GET', path, q);
    let body = ''; try { body = (await r.text()).slice(0, 120); } catch (e) {}
    out.trello[label] = { status: r.status, body: r.ok ? 'ok' : body };
    return r;
  };
  await probe('whoami (key + token)', '/members/me', { fields: 'username' });
  if (env.BOARD_ID) {
    await probe('board BOARD_ID', `/boards/${env.BOARD_ID}`, { fields: 'name' });
    const lr = await trello(C, 'GET', `/boards/${env.BOARD_ID}/labels`, { fields: 'name' });
    if (lr.ok) { const ids = (await lr.json()).map((l) => l.id); for (const n of ['LABEL_ID', 'PROCESSING_LABEL_ID', 'DELAYED_LABEL_ID', 'HANDOFF_LABEL_ID', 'HANDOFF_PICKED_LABEL_ID'].filter((k) => env[k])) out.trello['label ' + n] = ids.includes(env[n]) ? 'found on the board' : 'NOT FOUND on the board (wrong id?)'; }
  }
  if (env.ALERT_CARD_ID) await probe('alerts card ALERT_CARD_ID', `/cards/${env.ALERT_CARD_ID}`, { fields: 'name' });
  const hr = await trello(C, 'GET', `/tokens/${env.TRELLO_TOKEN}/webhooks`);
  if (hr.ok) out.trello.webhooks = (await hr.json()).map((h) => ({ callbackURLMatches: h.callbackURL === env.CALLBACK_URL, active: h.active, consecutiveFailures: h.consecutiveFailures }));
  else out.trello.webhooks = { status: hr.status };
  if (!env.STATE) out.kv = 'NOT BOUND: add a KV binding named exactly STATE';
  else { try { await env.STATE.put('diag:test', '1', { expirationTtl: 60 }); out.kv = { write: 'ok', read: (await env.STATE.get('diag:test')) === '1' ? 'ok' : 'FAILED' }; } catch (e) { out.kv = { error: String(e).slice(0, 120) }; } }
  return new Response(JSON.stringify(out, null, 2), { headers: { 'content-type': 'application/json' } });
}

function skip(why) { log('skipped:', why); return { skipped: why }; }

// Trello signs each call: base64(HMAC-SHA1(secret, body + callbackURL)) in X-Trello-Webhook.
async function validSignature(request, body, env) {
  const sent = request.headers.get('x-trello-webhook');
  if (!sent || !env.TRELLO_SECRET || !env.CALLBACK_URL) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.TRELLO_SECRET), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body + env.CALLBACK_URL));
  const expected = btoa(String.fromCharCode(...new Uint8Array(sig)));
  if (expected.length !== sent.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ sent.charCodeAt(i);
  return diff === 0;
}

// Test hook only: set globalThis.__TEST__ before importing to reach the internals. Has no effect in production.
if (globalThis.__TEST__) globalThis.__WORKER__ = { diag, mk, onEvent, reconcile, validSignature, tryFire, settle, housekeeping, nextForCard, handoffs, REMIND_MS, STUCK_MS, STALE_MS, MAX_FIRES, RATE_PER_HOUR };
