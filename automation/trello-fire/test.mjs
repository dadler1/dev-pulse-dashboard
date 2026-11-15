// Run: node automation/trello-fire/test.mjs   (Node 20 or newer). Simulates Trello, the task's fire endpoint, outages and a clock. No network.
import { createHmac } from 'node:crypto';
globalThis.__TEST__ = true;
await import('./worker.mjs');
const W = globalThis.__WORKER__;

const BASE_ENV = { ALLOWED_MEMBERS: 'daniel,brandon', LABEL_ID: 'NH', PROCESSING_LABEL_ID: 'PR', DELAYED_LABEL_ID: 'DL', DONE_LIST_ID: 'DONE',
  BOARD_ID: 'B1', ALERT_CARD_ID: 'ALERT', CALLBACK_URL: 'https://example.test/hook', ROUTINE_ID: 'trig_x', ROUTINE_TOKEN: 'secret',
  TRELLO_API_KEY: 'k', TRELLO_TOKEN: 't', TRELLO_SECRET: 'shh' };

// A small world: Trello cards and comments, a fire endpoint with scripted answers, a KV store and a clock.
function world({ kv = true } = {}) {
  const w = { t: 1_800_000_000_000, cards: {}, comments: {}, acts: [], hooks: [{ id: 'h0', callbackURL: BASE_ENV.CALLBACK_URL, active: true }], fires: [], pushes: [], fireQueue: [], alerts: [], created: [], puts: [], kv: new Map() };
  w.card = (id, o = {}) => { w.cards[id] = { closed: false, idLabels: ['NH'], idList: 'BACKLOG', dueComplete: false, shortLink: 'S' + id, ...o }; w.comments[id] = []; return w.cards[id]; };
  w.say = (cardId, id, text, member = 'brandon', date) => {                  // a comment lands on a card (newest first)
    const a = { id, type: 'commentCard', idMemberCreator: member, date: date || new Date(w.t).toISOString(), data: { text, card: { id: cardId, shortLink: 'S' + cardId } } };
    w.comments[cardId].unshift(a); w.acts.push(a); return a;
  };
  w.event = (a) => ({ action: a });
  w.env = { ...BASE_ENV };
  if (kv) w.env.STATE = { get: async (k) => (w.kv.has(k) ? w.kv.get(k) : null), put: async (k, v) => { w.kv.set(k, v); }, list: async ({ prefix }) => ({ keys: [...w.kv.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }) };
  const res = (status, body, headers = {}) => ({ ok: status >= 200 && status < 300, status, headers: { get: (h) => headers[h.toLowerCase()] ?? null }, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  w.f = async (url, opts = {}) => {
    const u = new URL(url), m = opts.method || 'GET', p = u.pathname.replace('/1', ''), q = u.searchParams;
    if (u.host === 'api.anthropic.com') {
      w.fires.push({ at: w.t, text: JSON.parse(opts.body).text });
      const next = w.fireQueue.shift(); if (next === 'throw') throw new Error('network');
      return next ? res(next.status, {}, next.headers || {}) : res(200, {});
    }
    if (u.host === 'ntfy.sh') { if (w.pushFail) return res(500, 'down'); w.pushes.push(String(opts.body)); return res(200, {}); }
    if (w.env.TRELLO_TOKEN === 'bad' && u.host === 'api.trello.com') return res(401, 'invalid token');
    let mm;
    if (p === '/members/me') return res(200, { username: 'x' });
    if (p === '/boards/B1') return res(200, { name: 'board' });
    if (p === '/boards/B1/labels') return res(200, [{ id: 'NH' }, { id: 'PR' }]);
    if (p === '/cards/ALERT') return res(200, { name: 'alerts' });
    if ((mm = p.match(/^\/cards\/([^/]+)$/)) && m === 'GET') return w.cards[mm[1]] ? res(200, { ...w.cards[mm[1]] }) : res(404, null);
    if ((mm = p.match(/^\/cards\/([^/]+)$/)) && m === 'PUT') { if (q.get('idList')) { w.cards[mm[1]].idList = q.get('idList'); w.puts.push(['move', mm[1], q.get('idList')]); } if (q.get('dueComplete')) w.cards[mm[1]].dueComplete = q.get('dueComplete') === 'true'; return res(200, {}); }
    if (p === '/boards/B1/cards') return res(200, Object.entries(w.cards).map(([id, c]) => ({ id, name: c.name || id, idLabels: c.idLabels, shortLink: c.shortLink })));
    if ((mm = p.match(/^\/cards\/([^/]+)\/actions$/)) && m === 'GET') return res(200, (w.comments[mm[1]] || []).slice(0, Number(q.get('limit') || 10)));
    if ((mm = p.match(/^\/cards\/([^/]+)\/actions\/comments$/)) && m === 'POST') { w.alerts.push(q.get('text')); return res(200, {}); }
    if ((mm = p.match(/^\/cards\/([^/]+)\/idLabels$/)) && m === 'POST') { const c = w.cards[mm[1]]; const v = q.get('value'); if (c.idLabels.includes(v)) return res(400, null); c.idLabels.push(v); return res(200, {}); }
    if ((mm = p.match(/^\/cards\/([^/]+)\/idLabels\/([^/]+)$/)) && m === 'DELETE') { const c = w.cards[mm[1]]; if (!c.idLabels.includes(mm[2])) return res(404, null); c.idLabels = c.idLabels.filter((x) => x !== mm[2]); return res(200, {}); }
    if (p === '/boards/B1/actions') return res(200, w.acts.filter((a) => Date.parse(a.date) >= Date.parse(q.get('since'))));
    if ((mm = p.match(/^\/tokens\/[^/]+\/webhooks$/))) return res(200, w.hooks);
    if (p === '/webhooks' && m === 'POST') { w.hooks.push({ id: 'h1', callbackURL: q.get('callbackURL'), active: true }); w.created.push('hook'); return res(200, {}); }
    if ((mm = p.match(/^\/webhooks\/([^/]+)$/)) && m === 'PUT') { w.hooks.find((h) => h.id === mm[1]).active = true; w.created.push('reactivate'); return res(200, {}); }
    return res(404, null);
  };
  w.C = () => W.mk(w.env, w.f, () => w.t);
  w.job = (id) => w.kv.get('job:' + id) && JSON.parse(w.kv.get('job:' + id));
  w.labels = (c) => w.cards[c].idLabels.slice().sort().join(',');
  return w;
}

let failed = 0;
const check = (name, cond, extra = '') => { if (!cond) failed++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  ' + extra)); };
const MIN = 60000;

// 1. The normal path: acknowledge at once, fire once, then close on the reply.
{ const w = world(); w.card('c1'); const a = w.say('c1', 'a1', 'Test done');
  await W.onEvent(w.C(), w.event(a));
  check('1a answer: Processing label added at once', w.cards.c1.idLabels.includes('PR'));
  check('1b answer: fired exactly once with the card link', w.fires.length === 1 && w.fires[0].text === 'card: https://trello.com/c/Sc1');
  check('1c job recorded as fired', w.job('a1').status === 'fired' && w.job('a1').fires === 1);
  w.t += 10000; const r = w.say('c1', 'r1', '[Claude] done'); w.cards.c1.dueComplete = true;
  await W.onEvent(w.C(), w.event(r));
  check('1d reply: job closed, Processing removed, card tidied (label gone, moved to Done)', w.job('a1').status === 'done' && !w.cards.c1.idLabels.includes('PR') && !w.cards.c1.idLabels.includes('NH') && w.cards.c1.idList === 'DONE', w.labels('c1'));
  const before = JSON.stringify(w.puts) + w.labels('c1');
  await W.settle(w.C(), 'c1'); await W.housekeeping(w.C(), 'c1');
  check('1e repeating the tidy-up changes nothing (idempotent)', JSON.stringify(w.puts) + w.labels('c1') === before); }

// 2. The same event delivered twice, and delivered by the catch-up scan as well: still one run.
{ const w = world(); w.card('c1'); const a = w.say('c1', 'a1', 'Answer');
  await W.onEvent(w.C(), w.event(a)); await W.onEvent(w.C(), w.event(a)); w.t += 20000; w.say('c1', 'r1', '[Claude] done'); w.t += 181000; await W.reconcile(w.C());
  check('2 duplicate delivery and scan: one fire', w.fires.length === 1, JSON.stringify(w.fires)); }

// 3. The task refuses with a rate limit: queue it, mark Delayed, retry after the wait, never earlier.
{ const w = world(); w.card('c1'); w.fireQueue = [{ status: 429, headers: { 'retry-after': '120' } }];
  await W.onEvent(w.C(), w.event(w.say('c1', 'a1', 'Answer')));
  check('3a refused: queued with the retry delay, Delayed label set', w.job('a1').status === 'queued' && w.job('a1').nextTry === w.t + 120000 && w.cards.c1.idLabels.includes('DL'));
  w.t += 60000; await W.reconcile(w.C()); check('3b too early: not fired again', w.fires.length === 1);
  w.t += 181000; await W.reconcile(w.C()); check('3c after the wait: fired', w.fires.length === 2 && w.job('a1').status === 'fired'); }

// 4. Outage (5xx, then a network error): backs off, recovers when the service returns.
{ const w = world(); w.card('c1'); w.fireQueue = [{ status: 503 }, 'throw'];
  await W.onEvent(w.C(), w.event(w.say('c1', 'a1', 'Answer')));
  w.t += 2 * MIN; await W.reconcile(w.C());
  w.t += 10 * MIN; await W.reconcile(w.C());
  check('4 outage then recovery: eventually fired, answered once', w.job('a1').status === 'fired' && w.fires.length === 3 && w.job('a1').tries === 3, JSON.stringify(w.job('a1'))); }

// 5. A run starts but never replies: re-fired up to the limit, then an alert, and it still closes if a reply finally appears.
{ const w = world(); w.card('c1'); await W.onEvent(w.C(), w.event(w.say('c1', 'a1', 'Answer')));
  for (let i = 0; i < 3; i++) { w.t += W.STALE_MS + 1000; await W.reconcile(w.C()); }
  check('5a no reply: re-fired up to the limit', w.fires.length === W.MAX_FIRES, String(w.fires.length));
  w.t += W.STALE_MS + 1000; await W.reconcile(w.C());
  check('5b still no reply: alert posted once, job marked alerted, Delayed label on', w.job('a1').status === 'alerted' && w.alerts.length === 1 && w.cards.c1.idLabels.includes('DL'), JSON.stringify(w.alerts));
  w.t += W.STALE_MS; await W.reconcile(w.C()); check('5c alert is not repeated', w.alerts.length === 1);
  w.say('c1', 'r1', '[Claude] here you go'); w.t += MIN; await W.reconcile(w.C());
  check('5d a late reply still closes the job and clears the labels', w.job('a1').status === 'done' && !w.cards.c1.idLabels.includes('DL') && !w.cards.c1.idLabels.includes('PR')); }

// 6. The webhook missed a comment: the catch-up scan finds it.
{ const w = world(); w.card('c1'); w.say('c1', 'a1', 'Missed answer'); await W.reconcile(w.C());
  check('6a a comment under three minutes old is left to the webhook', w.fires.length === 0); w.t += 181000; await W.reconcile(w.C());
  check('6b missed webhook: scan creates the job and fires', w.fires.length === 1 && w.job('a1').status === 'fired'); }

// 7. The hourly cap: wait for the next hour instead of being refused.
{ const w = world(); w.card('c1'); w.kv.set('rate:' + Math.floor(w.t / 3600000), JSON.stringify(W.RATE_PER_HOUR));
  await W.onEvent(w.C(), w.event(w.say('c1', 'a1', 'Answer')));
  check('7a at the cap: not fired, queued for the next hour', w.fires.length === 0 && w.job('a1').status === 'queued' && w.job('a1').nextTry > w.t);
  w.t += 3600000 + 10000; await W.reconcile(w.C()); check('7b next hour: fired', w.fires.length === 1); }

// 8. Two answers on one card in quick succession: one run in flight at a time.
{ const w = world(); w.card('c1'); await W.onEvent(w.C(), w.event(w.say('c1', 'a1', 'First')));
  await W.onEvent(w.C(), w.event(w.say('c1', 'a2', 'Second')));
  check('8a second answer waits while the first run is in flight', w.fires.length === 1 && w.job('a2').status === 'queued');
  w.t += 3 * MIN; w.say('c1', 'r1', '[Claude] handled'); await W.reconcile(w.C());
  check('8b it does not run again once Claude has already replied to it', w.job('a2').status === 'done' && w.fires.length === 1, JSON.stringify([w.job('a2'), w.fires.length])); }

// 9. A reply appears while a job is waiting to be retried: nothing more is fired.
{ const w = world(); w.card('c1'); w.fireQueue = [{ status: 429, headers: { 'retry-after': '60' } }];
  await W.onEvent(w.C(), w.event(w.say('c1', 'a1', 'Answer'))); w.t += 30000; w.say('c1', 'r1', '[Claude] handled by hand');
  w.t += 40000; await W.reconcile(w.C());
  check('9 answered meanwhile: closed without firing', w.job('a1').status === 'done' && w.fires.length === 1); }

// 10. Things that must be ignored.
{ const w = world(); w.card('c1'); w.card('c2', { idLabels: [] }); w.card('c3', { closed: true });
  await W.onEvent(w.C(), w.event(w.say('c1', 'x1', '[Claude] hello')));
  await W.onEvent(w.C(), w.event(w.say('c1', 'x2', 'hi', 'stranger')));
  await W.onEvent(w.C(), w.event(w.say('c2', 'x3', 'no label')));
  await W.onEvent(w.C(), w.event(w.say('c3', 'x4', 'archived')));
  await W.onEvent(w.C(), { action: { id: 'x5', type: 'updateCard', data: {} } });
  check('10 own comments, strangers, unlabelled, archived, other events: nothing fired', w.fires.length === 0); }

// 11. Webhook health: missing is re-created, switched off is re-activated, both alert.
{ const w = world(); w.hooks.length = 0; await W.reconcile(w.C());
  check('11a webhook missing: re-registered and alerted', w.created.includes('hook') && w.alerts.length === 1);
  const v = world(); v.hooks.length = 0; v.hooks.push({ id: 'h9', callbackURL: BASE_ENV.CALLBACK_URL, active: false }); await W.reconcile(v.C());
  check('11b webhook off: switched back on and alerted', v.created.includes('reactivate') && v.alerts.length === 1);
  const o = world(); await W.reconcile(o.C()); o.t += 10 * MIN; await W.reconcile(o.C());
  check('11c healthy webhook: left alone', o.created.length === 0 && o.alerts.length === 0); }

// 12. Without the KV store it still fires once and does not crash.
{ const w = world({ kv: false }); w.card('c1'); await W.onEvent(w.C(), w.event(w.say('c1', 'a1', 'Answer'))); await W.reconcile(w.C());
  check('12 no storage: fires once, no crash', w.fires.length === 1); }

// 13. Fire is refused for a config reason (bad token): alert at once, slow retries, no storm.
{ const w = world(); w.card('c1'); w.fireQueue = [{ status: 401 }]; await W.onEvent(w.C(), w.event(w.say('c1', 'a1', 'Answer')));
  check('13 bad fire token: alerted, next try much later', w.alerts.length === 1 && w.job('a1').nextTry >= w.t + 14 * MIN, JSON.stringify(w.alerts)); }

// 14. Signature check against Node's own HMAC-SHA1.
{ const body = '{"a":1}'; const good = createHmac('sha1', 'shh').update(body + BASE_ENV.CALLBACK_URL).digest('base64');
  const mkReq = (h) => ({ headers: { get: () => h } });
  const ok = await W.validSignature(mkReq(good), body, BASE_ENV), bad = await W.validSignature(mkReq('AAAA'), body, BASE_ENV);
  check('14 signature: valid accepted, invalid rejected', ok && !bad); }

// 15. The self-test reports problems without showing values.
{ const w = world(); w.env.DIAG_KEY = 'k'; w.env.TRELLO_TOKEN = 'bad'; w.env.TRELLO_API_KEY = ' padded ';
  const r = await W.diag(w.env, w.C()); const j = await r.json();
  check('15a self-test: a bad token shows as 401 and a padded key is flagged',
    j.trello['whoami (key + token)'].status === 401 && /SPACE/.test(j.settings.TRELLO_API_KEY), JSON.stringify(j));
  check('15b self-test: never echoes a secret value', !JSON.stringify(j).includes('shh') && !JSON.stringify(j).includes('secret'));
  const L = world(); const lj = await (await W.diag(L.env, L.C())).json();
  check('15d self-test: a label id that is not on the board is flagged', /NOT FOUND/.test(lj.trello['label DELAYED_LABEL_ID']) && /found/.test(lj.trello['label LABEL_ID']), JSON.stringify(lj.trello));
  const v = world(); const ok = await (await W.diag(v.env, v.C())).json();
  check('15c self-test: healthy setup reports 200 and a working KV', ok.trello['whoami (key + token)'].status === 200 && ok.kv.read === 'ok'); }

// 16. Two quick answers from one person on a card: the first run replies to both, so there is exactly one run and one reply.
{ const w = world(); w.card('c1');
  await W.onEvent(w.C(), w.event(w.say('c1', 'a1', 'First part')));
  w.t += 4000; await W.onEvent(w.C(), w.event(w.say('c1', 'a2', 'And the second part')));
  check('16a the second answer waits, one run in flight', w.fires.length === 1 && w.job('a2').status === 'queued');
  w.t += 10000; const r = w.say('c1', 'r1', '[Claude] handled both'); await W.onEvent(w.C(), w.event(r));
  check('16b the reply covers both answers: both closed, no second run', w.fires.length === 1 && w.job('a1').status === 'done' && w.job('a2').status === 'done' && !w.cards.c1.idLabels.includes('PR')); }

// 17. A second answer arrives after the run already read the card and replied: the next run starts the moment that reply appears.
{ const w = world(); w.card('c1');
  await W.onEvent(w.C(), w.event(w.say('c1', 'a1', 'First')));
  w.t += 9000; const r = w.say('c1', 'r1', '[Claude] handled the first');          // reply lands, its event not yet processed
  w.t += 1000; await W.onEvent(w.C(), w.event(w.say('c1', 'a2', 'Actually, also this')));
  check('17a the late answer does not start a second run while the first job is open', w.fires.length === 1);
  await W.onEvent(w.C(), w.event(r));
  check('17b the reply settles the first job and starts one run for the late answer', w.fires.length === 2 && w.job('a1').status === 'done' && w.job('a2').status === 'fired', JSON.stringify([w.fires.length, w.job('a2')])); }

// 18. The catch-up scan finds an older comment after a newer one already started a run: no second run (the observed double reply).
{ const w = world(); w.card('c1'); w.say('c1', 'a1', 'Older, missed by the webhook'); w.t += 600000;
  await W.onEvent(w.C(), w.event(w.say('c1', 'a2', 'Newer, delivered by the webhook')));
  await W.reconcile(w.C());
  check('18 older comment found by the scan while a run is in flight: still one run', w.fires.length === 1, String(w.fires.length)); }

// 19. Older answers that never started are folded into the newest one.
{ const w = world(); w.card('c1'); w.fireQueue = [{ status: 503 }];
  await W.onEvent(w.C(), w.event(w.say('c1', 'a1', 'First')));          // refused: queued with a backoff
  w.t += 1000; await W.onEvent(w.C(), w.event(w.say('c1', 'a2', 'Second')));
  check('19a the second answer is held while the card is claimed and the first is retrying', w.fires.length === 1 && w.job('a2').status === 'queued');
  w.t += 61000; await W.reconcile(w.C());
  check('19b when the retry is due, the older answer is merged into the newest: one run for both', w.fires.length === 2 && w.job('a1').status === 'merged' && w.job('a2').status === 'fired', JSON.stringify([w.fires.length, w.job('a1').status, w.job('a2').status])); }


// 20. Handoffs to the game side. Card ids carry their creation time, so make ones that are a given age.
const DAY = 86400000;
const hid = (w, ageMs, tag) => Math.floor((w.t - ageMs) / 1000).toString(16).padStart(8, '0') + tag.padEnd(16, '0');
const hworld = () => { const w = world(); w.env.HANDOFF_LABEL_ID = 'HO'; w.env.HANDOFF_PICKED_LABEL_ID = 'HP'; return w; };
{ const w = hworld(); const id = hid(w, 0, 'a'); w.card(id, { idLabels: ['HO'], name: '[Dashboard] check backups' });
  await W.onEvent(w.C(), w.event(w.say(id, 'g1', '[Game] picked up')));
  check('20a "[Game] picked up" adds the picked-up label and starts no run', w.cards[id].idLabels.includes('HP') && w.fires.length === 0);
  await W.onEvent(w.C(), w.event(w.say(id, 'g1', '[Game] picked up')));
  check('20b repeating it changes nothing', w.cards[id].idLabels.filter((x) => x === 'HP').length === 1);
  await W.onEvent(w.C(), w.event(w.say(id, 'g2', '[Game] done: fingerprint matches backups/x')));
  check('20c "[Game] done" removes both labels, completes the card and moves it to Done', !w.cards[id].idLabels.includes('HO') && !w.cards[id].idLabels.includes('HP') && w.cards[id].dueComplete === true && w.cards[id].idList === 'DONE', w.labels(id));
  await W.onEvent(w.C(), w.event(w.say(id, 'g2', '[Game] done: fingerprint matches backups/x')));
  check('20d repeating done is ignored', w.fires.length === 0); }
{ const w = hworld(); const id = hid(w, 0, 'b'); w.card(id, { idLabels: ['HO'] });
  await W.onEvent(w.C(), w.event(w.say(id, 'g1', '[Game] picked up', 'stranger')));
  check('20e a stranger\'s "[Game]" comment is ignored', !w.cards[id].idLabels.includes('HP')); }
// reminders
{ const w = hworld(); w.env.NTFY_TOPIC = 'topic1';
  const fresh = hid(w, 2 * 3600000, 'c'), old = hid(w, 2 * DAY + 3600000, 'd'), picked = hid(w, 3 * DAY, 'e'), stuck = hid(w, 8 * DAY, 'f');
  w.card(fresh, { idLabels: ['HO'], name: 'fresh' }); w.card(old, { idLabels: ['HO'], name: 'old' }); w.card(picked, { idLabels: ['HO', 'HP'], name: 'picked' }); w.card(stuck, { idLabels: ['HO', 'HP'], name: 'stuck' });
  await W.handoffs(w.C());
  check('21a reminds only about the unclaimed old one and the stale picked-up one', w.pushes.length === 2 && w.pushes.some((x) => /"old"/.test(x) && /2 days/.test(x)) && w.pushes.some((x) => /"stuck"/.test(x)), JSON.stringify(w.pushes));
  w.t += 61 * MIN; await W.handoffs(w.C());
  check('21b the same day: not reminded again', w.pushes.length === 2);
  w.t += DAY; await W.handoffs(w.C());
  check('21c a day later: reminded once more about the unclaimed one', w.pushes.filter((x) => /"old"/.test(x)).length === 2 && w.pushes.filter((x) => /"stuck"/.test(x)).length === 1, JSON.stringify(w.pushes)); }
{ const w = hworld(); w.env.NTFY_TOPIC = 'topic1'; w.pushFail = true; const old = hid(w, 3 * DAY, 'd'); w.card(old, { idLabels: ['HO'], name: 'old' });
  await W.handoffs(w.C()); check('22a push service down: nothing recorded as sent', w.pushes.length === 0);
  w.pushFail = false; w.t += 61 * MIN; await W.handoffs(w.C());
  check('22b push service back: the reminder is sent then, not lost', w.pushes.length === 1); }
{ const w = hworld(); const old = hid(w, 3 * DAY, 'd'); w.card(old, { idLabels: ['HO'], name: 'old' });
  await W.handoffs(w.C()); check('23 no push topic: the reminder goes to the alerts card', w.pushes.length === 0 && w.alerts.length === 1 && /old/.test(w.alerts[0])); }

// 24. The same comment delivered twice at the same moment (two deliveries racing): exactly one run, because only one can claim the card in Trello.
{ const w = world(); w.card('c1'); const a = w.say('c1', 'a1', 'One comment');
  await Promise.all([W.onEvent(w.C(), w.event(a)), W.onEvent(w.C(), w.event(a))]);
  check('24 two simultaneous deliveries of one comment: one fire', w.fires.length === 1, String(w.fires.length)); }
// 25. Webhook and scan both see the same comment at the same moment: one run.
{ const w = world(); w.card('c1'); const a = w.say('c1', 'a1', 'One comment'); w.t += 181000;
  await Promise.all([W.onEvent(w.C(), w.event(a)), W.reconcile(w.C())]);
  check('25 webhook and scan racing on one comment: one fire', w.fires.length === 1, String(w.fires.length)); }

console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);