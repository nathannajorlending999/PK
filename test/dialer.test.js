const test = require('node:test');
const assert = require('node:assert');
const twilio = require('twilio');
const http = require('http');
const P = require('../lib/phone');
const { openDb } = require('../lib/db');
const { Engine } = require('../lib/engine');
const { toContacts } = require('../lib/csv');

const T = (iso) => +new Date(iso);
test('calling hours use the strictest of number and home state', () => {
  const h = { start: 9, end: 20, sunday: false };
  assert.ok(P.canCallNow('+15865550110', 'MI', h, T('2026-12-15T14:30:00Z')).ok);           // 9:30 ET
  assert.ok(!P.canCallNow('+15865550110', 'CA', h, T('2026-12-15T14:30:00Z')).ok);          // moved to CA: 6:30 there
  assert.ok(!P.canCallNow('+15865550110', 'MI', h, T('2026-12-16T01:30:00Z')).ok);          // 8:30 PM
  assert.ok(!P.canCallNow('+15865550110', 'MI', h, T('2026-12-13T17:00:00Z')).ok);          // Sunday
  assert.ok(!P.canCallNow('+15865550110', 'MI', { start: 5, end: 24 }, T('2026-12-15T12:30:00Z')).ok); // can't loosen below 8
});
test('client clock uses their home state, and only shows two zones when it has to', () => {
  const z = P.clockZones;
  assert.deepEqual(z('+17345550113', 'MI'), ['America/New_York']); assert.deepEqual(z('+17345550113', null), ['America/New_York']);
  assert.deepEqual(z('+13055550110', 'MI'), ['America/New_York']); assert.deepEqual(z('+15865550110', 'CA'), ['America/Los_Angeles']);
  assert.deepEqual(z('+15865550110', 'TX'), ['America/Chicago']);
  assert.equal(z('+18505550110', 'FL').length, 2); assert.deepEqual(z('+18505550110', 'FL', 'America/Chicago'), ['America/Chicago']); assert.deepEqual(z('+15865550110', 'CA', 'America/New_York'), ['America/Los_Angeles']);
});
test('local presence: area code, then state, then main; rotates', () => {
  const n = [{ phone: '+13135550199', last_used: 5 }, { phone: '+13135550198', last_used: 1 }, { phone: '+14195550199', last_used: 0 }];
  assert.deepEqual(P.pickCallerId('+13135550110', n, n[2].phone), { number: '+13135550198', match: 'area code' });
  assert.equal(P.pickCallerId('+15865550110', n, n[2].phone).match, 'state');
  assert.deepEqual(P.pickCallerId('+13055550110', n, n[0].phone), { number: '+13135550199', match: 'main number' });
});
test('spreadsheet import', () => {
  const r = toContacts('Full Name,Mobile Phone,State,Do Not Call,"Loan, Amt",SSN\n"O\'Neil, Pat",(586) 555-0110,michigan,no,"$50,000",123\nBad,123,MI,,,\nX,5865550111,MI,Yes,,');
  assert.equal(r[0].phone, '+15865550110'); assert.equal(r[0].state, 'MI'); assert.equal(r[0].info['Loan, Amt'], '$50,000'); assert.ok(!('SSN' in r[0].info));
  assert.equal(r[1].phone, null); assert.equal(r[2].blocked, 'do not call');
});

// --- engine with a controllable clock and fake phone company ---
function rig({ people = 6, lines = 3, bad, filter } = {}) {
  const db = openDb(null); let t = 1e12; const hung = [], placed = [], did = [];
  const gw = { callAgent: async () => 'AG', callLead: async (id, to, from, { plain } = {}) => { placed.push({ id, to, from, ...(plain && { plain }) }); return 'S' + id; }, hangup: (s) => hung.push(s), setMuted: async (s, c, v) => { did.push(['mute', c, v]); }, setHold: async (s, c, v) => { did.push(['hold', c, v]); }, callThird: async () => { if (bad) throw new Error('no'); did.push(['third']); return 'T1'; }, sendDigits: async (s, c, d) => { did.push(['keys', c, d]); } };
  const e = new Engine({ db, gateway: gw, ignoreHours: true, gapMs: 0 }); clearInterval(e.timer); e.now = () => t;
  db.run('UPDATE campaigns SET lines=? WHERE id=1', lines); db.run("INSERT INTO numbers VALUES('+15865550199','N',1,0)");
  for (let i = 0; i < people; i++) db.run('INSERT INTO contacts(campaign_id,phone,first,grp) VALUES(1,?,?,\'leads\')', `+1586555011${i}`, 'P' + i);
  const flush = () => new Promise((r) => setImmediate(() => setImmediate(r)));
  return { did, db, e, hung, placed, flush, adv: async (ms) => { t += ms; e.tick(); await flush(); }, go: async () => { await e.start(filter || { group: 'all' }, 'phone'); e.agentJoined(e.s.id, 'AG'); await flush(); } };
}
const res = (r, id) => r.db.get('SELECT * FROM calls WHERE id=?', id);

test('first person is connected at once; others ring 15s, then are released', async () => {
  const r = rig(); await r.go(); assert.equal(r.placed.length, 3);
  [1, 2, 3].forEach((i) => r.e.status(i, 'ringing')); await r.adv(5000);
  assert.equal(r.e.answered(2).do, 'connect'); r.e.detected(2, 'human'); await r.adv(5000);
  assert.deepEqual(r.hung, [], 'not cut off before 15 seconds'); await r.adv(5100);
  assert.deepEqual(r.hung.sort(), ['S1', 'S3']);
  r.e.status(1, 'completed'); r.e.status(3, 'completed'); assert.equal(res(r, 1).result, 'no answer');
  r.e.outcome({ outcome: 'appointment', notes: 'Tue 3pm' }); assert.equal(res(r, 2).result, 'talked');
  assert.equal(r.db.get('SELECT status FROM contacts WHERE id=2').status, 'done');
  await r.adv(10); assert.equal(r.placed.length, 6, 'next batch dialed');
});
test('voicemail is dropped and the next pickup takes your line', async () => {
  const r = rig(); await r.go(); assert.equal(r.e.answered(1).do, 'connect'); assert.equal(r.e.answered(2).do, 'wait');
  r.e.detected(1, 'machine_start'); assert.ok(r.hung.includes('S1')); assert.equal(r.e.waited(2).do, 'connect'); assert.equal(r.e.s.active.id, 2); assert.equal(res(r, 1).result, 'voicemail');
});
test('"real person" button beats a wrong voicemail verdict', async () => {
  const r = rig(); await r.go(); r.e.answered(1); r.e.confirmHuman(); r.e.detected(1, 'machine_start'); assert.equal(r.e.s.active.id, 1); assert.deepEqual(r.hung, []);
});
test('second live pickup hears the message, is counted, and 3 drops per 100 is the limit', async () => {
  const r = rig(); await r.go(); r.e.answered(1); r.e.detected(1, 'human'); assert.equal(r.e.answered(2).do, 'message'); r.e.status(2, 'completed'); r.e.status(3, 'no-answer');
  assert.equal(res(r, 2).result, 'abandoned'); r.e.outcome({ outcome: 'interested' }); assert.equal(r.e.dropStats(1).dropped, 1); assert.equal(r.e.safeLines(1, 3), 3, 'one early drop does not slow you down');
  const lines = (dropped, live) => Object.assign(Object.create(r.e), { dropStats: () => ({ dropped, live }) }).safeLines(1, 5); assert.deepEqual([[0, 0], [2, 3], [3, 4], [3, 131], [3, 133], [4, 133], [4, 166]].map((x) => lines(...x)), [5, 5, 1, 1, 5, 1, 5]); assert.equal(rig().e.safeLines(1, 5), 5, 'a setting of 5 is used from the first call');
  await r.adv(10); assert.equal(r.placed.length, 6, 'keeps using all 3 lines');
});
test('dropped line that was really voicemail is not counted', async () => {
  const r = rig(); await r.go(); r.e.answered(1); r.e.detected(1, 'human'); r.e.answered(2); r.e.detected(2, 'machine_start'); assert.equal(res(r, 2).result, 'voicemail'); assert.equal(r.e.dropStats(1).dropped, 0);
});
test('do not call blocks everywhere, pause and end behave', async () => {
  const r = rig(); r.e.addDnc('5865550110', 't'); await r.go(); assert.ok(!r.placed.some((p) => p.to === '+15865550110'));
  r.e.answered(1); r.e.pause(); r.e.status(2, 'no-answer'); r.e.status(3, 'busy'); r.e.status(1, 'completed'); assert.equal(r.e.s.state, 'wrapup');
  r.e.outcome({ outcome: 'callback', callbackAt: 1e12 + 5 * 36e5 }); await r.adv(10); assert.equal(r.e.s.state, 'paused'); assert.equal(r.placed.length, 3);
  assert.equal(r.db.get("SELECT next_at n FROM contacts WHERE last_result='callback'").n, 1e12 + 5 * 36e5);
  r.e.finish(); assert.equal(r.e.s, null); assert.ok(r.hung.includes('AG'));
});
test('End lets ringing calls finish; losing your phone still records late pickups', async () => {
  let r = rig(); await r.go(); r.e.finish(); assert.ok(r.e.s); assert.deepEqual(r.hung, []); [1, 2, 3].forEach((i) => r.e.status(i, 'no-answer')); await r.adv(10); assert.equal(r.e.s, null);
  r = rig(); await r.go(); r.e.agentLeft(r.e.s.id); assert.equal(r.e.answered(1).do, 'message'); r.e.status(1, 'completed'); assert.equal(res(r, 1).result, 'abandoned');
});

test('groups, picked people, shared numbers', async () => {
  let r = rig({ filter: { group: 'responded' } }); r.db.run("UPDATE contacts SET grp='responded' WHERE id=4"); await r.go(); assert.deepEqual(r.placed.map((p) => p.to), ['+15865550113']);
  r = rig({ filter: { ids: [2, 3, 5] } }); r.db.run("UPDATE contacts SET status='done' WHERE id=2"); r.db.run("UPDATE contacts SET blocked='do not call' WHERE id=3"); await r.go();
  assert.deepEqual(r.placed.map((p) => p.to), ['+15865550111', '+15865550114'], 'picking overrides "done" but never do-not-call'); r.e.status(1, 'busy'); r.e.status(2, 'busy'); await r.adv(10); assert.equal(r.placed.length, 2, 'each picked person once'); assert.equal(r.e.s.state, 'paused');
  r = rig({ people: 2 }); r.db.run("UPDATE contacts SET phone='+15865550110'"); await r.go(); assert.equal(r.placed.length, 1); r.e.status(1, 'busy'); await r.adv(10); assert.equal(r.placed.length, 1);
  r = rig({ people: 2 }); r.db.run("UPDATE contacts SET phone='+15865550110'"); r.db.run("UPDATE contacts SET blocked='do not call' WHERE id=2"); await r.go(); assert.equal(r.placed.length, 0, 'a number marked do not call by one person is off limits for both');
  r = rig({ people: 2 }); r.db.run("UPDATE contacts SET phone='+15865550110'"); r.db.run("UPDATE contacts SET blocked='do not call', removed=1, gone=1 WHERE id=2"); await r.go(); assert.equal(r.placed.length, 0, 'still off limits after that person is deleted');
});
test('only your licensed states are dialed, even when a client has no state on file', async () => {
  const r = rig({ people: 4 }); r.db.setSetting('states', ['MI', 'ID']); r.db.run("UPDATE contacts SET state='MI' WHERE id=1"); r.db.run("UPDATE contacts SET state='NY' WHERE id=2"); r.db.run("UPDATE contacts SET phone='+12125550111' WHERE id=4");
  assert.deepEqual(r.e.nextContacts({ group: 'all', tried: new Set() }, 4).out.map((c) => c.id), [1, 3]);
});
test('local presence can be turned off for a session', async () => {
  for (const [local, from] of [[true, '+15865550199'], [undefined, '+15865550199'], [false, '+19495550162']]) {
    const r = rig({ people: 1, filter: { group: 'all', local } }); r.db.run("INSERT INTO numbers VALUES('+19495550162','M',1,0)"); r.db.setSetting('mainNumber', '+19495550162'); await r.go(); assert.equal(r.placed[0].from, from);
  }
});
test('"In process" people are skipped from the start, however it is typed', async () => {
  let r = rig({ filter: { ids: [1, 2, 3, 4] } }); r.db.run(`UPDATE contacts SET tags='["in-process"]' WHERE id=1`); r.db.run("UPDATE contacts SET stage='IN PROCESS' WHERE id=2"); r.db.run(`UPDATE contacts SET tags='["Not in process"]' WHERE id=3`);
  await r.go(); assert.deepEqual(r.placed.map((p) => p.to), ['+15865550112', '+15865550113']);
});
test('people sort and dial by last contact or time zone; your own phone cannot be a caller ID', async () => {
  const set = (r) => { [[1, 300, 'America/Los_Angeles'], [2, 100, 'America/New_York'], [3, null, 'America/Chicago'], [4, 200, null]].forEach(([id, t, z]) => r.db.run('UPDATE contacts SET last_contact=?, zone=? WHERE id=?', t, z, id)); };
  const run = async (sort) => { const r = rig({ people: 4, filter: { group: 'all', sort } }); set(r); return r.e.nextContacts({ group: 'all', sort, tried: new Set() }, 4).out.map((c) => c.id); };
  assert.deepEqual(await run('contact-old'), [2, 4, 1, 3]); assert.deepEqual(await run('contact-new'), [1, 4, 2, 3]); assert.deepEqual(await run('zone-early'), [2, 3, 1, 4]); assert.deepEqual(await run('zone-late'), [1, 3, 2, 4]);
  const r = rig({ people: 4 }); set(r); r.db.run("UPDATE contacts SET last_result='callback', status='retry' WHERE id=3"); assert.equal(r.e.nextContacts({ group: 'all', sort: 'contact-old', tried: new Set() }, 4).out[0].id, 3, 'promised call-backs first');
  r.db.setSetting('agentPhone', '+15865550199'); await assert.rejects(r.e.start({ group: 'all' }, 'phone'), /your own cell number/);
});
test('an existing database is upgraded in place', () => {
  const dir = require('fs').mkdtempSync('/tmp/mer-'), { DatabaseSync } = require('node:sqlite'); let d = openDb(dir); d.run("INSERT INTO contacts(first) VALUES('Kept')"); d.raw.exec('ALTER TABLE contacts DROP COLUMN zone; ALTER TABLE contacts DROP COLUMN last_contact; ALTER TABLE contacts DROP COLUMN removed'); d.raw.close();
  d = openDb(dir); assert.deepEqual({ ...d.get('SELECT first, zone, last_contact, removed FROM contacts') }, { first: 'Kept', zone: null, last_contact: null, removed: 0 });
});
test('mute is cleared before the next person', async () => {
  const r = rig(); await r.go(); r.e.answered(1); await r.e.mute(true); assert.equal(r.e.view().session.muted, true);
  r.e.outcome({ outcome: 'interested' }); await r.flush(); assert.deepEqual(r.did, [['mute', 'AG', true], ['mute', 'AG', false]]); assert.equal(r.e.s.muted, false);
});
test('add call holds the client, merge brings everyone together, saving ends both', async () => {
  const r = rig(); await r.go(); r.e.answered(1); await assert.rejects(r.e.addCall('123'), /does not look right/); await r.e.addCall('313-555-0177');
  assert.deepEqual(r.did, [['hold', 'S1', true], ['third']]); await assert.rejects(r.e.merge(), /Wait/); const s = r.e.s;
  r.e.detected(1, 'machine_start'); assert.equal(s.active.id, 1, 'late voicemail verdict cannot cut a held client');
  assert.equal(r.e.thirdAnswered(s.id, 'wrong'), false); assert.ok(r.e.thirdAnswered(s.id, s.third.id)); await r.e.merge(); assert.deepEqual(r.did.at(-1), ['hold', 'S1', false]); assert.ok(r.e.view().session.third.merged);
  r.e.outcome({ outcome: 'interested' }); assert.ok(r.hung.includes('T1') && r.hung.includes('S1')); assert.equal(s.third, null);
});
test('client comes off hold if the added person does not answer, or the call fails', async () => {
  let r = rig(); await r.go(); r.e.answered(1); await r.e.addCall('313-555-0177'); r.e.thirdStatus(r.e.s.id, r.e.s.third.id, 'no-answer'); await r.flush(); assert.equal(r.e.s.active.held, false); assert.equal(r.e.s.third, null);
  r = rig({ bad: true }); await r.go(); r.e.answered(1); await assert.rejects(r.e.addCall('313-555-0177')); assert.equal(r.e.s.active.held, false); assert.equal(r.e.s.third, null);
});

const padRig = async (phone, opt = {}, prep) => { const r = rig({ people: 2, ...opt }); prep?.(r); await r.e.dial(phone, 'phone'); r.e.agentJoined(r.e.s.id, 'AG'); await r.flush(); return r; };
test('dialpad: one call, tones, mute, add, merge, and either side can end it', async () => {
  let r = await padRig('(248) 555-0137'); assert.deepEqual(r.placed, [{ id: 1, to: '+12485550137', from: '+15865550199', plain: true }]); await assert.rejects(r.e.dial('3135550111', 'phone'), /already on a call/); await assert.rejects(r.e.start({ group: 'all' }, 'phone'), /already running/);
  await r.adv(1000); assert.equal(r.placed.length, 1, 'never starts dialing other people'); r.e.status(1, 'ringing'); assert.equal(r.e.answered(1).do, 'connect'); r.e.detected(1, 'machine_start'); assert.ok(r.e.s.active, 'voicemail does not cut a hand-dialed call');
  await r.e.keys('12#'); await assert.rejects(r.e.keys('abc')); await r.e.mute(true); await r.e.addCall('313-555-0177'); r.e.thirdAnswered(r.e.s.id, r.e.s.third.id); await r.e.keys('5'); await r.e.merge(); assert.deepEqual(r.did, [['keys', 'S1', '12#'], ['mute', 'AG', true], ['hold', 'S1', true], ['third'], ['keys', 'T1', '5'], ['hold', 'S1', false]]);
  r.e.status(1, 'completed'); assert.ok(r.e.s, 'the added person is still on'); r.e.thirdStatus(r.e.s.id, r.e.s.third.id, 'completed'); assert.equal(r.e.s, null); assert.ok(r.hung.includes('AG')); assert.equal(res(r, 1).result, 'talked'); assert.equal(r.e.dropStats(1).live, 0);
  r = await padRig('2485550137'); r.e.hangup(); assert.equal(r.e.s, null); assert.ok(r.hung.includes('S1') && r.hung.includes('AG')); assert.equal(res(r, 1).result, 'no answer');
  r = await padRig('2485550137'); r.e.status(1, 'busy'); assert.equal(r.e.s, null); assert.match(r.e.view().notice, /busy/);
  r = await padRig('2485550137'); r.e.answered(1); r.e.status(1, 'completed'); assert.equal(r.e.s, null); assert.equal(res(r, 1).result, 'talked');
});
test('dialpad: do not call, client hours, and finished clients are respected', async () => {
  for (const prep of [(r) => r.e.addDnc('5865550110', 'x'), (r) => r.db.run("UPDATE contacts SET blocked='x' WHERE id=1"), (r) => r.db.run("UPDATE contacts SET blocked='x', removed=1, gone=1 WHERE id=1")]) await assert.rejects(padRig('5865550110', {}, prep), /do not call/);
  let r = rig(); r.e.ignoreHours = false; r.e.now = () => Date.parse('2026-12-15T05:00:00Z'); await assert.rejects(r.e.dial('5865550110', 'phone'), /right now/); await assert.rejects(r.e.dial('5865550199', 'phone'), /your own/); await r.e.dial('2485550137', 'phone'); assert.ok(r.e.s);
  r = await padRig('5865550110', {}, (x) => x.db.run("UPDATE contacts SET status='done' WHERE id=1")); r.e.answered(1); r.e.hangup(); assert.equal(r.db.get('SELECT status FROM contacts WHERE id=1').status, 'done');
});

// --- the real web server, with a stand-in for Twilio ---
test('web server: sign-in, Twilio signatures, spreadsheet, editing, texting both ways, and a full call', async () => {
  const made = [], texted = []; let refuse = null; const proven = [];
  const client = { conferences: Object.assign(() => ({ participants: (c) => ({ update: async (o) => made.push(['part', c, o]) }) }), { list: async () => [{ sid: 'CF1' }] }), calls: Object.assign((sid) => ({ update: async (o) => made.push(o?.twiml ? ['keys', sid, o.twiml] : ['end', sid]) }), { create: async (o) => { made.push(o); return { sid: 'CA' + made.length }; } }), outgoingCallerIds: { list: async () => proven }, validationRequests: { create: async () => ({ validationCode: '246810' }) },
    messages: { create: async (o) => { if (refuse) throw refuse; texted.push(o); return { sid: 'SM' + texted.length }; } }, incomingPhoneNumbers: Object.assign(() => ({ update: async (o) => made.push(['route', o]) }), { list: async () => [{ phoneNumber: '+15865550199', sid: 'PN1', capabilities: { voice: true } }] }) };
  const { createApp } = require('../server'), { app, engine, db, texts } = createApp({ APP_PASSWORD: 'long-enough-pw', TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 'secret', PUBLIC_URL: 'https://d.example', AGENT_PHONE: '586-555-0100' }, { memory: true, client, ignoreHours: true });
  const srv = app.listen(0), base = `http://127.0.0.1:${srv.address().port}`; let cookie = '';
  const api = async (m, u, b) => { const r = await fetch(base + '/api' + u, { method: m, headers: { 'content-type': 'application/json', cookie }, body: b && JSON.stringify(b) }); const c = r.headers.get('set-cookie'); if (c) cookie = c.split(';')[0]; return { status: r.status, body: await r.json() }; };
  const hook = async (u, p, sig) => { const s = sig ?? twilio.getExpectedTwilioSignature('secret', 'https://d.example' + u, p); const r = await fetch(base + u, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': s }, body: new URLSearchParams(p) }); return { status: r.status, text: await r.text() }; };
  const who = (first) => db.get('SELECT * FROM contacts WHERE first=? AND gone=0', first);
  try {
    assert.equal((await api('GET', '/clients')).status, 401); assert.equal((await api('POST', '/login', { password: 'nope' })).status, 401); assert.equal((await api('POST', '/login', { password: 'long-enough-pw' })).status, 200);
    assert.equal((await api('GET', '/clients')).body.total, 0, 'a new copy starts empty');
    // --- a spreadsheet from some other CRM ---
    const text = ['Contact Name;Mobile Number;Home Phone;E-mail;Lead Status;Tags;DOB;Policy Type;Social Security;Notes;Street;Zip;State;Opt Out', 'Ann Lee;(586) 555-0111;586-555-0171;ann@x.com;Quoted;Web, Hot;3/4/1970;Term;123-45-6789;Call after 5;9 Elm;48000;MI;', 'Bo Ray;586.555.0112;;;New;;;Whole;;;;;MI;Yes', 'Cy Poe;586-555-0113;;;Do Not Call;;;;;;;;MI;', 'Di Fox;5865550114;;;In process;;;;;;;;MI;', 'No Phone;;;;;;;;;;;;;', 'Eve Kay;1-586-555-0115;;;;;;;;;;;NY;', 'Ann Again;5865550111;;;;;;;;;;;MI;'].join('\n');
    const look = (await api('POST', '/clients/csv/look', { text })).body; assert.equal(look.rows, 7); assert.deepEqual(look.columns.map((c) => c.guess), ['full', 'phone', 'phone', 'keep', 'stage', 'tags', 'birthday', 'keep', 'skip', 'notes', 'address', 'zip', 'state', 'dnc'].map((g, i) => (i === 3 ? 'email' : g))); assert.ok(look.columns[8].secret); assert.ok(!JSON.stringify(look).includes('6789'), 'a social is not even shown');
    assert.match((await api('POST', '/clients/csv', { text, map: look.columns.map(() => 'keep') })).body.error, /phone number/); assert.match((await api('POST', '/clients/csv', { text: 'just one line' })).body.error, /no rows/);
    const map = look.columns.map((c) => c.guess); map[8] = 'keep'; const inn = (await api('POST', '/clients/csv', { text, map })).body; assert.deepEqual([inn.added, inn.already, inn.noPhone, inn.doNotCall], [3, 1, 1, 2]);
    const ann = who('Ann'); assert.equal(ann.last, 'Lee'); assert.equal(ann.phone, '+15865550111'); assert.deepEqual(JSON.parse(ann.tags), ['Web', 'Hot']); assert.deepEqual(JSON.parse(ann.info), { 'Policy Type': 'Term', Address: '9 Elm', Zip: '48000', 'Date of birth': '03/04/1970', 'Phone 2': '(586) 555-0171' }); assert.ok(!JSON.stringify(db.all('SELECT * FROM contacts')).includes('6789'), 'and never kept, even if asked');
    assert.equal((await api('GET', `/crm/notes/${ann.id}`)).body.list[0].text, 'Call after 5'); assert.ok(db.get("SELECT 1 x FROM dnc WHERE phone='+15865550112'")); assert.ok(db.get("SELECT 1 x FROM dnc WHERE phone='+15865550113'"));
    assert.equal((await api('GET', '/clients?group=in-process')).body.rows[0].first, 'Di'); assert.equal((await api('GET', '/clients?q=555-0111')).body.total, 1); assert.equal((await api('GET', '/clients?q=%25')).body.total, 0); assert.equal((await api('GET', "/clients?group=x'")).status, 400); assert.equal((await api('GET', "/clients?sort=x'")).status, 200);
    // --- details and editing ---
    const info = async (id) => (await api('GET', `/clients/${id}/info`)).body, edit = (id, x) => api('PUT', `/clients/${id}`, x); let i = await info(ann.id); assert.deepEqual([i.form.birthday, i.form.address, i.form.zip, i.fields.email, i.extra['Policy Type'], i.stage], ['1970-03-04', '9 Elm', '48000', 'ann@x.com', 'Term', 'Quoted']);
    assert.equal((await edit(ann.id, { last: 'Smith', loan: '$225,000' })).status, 200); i = await info(ann.id); assert.deepEqual([i.last, i.form.loan], ['Smith', '225000']); assert.equal(who('Ann').amt_loan, '225000'); assert.match((await edit(ann.id, { first: ' ' })).body.error, /First name/); assert.match((await edit(ann.id, { phone: '586-555-0115' })).body.error, /already has/);
    await api('POST', `/clients/${ann.id}/more`, { marital: 'Married', source: 'Radio' }); i = await info(ann.id); assert.deepEqual([i.fields.marital, i.fields.source], ['Married', 'Radio']); await api('POST', `/clients/${ann.id}/more`, { marital: '' }); assert.equal((await info(ann.id)).fields.marital, undefined);
    // --- adding by hand ---
    const add = (x) => api('POST', '/clients', x); for (const [x, re] of [[{}, /First name/], [{ first: 'A', phone: '12' }, /phone/], [{ first: 'A', email: 'x' }, /email/], [{ first: 'A', zip: '1' }, /zip/], [{ first: 'A', birthday: '2999-01-01' }, /birth/]]) assert.match((await add(x)).body.error, re);
    const col = (await api('GET', '/crm/list')).body.cols.find((c) => c.name === 'Contacted'); const rosa = (await add({ first: 'Rosa', last: 'Diaz', phone: '(313) 555-0177', state: 'MI', birthday: '1970-03-04', stageKey: col.key })).body; assert.equal(rosa.stage, 'Contacted'); assert.equal((await info(rosa.id)).form.birthday, '1970-03-04'); assert.equal((await add({ first: 'Rosa', phone: '3135550177' })).body.twin, 'Rosa Diaz');
    const total = async () => (await api('GET', '/clients')).body.counts.all, n0 = await total(); assert.equal((await api('POST', '/clients/remove', { ids: [rosa.id] })).body.count, 1); assert.equal(await total(), n0 - 1); await api('POST', '/clients/remove', { ids: [rosa.id], undo: true }); assert.equal(await total(), n0); await api('POST', '/clients/remove', { ids: [rosa.id] });
    // --- numbers: calls and texts both come here ---
    const say = (id, t, more) => api('POST', `/clients/${id}/text`, { text: t, ...more }); assert.match((await say(ann.id, 'Hi')).body.error, /Turn on a Twilio number/);
    await api('POST', '/numbers/refresh'); await api('POST', '/numbers/toggle', { phone: '+15865550199', enabled: true }); const route = made.find((m) => m[0] === 'route')[1]; assert.equal(route.voiceUrl, 'https://d.example/twiml/inbound'); assert.equal(route.smsUrl, 'https://d.example/twiml/sms');
    proven.push({ phoneNumber: '+19495550162', sid: 'PNx' }); assert.equal((await api('POST', '/numbers/proven', { phone: '949-555-0162' })).body.done, true); assert.equal((await api('GET', '/numbers')).body.numbers.find((n) => n.phone === '+19495550162').outside, true);
    // --- texting ---
    assert.equal((await say(ann.id, 'Hi Ann')).status, 200); assert.deepEqual(texted[0], { to: '+15865550111', from: '+15865550199', body: 'Hi Ann', statusCallback: 'https://d.example/hooks/text?m=1' }, 'from the Twilio number, never the outside one'); const talk = async (id) => (await api('GET', `/clients/${id}/talk`)).body, first = db.get('SELECT id FROM msgs WHERE sid=?', 'SM1').id;
    assert.match((await say(ann.id, ' ')).body.error, /Write/); await hook(`/hooks/text?m=${first}`, { MessageStatus: 'delivered' }); await hook(`/hooks/text?m=${first}`, { MessageStatus: 'sent' }); assert.equal(db.get('SELECT state FROM msgs WHERE id=?', first).state, 'delivered', 'late news does not undo it');
    assert.equal((await hook('/twiml/sms', { From: '+15865550111', To: '+15865550199', Body: 'Yes please', MessageSid: 'IN1', NumMedia: '1', MediaUrl0: 'https://api.twilio.com/x' }, 'bad')).status, 403, 'only Twilio can bring in a text');
    const inMsg = { From: '+15865550111', To: '+15865550199', Body: 'Yes please', MessageSid: 'IN1', NumMedia: '1', MediaUrl0: 'https://api.twilio.com/x' }; assert.match((await hook('/twiml/sms', inMsg)).text, /<Response\/>/); await hook('/twiml/sms', inMsg);
    let box = (await api('GET', '/crm/messages')).body; assert.deepEqual([box.unread, box.list.length, box.list[0].name, box.list[0].unread, box.list[0].last.text], [1, 1, 'Ann Smith', 1, 'Yes please']); assert.equal((await api('GET', '/clients?group=responded')).body.rows[0].said, 'Yes please');
    const t = await talk(ann.id); assert.deepEqual(t.list.map((m) => [m.me, m.text, m.failed]), [[true, 'Hi Ann', false], [false, 'Yes please', false]]); assert.match(t.list[1].picture, /^\/api\/media\/\d+\/0$/); assert.equal((await api('GET', '/crm/messages')).body.unread, 0, 'opening it marks it read');
    refuse = Object.assign(new Error('x'), { status: 400, code: 21606 }); assert.match((await say(ann.id, 'bad')).body.error, /cannot send texts \(21606\)/); refuse = new Error('socket'); assert.match((await say(ann.id, 'lost')).body.error, /did not confirm/); refuse = null; assert.deepEqual((await talk(ann.id)).list.slice(-2).map((m) => [m.failed, m.unsure]), [[true, false], [false, true]]);
    const id5 = (await say(ann.id, 'blocked')).status && db.get('SELECT MAX(id) id FROM msgs').id; await hook(`/hooks/text?m=${id5}`, { MessageStatus: 'undelivered', ErrorCode: '30034' }); assert.match((await talk(ann.id)).list.at(-1).why, /not registered.*30034/);
    // Someone who is not a client texts in, and you answer.
    await hook('/twiml/sms', { From: '+12485550140', To: '+15865550199', Body: 'Who is this?', MessageSid: 'IN2' }); box = (await api('GET', '/crm/messages?view=unread')).body; assert.deepEqual([box.list[0].id, box.list[0].bid], [null, '12485550140']); assert.equal((await api('POST', '/crm/messages/12485550140/text', { text: 'Alex here' })).status, 200); assert.equal(texted.at(-1).to, '+12485550140'); assert.equal((await api('POST', '/crm/messages/12485550141/text', { text: 'x' })).status, 400, 'only people who texted first');
    // STOP: do not call, everywhere, at once.
    const eve = who('Eve'); await hook('/twiml/sms', { From: eve.phone, To: '+15865550199', Body: 'STOP', MessageSid: 'IN3' }); assert.equal(db.get('SELECT source FROM dnc WHERE phone=?', eve.phone).source, 'texted stop'); const n1 = texted.length; assert.match((await say(eve.id, 'x')).body.error, /do not call/); assert.equal(texted.length, n1); assert.ok((await talk(eve.id)).stop);
    // Pictures only ever come from Twilio itself.
    db.run("INSERT INTO msgs(phone,me,body,media,at) VALUES('+15865550111',0,'','[\"https://evil.example/x\"]',1)"); assert.equal((await fetch(`${base}/api/media/${db.get('SELECT MAX(id) id FROM msgs').id}/0`, { headers: { cookie } })).status, 502); assert.equal((await fetch(`${base}/api/media/1/0`)).status, 401);
    // --- a full call ---
    db.setSetting('mainNumber', '+15865550199'); assert.equal((await api('PUT', '/settings', { company: 'Sample Agency', agentPhone: '5865550100', hours: { start: 9, end: 20 }, lines: 2, script: 'Hi', states: 'MI', skip: { tags: [], stages: ['In process'] } })).status, 200); assert.equal((await api('GET', '/ready')).body.ready.leads, 0, 'Ann texted back, Di is in process, the rest are off limits'); assert.equal((await api('GET', '/ready')).body.ready.responded, 1);
    assert.match((await api('POST', '/session/start', { group: 'all', via: 'phone' })).body.error, /confirm/); const st = await api('POST', '/session/start', { group: 'all', via: 'phone', consent: true }); assert.equal(st.status, 200, JSON.stringify(st.body)); const s = st.body.session.id;
    assert.equal((await hook(`/twiml/agent-ok?s=${s}`, { Digits: '1' }, 'bad')).status, 403); assert.match((await hook(`/twiml/agent-ok?s=${s}`, { Digits: '1', CallSid: 'CAagent' })).text, new RegExp('endConferenceOnExit="true"[^>]*>dialer-' + s));
    await new Promise((r) => setTimeout(r, 150)); const call = made.find((m) => m.to === '+15865550111'); assert.ok(!made.some((m) => ['+15865550112', '+15865550113', '+15865550114', '+15865550115'].includes(m.to)), 'do not call, in process and STOP are never dialed'); assert.equal(call.asyncAmd, 'true');
    const path = call.url.replace('https://d.example', ''); assert.match((await hook(path, { To: call.to, From: call.from })).text, new RegExp('dialer-' + s)); const a = engine.view().session.active; assert.equal(a.client.fields.birthday, '03/04/1970'); assert.equal(a.client.extra['Policy Type'], 'Term');
    await edit(ann.id, { city: 'Troy' }); assert.equal(engine.view().session.active.city, 'Troy', 'edits show on the call'); assert.equal((await api('POST', '/session/mute', { on: true })).status, 200); assert.deepEqual(made.at(-1), ['part', 'CAagent', { muted: true }]);
    await hook(path.replace('/twiml/lead', '/hooks/detect'), { AnsweredBy: 'human' }); assert.equal((await api('POST', '/session/outcome', { outcome: 'interested', notes: 'Wants term' })).status, 200); assert.equal((await api('GET', '/clients?group=interested')).body.rows[0].first, 'Ann'); assert.ok((await api('GET', `/crm/notes/${ann.id}`)).body.list.some((n) => n.text === 'Wants term')); assert.ok((await talk(ann.id)).list.some((m) => m.kind === 'call'));
    assert.match((await hook('/twiml/lead?id=999', { To: '+15865550112', From: '+15865550199' })).text, /telemarketing purposes by Sample Agency.*press 9/); assert.match((await hook('/twiml/inbound', { From: '+15865550113', To: '+15865550199', CallSid: 'x' })).text, /<Number>\+15865550100/);
    engine.stop(); assert.match((await api('POST', '/dial', { phone: eve.phone, via: 'phone' })).body.error, /do not call/); const pd = await api('POST', '/dial', { phone: '248-555-0137', via: 'phone' }); assert.equal(pd.status, 200, JSON.stringify(pd.body));
  } finally { engine.stop(); srv.closeAllConnections(); srv.close(); }
});
test('spreadsheets: tabs, "Last, First", Excel dates, and headings nobody has seen before', () => {
  const { look } = require('../lib/csv'), r = toContacts([['Client', 'Best Phone #', 'Birth Date', 'Name', 'Created'], ['x1', '5865550110', '25569', 'Lee, Ann Marie', '45292']]);
  assert.deepEqual([r[0].first, r[0].last, r[0].phone, r[0].info['Date of birth'], r[0].info.Client], ['Ann', 'Marie Lee', '+15865550110', '01/01/1970', 'x1']); assert.equal(new Date(r[0].created).toISOString().slice(0, 10), '2024-01-01');
  const l = look('First Name\tPhone Type\tCell\tRouting Number\nAnn\tMobile\t586-555-0110\t072000326'); assert.deepEqual(l.columns.map((c) => c.guess), ['first', 'keep', 'phone', 'skip']);
});
test('time zones that keep the same time show as one', () => { assert.deepEqual(P.clockZones('+19075550110', 'AK'), ['America/Anchorage']); assert.deepEqual(P.clockZones('+17015550110', 'ND', 'America/Chicago'), ['America/Chicago']); });

test('dialpad: local number or always the main one', async () => {
  for (const [local, from] of [[true, '+13135550199'], [false, '+15865550199']]) {
    const r = rig(); r.db.run("INSERT INTO numbers VALUES('+13135550199','x',1,0)"); r.db.setSetting('mainNumber', '+15865550199');
    await r.e.dial('313-555-0137', 'phone', local); assert.equal(r.e.s.contact.from, from); assert.equal(r.e.callerFor('+13135550137', local).number, from);
  }
});

test('how many to call at once can be picked when you start', async () => {
  const { createApp } = require('../server'), { app, db, engine } = createApp({ DEMO: '1' }, { memory: true }), web = app.listen(0), base = `http://127.0.0.1:${web.address().port}/api`, J = { 'content-type': 'application/json' };
  const cookie = (await fetch(base + '/login', { method: 'POST', headers: J, body: '{"password":"demo"}' })).headers.get('set-cookie').split(';')[0], start = (lines) => fetch(base + '/session/start', { method: 'POST', headers: { ...J, cookie }, body: JSON.stringify({ group: 'leads', consent: true, lines }) });
  const now = () => db.get('SELECT lines FROM campaigns WHERE id=1').lines, was = now(); assert.equal((await start(2)).status, 200); assert.equal(now(), 2); assert.equal(engine.s.campaign.lines, 2); await start(5); assert.equal(now(), 2, 'not while dialing'); engine.stop(); await start(99); assert.equal(now(), 2); engine.stop(); assert.ok(was); web.close(); web.closeAllConnections?.();
});

test('the live feed sends a regular beat with the version, so a page can tell it is stale', async () => {
  const { createApp } = require('../server'), { app } = createApp({ DEMO: '1' }, { memory: true }), web = app.listen(0), base = `http://127.0.0.1:${web.address().port}/api`;
  const cookie = (await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"password":"demo"}' })).headers.get('set-cookie').split(';')[0], c = new AbortController(), r = await fetch(base + '/live', { headers: { cookie }, signal: c.signal }), rd = r.body.getReader(); let s = '';
  while (!/event: beat/.test(s) || !s.endsWith('\n\n')) s += new TextDecoder().decode((await rd.read()).value); c.abort(); assert.match(s, /^data: \{/); assert.match(s, /event: beat\ndata: [0-9a-f]{10}\n\n/); web.close(); web.closeAllConnections?.();
});

test('call back: same client, same notes, new call', async () => {
  const r = rig({ lines: 1 }); await r.go(); r.e.answered(1); r.e.detected(1, 'human'); const a = () => r.e.view().session.active;
  await assert.rejects(r.e.callAgain(), /still on the call/); r.e.status(1, 'completed'); assert.equal(a().canAgain, true);
  await r.e.callAgain(); const p = r.placed.at(-1); assert.deepEqual([p.to, p.from, p.plain], ['+15865550110', '+15865550199', true]); assert.equal(a().again, 'calling'); await assert.rejects(r.e.callAgain(), /Already/);
  r.e.status(p.id, 'ringing'); assert.equal(a().again, 'ringing'); assert.deepEqual(r.e.answered(p.id), { do: 'connect', session: r.e.s.id }); assert.equal(a().id, 1, 'still the same screen'); assert.equal(a().ended, null); assert.equal(r.e.s.state, 'talking');
  await r.e.keys('1').catch(() => {}); r.e.hangup(); assert.equal(r.hung.at(-1), 'S' + p.id, 'hangs up the new call'); r.e.status(p.id, 'completed'); assert.ok(a().ended); assert.equal(res(r, p.id).result, 'talked');
  // nobody picks up the second time, and twice is the most
  await r.e.callAgain(); const q = r.placed.at(-1); r.e.status(q.id, 'no-answer'); assert.match(a().againMsg, /did not pick up/); assert.equal(a().canAgain, false); await assert.rejects(r.e.callAgain(), /twice/); assert.equal(res(r, q.id).result, 'no answer');
  assert.equal(r.placed.length, 3, 'nobody else was dialed meanwhile'); r.e.outcome({ outcome: 'interested', notes: 'n' }); assert.equal(res(r, 1).notes, 'n'); assert.equal(r.e.dropStats(1).dropped, 0); await r.adv(10); assert.equal(r.placed.length, 4, 'then dialing goes on');
});
test('call back: stopping it, saving over it, do not call, and a late pickup', async () => {
  const r = rig({ lines: 1 }); await r.go(); r.e.answered(1); r.e.detected(1, 'human'); r.e.status(1, 'completed');
  await r.e.callAgain(); let p = r.placed.at(-1); r.e.endAgain(); assert.ok(r.hung.includes('S' + p.id)); assert.equal(r.e.answered(p.id).do, 'hangup', 'no recording plays'); assert.ok(r.e.s.active.ended);
  await r.e.callAgain(); p = r.placed.at(-1); await r.adv(76000); assert.ok(r.hung.includes('S' + p.id)); assert.match(r.e.view().session.active.againMsg, /did not/);
  r.e.s.active.agains = 0; await r.e.callAgain(); p = r.placed.at(-1); r.e.outcome({ outcome: 'interested' }); assert.ok(r.hung.includes('S' + p.id)); assert.equal(r.e.s.again, null);
  await r.adv(10); const id = r.placed.at(-1).id; r.e.answered(id); r.e.detected(id, 'human'); r.e.status(id, 'completed'); r.e.addDnc(r.placed.at(-1).to, 'x'); await assert.rejects(r.e.callAgain(), /do not call/); assert.equal(r.e.s.again ?? null, null);
  const z = rig({ lines: 1 }); await z.go(); z.e.answered(1); z.e.detected(1, 'human'); z.e.status(1, 'completed'); await z.e.callAgain(); p = z.placed.at(-1); z.e.stop(); assert.ok(z.hung.includes('S' + p.id)); assert.equal(res(z, p.id).result, 'no answer');
});

test('each line refills by itself: one ends, the next person is called while the others still ring', async () => {
  const r = rig({ people: 7, lines: 3 }); r.e.gapMs = 2500; await r.go(); assert.deepEqual(r.placed.map((p) => p.id), [1, 2, 3]); for (const i of [1, 2, 3]) r.e.status(i, 'ringing');
  r.e.detected(2, 'machine_start'); await r.adv(300); assert.equal(r.placed.length, 4); assert.equal(r.e.s.lines.size, 3, 'never more than you picked'); assert.equal(new Set(r.placed.map((p) => p.to)).size, 4, 'nobody twice');
  await r.adv(300); assert.equal(r.placed.length, 4); r.e.status(1, 'no-answer'); r.e.status(3, 'busy'); await r.adv(300); assert.equal(r.placed.length, 6);
  // someone picks up: nobody new is called while you talk
  r.e.answered(4); r.e.detected(4, 'human'); r.e.status(5, 'no-answer'); await r.adv(300); assert.equal(r.placed.length, 6); r.e.status(4, 'completed'); r.e.outcome({ outcome: 'callback' }); const c = r.db.get('SELECT * FROM contacts WHERE id=4'); assert.equal(c.last_result, 'callback'); assert.ok(c.next_at > r.e.now() + 23 * 36e5, 'follow up needs nothing else');
  // last person goes out, then it ends once every phone is done, not before
  await r.adv(3000); assert.equal(r.placed.length, 7); assert.equal(r.e.s.state, 'dialing'); r.e.status(6, 'no-answer'); await r.adv(300); assert.equal(r.e.s.state, 'dialing', 'one is still ringing'); r.e.status(7, 'no-answer'); await r.adv(6000); assert.equal(r.e.s.state, 'paused'); assert.match(r.e.notice, /Everyone|Nobody/);
  // Pause: let the phones finish, add nobody
  const z = rig({ people: 6, lines: 2 }); await z.go(); z.e.pause(); z.e.status(1, 'no-answer'); await z.adv(300); assert.equal(z.placed.length, 2); z.e.status(2, 'no-answer'); await z.adv(3000); assert.equal(z.e.s.state, 'paused'); z.e.resume(); await z.adv(10); assert.equal(z.placed.length, 4);
});

test('Interested tab: people you marked, until you mark them otherwise', async () => {
  const { createApp } = require('../server'), { app, db } = createApp({ DEMO: '1' }, { memory: true }), web = app.listen(0), base = `http://127.0.0.1:${web.address().port}/api`, J = { 'content-type': 'application/json' };
  const cookie = (await fetch(base + '/login', { method: 'POST', headers: J, body: '{"password":"demo"}' })).headers.get('set-cookie').split(';')[0], get = async (u) => (await fetch(base + u, { headers: { cookie } })).json();
  const ids = db.all('SELECT id FROM contacts WHERE blocked IS NULL AND phone IS NOT NULL ORDER BY id LIMIT 4').map((r) => r.id), mark = (id, d, notes = '', at = 1e12) => db.run("INSERT INTO calls(contact_id,phone,started_at,result,disposition,notes) VALUES(?,(SELECT phone FROM contacts WHERE id=?),?,'talked',?,?)", id, id, at, d, notes);
  mark(ids[0], 'interested', 'wants 50k'); mark(ids[1], 'interested'); mark(ids[1], 'not_interested'); mark(ids[2], 'interested', 'old'); mark(ids[2], 'callback'); mark(ids[2], 'voicemail'); mark(ids[3], 'appointment');
  let d = await get('/clients?group=interested'); assert.deepEqual(d.rows.map((r) => r.id).sort(), [ids[0], ids[2]].sort()); assert.equal(d.counts.interested, 2); assert.equal(d.rows.find((r) => r.id === ids[0]).marked_note, 'wants 50k'); assert.equal(Object.keys(d.groups)[3], 'interested');
  db.run("INSERT INTO dnc SELECT phone,'x',1 FROM contacts WHERE id=?", ids[2]); d = await get('/clients?group=interested'); assert.equal(d.total, 1);
  const put = async (id, note) => { const r = await fetch(`http://127.0.0.1:${web.address().port}/api/clients/${id}/note`, { method: 'PUT', headers: { ...J, cookie }, body: JSON.stringify({ note }) }); return [r.status, await r.json()]; }, mine = async () => (await get('/clients?group=interested')).rows[0].note;
  assert.equal(await mine(), null); assert.deepEqual(await put(ids[0], '  Call Friday\nwife too '), [200, { note: 'Call Friday\nwife too' }]); assert.equal(await mine(), 'Call Friday\nwife too'); assert.equal((await put(ids[0], 'x'.repeat(2001)))[0], 400); assert.equal((await put(999999, 'a'))[0], 400); await put(ids[0], ' '); assert.equal(await mine(), null); assert.ok(!('interested' in (await get('/ready')).ready)); web.close(); web.closeAllConnections?.();
});

test('Clients shows who was called today', async () => {
  const { createApp } = require('../server'), { app, db } = createApp({ DEMO: '1' }, { memory: true }), web = app.listen(0), base = `http://127.0.0.1:${web.address().port}/api`, J = { 'content-type': 'application/json' };
  const cookie = (await fetch(base + '/login', { method: 'POST', headers: J, body: '{"password":"demo"}' })).headers.get('set-cookie').split(';')[0], p = db.all('SELECT id, phone FROM contacts WHERE blocked IS NULL AND phone IS NOT NULL ORDER BY id LIMIT 6'); db.run('DELETE FROM calls'); db.run('DELETE FROM ai_calls');
  const call = (i, at, dir = 'out', result = 'voicemail') => db.run('INSERT INTO calls(contact_id,phone,direction,started_at,result) VALUES(?,?,?,?,?)', p[i].id, p[i].phone, dir, at, result), now = Date.now(), midnight = new Date().setHours(0, 0, 0, 0);
  call(0, now); call(1, midnight - 1000); call(2, now, 'in'); call(3, now, 'out', 'failed'); for (const [i, d] of [[4, 'out'], [5, 'test']]) db.run('INSERT INTO ai_calls(contact_id,dir,phone,started_at,result) VALUES(?,?,?,?,?)', p[i].id, d, p[i].phone, now, 'voicemail');
  const rows = (await (await fetch(base + '/clients?per=all', { headers: { cookie } })).json()).rows; assert.deepEqual(p.map((x) => !!rows.find((r) => r.id === x.id).called_today), [true, false, false, false, true, false]);
  for (const [sort, first] of [['today-yes', true], ['today-no', false]]) { const l = (await (await fetch(base + '/clients?per=all&sort=' + sort, { headers: { cookie } })).json()).rows.map((r) => !!r.called_today); assert.equal(l[0], first, sort); assert.deepEqual(l, [...l].sort((a, b) => (a === b ? 0 : a === first ? -1 : 1))); assert.equal(l.filter(Boolean).length, 2); } web.close(); web.closeAllConnections?.();
});

test('moving people between tabs', async () => {
  const { createApp } = require('../server'), { app, db, engine } = createApp({ DEMO: '1' }, { memory: true }), web = app.listen(0), base = `http://127.0.0.1:${web.address().port}/api`, J = { 'content-type': 'application/json' };
  const cookie = (await fetch(base + '/login', { method: 'POST', headers: J, body: '{"password":"demo"}' })).headers.get('set-cookie').split(';')[0], get = async (u) => (await fetch(base + u, { headers: { cookie } })).json(), move = async (ids, to) => (await fetch(base + '/clients/move', { method: 'POST', headers: { ...J, cookie }, body: JSON.stringify({ ids, to }) })).json();
  db.run('DELETE FROM calls'); const id = db.get("SELECT id FROM contacts WHERE grp='leads' AND blocked IS NULL AND phone IS NOT NULL").id, at = async () => { const o = []; for (const g of ['leads', 'responded', 'interested']) if ((await get('/clients?per=all&group=' + g)).rows.some((r) => r.id === id)) o.push(g); return o.join(); }, row = () => db.get('SELECT * FROM contacts WHERE id=?', id), dialable = (g) => { engine.ignoreHours = true; db.run("UPDATE contacts SET next_at=0 WHERE id=?", id); return engine.nextContacts({ group: g, tried: new Set() }, 99).out.some((c) => c.id === id); };
  assert.equal(await at(), 'leads'); assert.equal((await move([id], 'responded')).moved, 1); assert.equal(await at(), 'responded'); assert.equal(dialable('responded'), true); assert.equal(dialable('leads'), false); assert.match((await move([id], 'x')).error, /Pick a group/); assert.equal((await move([id], 'responded')).moved, 0);
  await move([id], 'interested'); assert.equal(await at(), 'interested'); assert.equal(row().status, 'done'); await move([id], 'leads'); assert.equal(await at(), 'leads'); assert.equal(row().moved, null); assert.equal(row().status, 'retry');
  // marked after a call, then moved out: the old mark does not pull them back, a new one does
  const mark = (d) => db.run("INSERT INTO calls(contact_id,phone,started_at,result,disposition) VALUES(?,?,1,'talked',?)", id, row().phone, d); mark('interested'); assert.equal(await at(), 'interested', 'only in one tab'); await move([id], 'responded'); assert.equal(await at(), 'responded'); db.run('UPDATE contacts SET moved=NULL WHERE id=?', id); assert.equal(await at(), 'leads'); mark('interested'); assert.equal(await at(), 'interested'); web.close(); web.closeAllConnections?.();
});

test('In Process and Closed tabs: filled from the pipeline stage, or by moving someone', async () => {
  const { createApp } = require('../server'), { app, db, engine } = createApp({ DEMO: '1' }, { memory: true }), web = app.listen(0), base = `http://127.0.0.1:${web.address().port}/api`, J = { 'content-type': 'application/json' };
  const cookie = (await fetch(base + '/login', { method: 'POST', headers: J, body: '{"password":"demo"}' })).headers.get('set-cookie').split(';')[0], get = async (u) => (await fetch(base + u, { headers: { cookie } })).json(), move = async (id, to) => (await fetch(base + '/clients/move', { method: 'POST', headers: { ...J, cookie }, body: JSON.stringify({ ids: [id], to }) })).json();
  db.run('DELETE FROM calls'); db.run("UPDATE contacts SET stage='Old lead', tags='[]', status='new', next_at=0"); engine.ignoreHours = true;
  const [a, b] = db.all("SELECT id FROM contacts WHERE grp='leads' AND blocked IS NULL AND phone IS NOT NULL LIMIT 2").map((r) => r.id);
  const at = async (id) => { const o = []; for (const g of ['leads', 'responded', 'interested', 'in-process', 'closed']) if ((await get('/clients?per=all&group=' + g)).rows.some((r) => r.id === id)) o.push(g); return o.join(); }, dialable = (id, f = { group: 'all' }) => engine.nextContacts({ ...f, tried: new Set() }, 99).out.some((c) => c.id === id);
  // by stage, however it is written
  db.run("UPDATE contacts SET stage='In Process' WHERE id=?", a); assert.equal(await at(a), 'in-process'); db.run("UPDATE contacts SET stage='CLOSED' WHERE id=?", a); assert.equal(await at(a), 'closed');
  await move(a, 'responded'); assert.equal(await at(a), 'responded'); await move(a, 'closed'); assert.equal(await at(a), 'closed'); assert.equal(db.get('SELECT moved FROM contacts WHERE id=?', a).moved, null);
  // by hand: left alone while there, callable again after
  assert.equal(dialable(b), true); for (const g of ['in-process', 'closed']) { await move(b, g); assert.equal(await at(b), g); assert.equal(dialable(b), false); assert.equal(dialable(b, { ids: [b] }), false); assert.equal((await get('/clients?per=all&group=' + g)).rows.find((r) => r.id === b).alone, true); }
  await move(b, 'leads'); assert.equal(await at(b), 'leads'); assert.equal(dialable(b), true);
  // Interested, then In Process, then back: not stuck
  await move(b, 'interested'); await move(b, 'in-process'); assert.equal(await at(b), 'in-process'); await move(b, 'leads'); assert.equal(db.get('SELECT status FROM contacts WHERE id=?', b).status, 'retry');
  assert.ok(!('closed' in (await get('/ready')).ready)); web.close(); web.closeAllConnections?.();
});

test('Clients filters: time zone and called today', async () => {
  const { createApp } = require('../server'), { app, db } = createApp({ DEMO: '1' }, { memory: true }), web = app.listen(0), base = `http://127.0.0.1:${web.address().port}/api`, J = { 'content-type': 'application/json' };
  const cookie = (await fetch(base + '/login', { method: 'POST', headers: J, body: '{"password":"demo"}' })).headers.get('set-cookie').split(';')[0], get = async (u) => (await fetch(base + '/clients?per=all&' + u, { headers: { cookie } })).json();
  db.run('DELETE FROM calls'); db.run("UPDATE contacts SET zone='America/New_York', blocked=NULL"); const [a, b, c, d] = db.all('SELECT id, phone FROM contacts ORDER BY id LIMIT 4'), ids = (r) => r.rows.map((x) => x.id).sort((x, y) => x - y), all = (await get('')).total;
  db.run("UPDATE contacts SET zone='America/Chicago' WHERE id=?", a.id); db.run("UPDATE contacts SET zone='America/Denver|America/Los_Angeles' WHERE id=?", b.id); db.run("UPDATE contacts SET zone=NULL, phone=NULL WHERE id=?", d.id);
  assert.deepEqual(ids(await get('tz=America/Chicago')), [a.id]); assert.deepEqual(ids(await get('tz=America/Chicago,America/Los_Angeles')), [a.id, b.id]); assert.equal((await get('tz=America/New_York')).total, all - 3); assert.equal((await get('tz=Nowhere')).total, 0);
  const call = (p, at, result = 'no answer') => db.run("INSERT INTO calls(phone,direction,started_at,result) VALUES(?,'out',?,?)", p, at, result); call(a.phone, Date.now()); call(c.phone, Date.now() - 2 * 864e5);
  assert.deepEqual(ids(await get('today=yes')), [a.id]); const no = await get('today=no'); assert.equal(no.total, all - 1); assert.ok(ids(no).includes(c.id) && ids(no).includes(d.id));
  { const noon = (n) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - n); return +d; }; const id = db.run("INSERT INTO calls(phone,started_at,direction,result) VALUES((SELECT phone FROM contacts WHERE id=?),?,'out','no answer')", c.id, noon(2)).lastInsertRowid;
    assert.ok(ids(await get('today=1')).includes(c.id)); assert.ok(ids(await get('today=2')).includes(c.id), 'two days back is not in today and yesterday'); assert.ok(!ids(await get('today=3')).includes(c.id)); assert.ok(!ids(await get('today=7')).includes(c.id)); assert.ok(!ids(await get('today=7')).includes(a.id)); assert.equal((await get('today=8')).total, all); assert.equal((await get('today=1')).total, no.total); db.run('DELETE FROM calls WHERE id=?', id); }
  assert.equal((await get('tz=America/Chicago&today=no')).total, 0); assert.equal((await get('tz=America/Chicago&today=yes&group=closed')).total, 0); assert.equal(no.counts.all, all, 'the tabs still count everyone'); web.close(); web.closeAllConnections?.();
});

test('a coded lead list: picks a clear number, keeps no social, blocks the ones it must', async () => {
  const { createApp } = require('../server'), { app, db, engine } = createApp({ DEMO: '1' }, { memory: true }), web = app.listen(0), base = `http://127.0.0.1:${web.address().port}/api`, J = { 'content-type': 'application/json' };
  const cookie = (await fetch(base + '/login', { method: 'POST', headers: J, body: '{"password":"demo"}' })).headers.get('set-cookie').split(';')[0], post = async (u, o) => (await fetch(base + u, { method: 'POST', headers: { ...J, cookie }, body: JSON.stringify(o) })).json();
  db.run('DELETE FROM contacts'); db.setSetting('states', ['MI']); engine.ignoreHours = true;
  const text = ['first_name,last_name,phone_number,city,state,ssn7,phone_1_in_dnc_list,phone_2,phone_2_in_dnc_list,zip_code,sms_status,in_litigator_list', 'Ann,A,15865550201,Troy,MI,1234567,N,,,1234,,N', 'Bob,B,15865550203,Troy,MI,1234567,Y,15865550204,N,48083,,N', 'Cy,C,15865550205,Troy,MI,1234567,Y,,,48083,,N', 'Di,D,15865550207,Troy,MI,1234567,N,,,48083,,Y', 'Ed,E,13125550208,Chicago,IL,1234567,N,,,60601,,N'].join('\n');
  assert.equal((await post('/clients/csv/look', { text })).coded, true); const r = await post('/clients/csv', { text }); assert.deepEqual([r.added, r.stopped, r.swapped, r.state], [5, 2, 1, 1]);
  assert.equal(db.get("SELECT phone FROM contacts WHERE first='Bob'").phone, '+15865550204'); assert.ok(!JSON.stringify(db.all('SELECT info FROM contacts')).includes('1234567'));
  assert.deepEqual(engine.nextContacts({ group: 'all', tried: new Set() }, 99).out.map((x) => x.first).sort(), ['Ann', 'Bob']); web.close(); web.closeAllConnections?.();
});

test('your own tabs: rename, reorder, delete, add, and what happens to the people in them', async () => {
  const J = { 'content-type': 'application/json' }, { createApp } = require('../server'), { app, db, engine } = createApp({ DEMO: '1' }, { memory: true }), web = app.listen(0), base = `http://127.0.0.1:${web.address().port}/api`; try {
    const cookie = (await fetch(base + '/login', { method: 'POST', headers: J, body: '{"password":"demo"}' })).headers.get('set-cookie').split(';')[0], get = async (u) => (await fetch(base + u, { headers: { cookie } })).json(), send = async (u, b, m = 'POST') => (await fetch(base + u, { method: m, headers: { ...J, cookie }, body: JSON.stringify(b) })).json();
    const look = (g = 'all') => get('/clients?per=all&group=' + g), save = (tabs) => send('/tabs', { tabs }, 'PUT'); let t = (await look()).tabs; assert.deepEqual(t.map((x) => x.name), ['All', 'Leads', 'Texted back', 'Interested', 'In Process', 'Closed']);
    const by = (id) => t.find((x) => x.id === id), rest = (...ids) => t.filter((x) => !ids.includes(x.id));
    // names and order
    t = (await save([{ ...by('interested'), name: '  Hot   Leads ' }, ...rest('interested')])).tabs; let d = await look(); assert.deepEqual(Object.entries(d.groups)[0], ['interested', 'Hot Leads']); assert.equal((await get('/ready')).groups.interested, 'Hot Leads');
    assert.match((await save([{ ...by('responded'), name: 'hot leads' }, ...rest('responded')])).error, /Two tabs/); assert.match((await save([{ ...by('responded'), name: ' ' }, ...rest('responded')])).error, /needs a name/); assert.match((await save(rest('closed'))).error, /another window/); assert.match((await save([...t, { id: 't-deadbeef', name: 'x' }])).error, /another window/);
    // deleting a built-in tab hides it and nobody is lost; All cannot go
    const total = d.total, inActive = d.counts.responded; assert.ok(inActive > 0); t = (await save(t.map((x) => ({ ...x, off: ['responded', 'all'].includes(x.id) })))).tabs; d = await look(); assert.ok(d.groups.all && !d.groups.responded); assert.equal(d.total, total); assert.equal(d.counts.responded, inActive); assert.match((await look('responded')).error, /gone/); assert.ok(!('responded' in (await get('/ready')).ready));
    const some = (await look('leads')).rows.filter((r) => !r.dnc && !r.alone).slice(0, 2), ids = some.map((r) => r.id); assert.match((await send('/clients/move', { ids, to: 'responded' })).error, /Pick a group/); t = (await save(t.map((x) => ({ ...x, off: false })))).tabs; assert.equal((await look('responded')).total, inActive);
    // a tab you add: starts empty, holds who you move there, can be dialed, survives a text back
    t = (await save([...t, { name: 'Call in January' }])).tabs; const mine = t.at(-1).id; assert.match(mine, /^t-[a-z0-9]{8}$/); assert.equal((await look(mine)).total, 0);
    const hot = (await look('interested')).rows[0] || null; assert.equal((await send('/clients/move', { ids, to: mine })).moved, 2); assert.equal((await look(mine)).total, 2); assert.equal((await look()).total, total); assert.equal((await get('/ready')).ready[mine], 2);
    const run = await send('/session/start', { group: mine, via: 'phone', lines: 1, consent: true }); assert.ok(!run.error, run.error); assert.match(engine.s.label || JSON.stringify(run), /Call in January/); engine.stop('done');
    // deleting it sends them back where they were
    await send('/clients/move', { ids: [ids[0]], to: 'responded' }); await send('/clients/move', { ids: [ids[0]], to: mine }); t = (await save(t.filter((x) => x.id !== mine))).tabs; assert.equal(db.get('SELECT COUNT(*) n FROM contacts WHERE moved=?', mine).n, 0); assert.ok((await look('responded')).rows.some((r) => r.id === ids[0])); assert.ok((await look('leads')).rows.some((r) => r.id === ids[1]));
    const many = [...t, ...Array.from({ length: 21 }, (_, i) => ({ name: 'T' + i }))]; assert.match((await save(many)).error, /up to 20/);
  } finally { engine.stop('done'); web.closeAllConnections(); web.close(); }
});
test('a voicemail that was counted as a dropped person is corrected, and only by Twilio\'s answer', async () => {
  const r = rig(); await r.go(); r.e.answered(1); r.e.detected(1, 'human'); r.e.answered(2); r.e.status(2, 'completed'); r.e.answered(3); r.e.status(3, 'completed'); assert.equal(r.e.dropStats(1).dropped, 2);
  r.e.detected(2, 'machine_start'); assert.equal(res(r, 2).result, 'voicemail'); r.e.detected(3, 'unknown'); assert.equal(res(r, 3).result, 'abandoned'); r.e.detected(3, 'human'); r.e.detected(3, 'machine_start'); assert.equal(res(r, 3).result, 'abandoned', 'a person stays counted'); assert.equal(r.e.dropStats(1).dropped, 1);
  const asked = [], { createApp } = require('../server'), { db, recheckDrops } = createApp({ APP_PASSWORD: 'long-enough-pw', TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 's', PUBLIC_URL: 'https://d.example', AGENT_PHONE: '586-555-0100' }, { memory: true, client: { calls: (sid) => ({ fetch: async () => { asked.push(sid); if (sid === 'CAx') throw new Error('gone'); return { answeredBy: { CAm: 'machine_start', CAh: 'human', CAn: null }[sid] }; } }) } });
  const add = (sid, ago, by = null) => db.run("INSERT INTO calls(campaign_id,phone,sid,started_at,result,answered_by) VALUES(1,'+15865550110',?,?,'abandoned',?)", sid, Date.now() - ago * 864e5, by); add('CAm', 1); add('CAh', 1); add('CAn', 1); add('CAx', 1); add('CAold', 40); add('CAknown', 1, 'human');
  await recheckDrops(); assert.deepEqual(asked, ['CAm', 'CAh', 'CAn', 'CAx']); assert.deepEqual(db.all('SELECT sid FROM calls WHERE result=\'voicemail\'').map((x) => x.sid), ['CAm']);
});
