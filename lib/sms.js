// SMS Blast: one text to the people you picked, sent one at a time from your Twilio number.
const { APP } = require('./brand');
const { canCallNow, stateOfNumber } = require('./phone');
const { skipTest } = require('./engine');
const DAY = 864e5, MAX = 600;

// The characters a plain text can hold. Anything else (emoji, some symbols) makes every part shorter.
const PLAIN = new Set("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑܧ¿abcdefghijklmnopqrstuvwxyzäöñüà");
const WIDE = new Set('^{}\\[~]|€');
function parts(text) {
  let n = 0;
  for (const ch of text) { if (PLAIN.has(ch)) n++; else if (WIDE.has(ch)) n += 2; else { const u = text.length; return { length: u, parts: Math.ceil(u / (u <= 70 ? 70 : 67)) || 1, fancy: true }; } }
  return { length: n, parts: Math.ceil(n / (n <= 160 ? 160 : 153)) || 1, fancy: false };
}
// Curly quotes and long dashes from a phone or Word would quietly double the cost.
const tidy = (s) => String(s || '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/ /g, ' ').replace(/\r\n?/g, '\n').trim();
const nice = (s) => { const t = String(s || '').trim(); return t && (t === t.toUpperCase() || t === t.toLowerCase()) ? t.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) : t; };
function fill(message, c, s) {
  const v = { first: nice(c.first) || 'there', last: nice(c.last), city: nice(c.city) || 'your area', me: s.agentName, company: s.company };
  return tidy(message.replace(/\{(first|last|city|me|company)\}/gi, (_, k) => v[k.toLowerCase()] || '')).replace(/[ \t]{2,}/g, ' ').replace(/ +([,.!?])/g, '$1');
}
function ready(message, file) {
  const m = tidy(message); if (!m && !file) throw new Error('Write your message first.');
  if (m.length > MAX) throw new Error(`That message is too long. Keep it under ${MAX} letters.`);
  const odd = m.match(/\{[^}]*\}?/g)?.find((x) => !/^\{(first|last|city|me|company)\}$/i.test(x)); if (odd) throw new Error(`"${odd}" is not something ${APP} can fill in. Use the buttons above the message.`);
  return m;
}

class Blast {
  constructor({ db, engine, settings, send, ignoreHours, gap = 2000, now = Date.now }) {
    Object.assign(this, { db, engine, settings, send, ignoreHours, gap, now });
    db.raw.exec(`CREATE TABLE IF NOT EXISTS blasts(id INTEGER PRIMARY KEY, created_at INTEGER, message TEXT, state TEXT, note TEXT);
      CREATE TABLE IF NOT EXISTS texts(id INTEGER PRIMARY KEY, blast_id INTEGER, contact_id INTEGER, phone TEXT, name TEXT, state TEXT, why TEXT, body TEXT, at INTEGER);
      CREATE INDEX IF NOT EXISTS texts_blast ON texts(blast_id, state); CREATE INDEX IF NOT EXISTS texts_phone ON texts(phone, at);`);
    if (!db.all('PRAGMA table_info(blasts)').some((c) => c.name === 'mine')) db.raw.exec('ALTER TABLE blasts ADD COLUMN mine INTEGER DEFAULT 0'); // 1 = a test to your own phone
    if (!db.all('PRAGMA table_info(blasts)').some((c) => c.name === 'file')) db.raw.exec('ALTER TABLE blasts ADD COLUMN file TEXT; ALTER TABLE blasts ADD COLUMN file_name TEXT');
    if (!db.all('PRAGMA table_info(blasts)').some((c) => c.name === 'again')) db.raw.exec('ALTER TABLE blasts ADD COLUMN again INTEGER DEFAULT 0');
    // If PK restarted mid-text we can't know whether it went out, so it is never sent twice.
    db.run("UPDATE texts SET state='unsure', why=? WHERE state='sending'", `${APP} restarted while sending`);
  }
  watch() { this.t ||= setInterval(() => this.tick(), this.gap); this.t.unref?.(); }
  current() { return this.db.get("SELECT * FROM blasts WHERE state IN ('running','paused') ORDER BY id DESC LIMIT 1"); }
  hours(c) { return this.ignoreHours ? { ok: true } : canCallNow(c.phone, c.state, this.engine.hours(), this.now()); }
  // Why someone can't be texted at all, or null.
  cannot(c, again) { // again: one person, and you said yes to texting them twice in a day
    const states = this.db.setting('states', []);
    if (!c || c.gone) return 'no longer in your list';
    if (!c.phone) return 'without a working number';
    if (c.blocked || this.db.get('SELECT 1 x FROM dnc WHERE phone=?', c.phone) || this.db.get('SELECT 1 x FROM contacts WHERE phone=? AND blocked IS NOT NULL AND (gone=0 OR removed=1)', c.phone)) return 'on do not call or opted out';
    if (skipTest(this.db)(c)) return 'on your leave-alone list';
    if (states.length && !states.includes(c.state || stateOfNumber(c.phone))) return 'in states not on your list';
    if (!again && this.db.get("SELECT 1 x FROM texts WHERE phone=? AND at>? AND state IN ('sent','unsure','sending')", c.phone, this.now() - DAY)) return 'already texted in the last day';
    if (!this.ignoreHours && this.hours(c).why === 'unknown location') return 'in an unknown time zone';
    return null;
  }
  sort(ids, again) {
    again = again === true && ids.length === 1;
    const go = [], skipped = {}, seen = new Set(); let later = 0;
    for (const id of ids) {
      const c = this.db.get('SELECT * FROM contacts WHERE id=?', id), why = this.cannot(c, again) || (seen.has(c.phone) ? 'with the same number as someone else' : null);
      if (why) { skipped[why] = (skipped[why] || 0) + 1; continue; }
      seen.add(c.phone); go.push(c); if (!this.hours(c).ok) later++;
    }
    return { go, later, skipped: Object.entries(skipped).map(([why, n]) => ({ why, n })) };
  }
  preview(ids, message, file, again) {
    const { go, later, skipped } = this.sort(ids, again), s = this.settings(), out = { count: go.length, later, skipped, twice: ids.length === 1 && !again && skipped[0]?.why === 'already texted in the last day', sample: null, parts: 0, total: 0, fancy: false };
    if (!tidy(message) && !file) return out;
    const m = ready(message, file); let long = -1;
    for (const c of go) { const p = parts(fill(m, c, s)); out.total += p.parts; out.parts = Math.max(out.parts, p.parts); out.fancy ||= p.fancy; if (p.length > long) long = p.length; }
    const c = go[0]; if (c) out.sample = { name: [c.first, c.last].filter(Boolean).join(' ') || c.phone, text: fill(m, c, s) };
    out.length = Math.max(0, long); return out;
  }
  start(ids, message, expect, file, again) {
    if (this.current()) throw new Error('Another blast is still going. Stop it or let it finish first.');
    const m = ready(message, file), { go } = this.sort(ids, again);
    if (!go.length) throw new Error('None of these people can be texted.');
    if (go.length > Number(expect)) throw new Error('Your list changed. Look at the review again before you send.');
    const id = this.db.tx(() => {
      const b = Number(this.db.run("INSERT INTO blasts(created_at,message,state,file,file_name,again) VALUES(?,?,'running',?,?,?)", this.now(), m, file?.path || null, file?.name || null, again === true && ids.length === 1 ? 1 : 0).lastInsertRowid);
      for (const c of go) this.db.run("INSERT INTO texts(blast_id,contact_id,phone,name,state) VALUES(?,?,?,?,'waiting')", b, c.id, c.phone, [c.first, c.last].filter(Boolean).join(' '));
      return b;
    });
    this.bad = 0; return id;
  }
  do(what) {
    const b = this.current(); if (!b) return;
    if (what === 'pause') this.db.run("UPDATE blasts SET state='paused', note=NULL WHERE id=?", b.id);
    else if (what === 'resume') { this.bad = 0; this.db.run("UPDATE blasts SET state='running', note=NULL WHERE id=?", b.id); }
    else if (what === 'mine') { // texting yourself can't be too late at night; only ever for one person
      if (this.db.get('SELECT COUNT(*) n FROM texts WHERE blast_id=?', b.id).n !== 1) throw new Error('This only works for a test to one person.');
      this.db.run("UPDATE blasts SET mine=1, state='running', note=NULL WHERE id=?", b.id);
    }
    else if (what === 'stop') { this.db.run("UPDATE texts SET state='skipped', why='you stopped the blast' WHERE blast_id=? AND state='waiting'", b.id); this.db.run("UPDATE blasts SET state='stopped', note=NULL WHERE id=?", b.id); }
    else throw new Error('Unknown action');
  }
  async tick() {
    if (this.busy) return; this.busy = true;
    try {
      await this.one();
      const b = this.current(); if (b?.state === 'running' && !this.db.get("SELECT 1 x FROM texts WHERE blast_id=? AND state IN ('waiting','sending')", b.id)) this.db.run("UPDATE blasts SET state='done' WHERE id=?", b.id);
    } catch (e) { console.error('SMS blast:', e.message); } finally { this.busy = false; }
  }
  async one() {
    const b = this.current(); if (b?.state !== 'running') return;
    const set = (t, state, why = null, body = null) => this.db.run('UPDATE texts SET state=?, why=?, body=COALESCE(?,body), at=? WHERE id=?', state, why, body, this.now(), t.id);
    let t, c;
    for (const x of this.db.all("SELECT * FROM texts WHERE blast_id=? AND state='waiting' ORDER BY id", b.id)) {
      c = this.db.get('SELECT * FROM contacts WHERE id=?', x.contact_id); const why = this.cannot(c, !!b.again);
      if (why) { set(x, 'skipped', why); continue; }
      if (b.mine || this.hours(c).ok) { t = x; break; }
    }
    if (!t) return;
    const trouble = (why) => { if (++this.bad >= 3) this.db.run("UPDATE blasts SET state='paused', note=? WHERE id=? AND state='running'", `Paused: three problems in a row. ${why}`, b.id); };
    this.bad ||= 0;
    const body = fill(b.message, c, this.settings());
    set(t, 'sending', null, body);
    try { await this.send(c, body, b.file || undefined); set(t, 'sent'); this.bad = 0; }
    catch (e) { set(t, e.status && e.status < 500 ? 'failed' : 'unsure', e.status && e.status < 500 ? e.message : 'Twilio did not confirm it. Check the conversation.'); trouble(e.message); }
  }
  list() {
    return this.db.all('SELECT * FROM blasts ORDER BY id DESC LIMIT 50').map((b) => {
      const n = Object.fromEntries(this.db.all('SELECT state, COUNT(*) n FROM texts WHERE blast_id=? GROUP BY state', b.id).map((r) => [r.state, r.n]));
      const waiting = b.state === 'running' && !b.mine && n.waiting && !n.sending && !this.ignoreHours && !this.db.all("SELECT c.phone, c.state FROM texts t JOIN contacts c ON c.id=t.contact_id WHERE t.blast_id=? AND t.state='waiting'", b.id).some((c) => this.hours(c).ok);
      return { ...b, n, total: Object.values(n).reduce((a, x) => a + x, 0), asleep: !!waiting };
    });
  }
  people(id) { return this.db.all("SELECT name, phone, state, why, body, at FROM texts WHERE blast_id=? ORDER BY CASE state WHEN 'failed' THEN 0 WHEN 'unsure' THEN 1 WHEN 'sending' THEN 2 WHEN 'sent' THEN 3 WHEN 'waiting' THEN 4 ELSE 5 END, id LIMIT 5000", Number(id)); }
}
module.exports = { Blast, parts, fill, ready };
