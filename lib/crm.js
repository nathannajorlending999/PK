// PK CRM: the pipeline, moving people between stages, messages and notes. All of it is kept here.
const crypto = require('crypto');
const P = require('./phone');

// The stages a new copy starts with. Rename, reorder, color, add or delete them on the Pipeline page.
const START = ['Contacted', 'Follow up', 'Appointment set', 'In process', 'Closed'];

function crmRoutes({ app, h, db, texts, demo, sessions, noteText, late = () => false, scope = () => '1=1', canSee = () => true }) {
  db.run('CREATE TABLE IF NOT EXISTS msg_hide(k TEXT PRIMARY KEY, at INTEGER)'); // hidden conversations come back when they text again
  db.run('CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY, contact_id INTEGER, text TEXT, by TEXT, at INTEGER)');
  db.run('CREATE INDEX IF NOT EXISTS notes_contact ON notes(contact_id)');
  const addNote = (id, text, by = '', at = Date.now()) => db.run('INSERT INTO notes(contact_id, text, by, at) VALUES(?,?,?,?)', Number(id), String(text).slice(0, 5000), by, at);
  const newKey = () => 'l' + crypto.randomBytes(4).toString('hex');
  const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  const conf = () => { let c = db.setting('crmBoard', null); if (!c?.cols?.length) { c = { cols: [{ key: 'none', name: 'New leads', hidden: false, color: null }, ...START.map((name) => ({ key: newKey(), name, hidden: false, color: null }))] }; db.setSetting('crmBoard', c); } return c; };
  // Every tab, in your order. A stage that came in with a spreadsheet gets its own tab by itself.
  const columns = () => {
    const c = conf(), seen = db.all("SELECT DISTINCT stage FROM contacts WHERE gone=0 AND COALESCE(trim(stage),'')<>''").map((r) => r.stage); let more = false;
    for (const s of seen) if (!c.cols.some((x) => x.key !== 'none' && (same(x.name, s) || (x.was || []).some((w) => same(w, s))))) { c.cols.push({ key: newKey(), name: s.slice(0, 40), hidden: false, color: null, was: s.length > 40 ? [s] : [] }); more = true; }
    if (more) db.setSetting('crmBoard', c);
    return c.cols.map((x) => ({ ...x, local: x.key !== 'none' }));
  };
  // Which tab a person sits in. A deleted tab's people show under the first one.
  const colOf = (r, cols) => { if (!String(r.stage || '').trim()) return 'none'; const c = cols.find((x) => x.local && (same(x.name, r.stage) || (x.was || []).some((w) => same(w, r.stage)))); return c && !c.hidden ? c.key : 'none'; };
  const LAST = 'MAX(COALESCE(last_contact,0),COALESCE(said_at,0),COALESCE(mine_at,0))';
  const grpOf = (v) => (v === 'responded' ? 'responded' : null);
  const matches = (r, term, digits) => !term || `${r.first} ${r.last}`.toLowerCase().includes(term) || (r.email || '').toLowerCase().includes(term) || (digits.length >= 3 && (r.phone || '').includes(digits));
  // The Pipeline list: the clients in one tab, sorted, filtered and a page at a time.
  app.get('/api/crm/list', h((q) => {
    const cols = columns(), vis = cols.filter((c) => !c.hidden), key = vis.some((c) => c.key === q.query.key) ? q.query.key : vis[0]?.key;
    const grp = grpOf(q.query.grp), term = String(q.query.q || '').trim().toLowerCase(), digits = term.replace(/\D/g, '');
    const sort = P.SORTS.includes(q.query.sort) ? q.query.sort : 'created-new', by = P.orderBy(sort, db.all('SELECT DISTINCT zone FROM contacts WHERE zone IS NOT NULL').map((r) => r.zone)) || 'c.first COLLATE NOCASE, c.last COLLATE NOCASE, c.id';
    const rows = db.all(`SELECT c.id, c.first, c.last, c.email, c.phone, c.state, c.zone, c.tags, c.grp, c.stage, c.amt_cash, c.amt_value, c.amt_loan, c.amt_credit, c.addr, c.city, c.created_at, c.said, c.said_at, c.mine, c.mine_at, ${P.LAST_CONTACT} last_contact, (c.blocked IS NOT NULL OR c.phone IN (SELECT phone FROM dnc)) dnc FROM contacts c WHERE c.gone=0 AND ${scope(q, 'c')} ORDER BY ${by}`);
    const counts = Object.fromEntries(cols.map((c) => [c.key, 0])), out = [];
    for (const r of rows) { if ((grp && r.grp !== grp) || !matches(r, term, digits)) continue; const k = colOf(r, cols); counts[k]++; if (k === key) out.push(r); }
    const per = Math.min(500, Math.max(25, Number(q.query.per) || 50));
    return { cols: cols.map((c) => ({ ...c, n: counts[c.key] || 0 })), key, sort, total: out.length, rows: out.slice(0, per).map((r) => ({ ...r, tags: JSON.parse(r.tags || '[]'), dnc: !!r.dnc })) };
  }));
  const colFor = (key) => { const col = columns().find((x) => x.key === String(key)); if (!col) throw new Error('That tab is gone. Refresh the page.'); return col; };
  const put = (id, col) => db.run('UPDATE contacts SET stage=?, moved=CASE WHEN moved IN (\'in-process\',\'closed\') THEN NULL ELSE moved END WHERE id=?', col.key === 'none' ? '' : col.name, id);
  app.post('/api/crm/move', h((q) => { const c = db.get('SELECT id FROM contacts WHERE id=? AND gone=0', Number(q.body.id)); if (!c) throw new Error('Person not found.'); put(c.id, colFor(q.body.key)); return { ok: true }; }));
  app.post('/api/crm/move-many', h((q) => {
    const ids = (Array.isArray(q.body.ids) ? q.body.ids : []).map(Number).filter(Boolean).slice(0, 5000); if (!ids.length) throw new Error('Pick some people first.');
    const col = colFor(q.body.key); let moved = 0, failed = 0;
    db.tx(() => { for (const id of ids) { const c = db.get('SELECT * FROM contacts WHERE id=? AND gone=0', id); if (!c || !canSee(q.user, c)) { failed++; continue; } put(id, col); moved++; } });
    return { moved, failed, why: failed ? 'They are no longer in your clients.' : '' };
  }));
  // Save the tabs: names, order, colors, and which are deleted.
  app.put('/api/crm/board', h((q) => {
    const list = Array.isArray(q.body.cols) ? q.body.cols : null; if (!list?.length || list.length > 80) throw new Error('Something was off with the tabs. Refresh and try again.');
    const now = columns(), out = [];
    for (const c of list) {
      const key = String(c.key || ''), name = String(c.name || '').trim().slice(0, 40), old = now.find((x) => x.key === key); if (!name) throw new Error('Every tab needs a name.');
      if ((!old && !/^l[a-f0-9]{8}$/.test(key)) || out.some((x) => x.key === key)) continue;
      if (key !== 'none' && out.some((x) => x.key !== 'none' && same(x.name, name))) throw new Error(`Two tabs are called "${name}". Give one a different name.`);
      out.push({ key, name, hidden: key === 'none' ? false : !!c.hidden, color: /^#[0-9a-f]{6}$/i.test(c.color || '') ? c.color : null, was: old?.was || [], from: old && key !== 'none' && old.name !== name ? old.name : null });
    }
    if (!out.some((c) => c.key === 'none')) out.unshift({ key: 'none', name: now[0]?.name || 'New leads', hidden: false, color: null, was: [] });
    db.tx(() => {
      // Renamed: bring its people along. All at once, so swapping two names works.
      const people = out.filter((c) => c.from).map((c) => [c, db.all("SELECT id, stage FROM contacts WHERE COALESCE(stage,'')<>''").filter((r) => same(r.stage, c.from) || c.was.some((w) => same(w, r.stage))).map((r) => r.id)]);
      for (const [c, ids] of people) for (const id of ids) db.run('UPDATE contacts SET stage=? WHERE id=?', c.name, id);
      // Deleted for good (you added it, then removed it): its people go back to the first tab.
      for (const gone of now.filter((x) => x.key !== 'none' && !out.some((c) => c.key === x.key))) if (!out.some((c) => same(c.name, gone.name))) for (const r of db.all("SELECT id, stage FROM contacts WHERE COALESCE(stage,'')<>''")) if (same(r.stage, gone.name) || (gone.was || []).some((w) => same(w, r.stage))) db.run("UPDATE contacts SET stage='' WHERE id=?", r.id);
      db.setSetting('crmBoard', { cols: out.map(({ from, ...c }) => (from ? { ...c, was: [] } : c)) });
    });
    return { cols: columns() };
  }));
  app.post('/api/crm/column', h(() => ({ key: newKey() })));

  // ---------- Messages ----------
  const phoneOf = (q) => { const p = P.normalize('+' + String(q.params.bid || '').replace(/\D/g, '')); if (!p) throw new Error('Person not found.'); return p; };
  app.get('/api/crm/messages', h((q) => {
    const view = String(q.query.view || 'all'), term = String(q.query.q || '').trim().toLowerCase(), digits = term.replace(/\D/g, ''); let list = texts.conversations();
    if (q.user && !q.user.owner) list = list.filter((x) => canSee(q.user, x.id ? db.get('SELECT claimed_by FROM contacts WHERE id=?', x.id) : null));
    const hid = new Map(db.all('SELECT k, at FROM msg_hide').map((r) => [r.k, r.at]));
    for (const x of list) { x.key = x.bid; const at = hid.get(x.key); x.hidden = at != null && (x.in_at || 0) <= at; }
    const hidden = list.filter((x) => x.hidden).length; list = list.filter((x) => x.hidden === (view === 'hidden'));
    const unread = list.filter((x) => x.unread > 0).length;
    if (view === 'unread') list = list.filter((x) => x.unread > 0); if (view === 'read') list = list.filter((x) => !x.unread);
    if (term) list = list.filter((x) => x.name.toLowerCase().includes(term) || (digits.length >= 3 && x.phone.replace(/\D/g, '').includes(digits)));
    return { list: list.slice(0, 300), unread, hidden };
  }));
  // Someone who texted you but is not in your clients: read and answer them by phone number.
  app.get('/api/crm/messages/:bid/talk', h((q) => { const phone = phoneOf(q), stop = texts.blocked(phone); return { ...texts.talk(phone, Math.max(1, Math.floor(Number(q.query.page)) || 1)), name: P.pretty(phone), phone, zone: P.clockZones(phone, null)[0] || '', stop: stop ? "This person is on do not call or opted out, so you can't text them." : null, late: late({ phone }) }; }));
  app.post('/api/crm/messages/:bid/text', h(async (q) => { const phone = phoneOf(q), text = String(q.body.text || '').trim(); if (!text) throw new Error('Write your reply first.'); if (text.length > 1000) throw new Error('That is too long for a text.'); if (!db.get('SELECT 1 x FROM msgs WHERE phone=?', phone)) throw new Error('Person not found.'); await texts.send({ id: null, phone }, text); }));
  app.post('/api/crm/messages/hide', h((q) => {
    const k = String(q.body.key || ''); if (!/^\d{6,15}$/.test(k)) throw new Error('Not found.');
    if (q.body.hide === false) db.run('DELETE FROM msg_hide WHERE k=?', k); else db.run('INSERT INTO msg_hide(k, at) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET at=excluded.at', k, Date.now());
  }));
  app.post('/api/crm/messages/:bid/read', h((q) => { texts.read(phoneOf(q)); }));
  // Colors you gave people in Messages.
  app.get('/api/crm/colors', h(() => ({ colors: db.setting('crmColors', {}) })));
  app.put('/api/crm/colors', h((q) => { const bid = String(q.body.bid || ''), c = q.body.color; if (!/^[\w-]{1,40}$/.test(bid)) throw new Error('Not found.'); const all = db.setting('crmColors', {}); if (c && /^#[0-9a-f]{6}$/i.test(c)) all[bid] = c.toLowerCase(); else delete all[bid]; db.setSetting('crmColors', all); return { colors: all }; }));
  // New texts since you last looked, for the pop-up.
  app.get('/api/crm/pings', h((q) => {
    const since = Number(q.query.since) || Date.now();
    return { now: Date.now(), texts: db.all("SELECT id, first, last, phone, stage, said, said_at FROM contacts WHERE gone=0 AND said_at>? AND COALESCE(said_by,'text')='text' AND said IS NOT NULL ORDER BY said_at DESC LIMIT 5", since).map((r) => ({ id: r.id, name: [r.first, r.last].filter(Boolean).join(' ') || 'No name', phone: r.phone, stage: r.stage || '', text: String(r.said).slice(0, 200), at: r.said_at })) };
  }));
  // Who is calling: the client behind a phone number.
  app.get('/api/crm/who', h((q) => { const d = String(q.query.phone || '').replace(/\D/g, '').slice(-10); if (d.length !== 10) return { person: null }; const r = db.get(`SELECT id, first, last, phone, stage, state, said, amt_cash FROM contacts WHERE phone=? AND gone=0 ORDER BY id DESC`, '+1' + d); return { person: r ? { ...r, name: [r.first, r.last].filter(Boolean).join(' ') || 'No name' } : null }; }));
  // ---------- Settings ----------
  app.get('/api/crm/settings', h(() => ({ ring: !!db.setting('crmRing', false), browser: !demo })));
  app.put('/api/crm/settings', h((q) => { if ('ring' in q.body) db.setSetting('crmRing', !!q.body.ring); return { ring: !!db.setting('crmRing', false) }; }));
  // ---------- Call this tab ----------
  app.post('/api/crm/column-call', h((q) => {
    const cols = columns(), col = colFor(q.body.key), grp = grpOf(q.body.grp), days = Math.min(7, Math.max(0, Number(q.body.days) || 0));
    const rows = db.all(`SELECT id, first, last, phone, state, stage, grp, ${LAST} at FROM contacts WHERE gone=0 AND ${scope(q, 'contacts')} ORDER BY at DESC, id DESC`).filter((r) => colOf(r, cols) === col.key);
    const pick = rows.filter((r) => !grp || r.grp === grp), midnight = new Date(); midnight.setHours(0, 0, 0, 0);
    const look = sessions.look({ id: -1, people: JSON.stringify(pick.map((r) => r.id)), started_at: days ? midnight.getTime() - (days - 1) * 864e5 : Date.now() + 1 }), left = new Set(look.left);
    return { counts: { all: rows.length, responded: rows.filter((r) => r.grp === 'responded').length }, total: pick.length, ready: look.left.length, out: look.out, people: pick.filter((r) => left.has(r.id)).map((r) => ({ id: r.id, first: r.first, last: r.last, phone: r.phone, state: r.state })) };
  }));
  // ---------- Notes ----------
  const person = (id) => { const c = db.get('SELECT id FROM contacts WHERE id=?', Number(id)); if (!c) throw new Error('Person not found.'); return c; };
  // Your notes, what you typed on calls, and what the AI wrote after its calls, in one list.
  app.get('/api/crm/notes/:id', h((q) => {
    const { id } = person(q.params.id), list = db.all('SELECT id, text, by, at FROM notes WHERE contact_id=?', id);
    for (const c of db.all("SELECT id, notes, started_at FROM calls WHERE contact_id=? AND trim(COALESCE(notes,''))<>''", id)) list.push({ id: 'c' + c.id, text: c.notes, by: 'On a call', at: c.started_at });
    for (const a of db.all("SELECT * FROM ai_calls WHERE contact_id=? AND ended_at IS NOT NULL AND COALESCE(summary,'')<>''", id)) list.push({ id: 'a' + a.id, text: noteText ? noteText(a) : a.summary, by: 'AI Agent', at: a.started_at });
    return { list: list.sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 100) };
  }));
  app.post('/api/crm/notes/:id', h((q) => { const c = person(q.params.id), text = String(q.body.text || '').trim(); if (!text) throw new Error('Type a note first.'); if (text.length > 5000) throw new Error('That note is too long.'); addNote(c.id, text); }));
  return { addNote, columns };
}
module.exports = { crmRoutes, START };
