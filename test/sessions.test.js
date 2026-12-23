// Sessions: how far you got, and finishing later.
const test = require('node:test'), assert = require('node:assert/strict');
const { openDb } = require('../lib/db'), { Engine, skipTest } = require('../lib/engine'), { Sessions } = require('../lib/sessions');
function rig(people = 10, lines = 2) {
  const db = openDb(null); let t = 1e12, fail = false; const placed = [];
  const gw = { callAgent: async () => 'AG', callLead: async (id, to) => { if (fail) throw new Error('down'); placed.push(to); return 'S' + id; }, hangup: () => {}, setMuted: async () => {}, setHold: async () => {} };
  const e = new Engine({ db, gateway: gw, ignoreHours: true, gapMs: 0 }); clearInterval(e.timer); e.now = () => t; const s = e.sessions = new Sessions(db, skipTest);
  db.run('UPDATE campaigns SET lines=? WHERE id=1', lines); db.run("INSERT INTO numbers VALUES('+15865550199','N',1,0)");
  for (let i = 0; i < people; i++) db.run("INSERT INTO contacts(campaign_id,phone,first,grp) VALUES(1,?,?,'leads')", `+1586555011${i}`, 'P' + i);
  const flush = () => new Promise((r) => setImmediate(() => setImmediate(r))), adv = async (ms) => { t += ms; e.tick(); await flush(); };
  return { db, e, s, placed, flush, adv, set fail(v) { fail = v; }, go: async (f) => { await e.start(f, 'phone'); e.agentJoined(e.s.id, 'AG'); await flush(); }, none: async (...ids) => { for (const i of ids) e.status(i, 'no-answer'); await adv(1000); }, now: () => t };
}
test('stop early, finish later: same people, same order, nobody twice', async () => {
  const r = rig(), ids = [7, 3, 9, 1, 5, 2]; await r.go({ ids, label: '6 people you picked' }); await r.none(1, 2); assert.equal(r.placed.length, 4);
  r.e.answered(3); r.e.detected(3, 'human'); r.e.outcome({ outcome: 'interested' }); r.e.stop(); await r.adv(70000); const called = r.placed.length;
  let [x] = r.s.list(r.now(), null); assert.deepEqual([x.label, x.called, x.total, x.left, x.talks, x.interested, x.live], ['6 people you picked', called, 6, 6 - called, 1, 1, false]); assert.ok(x.ms > 0);
  // a restart in the middle changes nothing
  new Sessions(r.db, skipTest).tidy(); const row = r.s.row(x.id), { left } = r.s.look(row); assert.deepEqual(left, ids.slice(called));
  await r.go({ ids: left, label: row.label, session: row.id }); assert.equal(r.s.list(r.now(), r.e.s.row)[0].live, true); const was = r.placed.length; await r.none(was - 1, was); r.e.stop(); await r.adv(70000);
  assert.equal(new Set(r.placed).size, r.placed.length, 'nobody is called twice'); assert.equal(r.db.get('SELECT COUNT(*) n FROM sessions').n, 1, 'it is still one session');
  [x] = r.s.list(r.now(), null); assert.deepEqual([x.called, x.left], [6, 0]); assert.ok(x.resumed); assert.deepEqual(r.placed, ids.map((i) => `+1586555011${i - 1}`));
});
test('people who should not be called now are left out, with the reason', async () => {
  const r = rig(10, 1); await r.go({ ids: [1, 2, 3, 4, 5, 6, 7, 8], label: 'x' }); r.e.stop(); await r.adv(70000); const id = r.s.list(r.now())[0].id;
  r.db.run("INSERT INTO dnc VALUES('+15865550111','x',1)"); r.db.run("UPDATE contacts SET last_result='bad number' WHERE id=3"); r.db.run('UPDATE contacts SET gone=1 WHERE id=4'); r.db.run("UPDATE contacts SET tags='[\"In process\"]' WHERE id=5");
  r.db.run("INSERT INTO calls(phone,started_at,direction,result,sid) VALUES('+15865550115',?,'out','no answer','Z')", r.now()); r.db.run("INSERT INTO ai_calls(phone,started_at,dir,result) VALUES('+15865550116',?,'out','talked')", r.now());
  const x = r.s.look(r.s.row(id)); assert.deepEqual(x.left, [8]); assert.deepEqual(x.out, { dnc: 1, since: 2, bad: 1, alone: 1, state: 0, gone: 1 }); r.db.setSetting('states', ['TX']); assert.equal(r.s.look(r.s.row(id)).left.length, 0);
});
test('groups are kept too; a call Twilio never placed still counts as left; empty sessions are not kept', async () => {
  const r = rig(4, 1); await r.go({ group: 'all', label: 'All clients' }); r.e.stop(); await r.adv(70000); let [x] = r.s.list(r.now()); assert.deepEqual([x.called, x.total, x.left], [1, 4, 3]);
  await r.e.start({ ids: [2], label: 'y' }, 'phone'); r.e.stop(); assert.equal(r.s.list(r.now()).length, 1, 'ended before anyone was called');
  r.fail = true; await r.go({ ids: [2, 3], label: 'z' }); r.e.stop(); const z = r.s.list(r.now()).find((s) => s.label === 'z'); assert.deepEqual([z.called, z.left], [0, 2]);
  await r.e.start({ standby: true, label: 'AI Agent' }, 'phone'); assert.equal(r.e.s.row, null); r.e.stop();
});
test('the Resume button', async () => {
  const { app, db, engine } = require('../server').createApp({ DEMO: '1' }, { memory: true }), srv = app.listen(0), base = `http://127.0.0.1:${srv.address().port}/api`; let cookie = '';
  const api = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'content-type': 'application/json', cookie }, body: b && JSON.stringify(b) }); if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0]; return r.json(); };
  try {
    assert.ok((await api('POST', '/sessions/1/resume', {})).error); await api('POST', '/login', { password: 'demo' }); const ids = db.all('SELECT id FROM contacts WHERE gone=0 AND blocked IS NULL AND phone IS NOT NULL ORDER BY id LIMIT 4').map((r) => r.id);
    const s = db.run("INSERT INTO sessions(started_at,opened_at,ended_at,ms,label,picked,people) VALUES(?,?,?,60000,'4 people you picked',1,?)", Date.now() - 1000, Date.now() - 1000, Date.now(), JSON.stringify(ids)).lastInsertRowid;
    const h = await api('GET', '/history?show=sessions'); assert.equal(h.counts.sessions, 1); assert.equal(h.sessions[0].label, '4 people you picked'); const c = await api('POST', `/sessions/${s}/check`, {}); assert.equal(c.left + Object.values(c.out).reduce((a, b) => a + b), 4);
    const v = await api('POST', `/sessions/${s}/resume`, { via: 'phone' }); assert.ok(v.session?.id, v.error); assert.match((await api('POST', `/sessions/${s}/resume`, {})).error, /already running/); assert.match((await api('POST', '/sessions/999/check', {})).error, /no longer/);
  } finally { srv.closeAllConnections(); srv.close(); }
});
test('RESET_DROPS clears the drops so far, once', () => {
  const dir = require('fs').mkdtempSync(require('os').tmpdir() + '/v'), open = (env) => require('../server').createApp({ APP_PASSWORD: 'long-enough-pw', TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 's', PUBLIC_URL: 'https://d.example', AGENT_PHONE: '586-555-0100', DATA_DIR: dir, ...env }, { client: {} });
  let { db } = open({}); const add = () => db.run("INSERT INTO calls(campaign_id,phone,started_at,direction,result) VALUES(1,'+15865550110',?,'out','abandoned')", Date.now()); add(); add(); db.raw?.close?.();
  ({ db } = open({ RESET_DROPS: '1' })); assert.equal(db.get("SELECT COUNT(*) n FROM calls WHERE result='abandoned'").n, 0); add(); db.raw?.close?.();
  ({ db } = open({ RESET_DROPS: '1' })); assert.equal(db.get("SELECT COUNT(*) n FROM calls WHERE result='abandoned'").n, 1, 'a later drop still counts');
});
