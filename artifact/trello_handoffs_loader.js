dash.loader('%%ID%%', {description: 'Turns Trello card-search answers into rows for the game side: cards labelled "For Game Project" (open, not in the Done list), with state Open or Picked up (also labelled "Game picked up"). Age is the days since the card was created.', fn: async ({answer, call, args}) => {
  const pick = (a) => { const c = a && (a.cards || a); if (!c || !Array.isArray(c.nodes)) throw new Error('Trello answered without a card list'); return c; };
  const collect = async (first, query) => {
    const out = new Map(); let c = pick(first); c.nodes.forEach((n) => { if (n && n.id) out.set(n.id, n); });
    for (let i = 0; i < 6 && c.pageInfo && c.pageInfo.hasNextPage && c.pageInfo.endCursor; i++) {
      c = pick(await call('trelloSearch', Object.assign({}, args, {query: query, cursor: c.pageInfo.endCursor}))); c.nodes.forEach((n) => { if (n && n.id) out.set(n.id, n); });
    }
    return out;
  };
  const open = await collect(answer, args.query);
  let picked = new Map();
  try { const q = 'label:"Game picked up"'; picked = await collect(await call('trelloSearch', Object.assign({}, args, {query: q})), q); } catch (e) { /* the label may not exist yet */ }
  const now = Date.now(); const rows = [];
  open.forEach((n) => {
    if (n.closed) return;
    if (n.list && /^done$/i.test(String(n.list.name || ''))) return;
    const url = String(n.url || n.webUrl || '');
    const m = /\/c\/[^/]+\/(\d+)-/.exec(url); const num = m ? Number(m[1]) : null;
    const oid = String(n.id || '').split('/').pop();
    const created = /^[0-9a-f]{24}$/i.test(oid) ? parseInt(oid.slice(0, 8), 16) * 1000 : NaN;
    const t = !isNaN(created) ? created : Date.parse(String(n.lastActivityAt || ''));
    rows.push({
      id: 'handoff-' + (num === null ? n.id : num),
      title: String(n.name || '').replace(/^\[Dashboard\]\s*/i, ''),
      state: picked.has(n.id) ? 'Picked up' : 'Open: not picked up yet',
      url: url, since: isNaN(t) ? '' : new Date(t).toISOString().slice(0, 10),
      ageDays: isNaN(t) ? null : Math.max(0, Math.floor((now - t) / 86400000))
    });
  });
  return rows;
}});
