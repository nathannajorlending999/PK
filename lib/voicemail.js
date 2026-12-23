// Your recorded voicemail: where it is kept, who may get it, and how it is left after the beep.
const crypto = require('crypto');
const { APP } = require('./brand');
const { plain, skipTest } = require('./engine');
const DAY = 864e5, TOLLFREE = /^\+18(00|33|44|55|66|77|88)\d{7}$/;
const DEFAULTS = { me: false, ai: false, days: 7, tollfree: '' };
const LEFT = 'Left your voicemail';

// Plain 8 kHz sound, the kind phones use. Anything else would not play on a call.
function readWav(buf) {
  const bad = () => { throw new Error('That recording could not be read. Try recording it again.'); };
  if (buf.length < 44 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 16) !== 'WAVEfmt ') bad();
  if (buf.readUInt16LE(20) !== 1 || buf.readUInt16LE(22) !== 1 || buf.readUInt32LE(24) !== 8000 || buf.readUInt16LE(34) !== 16 || buf.toString('latin1', 36, 40) !== 'data') bad();
  const secs = Math.min(buf.readUInt32LE(40), buf.length - 44) / 16000;
  if (secs < 3) throw new Error('That is too short. Record at least 3 seconds.'); if (secs > 60.5) throw new Error('That is too long. Keep it under a minute.');
  return secs;
}

class Voicemail {
  constructor({ db, gateway, agent, demo }) { Object.assign(this, { db, gateway, agent, demo, going: new Map() }); }
  conf() { return { ...DEFAULTS, ...this.db.setting('voicemail', {}) }; }
  clip() { return this.db.get("SELECT secs, token, at, length(data) size FROM clips WHERE k='voicemail'"); }
  data() { return Buffer.from(this.db.get("SELECT data FROM clips WHERE k='voicemail'")?.data || []); }
  view() {
    const c = this.conf(), clip = this.clip(), from = new Date().setHours(0, 0, 0, 0);
    return { ...c, has: !!clip, secs: clip?.secs || 0, me: !!(clip && c.me), ai: !!(clip && c.ai), tag: this.agent.conf().tag, agreed: !!this.agent.conf().confirmedAt, today: this.db.get('SELECT COUNT(DISTINCT phone) n FROM contacts WHERE vm_at>=?', from).n };
  }
  save(buf) { const secs = readWav(buf); this.db.run("INSERT INTO clips(k,data,secs,token,at) VALUES('voicemail',?,?,?,?) ON CONFLICT(k) DO UPDATE SET data=excluded.data, secs=excluded.secs, token=excluded.token, at=excluded.at", buf, secs, crypto.randomBytes(18).toString('hex'), Date.now()); }
  remove() { this.db.run("DELETE FROM clips WHERE k='voicemail'"); this.db.setSetting('voicemail', { ...this.conf(), me: false, ai: false }); }
  set(b, normalize) {
    const tollfree = normalize(b.tollfree), me = !!b.me, ai = !!b.ai, days = Math.min(90, Math.max(1, Math.round(Number(b.days)) || 7));
    if (me || ai) {
      if (!this.clip()) throw new Error('Record your voicemail first.');
      if (!TOLLFREE.test(tollfree || '')) throw new Error('Add the toll-free number you say in it. It starts with 800, 833, 844, 855, 866, 877 or 888.');
      if (!this.agent.conf().confirmedAt) throw new Error('First tick the box about written permission on the AI Agent page. A recording needs the same permission.');
    }
    this.db.setSetting('voicemail', { me, ai, days, tollfree: TOLLFREE.test(tollfree || '') ? tollfree : '' });
  }
  // May this person get the recording? Only people with your permission tag, and not again for a while.
  may(c, kind) {
    const v = this.conf(), tag = plain(this.agent.conf().tag); if (!v[kind] || !this.clip() || !TOLLFREE.test(v.tollfree) || !this.agent.conf().confirmedAt || !c?.id || !c.phone) return false;
    const now = this.db.get('SELECT * FROM contacts WHERE id=?', c.id); if (!now || now.blocked || !tag || !JSON.parse(now.tags || '[]').some((t) => plain(t) === tag) || skipTest(this.db)(now)) return false;
    if (this.db.get('SELECT 1 x FROM dnc WHERE phone=?', c.phone)) return false;
    return !this.db.get('SELECT 1 x FROM contacts WHERE phone=? AND (vm_at>? OR (blocked IS NOT NULL AND (gone=0 OR removed=1)))', c.phone, Date.now() - v.days * DAY);
  }
  // A voicemail picked up. True means the recording is taking over that call, so nobody should hang it up.
  leave({ kind, contact, sid, table, id }) {
    if (!sid || !this.gateway.leaveMessage || !this.may(contact, kind)) return false;
    const k = crypto.randomBytes(16).toString('hex'); this.going.set(k, { table, id, phone: contact.phone, sid }); setTimeout(() => this.going.delete(k), 5 * 60e3).unref?.();
    Promise.resolve(this.gateway.leaveMessage(sid, k)).catch(() => { this.going.delete(k); this.gateway.hangup(sid); });
    if (this.demo) this.played(k);
    return true;
  }
  // Call your own phone, let it go to voicemail, and hear exactly what a client would.
  async test(phone, from) {
    if (!this.clip()) throw new Error('Record and save your voicemail first.'); if (!phone) throw new Error('That phone number does not look right.'); if (!from) throw new Error('Turn on at least one phone number first (Numbers page).');
    if (this.db.get('SELECT 1 x FROM contacts WHERE phone=? AND gone=0', phone)) throw new Error('That is a client. Use your own phone.'); if (this.db.get('SELECT 1 x FROM numbers WHERE phone=?', phone)) throw new Error(`That is one of the numbers ${APP} calls from. Use your cell.`);
    if (this.demo) return; const k = crypto.randomBytes(16).toString('hex'); this.going.set(k, { test: true, phone }); setTimeout(() => this.going.delete(k), 5 * 60e3).unref?.(); await this.gateway.callVoicemailTest(k, phone, from);
  }
  testHeard(k, sid, by) { const g = this.going.get(k); if (!g?.test) return; if (/^machine/.test(by)) this.gateway.leaveMessage(sid, k).catch(() => this.gateway.hangup(sid)); else { this.going.delete(k); this.gateway.hangup(sid); } }
  // The beep has gone and it is playing now.
  played(k) {
    const g = this.going.get(k); if (!g || !this.clip()) return null; this.going.delete(k); if (g.test) return `/vm/${this.clip().token}.wav`;
    if (this.db.get('SELECT 1 x FROM dnc WHERE phone=?', g.phone)) return null;
    this.db.run('UPDATE contacts SET vm_at=? WHERE phone=?', Date.now(), g.phone);
    if (g.table === 'calls') this.db.run("UPDATE calls SET notes=? WHERE id=? AND trim(COALESCE(notes,''))=''", LEFT, g.id); else this.db.run("UPDATE ai_calls SET summary=? WHERE id=? AND trim(COALESCE(summary,''))=''", LEFT + '.', g.id);
    return `/vm/${this.clip().token}.wav`;
  }
}
module.exports = { Voicemail, readWav, LEFT };
