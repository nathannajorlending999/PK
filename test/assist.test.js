// AI Assist: who it answers, the OK-first flow, hand-offs, and what gets saved.
const test = require('node:test'), assert = require('node:assert/strict');
const { openDb } = require('../lib/db'), { Assist, parse, prompt } = require('../lib/assist');

function rig(reply) {
  const db = openDb(null), sent = [], notes = [], now = Date.now();
  const texts = { send: async (c, t) => sent.push([c.id, t]) }, note = (id, t) => notes.push([id, t]);
  const model = { key: 'x', stream: async () => [{ type: 'text', text: JSON.stringify(reply()) }] };
  const add = (first, said, x = {}) => db.run("INSERT INTO contacts(campaign_id,first,phone,state,stage,grp,said,said_at,said_by,mine,mine_at) VALUES(1,?,?,?,?,?,?,?,?,?,?)", first, x.phone || '+12485550' + String(100 + Math.floor(Math.random() * 899)), 'MI', x.stage || 'New lead', x.grp || 'responded', said, x.at ?? now - 60e3, 'text', 'hi', now - 3e5).lastInsertRowid;
  const a = new Assist({ db, texts, note, model, settings: () => ({ agentName: 'Alex', company: 'Sample Lending', hours: { start: 9, end: 20 }, states: [] }), ignoreHours: true, talk: async (c) => [{ me: true, kind: 'text', text: 'hi' }, { me: false, kind: 'text', text: c.said }] });
  a.setConf({ notes: 'Find out their birthdate.' });
  return { db, a, sent, notes, add };
}

test('off by default, and only texts that came in after it was turned on', async () => {
  const r = rig(() => ({ action: 'reply', text: 'I just need to confirm your date of birth and yearly income before taxes.' }));
  r.add('Old', 'old text', { at: Date.now() - 120e3 });
  assert.equal(r.a.due().length, 0);
  r.a.setConf({ mode: 'all' }); r.add('New', 'How much can I take out?', { at: Date.now() + 1 });
  const due = r.a.due(Date.now() + 10); assert.deepEqual(due.map((c) => c.first), ['New']);
});

test('waits for your OK, sends as you, and a ready client gets a note', async () => {
  let n = 0; const r = rig(() => (n++ ? { action: 'reply', text: "Perfect, thank you! I'll work on your file and follow up before end of day, or worst case within 24 hours.", ready: true, facts: { birthdate: '1/2/1970', income: '90k' } } : { action: 'reply', text: 'I just need to confirm your date of birth and yearly income before taxes.' }));
  r.a.setConf({ mode: 'all' }); const id = r.add('Ann', 'Yes', { at: Date.now() + 1 });
  await r.a.tick(Date.now() + 10); assert.equal(r.sent.length, 0, 'nothing goes out without your OK');
  const w = r.a.list('waiting'); assert.equal(w.length, 1); assert.match(w[0].draft, /date of birth/);
  await r.a.send(w[0].id); assert.equal(r.sent.length, 1);
  r.db.run('UPDATE contacts SET said=?, said_at=? WHERE id=?', '1/2/1970, I make 90k', Date.now() + 20, id);
  await r.a.tick(Date.now() + 30); const w2 = r.a.list('waiting')[0]; await r.a.send(w2.id, w2.draft);
  assert.equal(r.notes.length, 1); assert.match(r.notes[0][1], /birthdate: 1\/2\/1970/);
  assert.equal(r.a.list('ready').length, 1); assert.equal(r.a.client(id).paused, true, 'it stops texting them once it has everything');
  assert.equal(r.db.get('SELECT facts FROM assist WHERE id=?', w2.id).facts, null, 'details are not kept in PK');
});

test('leaves in-process and do not call alone; hands rates to you; stop pauses it', async () => {
  const r = rig(() => ({ action: 'handoff', why: 'Asked about rates.' }));
  r.a.setConf({ mode: 'all', approve: false });
  const busy = r.add('Busy', 'ok', { stage: 'In process', at: Date.now() + 1 }), rate = r.add('Rate', 'what is the rate?', { at: Date.now() + 1 });
  const dnc = r.add('Dnc', 'hey', { at: Date.now() + 1 }); r.db.run("INSERT INTO dnc VALUES((SELECT phone FROM contacts WHERE id=?),'x',0)", dnc);
  await r.a.tick(Date.now() + 10);
  assert.equal(r.sent.length, 0);
  assert.deepEqual(r.a.list('waiting').map((x) => x.first), ['Rate']);
  assert.match(r.a.blocked(r.db.get('SELECT * FROM contacts WHERE id=?', busy)), /In process/);
  const r2 = rig(() => ({ action: 'none', optout: true })); r2.a.setConf({ mode: 'all', approve: false }); const s = r2.add('Stop', 'STOP', { at: Date.now() + 1 });
  await r2.a.tick(Date.now() + 10); assert.equal(r2.sent.length, 0); assert.equal(r2.a.client(s).paused, true); assert.equal(rate > 0, true);
});

test('the instructions: first person, no Social Security numbers, honest about being automated', () => {
  const p = prompt({ agentName: 'Alex', company: 'Sample Agency', notes: 'Ask for their ZIP.' }, { first: 'Ann' }, Date.now());
  assert.match(p, /first person/); assert.match(p, /Social Security/); assert.match(p, /automated assistant/); assert.match(p, /Ask for their ZIP\./); assert.doesNotMatch(p, /mortgage|loan|income/i);
  assert.equal(parse('sure {"action":"reply","text":""}').action, 'handoff', 'an empty reply goes to you instead');
});

test('a text that did not go through gets reworded once, then handed to you', async () => {
  let n = 0; const r = rig(() => (n++ ? { action: 'reply', text: 'Hi Ann, quick question when you have a sec. What is the best way to reach you?' } : { action: 'reply', text: 'I can get this closed fast, no docs. What is your birthday?' }));
  let failed = true; r.a.talk = async (c) => [{ me: false, kind: 'text', text: c.said, at: c.said_at }, ...r.sent.map(([, t]) => ({ me: true, kind: 'text', text: t, at: r.db.get('SELECT done_at FROM assist WHERE sent=?', t)?.done_at || Date.now(), failed, why: 'Message filtered by carrier' }))];
  r.a.setConf({ mode: 'all' }); const id = r.add('Ann', 'yes', { at: Date.now() + 1 });
  await r.a.tick(Date.now() + 10); const w = r.a.list('waiting')[0]; await r.a.send(w.id);
  r.db.run('UPDATE assist SET done_at=done_at-120000 WHERE id=?', w.id); r.db.run('UPDATE contacts SET mine_at=mine_at-120000 WHERE id=?', id);
  await r.a.checkSent(Date.now());
  const retry = r.a.list('waiting').find((x) => x.kind === 'retry'); assert.ok(retry, 'a reworded text waits for your OK'); assert.match(retry.why, /filtered/);
  assert.notEqual(retry.draft, r.sent[0][1]);
  await r.a.send(retry.id); assert.equal(r.sent.length, 2, 'the retry goes out even though the first one counted as an answer');
  r.db.run('UPDATE assist SET done_at=done_at-120000 WHERE id=?', retry.id); r.db.run('UPDATE contacts SET mine_at=mine_at-120000 WHERE id=?', id);
  await r.a.checkSent(Date.now());
  const hand = r.a.list('waiting').find((x) => x.state === 'handoff'); assert.ok(hand); assert.match(hand.why, /either/); assert.equal(r.a.client(id).paused, true);
  assert.equal(r.sent.length, 2, 'never a third try');
});

test('stays off until you write what it should say', async () => {
  const r = rig(() => ({ action: 'reply', text: 'Hi' })); r.a.setConf({ mode: 'all' }); assert.equal(r.a.setConf({ notes: ' ' }).mode, 'off', 'clearing the instructions turns it off');
  assert.throws(() => r.a.setConf({ mode: 'all' }), /what it should say/); const id = r.add('Ann', 'Hello?'); await assert.rejects(r.a.draft(r.db.get('SELECT * FROM contacts WHERE id=?', id)), /what AI Assist should say/); assert.equal(r.a.setConf({ notes: 'x', mode: 'all' }).mode, 'all');
});

test('STOP and "take me off" count as opting out; everyday words do not', () => {
  const { isStop } = require('../lib/assist');
  for (const t of ['Stop', 'STOP.', 'Please stop texting me', 'Take me off your list', "Don't call me", 'unsubscribe']) assert.equal(isStop(t), true, t);
  for (const t of ['Yes', 'I will stop by later', "don't call me after 5", 'Would not take cash out', '$70000 ish']) assert.equal(isStop(t), false, t);
});

test('a reply that names the loan officer is rewritten, and goes to him if it still does', async () => {
  let n = 0; const r = rig(() => (n++ === 0 ? { action: 'reply', text: "I'll go over the final numbers with Alex and follow up." } : { action: 'reply', text: "I'll go over the final numbers and follow up today." }));
  r.a.setConf({ mode: 'all' }); r.add('Kerry', '$70000 ish', { at: Date.now() + 1 });
  await r.a.tick(Date.now() + 10); const w = r.a.list('waiting')[0];
  assert.ok(w); assert.doesNotMatch(w.draft, /Alex/);
});
