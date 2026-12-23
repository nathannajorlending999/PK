// Ghosts: people who went quiet after you asked them something. Quick Campaigns: short text follow-ups PK sends itself.
const P = require('./phone');
const { prompt, parse, isStop, namesMe, lineOf } = require('./assist');

const DAY = 864e5;
// Your last text asked them for something: a question, or a request for details.
const ASKED = /\?|\b(can you|could you|would you|need your|need you|just need|confirm|send me|let me know|what is|what's|when is|when are|how much|are you|do you|did you|is that right)\b/i;
// Their last reply was a clear no.
const SAID_NO = /^(no|nope|nah|no thanks?|no thank you|not interested)\b|\bnot interested\b|\balready (working|have|got|going|in process|closed)\b|\bchanged my mind\b|\bno longer\b|\bnot (looking|going|doing|ready)\b|\bgoing (with|elsewhere)\b|\bdecided (to|not)\b|\bwent with\b/i;
const DONE_STAGE = /closed|funded|in process|processing|dead|lost|withdrawn/i;

// Time in a place: the local date of a moment, and the moment for a local date and clock time.
const parts = (zone, t) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(t).map((x) => [x.type, x.value]));
const offset = (zone, t) => { const p = parts(zone, t); return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t / 1000) * 1000; };
function localAt(zone, from, addDays, hhmm) {
  const p = parts(zone, from), [hh, mm] = String(hhmm || '10:00').split(':').map(Number), guess = Date.UTC(+p.year, +p.month - 1, +p.day + addDays, hh || 0, mm || 0);
  return guess - offset(zone, guess);
}
const zoneOf = (c) => (c.zone || '').split('|')[0] || P.zonesFor(c.phone, c.state)[0] || 'America/New_York';
const fill = (text, c) => String(text || '').replace(/\{first\}/gi, c.first || 'there').replace(/\s+/g, ' ').trim();
const TIME = /^([01]?\d|2[0-3]):[0-5]\d$/;

function followupRoutes({ app, h, db, assist, settings, sendText, blocked, demo, enabled }) {
  for (const sql of ['CREATE TABLE IF NOT EXISTS ghost_hide(contact_id INTEGER PRIMARY KEY, until INTEGER, mine_at INTEGER)',
    'CREATE TABLE IF NOT EXISTS ghost_sugg(contact_id INTEGER PRIMARY KEY, mine_at INTEGER, text TEXT, at INTEGER)',
    'CREATE TABLE IF NOT EXISTS qcamps(id INTEGER PRIMARY KEY, name TEXT NOT NULL, steps TEXT NOT NULL, paused INTEGER DEFAULT 0, gone INTEGER DEFAULT 0, created_at INTEGER)',
    "CREATE TABLE IF NOT EXISTS qcamp_people(id INTEGER PRIMARY KEY, camp_id INTEGER NOT NULL, contact_id INTEGER NOT NULL, added_at INTEGER, step INTEGER DEFAULT 0, next_at INTEGER, state TEXT DEFAULT 'active', note TEXT, sent_at INTEGER, fails INTEGER DEFAULT 0)",
    'CREATE INDEX IF NOT EXISTS qcamp_people_due ON qcamp_people(state, next_at)',
    'CREATE TABLE IF NOT EXISTS ghost_auto(contact_id INTEGER PRIMARY KEY, said_at INTEGER, sent_at INTEGER, text TEXT)']) db.run(sql);
  // Auto follow-up: one text per silence, a set number of days after your last text. Off until you turn it on.
  const autoConf = () => ({ on: false, days: 2, ...db.setting('ghostAuto', {}) });

  // ---------- Ghosts ----------
  function ghosts(now = Date.now()) {
    const rows = db.all(`SELECT c.id, c.first, c.last, c.phone, c.stage, c.said, c.said_at, c.mine, c.mine_at, g.until, g.mine_at hid_at
      FROM contacts c LEFT JOIN ghost_hide g ON g.contact_id=c.id
      WHERE c.gone=0 AND c.said_at IS NOT NULL AND c.mine IS NOT NULL AND c.mine_at > c.said_at AND c.mine_at < ? AND c.said_at > ?
        AND COALESCE(c.said_by,'text')='text' AND NOT ${blocked}
        AND NOT EXISTS(SELECT 1 FROM qcamp_people q JOIN qcamps k ON k.id=q.camp_id WHERE q.contact_id=c.id AND q.state='active' AND k.gone=0)`, now - 3 * 36e5, now - 60 * DAY);
    return rows.filter((r) => ASKED.test(r.mine) && !DONE_STAGE.test(r.stage || '') && !isStop(r.said) && !(r.until && r.until > now) && !(r.until === null && r.hid_at && r.hid_at >= r.mine_at))
      .map((r) => { const days = Math.max(1, Math.floor((now - r.said_at) / DAY)); return { id: r.id, name: [r.first, r.last].filter(Boolean).join(' ') || 'No name', first: r.first, phone: r.phone, stage: r.stage || '', asked: r.mine, asked_at: r.mine_at, said: r.said, said_at: r.said_at, days, bucket: SAID_NO.test(String(r.said).trim()) ? 'no' : days > 7 ? 'week' : String(days) }; });
  }
  app.get('/api/ghosts', h(() => {
    const list = ghosts(), counts = {}; for (const g of list) counts[g.bucket] = (counts[g.bucket] || 0) + 1;
    const sugg = new Map(db.all('SELECT contact_id, mine_at, text FROM ghost_sugg').map((s) => [s.contact_id, s]));
    const auto = autoConf(), done = new Map(db.all('SELECT contact_id, said_at, sent_at FROM ghost_auto').map((a) => [a.contact_id, a]));
    return { list: list.map((g) => { const s = sugg.get(g.id), a = done.get(g.id), autoSent = a && a.said_at === g.said_at ? a.sent_at : null;
      return { ...g, suggestion: s && s.mine_at === g.asked_at && !namesMe(s.text, settings().agentName) ? s.text : null, auto_sent: autoSent, auto_at: auto.on && !autoSent && g.bucket !== 'no' ? g.asked_at + auto.days * DAY : null }; }), counts, ai: !!assist.model || demo, auto };
  }));
  // A follow-up for one ghost, written from their conversation. Kept until your next text, unless you ask for a new idea.
  const writing = new Map();
  async function suggest(id, fresh, now = Date.now()) {
    const g = ghosts(now).find((x) => x.id === Number(id)); if (!g) throw new Error('They are not on the Ghosts list anymore.');
    const kept = db.get('SELECT * FROM ghost_sugg WHERE contact_id=?', g.id); if (kept && kept.mine_at === g.asked_at && !fresh && !namesMe(kept.text, settings().agentName)) return kept.text;
    const plain = g.bucket === 'no' ? `Hi ${g.first || 'there'}, no pressure at all. If anything changes, I'm happy to take a quick look at your options.` : `Hi ${g.first || 'there'}, just checking back. ${/birth|income/i.test(g.asked) ? 'When you get a sec, can you confirm your date of birth and yearly income?' : 'Did you get a chance to look at my last text?'}`;
    let text = plain;
    if (assist.model && !demo) {
      const c = db.get('SELECT * FROM contacts WHERE id=?', g.id), history = (await assist.talk(c)).filter((m) => m.kind === 'text').slice(-30);
      const lines = history.map(lineOf).join('\n') || `CLIENT: ${g.said}\nME: ${g.asked}`;
      const ask = g.bucket === 'no'
        ? `They said no ${g.days} day${g.days > 1 ? 's' : ''} ago. Write one soft, friendly last check-in text that leaves the door open, with no pressure and no repeat of the same ask. Under 160 characters.`
        : `They went quiet ${g.days} day${g.days > 1 ? 's' : ''} ago after my last text (the final ME line). Write a short, friendly follow-up that gets the same thing a different way. Don't repeat my last text word for word. Under 160 characters.`;
      for (let i = 0; i < 2; i++) {
        const out = await assist.model.stream({ system: prompt({ ...settings(), notes: assist.conf?.().notes }, c, Date.now()), messages: [{ role: 'user', content: `The conversation so far, oldest first:\n${lines}\n\n${ask}${fresh ? ' Make it different from anything I already sent.' : ''} Answer as JSON with action "reply".` }], max: 400 });
        let o; try { o = parse(out.filter((b) => b.type === 'text').map((b) => b.text).join('')); } catch { continue; }
        if (o.text && !namesMe(o.text, settings().agentName)) { text = o.text; break; }
      }
    }
    db.run('INSERT INTO ghost_sugg VALUES(?,?,?,?) ON CONFLICT(contact_id) DO UPDATE SET mine_at=excluded.mine_at, text=excluded.text, at=excluded.at', g.id, g.asked_at, text, Date.now());
    return text;
  }
  app.post('/api/ghosts/:id/suggest', h(async (q) => {
    const id = Number(q.params.id); if (writing.has(id)) return { text: await writing.get(id) };
    const p = suggest(id, q.body?.fresh === true).finally(() => writing.delete(id)); writing.set(id, p); return { text: await p };
  }));
  app.put('/api/ghosts/auto', h((q) => { const c = autoConf(), on = q.body.on != null ? !!q.body.on : c.on, days = [1, 2, 3, 4, 5, 6, 7].includes(Number(q.body.days)) ? Number(q.body.days) : c.days; db.setSetting('ghostAuto', { on, days, since: on && !c.on ? Date.now() : c.since || Date.now() }); return autoConf(); }));
  // Your own wording for a ghost's follow-up: the auto follow-up sends this one.
  app.put('/api/ghosts/:id/suggest', h((q) => {
    const g = ghosts().find((x) => x.id === Number(q.params.id)), text = String(q.body.text || '').trim().slice(0, 600); if (!g) throw new Error('They are not on the Ghosts list anymore.'); if (!text) throw new Error('Write the follow-up first.');
    db.run('INSERT INTO ghost_sugg VALUES(?,?,?,?) ON CONFLICT(contact_id) DO UPDATE SET mine_at=excluded.mine_at, text=excluded.text, at=excluded.at', g.id, g.asked_at, text, Date.now()); return { ok: true };
  }));
  // Skip: off the list for 7 days. Remove: off the list until you text them again.
  app.post('/api/ghosts/:id/hide', h((q) => {
    const c = db.get('SELECT id, mine_at FROM contacts WHERE id=?', Number(q.params.id)); if (!c) throw new Error('Person not found.');
    db.run('INSERT INTO ghost_hide VALUES(?,?,?) ON CONFLICT(contact_id) DO UPDATE SET until=excluded.until, mine_at=excluded.mine_at', c.id, q.body?.remove ? null : Date.now() + 7 * DAY, c.mine_at);
    return { ok: true };
  }));

  // ---------- Quick Campaigns ----------
  const readSteps = (raw) => {
    const steps = (Array.isArray(raw) ? raw : []).slice(0, 7).map((s) => ({ time: TIME.test(String(s?.time || '')) ? String(s.time).padStart(5, '0') : '10:00', text: String(s?.text || '').trim().slice(0, 600) }));
    if (!steps.length) throw new Error('Add at least one day.'); steps.forEach((s, i) => { if (!s.text) throw new Error(`Write the text for Day ${i + 1}.`); });
    return steps;
  };
  const camp = (id) => { const k = db.get('SELECT * FROM qcamps WHERE id=? AND gone=0', Number(id)); if (!k) throw new Error('That campaign is gone. Refresh the page.'); return { ...k, steps: JSON.parse(k.steps) }; };
  const show = (k) => ({ id: k.id, name: k.name, steps: typeof k.steps === 'string' ? JSON.parse(k.steps) : k.steps, paused: !!k.paused, created_at: k.created_at, ...db.get("SELECT COUNT(*) FILTER (WHERE state='active') active, COUNT(*) FILTER (WHERE state='replied') replied, COUNT(*) FILTER (WHERE state='finished') finished, COUNT(*) total FROM qcamp_people WHERE camp_id=?", k.id) });
  app.get('/api/qcamps', h(() => ({ list: db.all('SELECT * FROM qcamps WHERE gone=0 ORDER BY created_at DESC').map(show), on: enabled() })));
  app.post('/api/qcamps', h((q) => {
    const name = String(q.body.name || '').trim().slice(0, 80); if (!name) throw new Error('Give the campaign a name.');
    const r = db.run('INSERT INTO qcamps(name, steps, created_at) VALUES(?,?,?)', name, JSON.stringify(readSteps(q.body.steps)), Date.now()); return show(camp(r.lastInsertRowid));
  }));
  app.put('/api/qcamps/:id', h((q) => {
    const k = camp(q.params.id), name = q.body.name != null ? String(q.body.name).trim().slice(0, 80) : k.name; if (!name) throw new Error('Give the campaign a name.');
    const steps = q.body.steps ? readSteps(q.body.steps) : k.steps, paused = q.body.paused != null ? (q.body.paused ? 1 : 0) : k.paused;
    db.tx(() => {
      db.run('UPDATE qcamps SET name=?, steps=?, paused=? WHERE id=?', name, JSON.stringify(steps), paused, k.id);
      // Fewer days now: anyone already past the new last day is done.
      db.run("UPDATE qcamp_people SET state='finished', next_at=NULL WHERE camp_id=? AND state='active' AND step>=?", k.id, steps.length);
      if (k.paused && !paused) for (const p of db.all("SELECT p.*, c.zone, c.phone, c.state FROM qcamp_people p JOIN contacts c ON c.id=p.contact_id WHERE p.camp_id=? AND p.state='active'", k.id)) if ((p.next_at || 0) < Date.now()) db.run('UPDATE qcamp_people SET next_at=? WHERE id=?', Date.now(), p.id);
    });
    return show(camp(k.id));
  }));
  app.delete('/api/qcamps/:id', h((q) => { const k = camp(q.params.id); db.tx(() => { db.run('UPDATE qcamps SET gone=1 WHERE id=?', k.id); db.run("UPDATE qcamp_people SET state='stopped', note='Campaign deleted', next_at=NULL WHERE camp_id=? AND state='active'", k.id); }); return { ok: true }; }));
  const STATE = { active: 'On it', replied: 'Replied', finished: 'Finished', stopped: 'Stopped', optout: 'Opted out' };
  app.get('/api/qcamps/:id/people', h((q) => {
    const k = camp(q.params.id);
    return { list: db.all('SELECT p.*, c.first, c.last FROM qcamp_people p JOIN contacts c ON c.id=p.contact_id WHERE p.camp_id=? ORDER BY p.state<>\'active\', p.added_at DESC LIMIT 500', k.id)
      .map((p) => ({ id: p.contact_id, name: [p.first, p.last].filter(Boolean).join(' ') || 'No name', state: p.state, label: p.state === 'active' ? `Day ${Math.min(p.step + 1, k.steps.length)} of ${k.steps.length}` : STATE[p.state], step: p.step, days: k.steps.length, next_at: p.state === 'active' ? p.next_at : null, sent_at: p.sent_at, note: p.note })) };
  }));
  const add = (k, c, now) => {
    if (db.get(`SELECT 1 x FROM contacts c WHERE c.id=? AND ${blocked}`, c.id)) return 'dnc';
    if (!c.phone) return 'nophone';
    if (db.get("SELECT 1 x FROM qcamp_people WHERE camp_id=? AND contact_id=? AND state='active'", k.id, c.id)) return 'already';
    db.run("UPDATE qcamp_people SET state='stopped', note='Moved to another Quick Campaign', next_at=NULL WHERE contact_id=? AND state='active'", c.id); // one Quick Campaign at a time
    const first = Math.max(now, localAt(zoneOf(c), now, 0, k.steps[0].time));
    db.run('DELETE FROM qcamp_people WHERE camp_id=? AND contact_id=?', k.id, c.id);
    db.run("INSERT INTO qcamp_people(camp_id, contact_id, added_at, step, next_at, state) VALUES(?,?,?,0,?,'active')", k.id, c.id, now, first);
    return 'added';
  };
  app.post('/api/qcamps/:id/people', h((q) => {
    const k = camp(q.params.id), ids = (Array.isArray(q.body.ids) ? q.body.ids : []).map(Number).filter(Boolean).slice(0, 2000), out = { added: 0, already: 0, dnc: 0, nophone: 0 }, now = Date.now();
    db.tx(() => { for (const id of ids) { const c = db.get('SELECT * FROM contacts WHERE id=? AND gone=0', id); if (c) out[add(k, c, now)]++; } });
    return out;
  }));
  app.delete('/api/qcamps/:id/people/:cid', h((q) => { db.run("UPDATE qcamp_people SET state='stopped', note='You took them off', next_at=NULL WHERE camp_id=? AND contact_id=? AND state='active'", Number(q.params.id), Number(q.params.cid)); return { ok: true }; }));
  // For the client panel: the Quick Campaign they are on, if any.
  app.get('/api/clients/:id/qcamp', h((q) => {
    const p = db.get("SELECT p.*, k.name, k.steps FROM qcamp_people p JOIN qcamps k ON k.id=p.camp_id WHERE p.contact_id=? AND k.gone=0 ORDER BY p.state='active' DESC, p.added_at DESC LIMIT 1", Number(q.params.id));
    if (!p) return { on: null }; const n = JSON.parse(p.steps).length;
    return { on: { id: p.camp_id, name: p.name, state: p.state, label: p.state === 'active' ? `Day ${Math.min(p.step + 1, n)} of ${n}` : STATE[p.state], next_at: p.state === 'active' ? p.next_at : null } };
  }));

  // Every minute: stop anyone who answered or opted out, and send what is due. A few at a time.
  let ticking = false;
  async function tick(now = Date.now()) {
    if (ticking || !enabled()) return; ticking = true;
    try {
      db.run(`UPDATE qcamp_people SET state='replied', next_at=NULL WHERE state='active' AND contact_id IN (SELECT id FROM contacts WHERE said_at > qcamp_people.added_at)`);
      db.run(`UPDATE qcamp_people SET state='optout', next_at=NULL WHERE state='active' AND contact_id IN (SELECT c.id FROM contacts c WHERE ${blocked})`);
      const due = db.all("SELECT p.*, k.steps, k.name FROM qcamp_people p JOIN qcamps k ON k.id=p.camp_id WHERE p.state='active' AND k.gone=0 AND k.paused=0 AND p.next_at<=? ORDER BY p.next_at LIMIT 5", now);
      for (const p of due) {
        const steps = JSON.parse(p.steps), s = steps[p.step], c = db.get('SELECT * FROM contacts WHERE id=?', p.contact_id);
        if (!s || !c || c.gone) { db.run("UPDATE qcamp_people SET state='finished', next_at=NULL WHERE id=?", p.id); continue; }
        const ok = demo || P.canCallNow(c.phone, c.state, { start: 8, end: 21, sunday: false }, now);
        if (ok !== true && !ok.ok) { db.run('UPDATE qcamp_people SET next_at=? WHERE id=?', now + 30 * 6e4, p.id); continue; } // outside texting hours or Sunday: try again later
        try { await sendText(c, fill(s.text, c)); }
        catch (e) {
          const fails = (p.fails || 0) + 1, why = String(e.message || e).slice(0, 200);
          if (/do not call|opted out|opt out/i.test(why)) db.run("UPDATE qcamp_people SET state='optout', note=?, next_at=NULL WHERE id=?", why, p.id);
          else db.run(`UPDATE qcamp_people SET fails=?, note=?, next_at=?, state=CASE WHEN ?>=4 THEN 'stopped' ELSE state END WHERE id=?`, fails, why, now + 30 * 6e4, fails, p.id);
          continue;
        }
        const next = p.step + 1;
        if (next >= steps.length) db.run("UPDATE qcamp_people SET step=?, sent_at=?, fails=0, note=NULL, state='finished', next_at=NULL WHERE id=?", next, now, p.id);
        else db.run('UPDATE qcamp_people SET step=?, sent_at=?, fails=0, note=NULL, next_at=? WHERE id=?', next, now, Math.max(now + 60 * 6e4, localAt(zoneOf(c), now, 1, steps[next].time)), p.id);
      }
    } finally { ticking = false; }
  }
  // Every minute, a few at a time: anyone quiet long enough gets their follow-up, once, during texting hours.
  let nudging = false;
  async function autoTick(now = Date.now()) {
    const a = autoConf(); if (!a.on || nudging || !enabled()) return; nudging = true;
    try {
      const done = new Map(db.all('SELECT contact_id, said_at FROM ghost_auto').map((x) => [x.contact_id, x.said_at]));
      const due = ghosts(now).filter((g) => g.bucket !== 'no' && now - g.asked_at >= a.days * DAY && g.asked_at >= (a.since || 0) - a.days * DAY - 7 * DAY && done.get(g.id) !== g.said_at).sort((x, y) => x.asked_at - y.asked_at).slice(0, 3);
      for (const g of due) {
        const c = db.get('SELECT * FROM contacts WHERE id=?', g.id), ok = demo || P.canCallNow(c.phone, c.state, { start: 9, end: 20, sunday: false }, now);
        if (ok !== true && !ok.ok) continue;
        let text; try { text = await suggest(g.id, false, now); } catch { continue; }
        db.run('INSERT INTO ghost_auto VALUES(?,?,?,?) ON CONFLICT(contact_id) DO UPDATE SET said_at=excluded.said_at, sent_at=excluded.sent_at, text=excluded.text', g.id, g.said_at, now, text); // marked first, so a lost reply never sends twice
        try { await sendText(c, text); } catch (e) { db.run('UPDATE ghost_auto SET sent_at=NULL, text=? WHERE contact_id=?', `Not sent: ${String(e.message || e).slice(0, 150)}`, g.id); }
      }
    } finally { nudging = false; }
  }
  return { tick: async (now) => { await tick(now); await autoTick(now); }, ghosts, autoTick };
}

module.exports = { followupRoutes, ASKED, SAID_NO, localAt };
