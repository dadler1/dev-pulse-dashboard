dash.loader('%%ID%%', {description: 'Turns Trello card-search answers into Waiting rows: cards named "Daniel:" or labelled "Needs Human", open and not in the Done list. Age is the days since the card was created.', fn: async ({answer, call, args}) => {
  const pick = (a) => { const c = a && (a.cards || a); if (!c || !Array.isArray(c.nodes)) throw new Error('Trello answered without a card list'); return c; };
  const all = new Map();
  const labelled = new Set(); /* search results list labels as empty, so a card found by the label search counts as labelled */
  const take = (c, lbl) => c.nodes.forEach((n) => { if (n && n.id) { all.set(n.id, n); if (lbl) labelled.add(n.id); } });
  const pages = async (first, extra, lbl) => {
    let c = pick(first); take(c, lbl);
    for (let i = 0; i < 8 && c.pageInfo && c.pageInfo.hasNextPage && c.pageInfo.endCursor; i++) {
      c = pick(await call('trelloSearch', Object.assign({}, args, extra, {cursor: c.pageInfo.endCursor}))); take(c, lbl);
    }
  };
  await pages(answer, {}, false);
  try { await pages(await call('trelloSearch', Object.assign({}, args, {query: 'label:"Needs Human"'})), {query: 'label:"Needs Human"'}, true); } catch (e) { /* the label may not exist yet */ }
  const now = Date.now();
  const rows = [];
  all.forEach((n) => {
    const name = String(n.name || '');
    const byName = /^Daniel:\s*/i.test(name);
    const byLabel = labelled.has(n.id) || Array.isArray(n.labels) && n.labels.some((l) => l && /^needs human$/i.test(String((l && l.name) || l)));
    if (!byName && !byLabel) return;
    if (n.closed) return;
    if (n.list && /^done$/i.test(String(n.list.name || ''))) return;
    const url = String(n.url || n.webUrl || '');
    const m = /\/c\/[^/]+\/(\d+)-/.exec(url);
    const num = m ? Number(m[1]) : null;
    const title = name.replace(/^Daniel:\s*/i, '');
    /* Age = time since the card was created: a Trello card id starts with its creation time (seconds, in hex). Last activity is no
       use here, since any edit (a label, a rename) resets it. Falls back to last activity if the id is not in that form. */
    const oid = String(n.id || '').split('/').pop();
    const created = /^[0-9a-f]{24}$/i.test(oid) ? parseInt(oid.slice(0, 8), 16) * 1000 : NaN;
    const t = !isNaN(created) ? created : Date.parse(String(n.lastActivityAt || ''));
    const since = isNaN(t) ? '' : new Date(t).toISOString().slice(0, 10);
    const kind = /\b(decide|decision|decisions|choose|pick)\b/i.test(title) ? 'decision' : /\b(review|approve|approval|look at|judge|audition)\b/i.test(title) ? 'approval' : 'task';
    rows.push({
      id: 'trello-' + (num === null ? n.id : num), kind: kind, title: title,
      source: 'Trello card ' + (num === null ? '' : num + ' ') + '(live)', url: url, since: since,
      ageDays: isNaN(t) ? null : Math.max(0, Math.floor((now - t) / 86400000)),
      cards: num === null ? [] : [{n: num, name: name, url: url.replace(/^(https:\/\/trello\.com\/c\/[^/]+).*$/, '$1')}],
      path: ''
    });
  });
  return rows;
}});
