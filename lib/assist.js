// AI Assist: answers incoming texts for you, as you ("I"), and works the lead by the instructions you write.
// It can wait for you to OK each reply first. Collected details go in a note on the client.
const P = require('./phone');

// What it texts people until you change it on the AI Assist page.
const NOTES = `Get the client's date of birth and yearly income before taxes. If they are married or mention a spouse, also get the spouse's yearly income. If the amount of life insurance coverage they want has never come up, ask that first.
Ask like this: "I just need to confirm your date of birth and yearly income before taxes."
When you have the date of birth and the income (and the spouse's income if married), thank them and say: "I'll work on your file and follow up before end of day, or worst case within 24 hours."

If they say no ("changed my mind", "already covered", "not interested"), push back once, kindly, with something like "I'd still be happy to run a quick comparison so you can see your options." If you already pushed back once in this conversation and they still say no, close politely.`;
const DEFAULTS = { mode: 'off', wait: 10, approve: true, hours: true, since: 0, notes: NOTES };
const BUSY = /process|closed|funded|underwrit|submitted|approved|clear to close|docs out|signing|won|lost|dead/i; // files you are already working, or that are over
const DAY = 864e5;

// One line of the conversation for the AI. Texts that never reached them are marked, so it doesn't build on them.
const lineOf = (m) => (m.kind === 'call' ? (m.me ? '[I called them]' : '[They called]') : `${m.me ? (m.failed ? 'ME (NOT DELIVERED, the client never saw this)' : m.retrying ? 'ME (still being delivered)' : 'ME') : 'CLIENT'}: ${m.text || '(picture)'}`);
function prompt(s, c, now) {
  const me = s.agentName || 'the owner', co = s.company || 'our company', he = s.woman ? 'She' : 'He';
  const file = [['First name', c.first], ['State', c.state]].filter(([, v]) => v).map(([k, v]) => `- ${k}: ${v}`).join('\n') || '- Nothing on file.';
  return `You answer text messages for ${me} at ${co}. You write AS ${me}, in first person ("I"). Never write ${me}'s name or any part of it (not even the first name), never introduce yourself by name, never say "${me} will", never say you will go over, check or review anything with someone else, never sign the text.

What we have on file for this client:
${file}

WHAT ${me.toUpperCase()} WANTS YOU TO DO:
${s.notes?.trim() || 'No instructions yet. Keep the conversation friendly and hand anything of substance over.'}
When you have everything those instructions ask for, set "ready" to true.

HOW TO WRITE: like a busy, friendly person texting. One or two short sentences. Use their first name sometimes. No emojis, no links, no sign-off, no exclamation-mark overload, no words in ALL CAPS. Never repeat a question they already answered. Never ask the same question twice in a row: if your last question has no answer yet, don't ask it again. Lines marked NOT DELIVERED never reached the client: they never saw them, so never refer to them (no "like I said", "double-check"); if that question still matters, ask it fully, as if for the first time.
Phone companies block texts that sound like ads: no promises about money or speed, no "free", "guaranteed" or "no hassle".

IF THEY SAY NO ("changed my mind", "not interested", "no thanks"): be kind, close politely, and set "done" to true, unless the instructions above say otherwise.
IF THEIR SITUATION IS DIFFERENT from what you expected: never turn them down or say it may not fit. Ask what they're looking to do, and set "handoff" to true.
IF THEY SAY "stop", "unsubscribe", "don't text me", "wrong number", or are angry: do not reply. Use action "none" and set "optout" to true.
IF THEY ASK whether they are talking to a bot, AI, or a real person: be honest. Reply: "I'm an automated assistant helping ${me} with texts. ${he}'ll reply to you personally shortly." Set "handoff" to true.
NEVER, whatever the instructions say: quote or guess prices, rates, payments or fees; say anyone is approved or qualifies; give financial, legal or medical advice; promise a call at a time; ask for a Social Security number, account numbers or ID. For any of those, or any question you can't answer, use action "handoff" (no text) so ${me} answers himself. If they text a Social Security number, use action "handoff".
IF THEY ASK FOR A CALL or give a time: reply briefly that the time works ("Sounds good, talk then.") only if they named it, and set "handoff" to true.
IF NO REPLY IS NEEDED (a thumbs up, "ok thanks" after you already said you'd follow up): action "none".

The time now is ${new Date(now).toUTCString()}.

Answer with ONLY a JSON object, nothing else:
{"action":"reply"|"handoff"|"none","text":"the text to send, or empty","ready":false,"done":false,"handoff":false,"optout":false,"why":"a few words for ${me} on what you did or why you handed it to him","facts":{"Name of the detail":"what they said"}}
"facts" holds only details the client gave in the conversation, word for word or close to it. Leave it empty if they gave none.`;
}

// A text that means "stop contacting me": carrier keywords on their own, or a clear ask in any words.
const STOPWORD = /^(stop|stop all|stopall|stop please|please stop|unsubscribe|cancel|end|quit|opt ?out|revoke|remove|remove me)$/i;
const STOPASK = /\b(stop (texting|calling|messaging|contacting)|take me off|remove me|unsubscribe|lose my number|leave me alone|do not call list)\b|\b(do not|don'?t) (call|text|contact|message)( me)?( again| anymore| ever again)?$/i;
// Does a text use the owner's name? Any part of it counts: "Alex" as much as "Alex Rivera".
const namesMe = (text, name) => String(name || '').split(/\s+/).map((w) => w.replace(/[^\w]/g, '')).filter((w) => w.length >= 3).some((w) => new RegExp(`\\b${w}\\b`, 'i').test(String(text || '')));
const isStop = (t) => { const s = String(t || '').trim().replace(/[.!\s]+$/g, '').trim(); return !!s && (STOPWORD.test(s) || STOPASK.test(s)); };
const parse = (t) => { const m = String(t || '').match(/\{[\s\S]*\}/); if (!m) throw new Error('The AI did not answer clearly.'); const o = JSON.parse(m[0]); if (!['reply', 'handoff', 'none'].includes(o.action)) o.action = 'handoff'; o.text = String(o.text || '').trim().slice(0, 600); if (o.action === 'reply' && !o.text) o.action = 'handoff'; o.facts = o.facts && typeof o.facts === 'object' ? o.facts : {}; return o; };
const factsOf = (f) => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [String(k).replace(/_/g, ' ').trim().slice(0, 40), String(v ?? '').trim().slice(0, 80)]).filter(([k, v]) => k && v && !/social|ssn/i.test(k)).slice(0, 12));

// Practice mode: a believable answer without an AI account.
function pretend(c, history, s = {}) {
  const said = (history.filter((m) => !m.me).at(-1)?.text || '').toLowerCase(), first = c.first || 'there';
  if (/stop|unsubscribe|don'?t text/.test(said)) return { action: 'none', optout: true, why: 'They asked to stop.', facts: {} };
  if (/rate|payment|approve/.test(said)) return { action: 'handoff', why: 'They asked about rates or approval.', facts: {} };
  if (/bot|real person|\bai\b/.test(said)) return { action: 'reply', text: `I'm an automated assistant helping ${s.agentName || 'the owner'} with texts. ${s.woman ? 'She' : 'He'}'ll reply to you personally shortly.`, handoff: true, why: 'They asked if this is a bot.', facts: {} };
  if (/\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4}/.test(said)) return { action: 'reply', text: `Perfect, thank you ${first}! I'll follow up with you soon.`, ready: true, why: 'Practice: they gave their birthdate.', facts: { Birthdate: said.match(/\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4}/)[0] } };
  if (/no thanks|not interested|changed my mind|already (have|working)/.test(said)) return { action: 'reply', text: `Totally understand, ${first}. If anything changes, just text me here.`, done: true, why: 'They said no.', facts: {} };
  return { action: 'reply', text: `Thanks ${first}! When is a good time to talk?`, why: 'Practice reply.', facts: {} };
}

class Assist {
  constructor({ db, texts, model, settings, demo, ignoreHours, talk, note, onSent }) {
    Object.assign(this, { db, texts, model, settings, demo, ignoreHours, talk, note, onSent: onSent || (() => {}) });
    db.raw.exec(`CREATE TABLE IF NOT EXISTS assist(id INTEGER PRIMARY KEY, contact_id INTEGER, said_at INTEGER, said TEXT, state TEXT, draft TEXT, facts TEXT, sent TEXT, why TEXT, kind TEXT, has TEXT, at INTEGER, done_at INTEGER);
      CREATE UNIQUE INDEX IF NOT EXISTS assist_one ON assist(contact_id, said_at);`);
    const has = new Set(db.all('PRAGMA table_info(contacts)').map((c) => c.name));
    if (!has.has('ai_text')) db.run('ALTER TABLE contacts ADD COLUMN ai_text TEXT'); // {paused, ready, has:[...]}: never the details themselves
    const acols = new Set(db.all('PRAGMA table_info(assist)').map((x) => x.name));
    if (!acols.has('facts')) db.run('ALTER TABLE assist ADD COLUMN facts TEXT');
    if (!acols.has('retry_of')) db.run('ALTER TABLE assist ADD COLUMN retry_of INTEGER'); // a reworded text, after the first did not go through
    if (!acols.has('checked')) db.run('ALTER TABLE assist ADD COLUMN checked INTEGER'); // when it was last checked for delivery
    db.run("UPDATE assist SET facts=NULL WHERE state<>'waiting'"); // details wait only as long as the reply does
    this.busy = false;
  }
  brief() { return { ...this.settings(), notes: this.conf().notes }; }
  conf() { return { ...DEFAULTS, ...this.db.setting('assist', {}) }; }
  setConf(b) {
    const c = this.conf(), n = { ...c }; if (typeof b.notes === 'string') { n.notes = b.notes.trim().slice(0, 6000); if (!n.notes) n.mode = 'off'; }
    if (b.mode && b.mode !== 'off' && !n.notes) throw new Error('Write what it should say first, then turn it on.');
    if (['off', 'wait', 'all'].includes(b.mode)) { if (c.mode === 'off' && b.mode !== 'off') n.since = Date.now(); n.mode = b.mode; }
    if ([5, 10, 15, 30, 60].includes(Number(b.wait))) n.wait = Number(b.wait);
    if (typeof b.approve === 'boolean') n.approve = b.approve; if (typeof b.hours === 'boolean') n.hours = b.hours;
    this.db.setSetting('assist', n); return n;
  }
  state(c) { try { return JSON.parse(c.ai_text || '{}') || {}; } catch { return {}; } }
  setState(id, patch) { const c = this.db.get('SELECT ai_text FROM contacts WHERE id=?', id); const s = { ...this.state(c || {}), ...patch }; this.db.run('UPDATE contacts SET ai_text=? WHERE id=?', JSON.stringify(s), id); return s; }
  // Why it would not text this person right now, or null if it may.
  blocked(c, { manual } = {}) {
    const s = this.settings(), st = this.state(c);
    if (c.gone) return 'No longer in your clients.'; if (!c.phone) return 'No working phone number.';
    if (c.blocked || this.db.get('SELECT 1 FROM dnc WHERE phone=?', c.phone)) return 'On do not call.';
    if (!manual && st.paused) return 'AI Assist is paused for this client.';
    if (!manual && st.ready) return 'Already got everything. Waiting on you.';
    if (c.stage && BUSY.test(c.stage)) return `In "${c.stage}", so it leaves them to you.`;
    if (s.states?.length && c.state && !s.states.includes(c.state)) return 'Not in one of your licensed states.';
    if (this.conf().hours && !this.ignoreHours && !P.canCallNow(c.phone, c.state, s.hours || { start: 9, end: 20, sunday: false }).ok) return 'Outside calling hours where they live.';
    return null;
  }
  // Texts waiting on an answer from you.
  due(now = Date.now()) {
    const c = this.conf(); if (c.mode === 'off') return [];
    const wait = c.mode === 'wait' ? c.wait * 60e3 : 0;
    return this.db.all(`SELECT c.* FROM contacts c WHERE c.gone=0 AND c.said IS NOT NULL AND COALESCE(c.said_by,'text')='text' AND c.said_at>=? AND c.said_at>? AND c.said_at<=? AND c.said_at>COALESCE(c.mine_at,0)
      AND NOT EXISTS (SELECT 1 FROM assist a WHERE a.contact_id=c.id AND a.said_at=c.said_at) ORDER BY c.said_at LIMIT 200`, c.since || now, now - DAY, now - wait);
  }
  async tick(now = Date.now()) {
    if (this.busy || (!this.model && !this.demo)) return; this.busy = true;
    try {
      let n = 0; for (const c of this.due(now)) { if (n >= 5) break; if (this.blocked(c)) continue; n++; await this.draft(c, { auto: true }).catch((e) => console.error('AI Assist:', e.message)); }
      await this.checkSent(now).catch((e) => console.error('AI Assist delivery check:', e.message));
    }
    finally { this.busy = false; }
  }
  // Texts it sent that did not go through: reword once and try again. If the reword fails too, or the phone can't get texts, hand it to you.
  async checkSent(now = Date.now()) {
    const rows = this.db.all("SELECT * FROM assist WHERE state='sent' AND checked IS NULL AND done_at BETWEEN ? AND ? ORDER BY done_at LIMIT 4", now - 3 * 36e5, now - 90e3);
    for (const a of rows) {
      const c = this.db.get('SELECT * FROM contacts WHERE id=?', a.contact_id); if (!c) { this.db.run('UPDATE assist SET checked=? WHERE id=?', now, a.id); continue; }
      const history = (await this.talk(c)).filter((m) => m.kind === 'text');
      const same = (x) => String(x || '').replace(/\s+/g, ' ').trim();
      const mine = history.filter((m) => m.me && same(m.text) === same(a.sent) && Math.abs((m.at || 0) - a.done_at) < 15 * 60e3).pop();
      if (!mine) { if (now - a.done_at > 30 * 60e3) this.db.run('UPDATE assist SET checked=? WHERE id=?', now, a.id); continue; }
      if (!mine.failed) { if (!mine.retrying && now - a.done_at > 20 * 60e3) this.db.run('UPDATE assist SET checked=? WHERE id=?', now, a.id); continue; } // carriers can fail a text a few minutes late
      this.db.run('UPDATE assist SET checked=? WHERE id=?', now, a.id);
      const why = mine.why || 'the phone company did not deliver it';
      if (/3003[24]|not registered/i.test(why)) { // the number has to be registered first: new words won't help
        this.db.run("INSERT OR IGNORE INTO assist(contact_id, said_at, said, state, why, kind, at, retry_of) VALUES(?,?,?,'handoff',?,'failed',?,?)", c.id, a.said_at + 2, a.said, 'Not delivered: your texting number is not registered with the phone companies yet. Finish A2P 10DLC registration in Twilio.', now, a.id);
        continue;
      }
      const name = [c.first, c.last].filter(Boolean).join(' ') || 'them';
      // Can't fix with new words: they opted out, the number can't get texts, or this was already a second try.
      if (a.retry_of || /unsubscrib|opt.?out|stop|blacklist|landline|not a mobile|unreachable|invalid|21610|30006|30005|30003/i.test(why) || (c.said_at || 0) > a.said_at || (c.mine_at || 0) > a.done_at + 60e3) {
        this.setState(c.id, { paused: true });
        this.db.run("INSERT OR IGNORE INTO assist(contact_id, said_at, said, state, why, kind, at, retry_of) VALUES(?,?,?,'handoff',?,'failed',?,?)", c.id, a.said_at + 2, a.said, `${a.retry_of ? 'The reworded text did not go through either' : 'The text did not go through'} (${why}). AI Assist is paused for ${name}. Try calling.`, now, a.id);
        continue;
      }
      if (this.blocked(c, { manual: true })) continue;
      let o;
      try {
        if (this.demo && !this.model?.key) o = { action: 'reply', text: `Hi ${c.first || 'there'}, just following up. What's the best way to reach you?` };
        else {
          const lines = history.slice(-30).map(lineOf).join('\n');
          const out = await this.model.stream({ system: prompt(this.brief(), c, now), messages: [{ role: 'user', content: `The conversation so far, oldest first:\n${lines}\n\nMy last text (the final ME line) was NOT delivered. The phone company blocked it: ${why}. The client never saw it, so your text must make sense on its own: never refer to it (no "those numbers", "double-check", "like I said") and include the actual details it asked about. Carriers filter texts that sound like ads. Write a different text with the same goal that is more likely to get through: plain and personal, under 160 characters if you can, one simple question, nothing that sounds like an ad (no "approved", "guaranteed", "free", "rates"), no links, no all caps. Don't repeat the blocked wording. Write my next text, as JSON.` }], max: 400 });
          o = parse(out.filter((b) => b.type === 'text').map((b) => b.text).join(''));
        }
      } catch (e) { continue; }
      if (o.action !== 'reply' || !o.text) continue;
      const ins = this.db.run("INSERT OR IGNORE INTO assist(contact_id, said_at, said, state, draft, why, kind, at, retry_of) VALUES(?,?,?,'waiting',?,?,'retry',?,?)", c.id, a.said_at + 1, a.said, o.text, `The first text did not go through (${why}). Reworded so it is more likely to get through.`, now, a.id);
      if (ins.changes && !this.conf().approve) await this.send(Number(ins.lastInsertRowid)).catch(() => {});
    }
  }
  // Write a reply for one person. Sends it, or keeps it for your OK.
  async draft(c, { auto } = {}) {
    if (!this.model && !this.demo) throw new Error('AI Assist needs the Claude key first (Settings, Connections).');
    if (!this.conf().notes) throw new Error('Write what AI Assist should say first (AI Assist page).');
    const why = this.blocked(c, { manual: !auto }); if (why) throw new Error(why);
    const ins = this.db.run("INSERT OR IGNORE INTO assist(contact_id, said_at, said, state, at) VALUES(?,?,?,'thinking',?)", c.id, c.said_at || Date.now(), c.said, Date.now());
    let row = ins.changes ? { id: Number(ins.lastInsertRowid) } : this.db.get('SELECT id, state FROM assist WHERE contact_id=? AND said_at=?', c.id, c.said_at);
    if (!ins.changes) { if (row.state === 'waiting' || row.state === 'thinking') throw new Error('There is already a reply waiting for this text.'); this.db.run("UPDATE assist SET state='thinking', at=? WHERE id=?", Date.now(), row.id); }
    try {
      const history = (await this.talk(c)).filter((m) => m.kind === 'text' || m.kind === 'call').slice(-40);
      const last = history.at(-1);
      if (last && last.me) { this.finish(row.id, 'skipped', { why: last.kind === 'call' ? 'You called them after their text.' : 'You already answered.' }); return { state: 'skipped' }; }
      const lines = history.map(lineOf).join('\n') || `CLIENT: ${c.said}`;
      let o;
      if (this.demo && !this.model?.key) o = pretend(c, history, this.settings());
      else { const out = await this.model.stream({ system: prompt(this.brief(), c, Date.now()), messages: [{ role: 'user', content: `The conversation so far, oldest first:\n${lines}\n\nWrite my next text, as JSON.` }], max: 500 }); o = parse(out.filter((b) => b.type === 'text').map((b) => b.text).join(''));
        // Never name the owner: ask once more, then leave it for him.
        const named = (x) => x.action === 'reply' && namesMe(x.text, this.settings().agentName);
        if (named(o)) {
          const again = await this.model.stream({ system: prompt(this.brief(), c, Date.now()), messages: [{ role: 'user', content: `The conversation so far, oldest first:\n${lines}\n\nWrite my next text, as JSON.` }, { role: 'assistant', content: JSON.stringify(o) }, { role: 'user', content: `That text names ${this.settings().agentName}. I am ${this.settings().agentName}: write it again in first person ("I"), with no name and without saying I will check with anyone. JSON only.` }], max: 500 });
          o = parse(again.filter((b) => b.type === 'text').map((b) => b.text).join(''));
          if (named(o)) o = { ...o, action: 'handoff', why: 'The AI kept using your name, so this one is yours to answer.' };
        }
      }
      if (isStop(c.said)) o = { action: 'none', optout: true, why: 'They asked to stop.', facts: o.facts || {} };
      o.facts = factsOf(o.facts); const has = Object.keys(o.facts);
      this.db.run('UPDATE assist SET has=? WHERE id=?', JSON.stringify(has), row.id); this.setState(c.id, { has });
      if (o.optout) { this.setState(c.id, { paused: true }); this.onStop?.(c); this.finish(row.id, 'handoff', { kind: 'stop', why: 'They asked to stop. They are on do not call now, and AI Assist is off for them.' }); return { state: 'handoff' }; }
      if (o.action === 'none') { this.finish(row.id, 'quiet', { why: o.why || 'No reply needed.' }); return { state: 'quiet' }; }
      if (o.action === 'handoff') { this.finish(row.id, 'handoff', { why: o.why || 'This one needs you.' }); return { state: 'handoff' }; }
      const kind = o.ready ? 'ready' : o.handoff ? 'handoff' : o.done ? 'done' : 'reply';
      this.db.run("UPDATE assist SET draft=?, why=?, kind=?, state='waiting' WHERE id=?", o.text, String(o.why || '').slice(0, 200), kind, row.id);
      if (o.ready) this.db.run('UPDATE assist SET facts=? WHERE id=?', JSON.stringify(o.facts), row.id);
      if (auto && !this.conf().approve) return await this.send(row.id);
      return { state: 'waiting', id: row.id };
    } catch (e) { this.finish(row.id, 'failed', { why: e.message }); throw e; }
  }
  finish(id, state, { why, kind, sent } = {}) { this.db.run('UPDATE assist SET state=?, why=COALESCE(?,why), kind=COALESCE(?,kind), sent=COALESCE(?,sent), done_at=?, facts=NULL WHERE id=?', state, why ?? null, kind ?? null, sent ?? null, Date.now(), id); }
  // Send a reply (yours to edit first).
  async send(id, text) {
    const a = this.db.get('SELECT * FROM assist WHERE id=?', Number(id)); if (!a || a.state !== 'waiting') throw new Error('That reply is gone. Refresh the page.');
    const c = this.db.get('SELECT * FROM contacts WHERE id=?', a.contact_id), body = String(text ?? a.draft ?? '').trim();
    if (!body) throw new Error('Write the reply first.'); if (body.length > 1000) throw new Error('That is too long for a text.');
    // A reworded retry: only stale if you texted them yourself after the first try, or they texted again.
    const first = a.retry_of ? this.db.get('SELECT done_at FROM assist WHERE id=?', a.retry_of) : null;
    if (first) { if ((c.said_at || 0) > a.said_at - 1 || (c.mine_at || 0) > (first.done_at || 0) + 60e3) { this.finish(a.id, 'skipped', { why: 'Something changed since the first text, so this retry was not sent.' }); throw new Error('Something changed since the first text (you or they texted), so this retry was not sent.'); } }
    else if ((c.mine_at || 0) > a.said_at || (c.said_at || 0) > a.said_at) { this.finish(a.id, 'skipped', { why: (c.mine_at || 0) > a.said_at ? 'You already answered.' : 'They texted again, so this reply is out of date.' }); throw new Error((c.mine_at || 0) > a.said_at ? 'You already answered them, so this was not sent.' : 'They texted again. This reply is out of date, so it was not sent.'); }
    const why = this.blocked(c, { manual: true }); if (why) throw new Error(`Not sent. ${why}`);
    if (this.texts) await this.texts.send(c, body);
    const now = Date.now(); this.db.run('UPDATE contacts SET mine=?, mine_at=?, last_contact=? WHERE id=?', body, now, now, c.id);
    this.finish(a.id, 'sent', { sent: body });
    if (a.kind === 'ready') {
      this.setState(c.id, { ready: now, paused: true });
      let f = {}; try { f = JSON.parse(a.facts || '{}') || {}; } catch {}
      const lines = Object.entries(factsOf(f)).map(([k, v]) => `${k}: ${v}`);
      this.note?.(c.id, ['AI Assist: got everything it was asked to get. The client texted:', ...lines, 'Check the conversation to be sure.'].join('\n'));
    }
    if (a.kind === 'handoff' || a.kind === 'done') this.setState(c.id, { paused: true });
    this.onSent(c.id); return { state: 'sent' };
  }
  skip(id) { const a = this.db.get('SELECT id, state FROM assist WHERE id=?', Number(id)); if (!a) throw new Error('Not found.'); if (['waiting', 'handoff', 'failed'].includes(a.state)) this.finish(a.id, a.state === 'waiting' ? 'skipped' : 'cleared'); return { ok: true }; }
  list(tab) {
    const who = 'c.first, c.last, c.phone, c.stage, c.ai_text';
    if (tab === 'ready') return this.db.all(`SELECT c.id contact_id, ${who} FROM contacts c WHERE c.gone=0 AND json_extract(c.ai_text,'$.ready')>0 ORDER BY json_extract(c.ai_text,'$.ready') DESC LIMIT 100`).map((r) => ({ ...r, ...this.state(r), ai_text: undefined }));
    if (tab === 'sent') return this.db.all(`SELECT a.*, ${who} FROM assist a JOIN contacts c ON c.id=a.contact_id WHERE a.state='sent' ORDER BY a.done_at DESC LIMIT 200`).map((r) => ({ ...r, ai_text: undefined }));
    return this.db.all(`SELECT a.*, ${who} FROM assist a JOIN contacts c ON c.id=a.contact_id WHERE a.state IN ('waiting','handoff','failed') AND a.at>? ORDER BY a.at DESC LIMIT 100`, Date.now() - 3 * DAY).map((r) => ({ ...r, has: JSON.parse(r.has || '[]'), ai_text: undefined }));
  }
  counts() { return { waiting: this.db.get("SELECT COUNT(*) n FROM assist WHERE state IN ('waiting','handoff','failed') AND at>?", Date.now() - 3 * DAY).n, ready: this.db.get(`SELECT COUNT(*) n FROM contacts WHERE gone=0 AND json_extract(ai_text,'$.ready')>0`).n }; }
  client(id) { const c = this.db.get('SELECT * FROM contacts WHERE id=?', Number(id)); if (!c) throw new Error('Person not found.'); const s = this.state(c); return { paused: !!s.paused, ready: s.ready || null, has: s.has || [], mode: this.conf().mode, why: this.blocked(c, { manual: true }), waiting: this.db.get("SELECT id, draft FROM assist WHERE contact_id=? AND state='waiting' ORDER BY id DESC", c.id) || null, theirs: !!c.said && (c.said_at || 0) > (c.mine_at || 0) }; }
  pings(since) { return { now: Date.now(), list: this.db.all(`SELECT a.id, a.state, a.kind, a.draft, a.why, a.contact_id, c.first, c.last, c.phone FROM assist a JOIN contacts c ON c.id=a.contact_id WHERE COALESCE(a.done_at,a.at)>? AND ((a.state='waiting') OR (a.state='handoff') OR (a.state='sent' AND a.kind='ready')) ORDER BY a.id LIMIT 10`, Number(since) || Date.now()) }; }
}

function assistRoutes({ app, h, assist }) {
  app.get('/api/assist', h(() => ({ conf: assist.conf(), counts: assist.counts(), ai: !!(assist.model || assist.demo) })));
  app.put('/api/assist', h((q) => ({ conf: assist.setConf(q.body || {}) })));
  app.get('/api/assist/list', h((q) => ({ list: assist.list(String(q.query.tab || 'waiting')), counts: assist.counts() })));
  app.post('/api/assist/:id/send', h((q) => assist.send(q.params.id, q.body?.text)));
  app.post('/api/assist/:id/skip', h((q) => assist.skip(q.params.id)));
  app.get('/api/assist/client/:id', h((q) => assist.client(q.params.id)));
  app.put('/api/assist/client/:id', h((q) => { assist.client(q.params.id); const patch = {}; if (typeof q.body.paused === 'boolean') patch.paused = q.body.paused; if (q.body.restart) { patch.ready = null; patch.paused = false; } if (q.body.done) { patch.ready = null; patch.paused = true; } assist.setState(Number(q.params.id), patch); return assist.client(q.params.id); }));
  app.post('/api/assist/client/:id/draft', h(async (q) => { const c = assist.db.get('SELECT * FROM contacts WHERE id=?', Number(q.params.id)); if (!c) throw new Error('Person not found.'); if (!c.said || (c.said_at || 0) <= (c.mine_at || 0)) throw new Error('Their last message is not a text waiting on you.'); return assist.draft(c, { auto: false }); }));
  app.get('/api/assist/pings', h((q) => assist.pings(q.query.since)));
}
module.exports = { lineOf, Assist, assistRoutes, prompt, parse, isStop, namesMe };
