// Run: node automation/trello-fire/test.mjs   (Node 20 or newer). Simulates Trello events; no network.
import { handle, validSignature } from './worker.mjs';
import { createHmac } from 'node:crypto';

const env = { ALLOWED_MEMBERS: 'daniel1,brandon1', LABEL_ID: 'LBL', TRELLO_API_KEY: 'k', TRELLO_TOKEN: 't',
  ROUTINE_ID: 'trig_x', ROUTINE_TOKEN: 'secret', TRELLO_SECRET: 'shh', CALLBACK_URL: 'https://example.test/hook' };
const seen = new Map();
env.SEEN = { get: async (k) => seen.get(k), put: async (k, v) => { seen.set(k, v); } };

let calls = [];
const fakeFetch = (labels, closed = false) => async (url, opts) => {
  calls.push(url);
  if (url.startsWith('https://api.trello.com')) return { ok: true, status: 200, json: async () => ({ closed, idLabels: labels }) };
  return { ok: true, status: 200 };
};
const ev = (over = {}) => ({ action: { id: 'a' + Math.random(), type: 'commentCard', idMemberCreator: 'daniel1',
  data: { text: 'Test done', card: { id: 'c1', shortLink: 'OBE7pddR' } }, ...over } });

let failed = 0;
async function check(name, p, labels, expectFired, closed) {
  calls = [];
  const r = await handle(p, env, fakeFetch(labels, closed));
  const fired = calls.some((u) => u.includes('/fire'));
  const ok = fired === expectFired;
  if (!ok) failed++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + '  ->  ' + JSON.stringify(r));
}

await check('good comment fires', ev(), ['LBL'], true);
await check('[Claude] comment skipped', ev({ data: { text: '[Claude] done', card: { id: 'c1', shortLink: 'X' } } }), ['LBL'], false);
await check('[claude] lowercase skipped', ev({ data: { text: '  [claude] hi', card: { id: 'c1', shortLink: 'X' } } }), ['LBL'], false);
await check('stranger skipped', ev({ idMemberCreator: 'stranger' }), ['LBL'], false);
await check('no label skipped', ev(), ['OTHER'], false);
await check('archived skipped', ev(), ['LBL'], false, true);
await check('not a comment skipped', ev({ type: 'updateCard' }), ['LBL'], false);
const dup = ev(); await check('first delivery fires', dup, ['LBL'], true); await check('duplicate delivery skipped', dup, ['LBL'], false);
await check('Brandon fires', ev({ idMemberCreator: 'brandon1' }), ['LBL'], true);

// Signature check against Node's own HMAC-SHA1.
const body = JSON.stringify(ev());
const good = createHmac('sha1', env.TRELLO_SECRET).update(body + env.CALLBACK_URL).digest('base64');
const mk = (h) => ({ headers: { get: () => h } });
const s1 = await validSignature(mk(good), body, env), s2 = await validSignature(mk('AAAA'), body, env);
console.log((s1 && !s2 ? 'PASS ' : 'FAIL ') + 'signature check (valid accepted, invalid rejected)');
if (!(s1 && !s2)) failed++;
process.exit(failed ? 1 : 0);
