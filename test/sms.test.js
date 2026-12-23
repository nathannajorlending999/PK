const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../server');
const { openDb } = require('../lib/db');
const { Blast, parts, fill, ready } = require('../lib/sms');
const S = { agentName: 'Alex', company: 'Sample Lending' }, NOON = Date.parse('2026-12-15T17:00:00Z');
function make(opts = {}) {
  const db = openDb(null), sent = []; db.setSetting('states', ['MI', 'CA']);
  const add = (o) => Number(db.run('INSERT INTO contacts(campaign_id,first,phone,city,state,tags,stage,blocked) VALUES(1,?,?,?,?,?,?,?)', o.first ?? 'PAT', o.phone, 'troy', o.state ?? 'MI', JSON.stringify(o.tags || []), '', o.blocked || null).lastInsertRowid);
  const clock = { t: NOON };
  const b = new Blast({ db, settings: () => S, engine: { hours: () => ({ start: 9, end: 20, sunday: false }) }, send: async (c, t) => { sent.push([c.phone, t]); }, now: () => clock.t, ...opts });
  return { db, b, add, sent, clock };
}
const p = (n) => '+1586555' + String(1000 + n);
test('fills in the message, adds nothing to it, counts parts', () => {
  assert.equal(fill(ready('Hi {first}, it’s {me}.'), { first: 'PAT' }, S), "Hi Pat, it's Alex.");
  assert.equal(fill(ready('Hi {first}! Text STOP to end'), {}, S), 'Hi there! Text STOP to end');
  assert.throws(() => ready('Hi {name}'), /fill in/); assert.throws(() => ready('  '), /Write/);
  assert.equal(parts('a'.repeat(160)).parts, 1); assert.equal(parts('a'.repeat(161)).parts, 2); assert.equal(parts('😀' + 'a'.repeat(70)).parts, 2);
});
test('leaves out everyone who should not be texted', async () => {
  const { db, b, add, sent } = make(); db.run("INSERT INTO dnc VALUES(?,'x',1)", p(2));
  const ids = [add({ phone: p(1) }), add({ phone: p(2) }), add({ phone: p(3), blocked: 'opted out' }), add({ phone: p(4), state: 'NY' }), add({ phone: p(5), tags: ['In process'] }), add({ phone: null }), add({ phone: p(1) }), add({ phone: p(8) })];
  const r = b.preview(ids, 'Hi {first}'); assert.equal(r.count, 2); assert.equal(r.skipped.reduce((a, x) => a + x.n, 0), 6);
  assert.throws(() => b.start(ids, 'Hi', 1), /changed/);
  b.start(ids, 'Hi {first}', 2); assert.throws(() => b.start(ids, 'Hi', 2), /still going/);
  for (let i = 0; i < 4; i++) await b.tick();
  assert.deepEqual(sent.map((x) => x[0]), [p(1), p(8)]); assert.equal(b.list()[0].state, 'done');
  assert.equal(b.preview(ids, 'x').count, 0); // not twice in a day
});
test('someone who opts out mid-blast is not texted; hours wait; stop works', async () => {
  const { db, b, add, sent, clock } = make();
  clock.t = Date.parse('2026-12-15T14:30:00Z'); // 9:30 in Michigan, 6:30 in California
  const ids = [add({ phone: '+14155551234', state: 'CA' }), add({ phone: p(1) }), add({ phone: p(2) }), add({ phone: p(3) })];
  assert.equal(b.preview(ids, 'x').later, 1); b.start(ids, 'x', 4);
  await b.tick(); assert.equal(sent[0][0], p(1)); db.run("INSERT INTO dnc VALUES(?,'texted stop',1)", p(2)); await b.tick(); await b.tick(); await b.tick();
  assert.deepEqual(sent.map((x) => x[0]), [p(1), p(3)]); assert.ok(b.list()[0].asleep);
  clock.t = NOON + 3 * 36e5; await b.tick(); assert.equal(sent.length, 3);
  clock.t += 2 * 864e5; b.start([ids[1], ids[3]], 'again', 2); b.do('pause'); await b.tick(); assert.equal(sent.length, 3); b.do('resume'); await b.tick(); assert.equal(sent.length, 4); b.do('stop'); await b.tick(); assert.equal(sent.length, 4);
});
test('three problems in a row pause it, and a lost reply is never resent', async () => {
  let tries = 0; const { db, b, add } = make({ send: async () => { tries++; throw tries === 1 ? new Error('Twilio did not confirm it') : Object.assign(new Error('Your number is not registered (30034)'), { status: 422 }); } });
  const ids = [1, 2, 3, 4].map((n) => add({ phone: p(n) })); b.start(ids, 'x', 4); for (let i = 0; i < 6; i++) await b.tick();
  assert.equal(tries, 3); const x = b.list()[0]; assert.equal(x.state, 'paused'); assert.match(x.note, /not registered/); assert.deepEqual({ ...x.n }, { failed: 2, unsure: 1, waiting: 1 });
  db.run("UPDATE texts SET state='sending' WHERE state='waiting'"); new Blast({ db, engine: {}, settings: () => S }); assert.equal(b.list()[0].n.unsure, 2);
});
test('the web routes', async () => {
  const { app, blast, engine } = createApp({ DEMO: '1' }, { memory: true }), web = app.listen(0), base = `http://127.0.0.1:${web.address().port}/api`;
  const cookie = (await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"password":"demo"}' })).headers.get('set-cookie').split(';')[0];
  const api = async (m, u, b) => (await fetch(base + u, { method: m, headers: { cookie, 'content-type': 'application/json' }, body: b && JSON.stringify(b) })).json();
  assert.equal((await fetch(base + '/sms')).status, 401);
  const ids = (await api('GET', '/clients')).rows.filter((r) => !r.dnc && !r.alone).slice(0, 3).map((r) => r.id), pre = await api('POST', '/sms/preview', { ids, message: 'Hi {first}' });
  assert.equal(pre.count, 3); assert.match((await api('POST', '/sms/start', { ids, message: 'Hi', count: 3 })).error, /permission/);
  await api('POST', '/sms/start', { ids, message: 'Hi {first}', count: 3, consent: true }); for (let i = 0; i < 4; i++) await blast.tick();
  const d = await api('GET', '/sms'); assert.equal(d.blasts[0].n.sent, 3); assert.equal((await api('GET', '/sms/' + d.blasts[0].id)).length, 3); web.close(); web.closeAllConnections?.();
});

test('a test to your own phone can go out any time, but only to one person', async () => {
  const { db, b, add, sent, clock } = make(); clock.t = Date.parse('2026-12-16T02:30:00Z');
  const ids = [add({ phone: p(1) }), add({ phone: p(2) })];
  b.start(ids, 'x', 2); await b.tick(); assert.equal(sent.length, 0); assert.throws(() => b.do('mine'), /one person/); b.do('stop');
  b.start([ids[0]], 'x', 1); await b.tick(); assert.ok(b.list()[0].asleep); b.do('mine'); await b.tick(); assert.deepEqual(sent.map((x) => x[0]), [p(1)]); assert.equal(b.list()[0].state, 'done');
  db.run("INSERT INTO dnc VALUES(?,'x',1)", p(2)); assert.throws(() => b.start([ids[1]], 'x', 1), /None/);
});

test('call history sections', async () => {
  const { app, db } = createApp({ DEMO: '1' }, { memory: true }), web = app.listen(0), base = `http://127.0.0.1:${web.address().port}/api`;
  const cookie = (await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"password":"demo"}' })).headers.get('set-cookie').split(';')[0], get = async (s) => (await fetch(base + '/history?show=' + s, { headers: { cookie } })).json();
  const call = (n, result, disposition, notes) => db.run('INSERT INTO calls(phone,started_at,result,disposition,notes) VALUES(?,?,?,?,?)', p(n), n, result, disposition || null, notes || null), ai = (n, result, details = '{}', dir = 'out') => db.run('INSERT INTO ai_calls(phone,dir,started_at,ended_at,result,details,summary) VALUES(?,?,?,?,?,?,?)', p(n), dir, n, n, result, details, 'Sum');
  call(1, 'voicemail'); call(2, 'no answer'); call(3, 'talked', 'interested'); call(4, 'talked', 'dnc'); call(5, 'talked', null, 'Wants 50k'); call(6, 'talked', 'not_interested', 'No thanks'); call(7, 'abandoned'); call(8, 'ai'); call(9, 'no answer'); db.run("INSERT INTO dnc VALUES(?,'pressed 9',1)", p(9));
  ai(10, 'booked'); ai(11, 'talked', '{"cash_wanted":"$40,000"}'); ai(12, 'voicemail'); ai(13, 'do not call', '{"note":"x"}'); ai(14, 'talked', '{"note":"t"}', 'test');
  const phones = async (s) => (await get(s)).rows.map((r) => Number(r.phone.slice(-2))); assert.deepEqual(await phones('hot'), [11, 10, 5, 3]); assert.deepEqual(await phones('missed'), [12, 2, 1]); assert.deepEqual(await phones('stop'), [13, 9, 4]);
  const all = await get("x'"); assert.equal(all.rows.length, 12); assert.deepEqual(all.counts, { all: 12, hot: 4, missed: 3, stop: 3, talked: 6, in: 0, sessions: 0 }); assert.equal(all.rows.find((r) => r.phone === p(11)).notes, 'Sum\nAmount wanted: $40,000'); web.close(); web.closeAllConnections?.();
});

test('a photo goes out with every text', async () => {
  const { b, add, sent, db } = make(), got = []; b.send = async (c, body, file) => { got.push([body, file]); };
  const ids = [add({ phone: p(1) }), add({ phone: p(2) })], f = { path: 'sms/x.jpg', name: 'x.jpg' };
  assert.throws(() => b.start(ids, '', 2), /Write/); assert.equal(b.preview(ids, '', true).sample.text, ''); b.start(ids, '', 2, f); await b.tick(); await b.tick(); await b.tick();
  assert.deepEqual(got, [['', 'sms/x.jpg'], ['', 'sms/x.jpg']]); assert.equal(b.list()[0].file_name, 'x.jpg');
  const { app } = createApp({ DEMO: '1' }, { memory: true }), web = app.listen(0), base = `http://127.0.0.1:${web.address().port}/api`, J = { 'content-type': 'application/json' };
  const cookie = (await fetch(base + '/login', { method: 'POST', headers: J, body: '{"password":"demo"}' })).headers.get('set-cookie').split(';')[0], post = async (u, o) => (await fetch(base + u, { method: 'POST', headers: { ...J, cookie }, body: JSON.stringify(o) })).json();
  assert.match((await post('/sms/file', { name: 'a.exe', data: Buffer.from('MZ').toString('base64') })).error, /photos/); const up = await post('/sms/file', { name: 'My "house".pdf', data: Buffer.from('%PDF-1.4').toString('base64') }); assert.equal(up.name, 'My house.pdf'); assert.match(up.path, /^\/pub\/[a-f0-9]{32}\.pdf$/); const pub = await fetch(base.replace('/api', '') + up.path); assert.equal(pub.status, 200, 'Twilio can fetch it without signing in'); assert.equal(await pub.text(), '%PDF-1.4');
  assert.match((await post('/sms/start', { ids: [1], message: 'x', file: 'nope', count: 1, consent: true })).error, /add it again/); web.close(); web.closeAllConnections?.();
});

test('texting the same person twice in a day: only one person, only when you say so', async () => {
  const { db, b, add, sent } = make(), ids = [add({ phone: p(1) }), add({ phone: p(2) })]; b.start(ids, 'x', 2); await b.tick(); await b.tick(); await b.tick(); assert.equal(sent.length, 2);
  assert.equal(b.preview([ids[0]], 'x').twice, true); assert.equal(b.preview(ids, 'x').twice, false); assert.equal(b.preview(ids, 'x', null, true).count, 0); assert.throws(() => b.start(ids, 'x', 2, null, true), /None/); assert.throws(() => b.start([ids[0]], 'x', 1), /None/);
  assert.equal(b.preview([ids[0]], 'x', null, true).count, 1); b.start([ids[0]], 'x', 1, null, true); await b.tick(); await b.tick(); assert.equal(sent.length, 3);
  db.run("INSERT INTO dnc VALUES(?,'x',1)", p(2)); assert.throws(() => b.start([ids[1]], 'x', 1, null, true), /None/);
});
