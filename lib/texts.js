// Texting through Twilio. Every text in or out is kept here, so PK has the whole conversation.
const { pickCallerId, pretty } = require('./phone');

// What Twilio's error numbers mean, in plain words. The number stays in the message so it can be looked up.
const WHY = { 21211: 'that phone number is not valid', 21408: 'your Twilio account is not allowed to text there', 21606: 'that number cannot send texts', 21608: 'your Twilio account is still a trial, so it can only text phones you verified there', 21610: 'they opted out by texting STOP', 21612: 'that number cannot text them', 21614: 'not a mobile number', 21659: 'that number cannot send texts',
  30001: 'too many texts at once', 30002: 'your Twilio account is suspended', 30003: 'their phone is off or unreachable', 30004: 'their phone blocks these texts', 30005: 'that number is unknown or not in service', 30006: 'it is a landline, or the carrier cannot take texts', 30007: 'the phone company filtered it as spam', 30008: 'the phone company did not say why', 30032: 'your toll-free number is not verified for texting yet', 30034: 'your number is not registered for texting yet. Finish A2P 10DLC registration in Twilio' };
const whyOf = (code, more) => (code ? `${WHY[code] || more || 'the phone company did not deliver it'} (${code})` : more || 'the phone company did not deliver it');
const RANK = { sending: 0, unsure: 0, queued: 1, accepted: 1, scheduled: 1, sending2: 1, sent: 2, delivered: 3, read: 4, undelivered: 5, failed: 5 };
const PER = 50;
const refuse = (m) => Object.assign(new Error(m), { status: 400 });

class Texts {
  constructor({ db, gateway, isStop, onStop, now = Date.now }) {
    Object.assign(this, { db, gateway, isStop, onStop, now });
    db.raw.exec(`CREATE TABLE IF NOT EXISTS msgs(id INTEGER PRIMARY KEY, contact_id INTEGER, phone TEXT NOT NULL, own TEXT, me INTEGER NOT NULL, body TEXT, media TEXT DEFAULT '[]', sid TEXT, state TEXT, why TEXT, at INTEGER, seen INTEGER DEFAULT 0);
      CREATE UNIQUE INDEX IF NOT EXISTS msgs_sid ON msgs(sid) WHERE sid IS NOT NULL; CREATE INDEX IF NOT EXISTS msgs_phone ON msgs(phone, at);`);
    db.run("UPDATE msgs SET state='unsure', why='PK restarted while sending' WHERE state='sending'"); // can't know, so never sent twice
  }
  // Only numbers that live in your Twilio account can text. One proven from elsewhere is for calls only.
  numbers() { return this.db.all("SELECT * FROM numbers WHERE enabled=1 AND COALESCE(sid,'') NOT LIKE 'outside:%'"); }
  // The number they already know: the one you last texted with, else the one you last called from, else your main one.
  from(phone) {
    const on = this.numbers(), has = (p) => on.some((n) => n.phone === p) && p, main = this.db.setting('mainNumber', null);
    return has(this.db.get('SELECT own FROM msgs WHERE phone=? ORDER BY id DESC LIMIT 1', phone)?.own)
      || has(this.db.get('SELECT from_num FROM calls WHERE phone=? ORDER BY id DESC LIMIT 1', phone)?.from_num) || has(main) || pickCallerId(phone, on, main)?.number || on[0]?.phone || null;
  }
  blocked(phone) { return !!(this.db.get('SELECT 1 x FROM dnc WHERE phone=?', phone) || this.db.get('SELECT 1 x FROM contacts WHERE phone=? AND blocked IS NOT NULL AND (gone=0 OR removed=1)', phone)); }
  // Never retried after a lost answer, so nobody is texted twice.
  async send(c, text, media) {
    const body = String(text || '').trim(), phone = c.phone; if (!phone) throw refuse('No working phone number.');
    if (this.blocked(phone)) throw refuse('They are on do not call or opted out.');
    if (this.gateway.constructor.name === 'NoGateway') throw refuse('Connect Twilio first: Settings, Connections.');
    const from = this.from(phone); if (!from) throw refuse('Turn on a Twilio number first (Numbers page). A number from another service can call but not text.');
    const id = Number(this.db.run("INSERT INTO msgs(contact_id, phone, own, me, body, media, state, at, seen) VALUES(?,?,?,1,?,?,'sending',?,1)", c.id ?? null, phone, from, body, JSON.stringify(media ? [media] : []), this.now()).lastInsertRowid);
    let r;
    try { r = await this.gateway.sendText({ id, to: phone, from, body, media }); }
    catch (e) {
      const sure = e.status && e.status < 500, why = sure ? whyOf(e.code, e.message) : 'Twilio did not confirm it';
      this.db.run('UPDATE msgs SET state=?, why=? WHERE id=?', sure ? 'failed' : 'unsure', why, id);
      if (e.code === 21610) this.onStop?.(phone);
      throw Object.assign(new Error(sure ? `${why[0].toUpperCase()}${why.slice(1)}` : 'Twilio did not confirm it. Check the conversation before you send it again.'), { status: sure ? e.status : undefined, code: e.code });
    }
    this.db.run("UPDATE msgs SET sid=?, state=CASE WHEN state='sending' THEN 'queued' ELSE state END WHERE id=?", r.sid, id);
    const at = this.now(); this.db.run('UPDATE contacts SET mine=?, mine_at=?, last_contact=? WHERE phone=? AND gone=0', body || 'Sent a photo or file', at, at, phone);
    return { id, from };
  }
  // Twilio's news about a text you sent. It can arrive out of order, so a final answer is never replaced by an older one.
  status(id, state, code) {
    const m = this.db.get('SELECT * FROM msgs WHERE id=? AND me=1', Number(id)); if (!m || !(state in RANK)) return;
    if (RANK[state] < (RANK[m.state] ?? 0)) return;
    this.db.run('UPDATE msgs SET state=?, why=? WHERE id=?', state, ['failed', 'undelivered'].includes(state) ? whyOf(Number(code) || null) : null, m.id);
    if (Number(code) === 21610) this.onStop?.(m.phone);
  }
  // A text from someone. Twilio may send the same one twice, so each is kept once.
  inbound({ phone, to, body, sid, media = [], stop }) {
    if (!phone || (sid && this.db.get('SELECT 1 x FROM msgs WHERE sid=?', sid))) return;
    const text = String(body || '').trim().slice(0, 5000), at = this.now(), c = this.db.get('SELECT id FROM contacts WHERE phone=? AND gone=0 ORDER BY id DESC LIMIT 1', phone);
    this.db.run("INSERT INTO msgs(contact_id, phone, own, me, body, media, sid, state, at) VALUES(?,?,?,0,?,?,?,'received',?)", c?.id ?? null, phone, to || null, text, JSON.stringify(media), sid || null, at);
    this.db.run("UPDATE contacts SET said=?, said_at=?, said_by='text', last_contact=?, grp='responded' WHERE phone=? AND gone=0", text || 'Sent a picture', at, at, phone);
    if (stop || this.isStop?.(text)) this.onStop?.(phone);
  }
  // One page of the conversation, newest page first, with the calls you had in between.
  talk(phone, page = 1) {
    if (!phone) return { list: [], more: false };
    const rows = this.db.all('SELECT * FROM msgs WHERE phone=? ORDER BY at DESC, id DESC LIMIT ? OFFSET ?', phone, PER + 1, (page - 1) * PER), more = rows.length > PER; if (more) rows.pop();
    const list = rows.map((m) => { const pictures = JSON.parse(m.media || '[]').map((u, i) => (m.me ? u : `/api/media/${m.id}/${i}`));
      return { key: 'm' + m.id, me: !!m.me, kind: 'text', text: m.body || '', subject: '', picture: pictures[0] || null, pictures, at: m.at, failed: ['failed', 'undelivered'].includes(m.state), retrying: false, unsure: m.state === 'unsure', why: m.why || null, later: null }; });
    // Calls that belong between the texts on this page.
    const top = page === 1 ? Infinity : this.db.get('SELECT at FROM msgs WHERE phone=? ORDER BY at DESC, id DESC LIMIT 1 OFFSET ?', phone, (page - 1) * PER - 1)?.at ?? Infinity, low = more ? rows.at(-1).at : 0;
    for (const k of this.db.all("SELECT 'c'||id k, direction dir, started_at at FROM calls WHERE phone=? AND (result='talked' OR direction='in') UNION ALL SELECT 'a'||id, dir, started_at FROM ai_calls WHERE phone=? AND result IN ('talked','booked','transferred')", phone, phone)) if (k.at >= low && k.at < top) list.push({ key: k.k, me: k.dir !== 'in', kind: 'call', text: '', subject: '', picture: null, at: k.at, failed: false, later: null });
    return { list: list.sort((a, b) => a.at - b.at), more };
  }
  // Everyone you have texts with, newest first, whether or not they are in your clients.
  conversations() {
    return this.db.all(`SELECT m.phone, m.me, m.body, m.media, m.at, (SELECT COUNT(*) FROM msgs u WHERE u.phone=m.phone AND u.me=0 AND u.seen=0) unread, (SELECT MAX(at) FROM msgs i WHERE i.phone=m.phone AND i.me=0) in_at
      FROM msgs m WHERE m.id=(SELECT id FROM msgs x WHERE x.phone=m.phone ORDER BY at DESC, id DESC LIMIT 1) ORDER BY m.at DESC LIMIT 1000`).map((m) => {
      const c = this.db.get('SELECT id, first, last, stage, state, claimed_by FROM contacts WHERE phone=? AND gone=0 ORDER BY id DESC LIMIT 1', m.phone);
      return { bid: m.phone.replace(/\D/g, ''), id: c?.id || null, name: [c?.first, c?.last].filter(Boolean).join(' ') || pretty(m.phone), phone: m.phone, stage: c?.stage || '', state: c?.state || '', unread: m.unread, dnc: this.blocked(m.phone), in_at: m.in_at || 0, last: { me: !!m.me, text: m.body || 'Sent a picture', at: m.at } };
    });
  }
  read(phone) { this.db.run('UPDATE msgs SET seen=1 WHERE phone=? AND me=0 AND seen=0', phone); }
  // A picture they sent. Twilio keeps it, so PK fetches it with your account and hands it to you.
  async media(id, n) {
    const m = this.db.get('SELECT media FROM msgs WHERE id=? AND me=0', Number(id)), url = m && JSON.parse(m.media || '[]')[Number(n)]; if (!url) return null;
    return this.gateway.fetchMedia(url);
  }
}
module.exports = { Texts, whyOf };
