// Puts the AI permission tag on (or takes it off) the people you picked.
const { plain } = require('./engine');
const NO = /\bnot interested\b/;

class Tagger {
  constructor({ db, tag, groupOf, blocked, alone }) { Object.assign(this, { db, tag, groupOf, blocked, alone }); this.job = null; }
  name() { const t = String(this.tag() || '').trim(); if (!t) throw new Error('Type your permission tag on the AI Agent page first.'); if (t.includes(',')) throw new Error('Take the comma out of your permission tag on the AI Agent page first.'); return t; }
  // Who would get the tag, and who is left out and why. The order matters: each person is counted once.
  plan(ids, tag = this.name()) {
    const want = plain(tag), alone = this.alone(), last = new Map();
    for (const k of this.db.all("SELECT contact_id, phone, disposition d FROM calls WHERE disposition IN ('interested','appointment','callback','not_interested','wrong_number') ORDER BY id")) { if (k.contact_id) last.set(k.contact_id, k.d); if (k.phone) last.set(k.phone, k.d); }
    const out = { go: [], has: [], already: 0, left: { dnc: 0, no: 0, wrong: 0, alone: 0 } };
    for (const c of this.db.all(`SELECT c.*, ${this.groupOf} at, ${this.blocked} dnc FROM contacts c WHERE c.gone=0 AND c.id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids))) {
      const tags = JSON.parse(c.tags || '[]'), has = tags.some((t) => plain(t) === want), said = [last.get(c.id), last.get(c.phone)];
      if (has) out.has.push(c.id);
      const why = c.dnc ? 'dnc' : (c.moved !== 'interested' && (said.includes('not_interested') || c.last_result === 'not_interested')) || NO.test(plain(c.stage)) || tags.some((t) => NO.test(plain(t))) ? 'no' : said.includes('wrong_number') || ['wrong_number', 'bad number'].includes(c.last_result) ? 'wrong' : alone({ tags: c.tags, stage: c.stage, moved: c.moved }) ? 'alone' : null;
      if (why) out.left[why]++; else if (has) out.already++; else out.go.push(c.id);
    }
    return out;
  }
  start(ids, on) {
    const tag = this.name(), p = this.plan(ids, tag), list = on ? p.go : p.has;
    if (!list.length) throw new Error(on ? 'Nobody here can get the tag right now.' : 'Nobody here has the tag.');
    this.db.tx(() => { for (const id of list) { const t = JSON.parse(this.db.get('SELECT tags FROM contacts WHERE id=?', id).tags || '[]').filter((x) => plain(x) !== plain(tag)); this.db.run('UPDATE contacts SET tags=? WHERE id=?', JSON.stringify(on ? [...t, tag] : t), id); } });
    return this.job = { on, tag, done: list.length };
  }
  clear() { this.job = null; return null; }
  view() { return this.job; }
}
module.exports = { Tagger };
