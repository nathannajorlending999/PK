// Your dialing sessions: who was on the list, how far you got, and who is left.
// Progress is worked out from the calls themselves, so it is right even if PK restarts in the middle.
const { stateOfNumber } = require('./phone');
const REAL = "NOT (COALESCE(result,'')='failed' AND sid IS NULL)"; // a call Twilio never placed is not a call
const WHY = ['dnc', 'since', 'bad', 'alone', 'state', 'gone'];

class Sessions {
  constructor(db, skipTest) {
    this.db = db; this.skipTest = skipTest;
  }
  // After a restart: close anything left open at its last call.
  tidy() { for (const r of this.db.all('SELECT id, opened_at FROM sessions WHERE ended_at IS NULL')) this.close(r.id, this.db.get('SELECT MAX(COALESCE(ended_at,started_at)) t FROM calls WHERE session_id=?', r.id).t || r.opened_at); }
  open({ label, picked, local, people }, now) {
    const id = Number(this.db.run('INSERT INTO sessions(started_at,opened_at,label,picked,local,people) VALUES(?,?,?,?,?,?)', now, now, label, picked ? 1 : 0, local === false ? 0 : 1, JSON.stringify(people)).lastInsertRowid);
    this.db.run('DELETE FROM sessions WHERE id NOT IN (SELECT id FROM sessions ORDER BY opened_at DESC, id DESC LIMIT 200)'); return id;
  }
  reopen(id, now) { this.db.run('UPDATE sessions SET opened_at=?, ended_at=NULL WHERE id=?', now, id); }
  close(id, now) {
    if (!this.db.get('SELECT 1 x FROM calls WHERE session_id=? LIMIT 1', id)) return this.db.run('DELETE FROM sessions WHERE id=?', id); // ended before anyone was called
    this.db.run('UPDATE sessions SET ended_at=?, ms=ms+MAX(0,?-opened_at) WHERE id=? AND ended_at IS NULL', now, now, id);
  }
  // Everything needed to sort people, read once.
  facts() {
    const { db } = this, calls = new Map(), add = (r) => { if (!r.phone) return; if (!calls.has(r.phone)) calls.set(r.phone, []); calls.get(r.phone).push(r); };
    db.all(`SELECT phone, started_at t, session_id s FROM calls WHERE direction='out' AND ${REAL}`).forEach(add); db.all("SELECT phone, started_at t, NULL s FROM ai_calls WHERE dir='out' AND COALESCE(result,'')<>'failed'").forEach(add);
    return { calls, people: new Map(db.all('SELECT id, phone, state, tags, stage, moved, blocked, gone, last_result FROM contacts').map((c) => [c.id, c])), states: db.setting('states', []), alone: this.skipTest(db),
      stop: new Set([...db.all('SELECT phone FROM dnc'), ...db.all('SELECT phone FROM contacts WHERE blocked IS NOT NULL AND phone IS NOT NULL AND (gone=0 OR removed=1)')].map((r) => r.phone)) };
  }
  look(row, f = this.facts()) {
    const list = JSON.parse(row.people), done = new Set(this.db.all(`SELECT DISTINCT contact_id c FROM calls WHERE session_id=? AND ${REAL}`, row.id).map((r) => r.c)), out = Object.fromEntries(WHY.map((k) => [k, 0])), left = [];
    for (const id of list) {
      if (done.has(id)) continue; const c = f.people.get(id);
      const why = !c || c.gone || !c.phone ? 'gone' : c.blocked || f.stop.has(c.phone) ? 'dnc' : c.last_result === 'bad number' ? 'bad' : f.alone(c) ? 'alone' : f.states.length && !f.states.includes(c.state || stateOfNumber(c.phone)) ? 'state' : f.calls.get(c.phone)?.some((x) => x.t >= row.started_at) ? 'since' : null;
      if (why) out[why]++; else left.push(id);
    }
    return { left, out, called: done.size, total: new Set([...list, ...done]).size };
  }
  row(id) { const r = this.db.get('SELECT * FROM sessions WHERE id=?', Number(id)); if (!r) throw new Error('That session is no longer here.'); return r; }
  list(now, live) {
    const f = this.facts(), did = (id) => Object.fromEntries(this.db.all("SELECT COALESCE(disposition,'') d, COUNT(*) n FROM calls WHERE session_id=? AND result='talked' GROUP BY 1", id).map((r) => [r.d, r.n]));
    return this.db.all('SELECT * FROM sessions ORDER BY opened_at DESC, id DESC LIMIT 100').map((r) => { const x = this.look(r, f), d = did(r.id);
      return { id: r.id, at: r.started_at, resumed: r.opened_at > r.started_at ? r.opened_at : null, ms: r.ms + (r.ended_at ? 0 : Math.max(0, now - r.opened_at)), label: r.label, live: r.id === live, called: x.called, total: x.total, left: x.left.length, talks: Object.values(d).reduce((a, b) => a + b, 0), appointment: d.appointment || 0, interested: d.interested || 0, callback: d.callback || 0 }; });
  }
}
module.exports = { Sessions };
