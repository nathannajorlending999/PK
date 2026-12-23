const test = require('node:test'), assert = require('node:assert'), http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const K = require('../lib/keys'), { setupApp } = require('../lib/setup'), { createApp } = require('../server'), { openDb } = require('../lib/db');
const SID = 'AC' + 'a1'.repeat(16), good = { code: 'Blue-Tiger', name: 'Dana Whitlock', company: 'Sample Lending', phone: '586-555-0142', email: 'dana@example.com', calls: 'she', states: ['mi', 'OH'], sid: SID, token: 't'.repeat(32), claude: '', password: 'ten-letters-x' };
const up = async (app) => { const s = app.listen(0); await new Promise((r) => s.once('listening', r)); return { base: `http://127.0.0.1:${s.address().port}`, shut: () => { s.closeAllConnections(); s.close(); } }; };
const send = async (u, b, m = 'POST', cookie = '') => { const r = await fetch(u, { method: m, headers: { 'content-type': 'application/json', cookie }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json(), cookie: r.headers.get('set-cookie')?.split(';')[0] }; };

test('setup: needs the code, checks every box, saves, and the real app then opens with that password', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-')), env = { DATA_DIR: dir, SETUP_CODE: 'blue-tiger', RAILWAY_PUBLIC_DOMAIN: 'd.example' }, asked = []; let ended = 0;
  const check = { twilio: async (s) => { asked.push('t'); if (check.bad) throw new Error('Twilio did not accept that.'); return { trial: true }; }, claude: async () => asked.push('c') };
  const { base, shut } = await up(setupApp(env, { check, done: () => ended++ })); try {
    assert.equal(K.complete(K.load(env)), false); assert.match(await (await fetch(base + '/')).text(), /Set up PK/); assert.equal((await send(base + '/api/settings', null, 'GET')).status, 404);
    for (const [x, box] of [[{ code: 'nope' }, 'code'], [{ name: ' ' }, 'name'], [{ company: '' }, 'company'], [{ phone: '12' }, 'phone'], [{ email: 'x' }, 'email'], [{ states: [] }, 'states'], [{ states: 'ZZ' }, 'states'], [{ password: 'short' }, 'password']]) { const r = await send(base + '/api/setup', { ...good, ...x }); assert.deepEqual([r.status, r.body.box], [400, box]); }
    assert.deepEqual(asked, []); check.bad = true; assert.equal((await send(base + '/api/setup', good)).body.box, 'sid'); assert.equal(fs.existsSync(path.join(dir, 'connections.json')), false); check.bad = false;
    assert.deepEqual((await send(base + '/api/setup', good)).body, { ok: true, trial: true }); assert.match((await send(base + '/api/setup', good)).body.error, /already/); await new Promise((r) => setTimeout(r, 500)); assert.equal(ended, 1);
  } finally { shut(); }
  const f = path.join(dir, 'connections.json'), raw = fs.readFileSync(f, 'utf8'); assert.equal(fs.statSync(f).mode & 0o777, 0o600); assert.doesNotMatch(raw, /ten-letters-x/);
  const full = K.load(env); assert.equal(K.complete(full), true); let again = 0;
  const x = createApp(full, { client: {}, check, restart: () => again++ }), web = await up(x.app); try {
    assert.equal((await send(web.base + '/api/login', { password: 'wrong-password' })).status, 401); const { cookie } = await send(web.base + '/api/login', { password: 'ten-letters-x' }); assert.ok(cookie);
    const s = (await send(web.base + '/api/settings', null, 'GET', cookie)).body; assert.deepEqual([s.agentName, s.company, s.agentPhone, s.states, s.links], ['Dana Whitlock', 'Sample Lending', '+15865550142', ['MI', 'OH'], { twilio: SID.slice(-4), signalwire: '', claude: false }]); assert.doesNotMatch(JSON.stringify(s), /tttt|PASSWORD/);
    const ai = x.agent.conf(); assert.match(ai.info, /it's Dana Whitlock with Sample Lending\.[^]*Office: \(586\) 555-0142\nEmail: dana@example\.com/); assert.match(ai.notes, /talk to Dana right now/); assert.match(ai.notes, /If she is busy/); assert.equal(ai.about, 'life insurance'); assert.doesNotMatch(ai.notes, /HELOC|equity|mortgage|loan/i); assert.doesNotMatch(ai.notes + ai.info, /\{(me|full|office|email|company)\}|\bhe\b/); assert.deepEqual([ai.inbound, ai.outbound, ai.takeover, ai.confirmedAt], [false, false, false, null]);
    const vm = (await send(web.base + '/api/vm', null, 'GET', cookie)).body; assert.deepEqual([vm.has, vm.me, vm.ai, vm.tollfree], [false, false, false, '']);
    assert.equal((await send(web.base + '/api/links', { what: 'claude', key: 'x' }, 'PUT')).status, 401); assert.equal((await send(web.base + '/api/links', { what: 'claude', key: 'sk-new' }, 'PUT', cookie)).body.restarting, true); assert.equal(K.load(env).ANTHROPIC_API_KEY, 'sk-new'); await new Promise((r) => setTimeout(r, 500)); assert.equal(again, 1);
    x.db.run("INSERT INTO numbers VALUES('+15865550199','N',1,0)"); assert.match((await send(web.base + '/api/links', { what: 'twilio', sid: 'AC' + 'b2'.repeat(16), key: 'k' }, 'PUT', cookie)).body.error, /same account/);
  } finally { web.shut(); x.db.raw.close(); fs.rmSync(dir, { recursive: true }); }
});
test('Twilio and Claude can be connected later, in Settings', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-')), env = { DATA_DIR: dir, SETUP_CODE: 'blue-tiger', RAILWAY_PUBLIC_DOMAIN: 'd.example' }, asked = []; const check = { twilio: async (s, t) => { asked.push('twilio'); if (t === 'bad') throw new Error('Twilio did not accept that.'); return {}; }, claude: async () => asked.push('claude') };
  const first = await up(setupApp(env, { check, done: () => {} })); try { assert.equal((await send(first.base + '/api/setup', { ...good, sid: '', token: '' })).status, 200); assert.deepEqual(asked, []); } finally { first.shut(); }
  const full = K.load(env); assert.equal(K.complete(full), true); let again = 0; const x = createApp(full, { check, restart: () => again++ }), web = await up(x.app); try {
    const { cookie } = await send(web.base + '/api/login', { password: good.password }), api = (m, u, b) => send(web.base + '/api' + u, b, m, cookie); assert.ok(cookie);
    assert.deepEqual((await api('GET', '/settings')).body.links, { twilio: '', signalwire: '', claude: false }); assert.equal((await api('GET', '/numbers')).status, 200); assert.equal((await api('GET', '/ready')).status, 200);
    for (const [m, u, b] of [['POST', '/numbers/refresh', {}], ['GET', '/numbers/search/586'], ['GET', '/browser-token']]) assert.match((await api(m, u, b)).body.error, /Connect Twilio first/, u); assert.equal((await fetch(web.base + '/twiml/sms', { method: 'POST' })).status, 403);
    const id = (await api('POST', '/clients', { first: 'Ann', phone: '586-555-0110' })).body.id; assert.match((await api('POST', `/clients/${id}/text`, { text: 'Hi' })).body.error, /Connect Twilio first/);
    assert.match((await api('PUT', '/links', { what: 'twilio', sid: SID, key: 'bad' })).body.error, /did not accept/); assert.equal(K.load(env).TWILIO_ACCOUNT_SID, undefined); assert.equal((await api('PUT', '/links', { what: 'twilio', sid: SID, key: 'good' })).body.restarting, true); assert.equal((await api('PUT', '/links', { what: 'claude', key: 'sk-x' })).status, 200);
    const now = K.load(env); assert.deepEqual([now.TWILIO_ACCOUNT_SID, now.TWILIO_AUTH_TOKEN, now.ANTHROPIC_API_KEY], [SID, 'good', 'sk-x']);
  } finally { web.shut(); x.engine.stop(); x.db.raw.close(); }
  const y = createApp(K.load(env), { client: {}, check }), w2 = await up(y.app); try { const { cookie } = await send(w2.base + '/api/login', { password: good.password }), s = (await send(w2.base + '/api/settings', null, 'GET', cookie)).body; assert.deepEqual(s.links, { twilio: SID.slice(-4), signalwire: '', claude: true }); assert.doesNotMatch(JSON.stringify(s), /sk-x/); } finally { w2.shut(); y.db.raw.close(); fs.rmSync(dir, { recursive: true }); }
});
test('setup: will not run without storage or a code, and guesses are limited', async () => {
  for (const [env, why] of [[{ RAILWAY_ENVIRONMENT: 'production', SETUP_CODE: 'blue-tiger' }, /storage/], [{ DATA_DIR: os.tmpdir() }, /setup code/]]) { const { base, shut } = await up(setupApp(env)); try { assert.match((await send(base + '/api/setup', null, 'GET')).body.why, why); assert.match((await send(base + '/api/setup', good)).body.error, why); } finally { shut(); } }
  const { base, shut } = await up(setupApp({ DATA_DIR: os.tmpdir(), SETUP_CODE: 'blue-tiger' })); try { assert.match((await send(base + '/api/setup', good)).body.error, /web address/); for (let i = 0; i < 8; i++) await send(base + '/api/setup', { code: 'x' + i }); assert.equal((await send(base + '/api/setup', good)).status, 429); } finally { shut(); }
});
test('each key is really tried', async () => {
  let code = 200, body = { status: 'active', type: 'Full' }, seen; const s = http.createServer((q, r) => { seen = q; r.statusCode = code; r.end(JSON.stringify(body)); }); await new Promise((r) => s.listen(0, r)); const u = `http://127.0.0.1:${s.address().port}`, { twilio, claude } = K.check; try {
    assert.deepEqual(await twilio(SID, 't'.repeat(32), u), { trial: false }); assert.equal(seen.url, `/2010-04-01/Accounts/${SID}.json`); body = { status: 'suspended' }; await assert.rejects(twilio(SID, 't'.repeat(32), u), /turned off/); await claude('sk-ant-' + 'k'.repeat(30), u); assert.equal(seen.headers['x-api-key'].length, 37);
    code = 401; await assert.rejects(twilio(SID, 't'.repeat(32), u), /did not accept/); await assert.rejects(claude('sk-ant-' + 'k'.repeat(30), u), /did not accept/); code = 500; await assert.rejects(twilio(SID, 't'.repeat(32), u), /did not answer/); await assert.rejects(twilio('AC1', 't'.repeat(32), u), /starts with AC/);
  } finally { s.closeAllConnections(); s.close(); }
});
test('brand: every page says PK, and each logo is there', async () => {
  for (const app of [createApp({ DEMO: '1' }, { memory: true }).app, setupApp({ DATA_DIR: os.tmpdir(), SETUP_CODE: 'blue-tiger' })]) {
    const { base, shut } = await up(app); try {
      assert.match(await (await fetch(base + '/')).text(), /PK/);
      for (const f of ['favicon', 'logo-full', 'logo-full-light', 'logo-mark', 'logo-mark-light', 'logo-word', 'logo-word-light']) { const r = await fetch(`${base}/${f}.png`); assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /png/); }
    } finally { shut(); }
  }
});
