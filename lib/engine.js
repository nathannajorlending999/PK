// The dialing brain. It knows nothing about Twilio: it asks a "gateway" to place
// and hang up calls, and it is told what happened to each one.
const { EventEmitter } = require('events');
const { canCallNow, pickCallerId, normalize, clockZones, orderBy, stateOfNumber } = require('./phone');

const MIN_RING = 15000;        // an unanswered call must ring at least 15 s (47 CFR 64.1200(a)(6))
const MAX_DROP = 0.03;         // dropped live answers: 3% per campaign over 30 days (a)(7)
const WINDOW = 30 * 864e5;

// In Process and Closed fill in from the pipeline stage with the same name. People in them are left alone by the dialer, the AI Agent and blasts.
const HELD = ['in-process', 'closed'];
const stageTab = (col) => `CASE lower(trim(replace(COALESCE(${col},''),'-',' '))) WHEN 'in process' THEN 'in-process' WHEN 'closed' THEN 'closed' END`;
// Which one tab a person is in: where you moved them, else In Process or Closed by their pipeline stage, else Interested if you marked them that after a call, else Leads or Texted back.
// "unkeen" remembers that you moved them out of Interested, so the old mark doesn't pull them back in.
const GROUP_OF = `COALESCE(c.moved, ${stageTab('c.stage')}, CASE WHEN (SELECT k.disposition FROM calls k WHERE k.contact_id=c.id AND k.id>COALESCE(c.unkeen,0) AND k.disposition IN ('interested','not_interested','wrong_number','dnc') ORDER BY k.id DESC LIMIT 1)='interested' THEN 'interested' END, c.grp)`;

const OUTCOMES = {
  appointment: { label: 'Appointment set', done: true },
  interested: { label: 'Interested', done: true },
  callback: { label: 'Follow up', done: false },
  not_interested: { label: 'Not interested', done: true },
  wrong_number: { label: 'Wrong number', done: true },
  voicemail: { label: 'Voicemail', done: false },
  dnc: { label: 'Do not call', done: true },
};

// The client box on the call screen. It reads whatever
// matching details the person has, under any reasonable name.
function clientInfo(c) {
  const d = c.details || {}, info = JSON.parse(c.info || '{}'), used = new Set();
  const col = (re) => { const k = Object.keys(info).find((x) => !used.has(x) && info[x] && re.test(x)); if (k) used.add(k); return k && info[k]; };
  const cash = d.cashOut || col(/cash.?out/i), street = col(/address|street/i), zip = col(/^zip|postal/i);
  const fields = { loan: d.loan || col(/current.*(loan|balance)|loan.*(amount|amt|balance)|mortgage.*balance/i), cashOut: cash, homeValue: d.homeValue || col(/(home|property|house).*value/i),
    credit: d.credit || col(/credit|fico/i), birthday: d.birthday || col(/birth|dob/i), email: d.email || c.email, phone: c.phone,
    address: d.address || [street, c.city, [c.state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ') };
  // Extra details for PK CRM, only when there is something to show.
  for (const [k, v] of Object.entries({ marital: d.marital || col(/marital/i), source: d.source || col(/lead.?source|^source/i), leadId: d.leadId, campaign: d.campaign, purpose: d.purpose || d.extra?.['Loan purpose'] || col(/loan.?(type|purpose)|looking.?for/i) })) if (v) fields[k] = v;
  const extra = { Stage: c.stage, Tags: JSON.parse(c.tags || '[]').join(', '), ...Object.fromEntries(Object.entries(info).filter(([k]) => !used.has(k))), ...(d.extra || {}) };
  return { fields, extra };
}

// The same details for the AI Agent. A street is only there when there is one, so it knows to ask.
function detailsOf(c) { const { address, ...f } = clientInfo({ ...c, details: null }).fields, street = Object.keys(JSON.parse(c.info || '{}')).some((k) => /address|street/i.test(k)); return { ...f, address: street ? address : '' }; }

// People you never want dialed, by tag or stage. "In process" is on from the
// start, and "in-process" or "IN PROCESS" count as the same thing.
const DEFAULT_SKIP = { tags: ['In process'], stages: ['In process'] };
const plain = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function skipTest(db) {
  const r = db.setting('skip', DEFAULT_SKIP), tags = new Set(r.tags.map(plain)), stages = new Set(r.stages.map(plain));
  return (c) => HELD.includes(c.moved) || (!!c.stage && stages.has(plain(c.stage))) || JSON.parse(c.tags || '[]').some((t) => tags.has(plain(t)));
}

class Engine extends EventEmitter {
  constructor({ db, gateway, ignoreHours = false, gapMs = 2500, agentPhone }) {
    super();
    Object.assign(this, { db, gateway, ignoreHours, gapMs, agentPhone });
    this.s = null;
    this.againIds = new Set(); this.orphans = new Map(); // calls still ringing after a session was cut off
    this.notice = null;
    this.takeover = null;     // set by the server: gives a second pickup to the AI agent, or returns nothing
    // anything left open by a restart
    db.run("UPDATE contacts SET status='retry', next_at=? WHERE status IN ('new','retry') AND id IN (SELECT contact_id FROM calls WHERE result IS NULL)", Date.now() + 4 * 36e5);
    db.run("UPDATE calls SET result='interrupted', ended_at=COALESCE(ended_at,started_at) WHERE result IS NULL");
    this.timer = setInterval(() => this.tick(), 500);
    this.timer.unref?.();
  }
  now() { return Date.now(); }
  hours() { return { start: 9, end: 20, sunday: false, ...this.db.setting('hours', {}) }; }
  changed() { this.emit('change'); }

  // ---- numbers the law cares about ----
  dropStats(campaignId) {
    const since = this.now() - WINDOW;
    const r = this.db.get(`SELECT SUM(result='abandoned') d, SUM(result IN ('abandoned','talked')) h
      FROM calls WHERE campaign_id=? AND direction='out' AND started_at>?`, campaignId, since);
    const dropped = r.d || 0, live = r.h || 0;
    return { dropped, live, rate: live ? dropped / live : 0 };
  }
  // How many lines can ring at once without risking the 3% limit.
  // The 3% is measured over 30 days, so a drop early on is fine as long as there's room: the first 100
  // answers share 3 drops. Your setting is used until one more drop would go past the limit; then one
  // line at a time (which can't drop anybody) until there's room again.
  safeLines(campaignId, want) {
    const { dropped, live } = this.dropStats(campaignId);
    return dropped + 1 <= MAX_DROP * Math.max(live + 1, 100) + 1e-9 ? want : 1;
  }

  // ---- who to call ----
  groupRows(filter, cols) {
    // Promised call-backs always come first, then the order you chose.
    const chosen = orderBy(filter.sort, this.db.all('SELECT DISTINCT zone FROM contacts WHERE zone IS NOT NULL').map((r) => r.zone));
    const order = chosen ? `c.last_result IS NOT 'callback', ${chosen}` : "CASE WHEN c.last_result='callback' THEN 0 WHEN c.status='new' THEN 1 ELSE 2 END, c.next_at, c.id";
    return this.db.all(`SELECT ${cols} FROM contacts c WHERE c.gone=0 AND c.phone IS NOT NULL AND c.status IN ('new','retry') AND c.next_at<=? AND (?='all' OR ${GROUP_OF}=?) AND ${filter.scope || '1=1'}
        ORDER BY ${order}`, this.now(), filter.group, filter.group);
  }
  nextContacts(filter, n, ringing = new Set()) {
    const now = this.now(), hours = this.hours(), out = [], skipped = {};
    const onAI = new Set(this.db.all('SELECT phone FROM ai_calls WHERE ended_at IS NULL').map((r) => r.phone));
    let numbers = this.db.all('SELECT * FROM numbers WHERE enabled=1');
    const main = this.db.setting('mainNumber', null);
    // Local presence off: everyone sees the main number.
    if (filter.local === false) numbers = [numbers.find((x) => x.phone === main) || numbers[0]].filter(Boolean);
    // A teammate shows the number set for them.
    if (filter.caller) numbers = [numbers.find((x) => x.phone === filter.caller) || numbers.find((x) => x.phone === main) || numbers[0]].filter(Boolean);
    const allowedStates = this.db.setting('states', []);
    const leaveAlone = skipTest(this.db);
    const cols = `c.*, EXISTS(SELECT 1 FROM contacts b WHERE b.phone=c.phone AND b.blocked IS NOT NULL AND (b.gone=0 OR b.removed=1)) blockedPhone`;
    // Either the people you ticked (each once), or a whole group.
    const rows = filter.ids
      ? filter.ids.filter((id) => !filter.tried.has(id)).map((id) => this.db.get(`SELECT ${cols} FROM contacts c WHERE c.id=? AND c.gone=0 AND c.phone IS NOT NULL`, id)).filter(Boolean)
      : this.groupRows(filter, cols);
    for (const c of rows) {
      if (out.length >= n) break;
      const skip = (w) => { skipped[w] = (skipped[w] || 0) + 1; };
      if (c.blocked || c.blockedPhone || this.db.get('SELECT 1 x FROM dnc WHERE phone=?', c.phone)) { skip('do not call'); continue; }
      if (ringing.has(c.phone)) continue;
      if (onAI.has(c.phone)) { skip('talking to the AI agent'); continue; }
      if (c.last_result === 'bad number') { skip('with a bad number'); continue; }
      if (leaveAlone(c)) { skip('on your leave-alone list'); continue; }
      // Two people can share a number (a couple, say): don't ring it twice.
      if (out.some((o) => o.phone === c.phone)) continue;
      const last = this.db.get("SELECT MAX(started_at) t FROM calls WHERE phone=? AND direction='out' AND contact_id<>?", c.phone, c.id);
      if (last?.t && now - last.t < 4 * 36e5) { skip('sharing a number you just called'); continue; }
      // No state on file: go by their area code.
      if (allowedStates.length && !allowedStates.includes(c.state || stateOfNumber(c.phone))) { skip('state not on your list'); continue; }
      if (!this.ignoreHours) { const w = canCallNow(c.phone, c.state, hours, now); if (!w.ok) { skip(w.why); continue; } }
      const cid = pickCallerId(c.phone, numbers, main);
      if (!cid) { skip('no caller ID number turned on'); continue; }
      this.db.run('UPDATE numbers SET last_used=? WHERE phone=?', now, cid.number);
      const num = numbers.find((x) => x.phone === cid.number); num.last_used = now + out.length;
      out.push({ ...c, from: cid.number, match: cid.match });
    }
    return { out, skipped };
  }
  // A call that never went through is a strike, and any call that does go through wipes them. Three in a row: bad number, for everyone who shares it.
  strike(c, failed) {
    if (!c?.id || !c.phone) return;
    if (!failed) { this.db.run("UPDATE contacts SET fails=0, status=CASE WHEN last_result='bad number' THEN 'retry' ELSE status END, ai_done=CASE WHEN last_result='bad number' THEN 0 ELSE ai_done END, last_result=CASE WHEN last_result='bad number' THEN NULL ELSE last_result END WHERE phone=? AND (fails>0 OR last_result='bad number')", c.phone); return; }
    this.db.run('UPDATE contacts SET fails=fails+1 WHERE phone=?', c.phone);
    this.db.run("UPDATE contacts SET status='done', last_result='bad number', ai_done=1 WHERE phone=? AND fails>=3", c.phone);
  }
  finishContact(id, result) { this.db.run("UPDATE contacts SET status='done', last_result=? WHERE id=?", result, id); }

  // ---- session ----
  async start(filter, via) {
    if (this.s) throw new Error('A dialing session is already running.');
    if (via !== 'browser' && this.db.get('SELECT 1 x FROM numbers WHERE enabled=1 AND phone=?', (this.agentPhone ? this.agentPhone() : this.db.setting('agentPhone', null)) || '')) throw new Error('"My phone" is the same as one of your caller ID numbers. Put your own cell number in Settings first.');
    const campaign = this.db.get('SELECT * FROM campaigns WHERE id=1');
    const standby = !!filter.standby; // your headset waits while the AI agent does the calling
    filter = { ...filter, tried: new Set() };
    if (!this.db.get('SELECT 1 x FROM numbers WHERE enabled=1')) throw new Error('Turn on at least one phone number first (Numbers page).');
    this.notice = null;
    // Keep the list, so this session can be picked up again later.
    let row = null; if (!standby && this.sessions) { if (filter.session) this.sessions.reopen(row = filter.session, this.now()); else row = this.sessions.open({ label: filter.label || 'Clients', picked: !!filter.ids, local: filter.local, people: filter.ids || this.groupRows(filter, 'c.id').map((c) => c.id) }, this.now()); }
    const s = this.s = { row, id: this.now().toString(36) + Math.random().toString(36).slice(2, 8), campaign, filter, via, standby, state: 'joining', lines: new Map(), active: null, nextAt: 0, pauseAfter: false, started: this.now(), count: { dials: 0, talks: 0 } };
    this.changed();
    try { s.agentSid = await this.gateway.callAgent(s.id, via); }
    catch (e) { if (this.s === s) { this.s = null; if (row) this.sessions.close(row, this.now()); } this.changed(); throw e; }
    if (this.s !== s && s.agentSid) this.gateway.hangup(s.agentSid);
  }
  // ---- Dialpad: one number, typed by hand ----
  // Which of your numbers this person would see.
  callerFor(phone, local = true) {
    const on = this.db.all('SELECT * FROM numbers WHERE enabled=1'), main = this.db.setting('mainNumber', null), own = on.filter((n) => n.phone === main);
    return pickCallerId(phone, !local && own.length ? own : on, main);
  }
  async dial(raw, via, local = true) {
    if (this.s) throw new Error(this.s.manual ? 'You are already on a call.' : 'End your dialing session first.');
    const phone = normalize(raw), mine = (this.agentPhone ? this.agentPhone() : this.db.setting('agentPhone', null)) || '';
    if (!phone) throw new Error('That phone number does not look right.');
    const numbers = this.db.all('SELECT * FROM numbers WHERE enabled=1'), cid = this.callerFor(phone, local);
    if (!cid) throw new Error('Turn on at least one phone number first (Numbers page).');
    if (numbers.some((n) => n.phone === phone)) throw new Error('That is one of your own caller ID numbers.');
    if (via !== 'browser' && mine === phone) throw new Error('That is your own phone. Pick "This computer" to call it.');
    if (via !== 'browser' && numbers.some((n) => n.phone === mine)) throw new Error('"My phone" is the same as one of your caller ID numbers. Pick "This computer", or put your own cell number in Settings.');
    const refuse = () => { throw new Error('This number is on your do not call list.'); };
    if (this.db.get('SELECT 1 x FROM dnc WHERE phone=?', phone) || this.db.get('SELECT 1 x FROM contacts WHERE phone=? AND blocked IS NOT NULL AND (gone=0 OR removed=1)', phone)) refuse();
    if (this.db.get('SELECT 1 x FROM ai_calls WHERE phone=? AND ended_at IS NULL', phone)) throw new Error('The AI agent is talking to this person right now.');
    const known = this.db.get('SELECT * FROM contacts WHERE phone=? AND (gone=0 OR removed=1) ORDER BY gone, id DESC', phone);
    const states = this.db.setting('states', []), at = known && (known.state || stateOfNumber(phone)); if (known && states.length && !states.includes(at)) throw new Error(`You are not licensed in ${at || 'their state'}, so this call is blocked. Your states are in Settings.`);
    if (known && !this.ignoreHours) { const w = canCallNow(phone, known.state, this.hours(), this.now()); if (!w.ok) throw new Error(`This client can't be called right now: ${w.why}.`); }
    const s = this.s = { id: this.now().toString(36) + Math.random().toString(36).slice(2, 8), manual: true, campaign: this.db.get('SELECT * FROM campaigns WHERE id=1'), filter: { label: 'Dialpad' }, via, state: 'joining', lines: new Map(), active: null, nextAt: 0, pauseAfter: false, started: this.now(), count: { dials: 0, talks: 0 },
      contact: { id: null, first: '', last: '', city: '', state: '', info: '{}', tags: '[]', attempts: 0, ...known, phone, from: cid.number, match: cid.match } };
    this.notice = null; this.changed();
    const quit = (e) => { if (this.s === s) this.s = null; this.changed(); throw e; };
    try { s.agentSid = await this.gateway.callAgent(s.id, via); } catch (e) { quit(e); }
    if (this.s !== s && s.agentSid) this.gateway.hangup(s.agentSid);
  }
  async placeManual(s) {
    const c = s.contact, now = this.now();
    this.db.run('UPDATE numbers SET last_used=? WHERE phone=?', now, c.from);
    // No campaign on purpose: hand-dialed calls never count toward the dropped-call percentage.
    const id = Number(this.db.run('INSERT INTO calls(campaign_id,contact_id,phone,from_num,started_at) VALUES(NULL,?,?,?,?)', c.id, c.phone, c.from, now).lastInsertRowid);
    const l = { id, contact: c, from: c.from, match: c.match, status: 'calling', placedAt: now, ringingAt: null, answeredAt: null, by: 'human', confirmed: true };
    s.lines.set(id, l); this.changed();
    try { l.sid = await this.gateway.callLead(id, c.phone, c.from, { plain: true }); this.db.run('UPDATE calls SET sid=? WHERE id=?', l.sid, id); s.count.dials++; if (this.s !== s) this.gateway.hangup(l.sid); }
    catch (e) { this.closeLine(s, l, 'failed', { notPlaced: true }); if (!this.s) { this.notice = e.badNumber ? 'That number does not work.' : `The call could not be placed: ${e.message}`; this.changed(); } }
  }
  // Keypad tones, for "press 1 for..." menus. They go to whoever you are talking to.
  async keys(digits) {
    const s = this.s, l = s?.active, t = s?.third, d = String(digits ?? '');
    if (!/^[0-9*#]{1,40}$/.test(d)) throw new Error('Use the numbers, * and # only.');
    const sid = t?.status === 'on' && !t.merged ? t.sid : l && !l.ended && !l.held ? l.sid : null;
    if (!sid) throw new Error('You need to be on a call first.');
    await this.gateway.sendDigits(s.id, sid, d);
  }
  agentJoined(sessionId, sid) {
    const s = this.s;
    if (!s || s.id !== sessionId) return false;
    if (sid) s.agentSid = sid;
    if (s.state === 'joining') { s.state = 'dialing'; s.nextAt = this.now(); this.changed(); if (s.manual) this.placeManual(s); else this.tick(); }
    return true;
  }
  agentLeft(sessionId) { if (this.s?.id === sessionId) this.stop(this.s.manual ? null : 'Your phone line disconnected, so dialing stopped.'); }

  // Normal way to end: no new calls, let the ringing ones finish, then hang up.
  finish() {
    const s = this.s; if (!s) return;
    if (s.manual || !s.lines.size) return this.stop();
    s.ending = s.pauseAfter = true; this.changed();
  }
  stop(message = null) {
    const s = this.s;
    if (!s) return;
    this.endAgain('no answer', null, s);
    this.s = null; if (s.row) this.sessions.close(s.row, this.now());
    this.notice = message;
    for (const l of [...s.lines.values()]) {
      if (l === s.active) { this.gateway.hangup(l.sid); this.closeLine(s, l, 'talked'); }
      else if (s.manual) { this.gateway.hangup(l.sid); this.closeLine(s, l, 'no answer'); }
      else if (l.answeredAt) { this.orphans.set(l.id, s); }              // hearing the recorded message; let it finish
      else {                                                             // must ring out its 15 seconds
        this.orphans.set(l.id, s);
        setTimeout(() => { if (!l.answeredAt && l.sid) this.gateway.hangup(l.sid); }, Math.max(0, MIN_RING - (this.now() - (l.ringingAt || l.placedAt + 3000)))).unref?.();
      }
      if (l !== s.active) setTimeout(() => { if (this.orphans.has(l.id)) { this.gateway.hangup(l.sid); this.orphans.delete(l.id); this.closeLine(s, l, l.answeredAt ? 'abandoned' : 'no answer'); } }, 60000).unref?.();
    }
    if (s.third?.sid) this.gateway.hangup(s.third.sid);
    if (s.agentSid) this.gateway.hangup(s.agentSid);
    this.changed();
  }
  pause() {
    const s = this.s; if (!s) return;
    if (s.state === 'dialing') { s.pauseAfter = true; if (!s.lines.size) s.state = 'paused'; }
    else s.pauseAfter = true;
    this.changed();
  }
  resume() {
    const s = this.s; if (!s) return;
    s.pauseAfter = false; this.notice = null;
    if (s.state === 'paused') { s.state = 'dialing'; s.nextAt = this.now(); }
    this.changed(); this.tick();
  }
  halt(s, message) { s.state = 'paused'; s.pauseAfter = false; this.notice = message; this.changed(); }

  tick() {
    const s = this.s; if (!s) return;
    const now = this.now();
    if (s.again && !s.again.on && now - s.again.placedAt > 75000) this.endAgain('no answer', 'They did not pick up.');
    for (const l of [...s.lines.values()]) {
      if (!l.answeredAt) {
        const rang = now - (l.ringingAt || l.placedAt + 3000);
        // someone is on with you: release the other lines, but only once they've rung long enough
        if (s.active && s.active !== l && s.active.by !== null && rang >= MIN_RING && !l.releasing) { l.releasing = true; this.gateway.hangup(l.sid); }
        if (now - l.placedAt > 75000) { this.gateway.hangup(l.sid); this.closeLine(s, l, 'no answer'); }
      } else if (l !== s.active && now - l.answeredAt > 45000) { this.gateway.hangup(l.sid); this.closeLine(s, l, l.by === 'machine' ? 'voicemail' : 'abandoned'); }
    }
    if (s.ending && !s.lines.size && !s.active && !s.busy) return this.stop();
    if (s.state === 'dialing' && !s.manual && !s.standby && !(s.holdUntil > now) && !s.busy && now >= s.nextAt && (!s.lines.size || (!s.pauseAfter && !s.ending && s.lines.size < (s.linesNow || s.campaign.lines)))) this.dialBatch(s); // a line came free: fill it right away, don't wait for the others
    if (s.state === 'joining' && now - s.started > 60000) this.stop(s.manual ? (s.via === 'browser' ? 'Your headset did not connect, so the call was not made.' : 'Nobody picked up your phone, so the call was not made.') : 'Nobody picked up your phone, so dialing did not start.');
  }

  async dialBatch(s) {
    if (s.pauseAfter) { if (!s.lines.size) { s.state = 'paused'; s.pauseAfter = false; } return this.changed(); }
    s.busy = true;
    try {
      const campaign = s.campaign = this.db.get('SELECT * FROM campaigns WHERE id=?', s.campaign.id);
      const want = campaign.lines, n = this.safeLines(campaign.id, want);
      s.linesNow = n;
      const open = n - s.lines.size; if (open < 1) return;
      const { out, skipped } = this.nextContacts(s.filter, open, new Set([...s.lines.values()].map((l) => l.contact.phone)));
      out.forEach((c) => s.filter.tried.add(c.id));
      if (!out.length) {
        if (s.lines.size) { s.nextAt = this.now() + 5000; return; } // nobody left to add, but phones are still ringing
        const why = Object.entries(skipped).map(([k, v]) => `${v} ${k}`).join(', ');
        return this.halt(s, why ? `Nobody can be called right now: ${why}.` : 'Everyone in this group has been called for now.');
      }
      const go = out;
      let failures = [];
      await Promise.all(go.map(async (c) => {
        const now = this.now();
        const id = Number(this.db.run('INSERT INTO calls(campaign_id,contact_id,phone,from_num,started_at,session_id) VALUES(?,?,?,?,?,?)', campaign.id, c.id, c.phone, c.from, now, s.row || null).lastInsertRowid);
        const l = { id, contact: c, from: c.from, match: c.match, status: 'calling', placedAt: now, ringingAt: null, answeredAt: null, by: null };
        s.lines.set(id, l);
        try {
          const sid = await this.gateway.callLead(l.id, c.phone, c.from);
          l.sid = sid; this.db.run('UPDATE calls SET sid=? WHERE id=?', sid, id);
          s.count.dials++;
        } catch (e) { failures.push(e); this.closeLine(s, l, 'failed', { badNumber: e.badNumber, notPlaced: true }); }
      }));
      if (failures.length && failures.length === go.length && !failures.every((e) => e.badNumber) && this.s === s)
        this.halt(s, `Calls could not be placed: ${failures[0].message}`);
    } finally { s.busy = false; this.changed(); }
  }

  line(id) { return this.s?.lines.get(Number(id)) || this.orphans.get(Number(id))?.lines.get(Number(id)); }

  // A lead picked up. Returns what their phone should do right now.
  answered(id) {
    if (this.againIds.has(Number(id))) return this.againAnswered(Number(id));
    const l = this.line(id), s = this.orphans.has(Number(id)) ? null : this.s;
    if (!l) return { do: 'message' };
    if (!l.answeredAt) { l.answeredAt = this.now(); l.status = 'answered'; this.db.run('UPDATE calls SET answered_at=? WHERE id=?', l.answeredAt, l.id); }
    if (!s) return this.drop(l);
    if (this.free(s)) return this.connect(s, l);
    // You're on a line that may still turn out to be voicemail: hold one second, then decide.
    const ai = this.handOff(s, l); if (ai) return ai;         // the greeting has to start within 2 seconds, so no waiting
    if (s.active && s.active.by === null) { l.status = 'holding'; this.changed(); return { do: 'wait' }; }
    return this.drop(l);
  }
  waited(id) {
    const s = this.s, l = this.line(id);
    if (!l) return { do: 'message' };
    return s && !this.orphans.has(l.id) && this.free(s) ? this.connect(s, l) : this.drop(l);
  }
  // You're busy and this person agreed to AI calls: the AI agent talks to them instead of the recording.
  handOff(s, l) {
    const call = this.takeover?.(l); if (!call) return null;
    l.by = null; l.ai = true; this.closeLine(s, l, 'ai');
    return { do: 'ai', call };
  }
  // The AI agent wants to put someone through. 'now': your line is held for them for a moment.
  // 'soon': you're between calls but phones are still ringing. 'busy': you're talking. Either way,
  // no new calls go out for a little while, so you free up.
  reserve() {
    const s = this.s; if (!s || s.manual || s.ending) return 'busy';
    const now = this.now(), open = this.free(s); s.holdUntil = now + 60000; this.changed();
    if (!open) return 'busy';
    if (s.lines.size || s.busy) return 'soon';
    s.reserved = now + 20000; return 'now';
  }
  // You pressed Go Live or Live Transfer: can they come to you, and keep that spot for them.
  spot() { const s = this.s; return !!s && !s.manual && !s.ending && !s.active && ['dialing', 'paused'].includes(s.state); }
  keepSpot(ms = 20000) { const s = this.s; if (!s) return; s.reserved = s.holdUntil = this.now() + ms; this.changed(); }
  holdCalls(ms) { const s = this.s; if (s) s.holdUntil = Math.max(s.holdUntil || 0, this.now() + ms); }
  // Leave the person you're on with to jump to someone else. Your notes are kept.
  leave({ outcome, notes = '', callbackAt = null } = {}) {
    const s = this.s, l = s?.active; if (!l || s.manual) return;
    if (OUTCOMES[outcome]) return this.outcome({ outcome, notes, callbackAt });
    this.hangup(); this.endAgain(); if (s.muted) this.unmute(s);
    this.db.run('UPDATE calls SET notes=? WHERE id=?', String(notes).slice(0, 5000), l.id);
    s.active = null; s.state = 'dialing'; s.count.talks++; this.closeLine(s, l, 'talked');
    if (String(notes).trim()) this.emit('saved', l.id);
    this.changed();
  }
  releaseHold() { if (this.s) { this.s.holdUntil = this.s.reserved = 0; this.changed(); } }
  // Same, for someone the AI agent called itself.
  takeIn(call) {
    if (!this.s?.standby) return null;
    const c = call.contact, now = this.now();
    const id = Number(this.db.run('INSERT INTO calls(campaign_id,contact_id,phone,from_num,sid,started_at,answered_at) VALUES(NULL,?,?,?,?,?,?)', c.id, c.phone, call.from, call.sid, now, now).lastInsertRowid);
    const l = { id, contact: c, from: call.from, match: 'main number', sid: call.sid, placedAt: now, ringingAt: now, answeredAt: now };
    const session = this.takeBack(l); if (session) return { session, line: id };
    this.db.run('DELETE FROM calls WHERE id=?', id); return null;
  }
  takeBack(l) {
    const s = this.s; if (!s || s.manual || s.ending || s.active || !['dialing', 'paused'].includes(s.state)) return null;
    s.reserved = s.holdUntil = 0; l.ai = false; l.by = 'human'; l.confirmed = true; l.status = 'answered';
    this.db.run('UPDATE calls SET result=NULL, ended_at=NULL WHERE id=?', l.id);
    s.lines.set(l.id, l); this.connect(s, l); return s.id;
  }
  free(s) { return !s.active && !(s.reserved > this.now()) && ['dialing', 'paused'].includes(s.state); }
  connect(s, l) {
    if (l.by === 'machine') return { do: 'hangup' };
    if (s.muted) this.unmute(s);
    s.active = l; s.state = 'talking'; l.status = 'connected'; l.talkStart = this.now();
    this.changed();
    return { do: 'connect', session: s.id };
  }
  drop(l) { l.status = 'dropped'; this.changed(); return { do: 'message' }; }

  // Person or voicemail?
  detected(id, answeredBy) {
    const l = this.line(id), s = this.orphans.get(Number(id)) || this.s;
    if (!l) return this.lateAnswer(Number(id), answeredBy);
    if (l.confirmed) return;
    l.by = /^(machine|fax)/.test(answeredBy) ? 'machine' : 'human'; // "unknown" is treated as a person
    this.db.run('UPDATE calls SET answered_by=? WHERE id=?', answeredBy, l.id);
    if (l.by === 'machine') { if (!this.leaveVoicemail?.({ kind: 'me', contact: l.contact, sid: l.sid, table: 'calls', id: l.id })) this.gateway.hangup(l.sid); this.release(s, l); this.closeLine(s, l, 'voicemail'); }
    else this.changed();
  }
  // ---- call back: they hung up or the line dropped, and you want them again ----
  // The client stays on your screen with your notes; only the phone call underneath is new.
  async callAgain() {
    const s = this.s, l = s?.active; if (!l || s.manual) throw new Error('There is nobody to call back.');
    if (!l.ended) throw new Error('You are still on the call.');
    if (s.again) throw new Error('Already calling them back.');
    if (s.third) throw new Error('Hang up on the person you added first.');
    if ((l.agains || 0) >= 2) throw new Error('You already called them back twice. Save this call and try them another day.');
    const c = l.contact, phone = c.phone, refuse = () => { throw new Error('This person is on your do not call list.'); };
    if (this.db.get('SELECT 1 x FROM dnc WHERE phone=?', phone) || this.db.get('SELECT 1 x FROM contacts WHERE phone=? AND blocked IS NOT NULL AND (gone=0 OR removed=1)', phone)) refuse();
    if (this.db.get('SELECT 1 x FROM ai_calls WHERE phone=? AND ended_at IS NULL', phone)) throw new Error('The AI agent is talking to this person right now.');
    if (!this.ignoreHours) { const w = canCallNow(phone, c.state, this.hours(), this.now()); if (!w.ok) throw new Error(`They can't be called right now: ${w.why}.`); }
    const g = s.again = { id: 0, sid: null, on: false, status: 'calling', placedAt: this.now() }; l.againMsg = null; this.changed();
    if (this.s !== s || s.again !== g || s.active !== l) return;
    // No campaign on purpose: you're waiting for them, so this can never be a dropped call.
    g.placedAt = this.now(); g.id = Number(this.db.run('INSERT INTO calls(campaign_id,contact_id,phone,from_num,started_at) VALUES(NULL,?,?,?,?)', c.id, phone, l.from, g.placedAt).lastInsertRowid); this.againIds.add(g.id);
    try {
      const sid = g.sid = await this.gateway.callLead(g.id, phone, l.from, { plain: true }); this.db.run('UPDATE calls SET sid=? WHERE id=?', sid, g.id);
      l.agains = (l.agains || 0) + 1; s.count.dials++;
      if (s.again !== g) this.gateway.hangup(sid); else if (g.on) l.sid = sid;
    } catch (e) { this.endAgain('failed'); throw e; }
  }
  // Closes the call-back, whatever state it's in. Once they have picked up, hanging up is the normal Hang up's job.
  endAgain(result = 'no answer', message = null, s = this.s) {
    const g = s?.again; if (!g) return; s.again = null;
    if (!g.on && g.sid) this.gateway.hangup(g.sid);
    if (g.id) this.db.run('UPDATE calls SET result=?, ended_at=COALESCE(ended_at,?) WHERE id=?', g.on ? 'talked' : result, this.now(), g.id);
    if (s.active) { s.active.againMsg = message; if (!g.on) s.active.status = 'ended'; }
    this.changed();
  }
  againAnswered(id) {
    const s = this.s, g = s?.again, l = s?.active; if (!g || g.id !== id || !l) return { do: 'hangup' };
    if (!g.on) {
      g.on = true; if (g.sid) l.sid = g.sid; l.ended = null; l.held = false; l.by = 'human'; l.confirmed = true; l.status = 'connected'; l.talkStart = this.now(); s.state = 'talking';
      this.db.run('UPDATE calls SET answered_at=? WHERE id=?', l.talkStart, id); if (s.muted) this.unmute(s); this.changed();
    }
    return { do: 'connect', session: s.id };
  }
  againStatus(id, status) {
    const s = this.s, g = s?.again, l = s?.active; if (!g || g.id !== id || !l) return;
    if (status === 'ringing') { if (!g.on) { g.status = 'ringing'; l.status = 'ringing'; this.changed(); } return; }
    const ended = { completed: 'no answer', busy: 'busy', 'no-answer': 'no answer', failed: 'failed', canceled: 'no answer' }[status]; if (!ended) return;
    if (g.on) { l.ended = this.now(); l.status = 'ended'; s.state = 'wrapup'; this.db.run('UPDATE calls SET ended_at=? WHERE id=?', l.ended, l.id); }
    this.endAgain(ended, g.on ? null : { busy: 'The line was busy.', failed: 'The call did not go through.' }[ended] || 'They did not pick up.');
  }

  // ---- mute, add call, merge ----
  async mute(on) {
    const s = this.s; if (!s || !s.agentSid && s.via !== 'browser') throw new Error('You are not on a call.');
    await this.gateway.setMuted(s.id, s.agentSid, !!on);
    if (this.s === s) { s.muted = !!on; this.changed(); }
  }
  // Never start a new conversation muted.
  unmute(s) {
    this.gateway.setMuted(s.id, s.agentSid, false).then(() => { s.muted = false; this.changed(); })
      .catch(() => { this.notice = 'You may still be muted. Press Unmute.'; this.changed(); });
  }
  async addCall(raw) {
    const s = this.s, l = s?.active, phone = normalize(raw);
    if (!l || l.ended) throw new Error('You need to be on a call first.');
    if (!phone) throw new Error('That phone number does not look right.');
    if (phone === l.contact.phone) throw new Error('That is the client you are already talking to.');
    if (s.third) throw new Error('You already added someone. Hang up on them first.');
    const numbers = this.db.all('SELECT * FROM numbers WHERE enabled=1'), from = pickCallerId(phone, numbers, this.db.setting('mainNumber', null))?.number;
    l.by = 'human'; l.confirmed = true;                       // voicemail detection can't cut this call now
    const t = s.third = { id: Math.random().toString(36).slice(2, 10), phone, status: 'calling', merged: false };
    this.changed();
    try {
      await this.gateway.setHold(s.id, l.sid, true); l.held = true; this.changed(); // client hears hold music
      if (this.s !== s || s.third !== t || s.active !== l) return;
      const sid = t.sid = await this.gateway.callThird(s.id, t.id, phone, from);
      if (this.s !== s || s.third !== t) this.gateway.hangup(sid);
    } catch (e) { if (s.third === t) s.third = null; await this.unhold(s, l); this.changed(); throw e; }
  }
  async unhold(s, l) {
    if (!l?.held || l.ended) return;
    try { await this.gateway.setHold(s.id, l.sid, false); l.held = false; }
    catch { this.notice = 'Your client is still on hold. Press Take off hold.'; }
    this.changed();
  }
  async resumeClient() { const s = this.s; if (s?.active) await this.unhold(s, s.active); }
  async merge() {
    const s = this.s, t = s?.third;
    if (!t || t.status !== 'on') throw new Error('Wait for the other person to pick up first.');
    if (!s.active || s.active.ended) throw new Error('Your client already hung up.');
    await this.gateway.setHold(s.id, s.active.sid, false);
    s.active.held = false; t.merged = true; this.changed();
  }
  dropThird() { const s = this.s, t = s?.third; if (!t) return; s.third = null; if (t.sid) this.gateway.hangup(t.sid); if (s.manual && s.active?.ended) return this.stop(); this.changed(); return this.unhold(s, s.active); }
  thirdAnswered(sessionId, id) { const t = this.s?.id === sessionId && this.s.third; if (!t || t.id !== id) return false; t.status = 'on'; this.changed(); return true; }
  thirdStatus(sessionId, id, status) {
    const s = this.s, t = s?.id === sessionId && s.third; if (!t || t.id !== id) return;
    if (status === 'ringing') { if (t.status === 'calling') t.status = 'ringing'; return this.changed(); }
    if (!['completed', 'busy', 'no-answer', 'failed', 'canceled'].includes(status)) return;
    this.notice = t.status === 'on' ? 'The person you added hung up.' : 'The person you added did not pick up.';
    s.third = null; if (s.manual && s.active?.ended) return this.stop(); this.unhold(s, s.active); this.changed();
  }

  confirmHuman() { const l = this.s?.active; if (l) { l.by = 'human'; l.confirmed = true; this.changed(); } }
  // Twilio worked out who picked up after the call was already over. A voicemail is not a dropped person, so it stops counting as one.
  // Only Twilio's answer can change this. A person stays counted.
  lateAnswer(id, answeredBy) {
    if (!/^(machine|fax|human)/.test(answeredBy)) return;
    const n = this.db.run("UPDATE calls SET answered_by=?, result=CASE WHEN ? THEN 'voicemail' ELSE result END WHERE id=? AND result='abandoned' AND COALESCE(answered_by,'') NOT LIKE 'human%'", answeredBy, /^(machine|fax)/.test(answeredBy) ? 1 : 0, id).changes;
    if (n) this.changed();
  }
  release(s, l) { if (s.active === l) { s.active = null; s.state = 'dialing'; s.nextAt = this.now() + 500; } }

  status(id, status) {
    if (this.againIds.has(Number(id))) return this.againStatus(Number(id), status);
    const l = this.line(id), s = this.orphans.get(Number(id)) || this.s;
    if (!l) return;
    if (status === 'ringing') { l.ringingAt ||= this.now(); if (!l.answeredAt) l.status = 'ringing'; return this.changed(); }
    const ended = { completed: 1, busy: 'busy', 'no-answer': 'no answer', failed: 'failed', canceled: 'no answer' }[status];
    if (!ended) return;
    if (l === s.active) {
      l.ended = this.now(); l.status = 'ended';
      this.db.run('UPDATE calls SET ended_at=? WHERE id=?', l.ended, l.id);
      if (s.manual && s.third?.status !== 'on') return this.closeLine(s, l, 'talked');
      if (s.state === 'talking') s.state = 'wrapup';
      return this.changed();
    }
    let r = ended;
    if (r === 1) r = !l.answeredAt ? 'no answer' : l.by === 'machine' ? 'voicemail' : 'abandoned';
    this.closeLine(s, l, r);
  }

  closeLine(s, l, result, opt = {}) {
    if (!s.lines.delete(l.id)) return;
    this.orphans.delete(l.id);
    const now = this.now();
    this.db.run('UPDATE calls SET result=?, ended_at=COALESCE(ended_at,?) WHERE id=?', result, now, l.id);
    if (s.manual) {
      // Calling by hand never undoes "done"; it only keeps the dialer from ringing them again today.
      if (l.contact.id) this.db.run("UPDATE contacts SET attempts=attempts+1, next_at=MAX(next_at,?) WHERE id=? AND status IN ('new','retry')", now + 24 * 36e5, l.contact.id);
      if (!opt.notPlaced) this.strike(l.contact, result === 'failed');
      if (this.s === s) this.stop({ 'no answer': 'No answer.', busy: 'The line was busy.', failed: 'The call did not go through.' }[result] || null);
      return;
    }
    if (result === 'talked' && !l.outcome) { // session ended mid-call without an outcome picked
      this.db.run("UPDATE contacts SET attempts=attempts+1, status='retry', next_at=?, last_result='talked' WHERE id=?", now + 24 * 36e5, l.contact.id);
    }
    else if (opt.notPlaced && !opt.badNumber) this.db.run('UPDATE contacts SET next_at=? WHERE id=?', now + 6e5, l.contact.id);
    else if (result === 'failed' && !opt.badNumber) { this.db.run("UPDATE contacts SET status='retry', next_at=?, last_result='failed', attempts=attempts+1 WHERE id=?", now + 36e5 * 4, l.contact.id); this.capAttempts(s, l); }
    else if (result === 'failed') this.finishContact(l.contact.id, 'bad number');
    else if (result !== 'talked') this.retryLater(s, l, result);
    if (!opt.notPlaced) this.strike(l.contact, result === 'failed');
    if (!s.lines.size && s.state === 'dialing') s.nextAt = Math.max(s.nextAt, now + this.gapMs);
    this.changed();
  }
  retryLater(s, l, result) {
    this.db.run("UPDATE contacts SET attempts=attempts+1, status='retry', next_at=?, last_result=? WHERE id=?", this.now() + s.campaign.retry_hours * 36e5, result, l.contact.id);
    this.capAttempts(s, l);
  }
  capAttempts(s, l) { this.db.run("UPDATE contacts SET status='done' WHERE id=? AND attempts>=?", l.contact.id, s.campaign.max_attempts); }

  // ---- buttons ----
  hangup() { const s = this.s, l = s?.active; if (s?.manual) return this.stop(); if (s?.third?.sid) this.gateway.hangup(s.third.sid); if (s) s.third = null; if (l && !l.ended) this.gateway.hangup(l.sid); }

  outcome({ outcome, notes = '', callbackAt = null }) {
    const s = this.s, l = s?.active, o = OUTCOMES[outcome];
    if (!l || s.manual) throw new Error('There is no call to save.');
    if (!o) throw new Error('Pick an outcome first.');
    this.hangup(); this.endAgain();
    if (s.muted) this.unmute(s);
    this.notice = null;
    l.outcome = outcome;
    const talked = outcome !== 'voicemail', now = this.now();
    this.db.run('UPDATE calls SET disposition=?, notes=? WHERE id=?', outcome, String(notes).slice(0, 5000), l.id);
    if (outcome === 'dnc') this.addDnc(l.contact.phone, 'asked on a call');
    // What you pick after a call beats an earlier move.
    if (outcome === 'interested') this.db.run("UPDATE contacts SET moved=NULL WHERE id=? AND moved NOT IN ('in-process','closed')", l.contact.id);
    if (['not_interested', 'wrong_number', 'dnc'].includes(outcome)) this.db.run("UPDATE contacts SET moved=NULL WHERE id=? AND moved='interested'", l.contact.id);
    s.active = null; s.state = 'dialing'; s.nextAt = now + this.gapMs;
    if (talked) {
      s.count.talks++;
      this.closeLine(s, l, 'talked');
      if (o.done) { this.db.run("UPDATE contacts SET attempts=attempts+1 WHERE id=?", l.contact.id); this.finishContact(l.contact.id, outcome); }
      else {
        const at = Number(callbackAt) > now ? Number(callbackAt) : now + 24 * 36e5;
        this.db.run("UPDATE contacts SET attempts=attempts+1, status='retry', next_at=?, last_result='callback' WHERE id=?", at, l.contact.id);
      }
    } else this.closeLine(s, l, 'voicemail');
    if (s.pauseAfter && !s.lines.size) { s.state = 'paused'; s.pauseAfter = false; }
    this.emit('saved', l.id);
    this.changed();
  }
  addDnc(phone, source) {
    const p = normalize(phone); if (!p) return false;
    this.db.run('INSERT OR IGNORE INTO dnc VALUES(?,?,?)', p, source, this.now());
    this.db.run("UPDATE contacts SET status='done', last_result='do not call' WHERE phone=? AND status IN ('new','retry')", p);
    return true;
  }

  view() {
    const s = this.s;
    const base = { notice: this.notice, session: null, ai: this.aiLines?.() || [], run: this.aiRun?.() || null };
    if (!s) return base;
    const line = (l) => ({ id: l.id, name: [l.contact.first, l.contact.last].filter(Boolean).join(' ') || 'No name', phone: l.contact.phone, city: l.contact.city, state: l.contact.state, from: l.from, match: l.match, status: l.status, by: l.by, since: l.ringingAt || l.placedAt });
    const a = s.active;
    return { ...base, session: {
      id: s.id, manual: !!s.manual, standby: !!s.standby, to: s.manual ? { name: [s.contact.first, s.contact.last].filter(Boolean).join(' '), phone: s.contact.phone, from: s.contact.from } : null, via: s.via, state: s.state, aiHold: s.holdUntil > this.now(), pausing: s.pauseAfter, ending: !!s.ending, campaign: { name: s.filter.label || 'Clients', lines: s.campaign.lines, script: s.campaign.script },
      linesNow: s.linesNow || s.campaign.lines, count: s.count, muted: !!s.muted, third: s.third && { phone: s.third.phone, status: s.third.status, merged: s.third.merged }, drop: this.dropStats(s.campaign.id),
      lines: [...s.lines.values()].map(line),
      active: a && { ...line(a), talkStart: a.talkStart, ended: a.ended || null, again: s.again && !s.again.on ? s.again.status : null, againMsg: a.againMsg || null, canAgain: !!a.ended && !s.again && !s.third && (a.agains || 0) < 2, held: !!a.held, zones: clockZones(a.contact.phone, a.contact.state, a.contact.details?.timezone), client: clientInfo(a.contact), contactId: a.contact.id, attempts: a.contact.attempts,
        history: this.db.all("SELECT started_at, result, disposition, notes FROM calls WHERE phone=? AND id<>? ORDER BY id DESC LIMIT 5", a.contact.phone, a.id) } } };
  }
}
module.exports = { GROUP_OF, HELD, stageTab, clientInfo, detailsOf, Engine, OUTCOMES, DEFAULT_SKIP, skipTest, plain };
