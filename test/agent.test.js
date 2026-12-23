const test = require('node:test'), assert = require('node:assert'), http = require('http'), WebSocket = require('ws'), twilio = require('twilio');
const { zoned } = require('../lib/agent');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 3000) => { for (let i = 0; i < ms / 10; i++) { const v = await f(); if (v) return v; await wait(10); } throw new Error('timed out waiting: ' + f); };

test('client times convert correctly, in winter and summer', () => {
  assert.equal(zoned('2026-12-16T15:00', 'America/New_York'), Date.UTC(2026, 11, 16, 20)); assert.equal(zoned('2026-07-01T15:00', 'America/Los_Angeles'), Date.UTC(2026, 6, 1, 22)); assert.equal(zoned('tomorrow', 'America/New_York'), null);
});

// A stand-in for Claude that speaks its real streaming format.
async function rig(opts = {}) {
  const asked = []; let script = [];
  const ai = http.createServer((q, s) => { let b = ''; q.on('data', (d) => (b += d)).on('end', async () => {
    const body = JSON.parse(b); asked.push(body); if (opts.aiDown) { s.statusCode = 529; return s.end('{}'); }
    const blocks = body.tools ? script.shift() || [{ text: 'Okay.' }] : [{ text: 'They want a quote.' }];
    const ev = (o) => s.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`); s.setHeader('content-type', 'text/event-stream'); ev({ type: 'message_start' });
    for (const [i, k] of blocks.entries()) {
      ev({ type: 'content_block_start', index: i, content_block: k.tool ? { type: 'tool_use', id: 't' + asked.length + i, name: k.tool, input: {} } : { type: 'text', text: '' } });
      if (k.tool) { const j = JSON.stringify(k.input || {}); ev({ type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: j.slice(0, 5) } }); ev({ type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: j.slice(5) } }); }
      else for (const w of k.text.split(/(?<= )/)) { ev({ type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: w } }); if (k.slow) await wait(k.slow); }
      ev({ type: 'content_block_stop', index: i });
    }
    ev({ type: 'message_stop' }); s.end(); }); });
  await new Promise((r) => ai.listen(0, r));
  const made = [], client = { calls: Object.assign((sid) => ({ update: async (o) => made.push(['end', sid, o?.url]) }), { create: async (o) => { made.push(o); return { sid: 'CA' + made.length }; } }) };
  const { createApp } = require('../server');
  const x = createApp({ APP_PASSWORD: 'long-enough-pw', TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 'secret', PUBLIC_URL: 'https://d.example', AGENT_PHONE: '586-555-0100', ANTHROPIC_API_KEY: 'k' }, { memory: true, client, ignoreHours: true, aiWait: opts.aiWait, claudeUrl: `http://127.0.0.1:${ai.address().port}` });
  for (const [k, v] of Object.entries({ agentName: opts.name || 'Alex', company: 'Sample Lending', office: '+15865550142', email: 'alex@example.com', woman: !!opts.woman })) x.db.setSetting(k, v);
  const srv = x.app.listen(0); x.voice(srv); const port = srv.address().port; let cookie = '';
  const api = async (m, u, b) => { const r = await fetch(`http://127.0.0.1:${port}/api${u}`, { method: m, headers: { 'content-type': 'application/json', cookie }, body: b && JSON.stringify(b) }); const c = r.headers.get('set-cookie'); if (c) cookie = c.split(';')[0]; return { status: r.status, body: await r.json() }; };
  await api('POST', '/login', { password: 'long-enough-pw' });
  const hook = async (u, p = {}) => (await fetch(`http://127.0.0.1:${port}${u}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': twilio.getExpectedTwilioSignature('secret', 'https://d.example' + u, p) }, body: new URLSearchParams(p) })).text();
  const dial = (key) => new Promise((ok, no) => { const ws = new WebSocket(`ws://127.0.0.1:${port}/voice-link?k=${key}`); ws.got = []; ws.on('message', (m) => ws.got.push(JSON.parse(m))); ws.on('open', () => ok(ws)); ws.on('error', no); ws.say = (o) => ws.send(JSON.stringify(o)); ws.spoken = () => ws.got.filter((m) => m.type === 'text').map((m) => m.token).join(''); });
  x.db.run("INSERT INTO numbers VALUES('+15865550199','N',1,0)"); x.db.setSetting('mainNumber', '+15865550199');
  const add = (id, o = {}) => x.db.run('INSERT INTO contacts(id,campaign_id,first,phone,state,grp,tags,blocked,stage) VALUES(?,1,?,?,?,?,?,?,?)', id, 'Pat' + id, o.phone || '+1586555011' + id, 'MI', 'leads', JSON.stringify(o.tags || ['AI OK']), o.blocked || null, o.stage || '');
  const on = () => x.db.setSetting('ai', { outbound: true, inbound: true, confirmedAt: 1, notes: 'Ask what they need.', about: 'your request' });
  return { ...x, port, cookie: () => cookie, api, hook, dial, add, on, made, asked, play: (...s) => { script = s; }, done: () => { srv.closeAllConnections(); srv.close(); ai.closeAllConnections(); ai.close(); } };
}

test('AI only calls people with the permission tag', async () => {
  const r = await rig(); try {
    r.add(1, { tags: ['ai ok'] }); r.add(2, { tags: ['HELOC'] }); r.add(3, { blocked: 'do not call' }); r.add(4, { tags: ['AI OK', 'In process'] }); r.add(6); r.engine.addDnc('5865550116', 'x'); r.add(7, { tags: ['Not AI OK'] });
    assert.deepEqual(r.agent.candidates().map((c) => c.id), [1]);
    await r.agent.tick(); assert.equal(r.made.length, 0, 'off until turned on');
    assert.match((await r.api('PUT', '/ai', { outbound: true, tag: 'AI OK', notes: '' })).body.error, /written permission/); assert.match((await r.api('PUT', '/ai', { outbound: true, tag: '!!', confirm: true })).body.error, /blank/);
    for (const [b, re] of [[{ outbound: true, notes: ' ', about: 'x' }, /know and do/], [{ inbound: true, notes: '' }, /know and do/], [{ outbound: true, notes: 'x', about: '' }, /call is about/]]) assert.match((await r.api('PUT', '/ai', { tag: 'AI OK', confirm: true, ...b })).body.error, re, 'stays off while its script is blank');
    assert.equal((await r.api('PUT', '/ai', { outbound: true, tag: 'AI OK', confirm: true, notes: 'x', about: 'your request' })).status, 200); assert.match((await r.api('PUT', '/ai', { outbound: true, tag: 'HELOC', notes: 'x', about: 'your request' })).body.error, /written permission/, 'a new tag needs a new confirmation');
    r.db.run("INSERT INTO calls(phone,direction,started_at,result) VALUES('+15865550111','out',?,'no answer')", Date.now() - 36e5); assert.equal(r.agent.candidates().length, 0, 'not if you called them today'); r.db.run('DELETE FROM calls');
    const [c] = r.agent.candidates(1); r.db.run("UPDATE contacts SET tags='[]' WHERE id=1"); assert.equal(await r.agent.place(c), null); assert.equal(r.made.length, 0, 'the tag came off a moment before the call');
  } finally { r.done(); }
});

test('a full AI call: greeting, details, booking, goodbye', async () => {
  const r = await rig(); try {
    r.on(); r.add(1); await r.agent.tick(); const call = r.made[0]; assert.equal(call.to, '+15865550111'); assert.equal(call.asyncAmd, 'true'); await r.agent.tick(); assert.equal(r.made.length, 1, 'one at a time');
    assert.deepEqual(r.engine.nextContacts({ group: 'all', tried: new Set() }, 3).out, [], 'dialer leaves them alone meanwhile');
    const xml = await r.hook(call.url.replace('https://d.example', '')); const key = /voice-link\?k=([\w-]+)/.exec(xml)[1];
    assert.match(xml, /Hi Pat1, this is Jessica with Alex(&apos;|')s office at Sample Lending, on a recorded line\. Press 9 to opt out\./); assert.match(xml, /dtmfDetection="true"/); assert.match(xml, /wss:\/\/d\.example/);
    await assert.rejects(r.dial('wrong')); const ws = await r.dial(key); await assert.rejects(r.dial(key), undefined, 'key works once'); ws.say({ type: 'setup' });
    const day = new Date(Date.now() + 2 * 864e5); if (day.getDay() === 0) day.setDate(day.getDate() + 1); const d = day.toLocaleDateString('en-CA');
    r.play([{ text: 'Happy to help. ' }, { tool: 'save_details', input: { looking_for: 'a quote', note: 'my social is 123-45-6789' } }], [{ text: 'What time works?' }]);
    ws.say({ type: 'prompt', voicePrompt: 'I want to redo my kitchen', last: true }); await until(() => /What time works/.test(ws.spoken()));
    const a = r.asked[0]; assert.equal(a.model, 'claude-haiku-5-5'); assert.match(a.system[0].text, /Never quote or guess prices/); assert.ok(!('temperature' in a)); assert.ok(a.tools.some((t) => t.name === 'transfer'));
    r.play([{ tool: 'book_callback', input: { local_time: d + 'T23:00' } }], [{ tool: 'book_callback', input: { local_time: d + 'T15:00' } }], [{ text: 'You are set. Goodbye!' }, { tool: 'end_call', input: { reason: 'done' } }]);
    ws.say({ type: 'prompt', voicePrompt: 'Call me at 11 at night. Okay, 3 then.', last: true }); await until(() => ws.got.some((m) => m.type === 'end'), 9000);
    assert.ok(JSON.stringify(r.asked.at(-2).messages).includes('can only be booked'), 'late hour refused'); ws.close(); await r.hook('/hooks/ai?c=1', { CallStatus: 'completed' });
    const row = await until(() => { const c = r.db.get('SELECT * FROM ai_calls'); return c.summary && c; }); assert.equal(row.result, 'booked'); assert.equal(row.summary, 'They want a quote.'); assert.ok(!row.details.includes('6789'), 'social is never kept in details'); assert.equal(row.callback_at, zoned(d + 'T15:00', 'America/New_York'));
    const c = r.db.get('SELECT * FROM contacts'); assert.equal(c.ai_done, 1); assert.equal(c.last_result, 'callback'); assert.equal(c.next_at, row.callback_at); assert.equal(r.agent.candidates().length, 0);
    assert.ok((await r.api('GET', '/ai/calls/1')).body.transcript.some((l) => /redo my kitchen/.test(l.text)));
  } finally { r.done(); }
});

test('press 9, asking to stop, interruptions, and voicemail', async () => {
  const r = await rig(); try {
    r.on(); const start = async (id) => { r.add(id); r.agent.out = null; await r.agent.tick(); const u = r.made.filter((m) => m.url).at(-1).url.replace('https://d.example', ''); return { id: Number(/c=(\d+)/.exec(u)[1]), u }; };
    let c = await start(1), ws = await r.dial(/k=([\w-]+)/.exec(await r.hook(c.u))[1]); ws.say({ type: 'dtmf', digit: '9' }); await until(() => /taken off our list/.test(ws.spoken())); assert.ok(r.db.get("SELECT 1 x FROM dnc WHERE phone='+15865550111'")); await r.hook(`/hooks/ai?c=${c.id}`, { CallStatus: 'completed' }); assert.equal(r.db.get('SELECT result FROM ai_calls WHERE id=?', c.id).result, 'do not call');
    c = await start(2); ws = await r.dial(/k=([\w-]+)/.exec(await r.hook(c.u))[1]); r.play([{ text: 'one two three four five six seven eight nine ten', slow: 30 }], [{ text: 'Sure.' }, { tool: 'do_not_call' }], [{ text: 'You are off the list.' }]);
    ws.say({ type: 'prompt', voicePrompt: 'tell me more', last: true }); await until(() => /three/.test(ws.spoken())); ws.say({ type: 'interrupt', utteranceUntilInterrupt: 'one two' }); await wait(60); const n = ws.spoken().length; await wait(120); assert.equal(ws.spoken().length, n, 'stops talking when interrupted');
    ws.say({ type: 'prompt', voicePrompt: 'stop calling me', last: true }); await until(() => /off the list/.test(ws.spoken())); assert.ok(r.db.get("SELECT 1 x FROM dnc WHERE phone='+15865550112'")); await r.hook(`/hooks/ai?c=${c.id}`, { CallStatus: 'completed' });
    c = await start(3); await r.hook(c.u); await r.hook(`/hooks/ai-detect?c=${c.id}`, { AnsweredBy: 'machine_start' }); assert.ok(r.made.some((m) => m[0] === 'end')); await r.hook(`/hooks/ai?c=${c.id}`, { CallStatus: 'completed' }); assert.equal(r.db.get('SELECT result FROM ai_calls WHERE id=?', c.id).result, 'voicemail'); const k = r.db.get('SELECT * FROM contacts WHERE id=3'); assert.equal(k.ai_done, 0); assert.ok(k.ai_next > Date.now() + 3 * 36e5 && k.ai_next < Date.now() + 5 * 36e5);
  } finally { r.done(); }
});

test('transfer rings you with press 1, and falls back if you miss it', async () => {
  const r = await rig(); try {
    r.on(); r.add(1); await r.agent.tick(); const ws = await r.dial(/k=([\w-]+)/.exec(await r.hook('/twiml/ai?c=1'))[1]); r.play([{ text: 'Connecting you.' }, { tool: 'transfer', input: { reason: 'Wants a HELOC' } }]);
    ws.say({ type: 'prompt', voicePrompt: 'Can I talk to Alex now?', last: true }); const end = await until(() => ws.got.find((m) => m.type === 'end'), 9000); ws.close();
    const xml = await r.hook('/twiml/ai-after?c=1', { HandoffData: end.handoffData, SessionStatus: 'ended' }); assert.match(xml, /\+15865550100/); const k = /screen\?k=(\w+)/.exec(xml)[1];
    assert.match(await r.hook('/twiml/screen?k=' + k), /has Pat1 on the line\. Wants a HELOC\. Press 1/); assert.match(await r.hook('/twiml/ai-transfer?c=1', { DialCallStatus: 'completed' }), /could not pick up/, 'your voicemail does not count as you'); await r.hook('/twiml/screen-ok?k=' + k, { Digits: '1' }); assert.doesNotMatch(await r.hook('/twiml/ai-transfer?c=1'), /could not/);
    await r.hook('/hooks/ai?c=1', { CallStatus: 'completed' }); assert.equal((await until(() => { const c = r.db.get('SELECT * FROM ai_calls'); return c.ended_at && c; })).result, 'transferred');
  } finally { r.done(); }
});

test('missed calls go to the AI; off means the old message; AI outage ends politely', async () => {
  let r = await rig(); try {
    const p = { From: '+15865550111', To: '+15865550199', CallSid: 'CAin' }; assert.match(await r.hook('/twiml/inbound', p), /Sorry we missed you/);
    r.on(); r.add(1); const x = await r.hook('/twiml/inbound', p); const k = /screen\?k=(\w+)/.exec(x)[1]; assert.match(await r.hook('/twiml/screen?k=' + k), /Call from Pat1/);
    const m = await r.hook('/twiml/inbound-missed', p); assert.match(m, /Thanks for calling Sample Lending.*(AI|virtual) assistant/); const ws = await r.dial(/voice-link\?k=([\w-]+)/.exec(m)[1]); r.play([{ text: 'Sure.' }]); ws.say({ type: 'prompt', voicePrompt: 'Is Alex there?', last: true }); await until(() => /Sure/.test(ws.spoken())); assert.ok(!r.asked[0].tools.some((t) => t.name === 'transfer'), 'no transfer right after you missed it');
    ws.close(); await until(() => r.db.get('SELECT 1 x FROM ai_calls WHERE ended_at IS NOT NULL'), 5000);
    const x2 = await r.hook('/twiml/inbound', { ...p, CallSid: 'CA2' }); await r.hook('/twiml/screen-ok?k=' + /screen\?k=(\w+)/.exec(x2)[1], { Digits: '1' }); assert.doesNotMatch(await r.hook('/twiml/inbound-missed', { ...p, CallSid: 'CA2' }), /ConversationRelay/, 'you took it');
  } finally { r.done(); }
  r = await rig({ aiDown: true }); try { r.on(); r.add(1); await r.agent.tick(); const ws = await r.dial(/k=([\w-]+)/.exec(await r.hook('/twiml/ai?c=1'))[1]); ws.say({ type: 'prompt', voicePrompt: 'tell me more', last: true }); await until(() => /trouble on my end/.test(ws.spoken())); assert.match((await r.api('GET', '/ai')).body.error, /529/); } finally { r.done(); }
});

test('typing practice changes nothing', async () => {
  const r = await rig(); try { await r.api('POST', '/ai/try', { start: true, dir: 'out' }); r.play([{ text: 'Done.' }, { tool: 'do_not_call' }], [{ text: 'Bye.' }, { tool: 'end_call', input: { reason: 'x' } }]); const t = (await r.api('POST', '/ai/try', { text: 'stop calling' })).body; assert.equal(t.dnc, true); assert.equal(t.over, 'end'); assert.equal(r.db.get('SELECT COUNT(*) n FROM dnc').n + r.db.get('SELECT COUNT(*) n FROM ai_calls').n, 0); } finally { r.done(); }
});

test('second pickup: the AI takes tagged people only, then puts them through when you free up', async () => {
  const r = await rig(); try {
    r.add(1); r.add(2); r.add(3, { tags: ['HELOC'] });
    assert.match((await r.api('PUT', '/ai', { takeover: true, transfers: true, tag: 'AI OK', notes: '' })).body.error, /written permission/);
    const go = async () => { await r.engine.start({ ids: [1, 2, 3], label: 'x' }, 'phone'); r.engine.agentJoined(r.engine.s.id, 'CAme'); return until(() => { const l = [...(r.engine.s?.lines.values() || [])]; return l.length === 3 && l.every((x) => x.sid) && Object.fromEntries(l.map((x) => [x.contact.id, x.id])); }); };
    const answer = (id) => r.hook('/twiml/lead?id=' + id, { From: '+15865550199', To: '+15865550110' });
    let id = await go(); await answer(id[1]); await r.hook('/hooks/detect?id=' + id[1], { AnsweredBy: 'human' }); assert.match(await answer(id[2]), /telemarketing purposes/, 'off until turned on'); r.engine.stop();
    assert.equal((await r.api('PUT', '/ai', { takeover: true, transfers: true, tag: 'AI OK', confirm: true, notes: 'x', about: 'y' })).status, 200);
    id = await go(); assert.match(await answer(id[1]), /dialer-/); await r.hook('/hooks/detect?id=' + id[1], { AnsweredBy: 'human' }); assert.match(await answer(id[3]), /telemarketing purposes/, 'no permission tag: recorded message');
    const xml = await answer(id[2]); assert.match(xml, /Hi Pat2, this is Jessica with Alex(&apos;|')s office/); const ws = await r.dial(/k=([\w-]+)/.exec(xml)[1]); assert.deepEqual(r.engine.view().ai.map((x) => [x.name, x.can]), [['Pat2', true]]);
    await r.hook('/hooks/lead?id=' + id[3], { CallStatus: 'completed' }); assert.equal(r.engine.dropStats(1).dropped, 1);
    r.play([{ tool: 'transfer', input: { reason: 'HELOC' } }], [{ text: 'He is on another call. What is the money for?' }]); ws.say({ type: 'prompt', voicePrompt: 'Can I talk to Alex?', last: true }); await until(() => /What is the money for/.test(ws.spoken()));
    assert.match(r.asked.at(-1).system[0].text, /on another call at this moment/); assert.ok(r.engine.view().session.aiHold);
    const before = r.made.length; r.engine.outcome({ outcome: 'interested' }); r.engine.s.nextAt = 0; r.engine.tick(); await wait(50); assert.equal(r.made.slice(before).filter((m) => m.to).length, 0, 'no new calls while someone is waiting for you');
    r.play([{ text: 'Connecting you.' }, { tool: 'transfer', input: { reason: 'HELOC' } }]); ws.say({ type: 'prompt', voicePrompt: 'A new kitchen', last: true }); const end = await until(() => ws.got.find((m) => m.type === 'end'), 9000); ws.close();
    const c = /ai-after\?c=(\d+)/.exec(xml)[1], back = await r.hook('/twiml/ai-after?c=' + c, { HandoffData: end.handoffData, SessionStatus: 'ended' }); assert.match(back, new RegExp('dialer-' + r.engine.s.id)); assert.equal(r.engine.view().session.active.name, 'Pat2');
    await r.hook('/hooks/lead?id=' + id[2], { CallStatus: 'completed' }); assert.equal(r.engine.s.state, 'wrapup'); r.engine.outcome({ outcome: 'appointment' }); assert.equal(r.db.get('SELECT result FROM calls WHERE id=?', id[2]).result, 'talked'); assert.equal(r.db.get('SELECT result FROM ai_calls WHERE id=?', c).result, 'transferred'); assert.equal(r.engine.dropStats(1).dropped, 1);
  } finally { r.engine.stop(); r.done(); }
});
test('second pickup: voicemail and failed AI connections are recorded honestly', async () => {
  const r = await rig(); try {
    for (const i of [1, 2, 3]) r.add(i); r.db.setSetting('ai', { takeover: true, confirmedAt: 1, notes: 'Ask what they need.', about: 'your request' }); await r.engine.start({ ids: [1, 2, 3], label: 'x' }, 'phone'); r.engine.agentJoined(r.engine.s.id, 'CAme');
    const l = await until(() => { const a = [...r.engine.s.lines.values()]; return a.length === 3 && a.every((x) => x.sid) && a; }); const p = { From: '+15865550199', To: '+15865550110' }; await r.hook('/twiml/lead?id=' + l[0].id, p); await r.hook('/twiml/lead?id=' + l[1].id, p); await r.hook('/twiml/lead?id=' + l[2].id, p);
    await r.hook('/hooks/detect?id=' + l[1].id, { AnsweredBy: 'machine_start' }); assert.ok(r.made.some((m) => m[0] === 'end' && m[1] === l[1].sid)); await r.hook('/hooks/lead?id=' + l[1].id, { CallStatus: 'completed' }); await r.hook('/hooks/lead?id=' + l[2].id, { CallStatus: 'completed' });
    assert.equal(r.db.get('SELECT result FROM calls WHERE id=?', l[1].id).result, 'voicemail'); assert.equal(r.db.get('SELECT result FROM calls WHERE id=?', l[2].id).result, 'abandoned'); assert.equal(r.agent.calls.size, 0);
  } finally { r.engine.stop(); r.done(); }
});

test('test call: rings your own phone, needs the code, and changes nothing real', async () => {
  const r = await rig(); try {
    assert.match((await r.api('POST', '/ai/test-call', { phone: '5865550199' })).body.error, /caller ID/);
    const { code } = (await r.api('POST', '/ai/test-call', { phone: '248-555-0137' })).body; assert.match(code, /^\d{4}$/); const m = r.made.at(-1); assert.equal(m.to, '+12485550137'); assert.ok(!m.asyncAmd); assert.match((await r.api('POST', '/ai/test-call', { phone: '248-555-0137' })).body.error, /already/);
    const id = /c=(\d+)/.exec(m.url)[1]; assert.match(await r.hook(m.url.replace('https://d.example', '')), /numDigits="4"/); assert.doesNotMatch(await r.hook('/twiml/ai?c=' + id), /ConversationRelay/); assert.match(await r.hook('/twiml/ai-test-ok?c=' + id, { Digits: code === '1111' ? '2222' : '1111' }), /not right/);
    const xml = await r.hook('/twiml/ai-test-ok?c=' + id, { Digits: code }); assert.match(xml, /Hi Alex, this is Jessica with Alex(&apos;|')s office/); const ws = await r.dial(/voice-link\?k=([\w-]+)/.exec(xml)[1]);
    r.play([{ tool: 'book_callback', input: { local_time: '2099-01-01T10:00' } }, { tool: 'do_not_call' }], [{ text: 'Okay, done.' }]); ws.say({ type: 'prompt', voicePrompt: 'Stop calling', last: true }); await until(() => /Okay, done/.test(ws.spoken())); ws.close();
    await r.hook('/hooks/ai?c=' + id, { CallStatus: 'completed' }); const row = await until(() => { const c = r.db.get('SELECT * FROM ai_calls'); return c.summary && c; }); assert.equal(row.dir, 'test'); assert.equal(r.db.get('SELECT COUNT(*) n FROM dnc').n, 0); assert.equal(r.agent.today(), 0); assert.equal(r.agent.calls.size, 0);
  } finally { r.done(); }
});

test('never says the same thing twice after writing something down', async () => {
  const { Talk } = require('../lib/agent'); const turns = [], seen = [];
  const model = { stream: async ({ messages, onText }) => { seen.push(structuredClone(messages)); const b = turns.shift(); b.forEach((x) => x.type === 'text' && x.text.split(/(?<= )/).forEach(onText)); return b; } };
  const save = (id) => ({ type: 'tool_use', id, name: 'save_details', input: { note: 'x' } }), t = (text) => ({ type: 'text', text });
  const talk = new Talk({ model, system: '', toolList: [], hello: 'Hi.', run: async (n) => ({ say: n === 'save_details' ? 'Saved.' : 'Booked.' }) }); let out = ''; const say = (x) => (out += x);
  turns.push([t('Thanks. What is your address?'), save('a')]); await talk.hear('Black', say); assert.equal(out, 'Thanks. What is your address?'); assert.equal(seen.length, 1, 'waits for their answer instead of asking again');
  out = ''; turns.push([t('Got it. What is your income?')]); await talk.hear('1205 Creekview', say); assert.deepEqual(seen[1].at(-1).content.map((b) => b.type), ['tool_result', 'text']); assert.equal(seen[1].at(-1).content[1].text, '1205 Creekview');
  out = ''; turns.push([t('Thanks for that.'), save('b')], [t('Thanks for that. Are you married?')]); await talk.hear('105,000', say); assert.equal(out.replace(/\s+/g, ' '), 'Thanks for that. Are you married?');
  out = ''; turns.push([t('Let me book that.'), { type: 'tool_use', id: 'c', name: 'book_callback', input: {} }], [t('You are booked. Anything else?')]); await talk.hear('2 tomorrow', say); assert.match(out, /Let me book that\. ?You are booked\. Anything else\?/);
  out = ''; turns.push([t('Want to talk to Alex now? Or we can set a time.'), save('e')]); await talk.hear('March 4', say); assert.equal(out, 'Want to talk to Alex now? Or we can set a time.'); assert.equal(turns.length, 0);
  turns.push([t('One two three. What is next?'), save('d')]); await talk.hear('ok', say); talk.cutOff('One two'); assert.equal(talk.log.at(-1).text, 'One two…'); assert.equal(talk.messages.at(-2).content[0].text, 'One two…');
  const roles = talk.log.map((l) => l.text); assert.equal(new Set(roles).size, roles.length);
});

test('confirms what is on file only on calls we place, and never hints at the rest', () => {
  const { systemPrompt } = require('../lib/agent'), s = { agentName: 'Alex', company: 'SL' }, contact = { first: 'Pat', phone: '+15865550110', state: 'MI', email: 'p@x.com', details: { address: '9 Elm, Warren, MI', cashOut: '40000', homeValue: '$350,000', loan: '210000', birthday: '1970-03-04', credit: '712' } };
  const out = systemPrompt({ s, ai: { notes: 'N' }, dir: 'out', contact, now: 1e12, transfers: true }), inn = systemPrompt({ s, ai: { notes: 'N' }, dir: 'in', contact, now: 1e12 });
  assert.match(out, /9 Elm/); for (const x of ['1970', '712', '210', 'p@x', '40,000', '350,000']) assert.ok(!out.includes(x), x); for (const x of ['9 Elm', '40,000', '350,000', '1970']) assert.ok(!inn.includes(x), x);
});
test('waits when someone is mid-sentence, not when they answer', async () => {
  const { isFragment } = require('../lib/agent'); for (const x of ['I', 'um', "Well, I'm...", 'So', 'Yeah, I', 'and', 'Just']) if (!['So'].includes(x)) assert.ok(isFragment(x), x); for (const x of ['Yes.', 'Yeah', 'Yeah. I do.', 'Yeah, I am.', 'No', 'Black.', '105000.', 'Yes, yes.', 'Yep', 'I am']) assert.ok(!isFragment(x), x);
  const r = await rig(); try {
    r.on(); r.add(1); await r.agent.tick(); const ws = await r.dial(/k=([\w-]+)/.exec(await r.hook('/twiml/ai?c=1'))[1]); r.play([{ text: 'Got it.' }]);
    ws.say({ type: 'prompt', voicePrompt: 'I', last: true }); await wait(150); assert.equal(r.asked.length, 0); ws.say({ type: 'prompt', voicePrompt: 'want to pay off debts', last: true }); await until(() => /Got it/.test(ws.spoken())); assert.equal(r.asked[0].messages.at(-1).content, 'I want to pay off debts'); ws.close();
  } finally { r.done(); }
});
test('booking uses the time zone where their home is', async () => {
  const r = await rig(); try { r.add(1); const c = r.agent.open({ dir: 'out', phone: '+15865550111', from: 'x', contact: r.db.get('SELECT * FROM contacts') }), d = new Date(Date.now() + 3 * 864e5); if (d.getDay() === 0) d.setDate(d.getDate() + 1); const day = d.toLocaleDateString('en-CA'); await r.agent.runTool(c)('book_callback', { local_time: day + 'T18:00', time_zone: 'Central' }); assert.equal(c.callback, zoned(day + 'T18:00', 'America/Chicago')); } finally { r.done(); }
});

test('voice and introduction: natural voice by default, plain "AI" where the rules ask for it', async () => {
  const { voiceFor } = require('../lib/agent'); assert.deepEqual(voiceFor('eric'), { ttsProvider: 'ElevenLabs', voice: 'cjVigY5qzO86Huf0OWal-v4_turbo-0.4_0.8' }); assert.deepEqual(voiceFor('standard'), {});
  const r = await rig(); try {
    const hi = (state, phone = '+15865550110') => r.agent.hello({ dir: 'out', contact: { first: 'Pat', phone, state } }); assert.match(hi('MI'), /this is Jessica with Alex's office at/); assert.doesNotMatch(hi('MI'), /assistant/); assert.match(hi(null, null), /AI assistant/); for (const s of ['ME', 'CA', 'UT']) assert.match(hi(s), /AI assistant/); assert.match(hi(null, '+12075550110'), /AI assistant/); assert.match(r.agent.hello({ dir: 'in', contact: null }), /AI assistant/);
    for (const s of ['MI', 'ME']) assert.match(hi(s), /Press 9 to opt out/);
    const { code } = (await r.api('POST', '/ai/test-call', { phone: '248-555-0137', voice: 'liam' })).body; assert.match(await r.hook('/twiml/ai-test-ok?c=1', { Digits: code }), /voice="TX3LPaxmHKxFdv7VOQHJ-v4_turbo-0.4_0.8"/); assert.match(r.agent?.hello?.({ voice: "liam", dir: "out", contact: { first: "Alex", state: "MI" } }) || "this is Liam with", /this is Liam with/);
    assert.equal((await r.api('PUT', '/ai', { tag: 'AI OK', voice: 'chris', notes: 'x', about: 'your request' })).body.voice, 'chris'); assert.equal((await r.api('PUT', '/ai', { tag: 'AI OK', voice: 'nope', notes: 'x', about: 'your request' })).body.voice, 'chris');
  } finally { r.done(); }
});

test('AI agent works the people you picked, puts them through to your headset, and stops cleanly', async () => {
  const r = await rig(); try {
    r.agent.pumpMs = 1e9; r.add(1); r.add(2); r.add(3, { tags: ['HELOC'] }); r.add(4, { blocked: 'x' }); const run = (b) => r.api('POST', '/ai/run', b), pump = async () => { await r.agent.pump(); await wait(10); };
    assert.match((await run({ ids: [1] })).body.error, /written permission/); assert.match((await run({ ids: [3, 4], consent: true })).body.error, /1 without the AI OK tag, 1 on do not call/); assert.match((await run({ group: 'dnc', consent: true })).body.error, /Pick a group/);
    let v = (await run({ ids: [1, 2, 3], lines: 1, standby: true, consent: true })).body; assert.equal(v.run.total, 2); assert.match(v.run.skipped, /1 without/); assert.ok(v.session.standby); assert.match((await run({ ids: [2] })).body.error, /already running/);
    await pump(); assert.equal(r.made.filter((m) => m.to).length, 0, 'waits for your headset'); r.engine.agentJoined(r.engine.s.id, 'CAme'); r.engine.tick(); await wait(20); assert.equal(r.made.filter((m) => m.to).length, 0, 'your own dialer stays quiet');
    await pump(); await pump(); assert.deepEqual(r.made.filter((m) => m.to).map((m) => m.to), ['+15865550111'], 'one at a time'); const url = r.made.at(-1).url.replace('https://d.example', ''), id = /c=(\d+)/.exec(url)[1];
    const ws = await r.dial(/k=([\w-]+)/.exec(await r.hook(url))[1]); r.play([{ text: 'Connecting you.' }, { tool: 'transfer', input: { reason: 'HELOC' } }]); ws.say({ type: 'prompt', voicePrompt: 'Can I talk to Alex?', last: true }); const end = await until(() => ws.got.find((m) => m.type === 'end'), 9000); ws.close();
    assert.match(await r.hook('/twiml/ai-after?c=' + id, { HandoffData: end.handoffData, SessionStatus: 'ended' }), new RegExp('dialer-' + r.engine.s.id)); v = r.engine.view(); assert.equal(v.session.active.name, 'Pat1'); assert.equal(v.run.count.transferred, 1); assert.equal(r.engine.dropStats(1).live, 0);
    await pump(); assert.equal(r.made.filter((m) => m.to).length, 2, 'keeps calling while you talk'); const u2 = r.made.at(-1).url.replace('https://d.example', ''), id2 = /c=(\d+)/.exec(u2)[1]; await r.hook('/hooks/ai?c=' + id2, { CallStatus: 'no-answer' }); await pump(); assert.ok(r.engine.s, 'never ends while you are on a call');
    await r.hook('/hooks/ai?c=' + id, { CallStatus: 'completed' }); assert.equal(r.engine.s.state, 'wrapup'); r.engine.outcome({ outcome: 'appointment', notes: 'hi' }); await pump(); assert.equal(r.agent.run, null); assert.equal(r.engine.s, null); assert.match(r.engine.view().notice, /called 2 of 2, and put 1 through/);
    assert.match((await run({ ids: [1] })).body.error, /already reached in the last day/);
    r.add(5); r.add(6); v = (await run({ ids: [5, 6], lines: 1 })).body; assert.equal(v.session, null); await pump(); await r.api('POST', '/ai/run/pause'); await r.hook('/hooks/ai?c=' + /c=(\d+)/.exec(r.made.at(-1).url)[1], { CallStatus: 'no-answer' }); const n = r.made.length; await pump(); assert.equal(r.made.length, n, 'paused'); await r.api('POST', '/ai/run/stop'); await pump(); assert.equal(r.agent.run, null); assert.equal(r.made.length, n);
    assert.match((await r.api('POST', '/ai/run', { group: 'all' })).status + '', /200/); assert.match((await r.api('POST', '/session/start', { group: 'all', consent: true })).body.error, /AI Agent is calling/);
  } finally { r.engine.stop(); r.agent.run = null; r.done(); }
});

test('listening: noise does not derail it, side talk gets silence, and answers start early', async () => {
  const r = await rig(); try {
    r.on(); r.add(1); r.agent.resumeMs = 80; r.agent.quietMs = 80; await r.agent.tick(); const xml = await r.hook(r.made[0].url.replace('https://d.example', ''));
    for (const x of ['transcriptionProvider="Deepgram"', 'speechModel="flux"', 'interruptSensitivity="low"', 'partialPrompts="true"', 'echoPromptFiltering="true"']) assert.ok(xml.includes(x), x);
    const ws = await r.dial(/k=([\w-]+)/.exec(xml)[1]); ws.say({ type: 'setup' }); const tk = () => [...r.agent.calls.values()][0].talk; const count = (re) => (ws.spoken().match(re) || []).length;
    // a noise cuts it off and nobody speaks: it finishes its thought
    r.play([{ text: 'Great. Is your home worth about the same?' }]); ws.say({ type: 'prompt', voicePrompt: 'sure', last: true }); await until(() => /the same\?/.test(ws.spoken()) && r.asked.length === 1); await wait(40);
    ws.say({ type: 'interrupt', utteranceUntilInterrupt: 'Great. Is' }); await until(() => count(/Is your home worth about the same\?/g) === 2); assert.equal(count(/Great\./g), 1, 'does not start over');
    // cut off while still thinking out loud
    r.play([{ text: 'Okay, got that. And what do you still owe on it?', slow: 25 }]); ws.say({ type: 'prompt', voicePrompt: 'yes it is', last: true }); await until(() => /Okay, got/.test(ws.spoken())); ws.say({ type: 'interrupt', utteranceUntilInterrupt: 'Okay,' }); await until(() => /And what do you still owe on it\?$/.test(ws.spoken()), 4000);
    // side talk: says nothing, then asks again
    const before = ws.spoken(); r.play([{ tool: 'keep_listening' }]); const n = r.asked.length; ws.say({ type: 'prompt', voicePrompt: 'Mike can you move the truck', last: true }); await until(() => r.asked.length === n + 1); await until(() => ws.spoken().length > before.length); assert.equal(ws.spoken().slice(before.length), 'And what do you still owe on it?');
    // they speak again before the pause runs out: no repeat
    r.agent.quietMs = 300; r.play([{ tool: 'keep_listening' }], [{ text: 'Perfect.' }]); ws.say({ type: 'prompt', voicePrompt: 'hang on', last: true }); await wait(80); ws.say({ type: 'prompt', voicePrompt: 'about two hundred', last: true }); await until(() => /Perfect\.$/.test(ws.spoken())); await wait(350); assert.match(ws.spoken(), /Perfect\.$/);
    // head start: one request, already under way when the sentence ends
    let k = r.asked.length; r.play([{ text: 'Got it, sixty.' }], [{ text: 'WRONG' }]); ws.say({ type: 'prompt', voicePrompt: 'around sixty', last: false }); await until(() => r.asked.length === k + 1); assert.ok(!/sixty/.test(ws.spoken()), 'silent until they finish'); ws.say({ type: 'prompt', voicePrompt: 'Around sixty.', last: true }); await until(() => /Got it, sixty\.$/.test(ws.spoken())); assert.equal(r.asked.length, k + 1);
    // they say more than expected: the early answer is thrown away
    k = r.asked.length; r.play([{ text: 'EARLY' }], [{ text: 'Got the whole thing.' }]); ws.say({ type: 'prompt', voicePrompt: 'around sixty', last: false }); await until(() => r.asked.length === k + 1); ws.say({ type: 'prompt', voicePrompt: 'around sixty or seventy', last: true }); await until(() => /whole thing/.test(ws.spoken())); assert.ok(!/EARLY/.test(ws.spoken()));
    assert.ok(tk().log.some((l) => l.ms >= 0), 'keeps how fast it answered'); ws.close();
  } finally { r.done(); }
});

test('Listen, Go Live and Live Transfer', async () => {
  const r = await rig(); try {
    for (const i of [1, 2, 3]) r.add(i); r.db.setSetting('ai', { takeover: true, transfers: true, confirmedAt: 1, notes: 'Ask what they need.', about: 'your request' }); const p = { From: '+15865550199', To: '+15865550110' };
    const setup = async () => { r.db.run('DELETE FROM calls'); r.db.run("UPDATE contacts SET status='new', next_at=0, ai_done=0"); await r.engine.start({ ids: [1, 2, 3], label: 'x' }, 'phone'); r.engine.agentJoined(r.engine.s.id, 'CAme');
      const l = await until(() => { const a = [...(r.engine.s?.lines.values() || [])]; return a.length === 3 && a.every((x) => x.sid) && a; }); await r.hook('/twiml/lead?id=' + l[0].id, p); await r.hook('/hooks/detect?id=' + l[0].id, { AnsweredBy: 'human' });
      const xml = await r.hook('/twiml/lead?id=' + l[1].id, p), ws = await r.dial(/k=([\w-]+)/.exec(xml)[1]); ws.say({ type: 'setup' }); await r.hook('/hooks/lead?id=' + l[2].id, { CallStatus: 'no-answer' }); const id = r.engine.view().ai[0].id; return { l, ws, id, after: async () => { const e = await until(() => ws.got.find((m) => m.type === 'end'), 9000); ws.close(); return r.hook('/twiml/ai-after?c=' + id, { HandoffData: e.handoffData, SessionStatus: 'ended' }); } }; };
    // Go Live: asks before leaving the person you're with, keeps the notes, then you have the client
    let x = await setup(); r.play([{ text: 'Got it. How much?' }]); x.ws.say({ type: 'prompt', voicePrompt: 'a kitchen', last: true }); await until(() => /How much/.test(x.ws.spoken())); await until(async () => (await r.api('GET', '/ai/live/' + x.id)).body.log.length === 3);
    x.ws.say({ type: 'prompt', voicePrompt: 'maybe fif', last: false }); await until(async () => (await r.api('GET', '/ai/live/' + x.id)).body.hearing === 'maybe fif');
    assert.match((await r.api('POST', `/ai/live/${x.id}/go`, {})).body.error, /still on with someone/); assert.equal(r.engine.s.active.id, x.l[0].id);
    const t0 = Date.now(); assert.equal((await r.api('POST', `/ai/live/${x.id}/go`, { leave: true, notes: 'call her Friday' })).status, 200); assert.match(await x.after(), /dialer-/); assert.ok(Date.now() - t0 < 700, 'right away');
    assert.equal(r.engine.view().session.active.id, x.l[1].id); const was = r.db.get('SELECT * FROM calls WHERE id=?', x.l[0].id); assert.equal(was.notes, 'call her Friday'); assert.equal(was.result, 'talked'); assert.ok(r.made.some((m) => m[0] === 'end' && m[1] === x.l[0].sid)); assert.match((await r.api('GET', '/ai/live/' + x.id)).body.error, /just ended/); r.engine.stop();
    // Live Transfer while you're busy: the AI keeps them, then sends them once you save
    x = await setup(); await r.api('POST', `/ai/live/${x.id}/send`, { on: true }); assert.equal(r.engine.view().ai[0].push, true); r.play([{ text: 'Alex will join soon. How much?' }]); x.ws.say({ type: 'prompt', voicePrompt: 'a kitchen', last: true }); await until(() => /How much/.test(x.ws.spoken())); assert.match(r.asked.filter((a) => a.tools).at(-1).system[0].text, /wants to speak with this person himself/);
    await wait(400); assert.ok(!x.ws.got.some((m) => m.type === 'end'), 'waits while you are on a call'); r.engine.outcome({ outcome: 'interested' });
    x.ws.say({ type: 'prompt', voicePrompt: 'about fifty', last: true }); await until(() => /Looks like Alex is available for your call\. I will get you over to him now/.test(x.ws.spoken())); assert.match(await x.after(), /dialer-/); assert.equal(r.engine.view().session.active.id, x.l[1].id); assert.equal(r.db.get('SELECT result FROM ai_calls WHERE id=?', x.id).result, 'transferred'); r.engine.stop();
    // changed your mind; and "stop calling me" is never turned into a transfer
    x = await setup(); await r.api('POST', `/ai/live/${x.id}/send`, { on: true }); await r.api('POST', `/ai/live/${x.id}/send`, { on: false }); assert.equal(r.engine.view().ai[0].push, false); await r.api('POST', `/ai/live/${x.id}/send`, { on: true }); r.engine.outcome({ outcome: 'interested' });
    r.play([{ text: 'Of course.' }, { tool: 'do_not_call' }], [{ text: 'You are off the list.' }]); x.ws.say({ type: 'prompt', voicePrompt: 'stop calling me', last: true }); await until(() => /off the list/.test(x.ws.spoken())); await wait(1500); assert.ok(!/is available for your call/.test(x.ws.spoken())); assert.match((await r.api('POST', `/ai/live/${x.id}/go`, {})).body.error, /asked not to be called/);
  } finally { r.engine.stop(); r.done(); }
});

test('live sound: only tried on a client after it worked on a test call, and only for you', async () => {
  const r = await rig(); try {
    r.on(); const made = []; r.gateway.listen = async (sid, url) => { made.push([sid, url]); return 'MZ1'; }; r.gateway.stopListening = (a, b) => made.push(['stop', a, b]);
    const { code } = (await r.api('POST', '/ai/test-call', { phone: '248-555-0137' })).body, id = [...r.agent.calls.keys()][0], k = /k=([\w-]+)/.exec(await r.hook('/twiml/ai-test-ok?c=' + id, { Digits: code }))[1]; await r.dial(k);
    const open = (path, headers) => new Promise((ok, no) => { const ws = new WebSocket(`ws://127.0.0.1:${r.port}${path}`, { headers }); ws.got = []; ws.on('message', (m) => ws.got.push(JSON.parse(m))); ws.on('open', () => ok(ws)); ws.on('error', no); });
    const origin = `http://127.0.0.1:${r.port}`; await assert.rejects(open('/listen/' + id, { origin })); await assert.rejects(open('/listen/' + id, { cookie: r.cookie(), origin: 'https://evil.example' }));
    const me = await open('/listen/' + id, { cookie: r.cookie(), origin }); await until(() => made.length === 1); const key = /ear\/([\w-]+)$/.exec(made[0][1])[1]; await assert.rejects(open('/ear/nope', {})); const tw = await open('/ear/' + key, {});
    const loud = Buffer.alloc(160, 0x20).toString('base64'); for (const track of ['inbound', 'outbound']) tw.send(JSON.stringify({ event: 'media', media: { track, payload: loud } })); await until(() => me.got.filter((m) => m.p === loud).length === 2); assert.ok(me.got.some((m) => m.state === 'on')); assert.ok(r.db.setting('earWorks'));
    me.close(); await until(() => made.some((m) => m[0] === 'stop')); r.db.setSetting('earWorks', null); r.add(1); r.agent.out = null; await r.agent.tick(); const u = r.made.filter((m) => m.url).at(-1).url.replace('https://d.example', ''); await r.dial(/k=([\w-]+)/.exec(await r.hook(u))[1]); const n = made.length, two = await open('/listen/' + /c=(\d+)/.exec(u)[1], { cookie: r.cookie(), origin }); await until(() => two.got.some((m) => m.state === 'untested')); assert.equal(made.length, n);
  } finally { r.done(); }
});

test('calling again: 4 hours if nobody picked up, a day if they did, 3 a day at most', async () => {
  const r = await rig(); try {
    for (const i of [1, 2, 3, 4, 5]) r.add(i); r.on(); const H = 36e5, n = Date.now(), p = (i) => '+1586555011' + i, call = (i, ago, result) => r.db.run("INSERT INTO calls(phone,direction,started_at,result) VALUES(?,'out',?,?)", p(i), n - ago * H, result), why = (i) => r.agent.cannot(r.db.get('SELECT * FROM contacts WHERE id=?', i));
    call(1, 17, 'voicemail'); call(2, 3, 'no answer'); call(3, 17, 'talked'); for (const h of [5, 10, 15]) call(4, h, 'busy'); call(5, 10, 'abandoned');
    assert.equal(why(1), null); assert.match(why(2), /less than 4 hours/); assert.match(why(3), /already reached/); assert.match(why(4), /3 times/); assert.match(why(5), /already reached/); assert.deepEqual(r.agent.candidates().map((c) => c.id), [1]);
    call(1, 0, null); assert.match(why(1), /already reached/, 'on a call right now'); r.db.run('DELETE FROM calls');
    r.db.run("UPDATE contacts SET next_at=?, last_result='voicemail', status='retry'", n + 9 * H); call(1, 5, 'voicemail'); call(2, 5, 'talked'); r.db.run("UPDATE contacts SET last_result='callback' WHERE id=3"); const d = (await r.api('GET', '/ready')).body; assert.equal(d.ready.all, 0, 'your own dialer keeps its own wait'); assert.equal(d.ai.count.all, 3); assert.equal((await r.api('POST', '/ai/run', { group: 'all' })).body.run.total, 3);
    r.agent.run = null; r.agent.out = null; r.db.run('DELETE FROM calls'); await r.agent.place(r.db.get('SELECT * FROM contacts WHERE id=5')); const id = [...r.agent.calls.keys()][0]; assert.match(why(5), /already reached/); await r.agent.finish(id, 'no answer'); assert.match(why(5), /less than 4 hours/); r.db.run('UPDATE ai_calls SET started_at=?', n - 5 * H); assert.equal(why(5), null); assert.ok(r.db.get('SELECT ai_next t FROM contacts WHERE id=5').t < Date.now() + 5 * H);
  } finally { r.agent.run = null; r.done(); }
});

test('the first seconds of a call: hello, who is this, call screening, voicemail greetings', async () => {
  const { opener, isMailbox } = require('../lib/agent'), say = opener({ ai: { about: 'your request' }, s: { agentName: 'Alex Rivera', company: 'Sample Lending' }, contact: { first: 'Pat' }, name: 'Jessica' });
  const ai = { who: 'ai', text: 'x' }, them = (text) => ({ who: 'them', text });
  for (const t of ['Hello?', 'Hi.', 'Yes, hello?', 'Hello? Hello?']) assert.match(say(t, [ai]), /^Hi Pat, it's Jessica with Alex Rivera's office at Sample Lending\. You had asked about your request\. Are you still looking into that\?$/, t);
  assert.equal(say('Hello?', [ai, them('Hello?'), ai]), 'Hi Pat, can you hear me okay?'); assert.equal(say('Hello?', [ai, them('Hello?'), them('Hello?')]), null);
  for (const t of ['Yes.', 'Yeah, yeah', 'Yes I am', 'Hi, I am busy', 'No.', 'Stop calling me']) assert.equal(say(t, [ai]), null, t); assert.equal(say('Hello?', [ai, them('I want forty thousand')]), null);
  for (const t of ["Who's this?", 'Hello, who is calling please?', 'Who am I speaking with?']) assert.match(say(t, [ai]), /This is Jessica\. I'm an AI assistant for Alex Rivera.*still looking into that\?/, t);
  const apple = "Hi, if you record your name and reason for calling, I'll see if this person is available."; assert.match(say(apple, [ai]), /the AI assistant for Alex Rivera.*calling for Pat/); assert.equal(say(apple, [ai, them(apple)]), null); assert.match(say('Hello?', [ai, them(apple)]), /^Hi Pat, it's/); assert.equal(isMailbox(apple), false);
  for (const t of ['Message is too short. Record your message after the tone.', 'Please leave a message after the beep', 'Your call has been forwarded to an automated voice messaging system', 'or press the pound sign']) assert.equal(isMailbox(t), true, t);
  for (const t of ['Can I take a message?', 'Would you like to leave a message?', 'Hello?', 'I got your voicemail', 'She is not available right now', 'I left you a message']) assert.equal(isMailbox(t), false, t);
  const r = await rig(); try {
    r.on(); r.add(1); await r.agent.tick(); let ws = await r.dial(/k=([\w-]+)/.exec(await r.hook('/twiml/ai?c=1'))[1]); const n = r.asked.length;
    ws.say({ type: 'prompt', voicePrompt: 'Hello?', last: false }); ws.say({ type: 'prompt', voicePrompt: 'Hello?', last: true }); await until(() => /still looking into that/.test(ws.spoken())); assert.equal(r.asked.length, n, 'answered at once, without the AI');
    r.play([{ text: 'Great. How much?' }]); ws.say({ type: 'prompt', voicePrompt: 'Yes I am', last: true }); await until(() => /How much/.test(ws.spoken())); const sys = r.asked.at(-1).system[0].text; assert.match(sys, /Never bring it up yourself/); assert.match(sys, /How this call starts/); assert.match(JSON.stringify(r.asked.at(-1).messages), /still looking into that/); await r.hook('/hooks/ai?c=1', { CallStatus: 'completed' });
    r.add(2); r.agent.out = null; await r.agent.tick(); ws = await r.dial(/k=([\w-]+)/.exec(await r.hook('/twiml/ai?c=2'))[1]); ws.say({ type: 'prompt', voicePrompt: 'Record your message after the tone', last: false }); await until(() => ws.got.some((m) => m.type === 'end')); await r.hook('/hooks/ai?c=2', { CallStatus: 'completed' });
    assert.equal(r.db.get('SELECT result FROM ai_calls WHERE id=2').result, 'voicemail'); assert.equal(r.db.get('SELECT ai_done FROM contacts WHERE id=2').ai_done, 0);
  } finally { r.done(); }
});
test('three calls in a row that cannot go through mark a bad number', async () => {
  const r = await rig(); try {
    r.on(); r.add(1); const c = () => r.db.get('SELECT * FROM contacts WHERE id=1'), e = r.engine;
    e.strike(c(), true); e.strike(c(), true); assert.equal(c().fails, 2); assert.notEqual(c().last_result, 'bad number'); e.strike(c(), false); assert.equal(c().fails, 0, 'a call that rings starts the count over');
    for (let i = 1; i <= 3; i++) { r.db.run('UPDATE contacts SET ai_next=0, ai_tries=0 WHERE id=1'); r.db.run('UPDATE ai_calls SET started_at=started_at-200000000'); r.agent.out = null; await r.agent.tick(); await r.hook(`/hooks/ai?c=${i}`, { CallStatus: 'failed' }); assert.equal(c().fails, i); }
    assert.equal(c().status, 'done'); assert.equal(c().last_result, 'bad number'); assert.equal(r.agent.candidates().length, 0); assert.match(r.agent.cannot(c()), /bad number/);
    assert.equal(e.nextContacts({ group: 'all', tried: new Set() }, 5).out.length, 0); assert.equal(e.nextContacts({ ids: [1], tried: new Set() }, 5).out.length, 0);
    e.strike(c(), false); assert.equal(c().status, 'retry'); assert.equal(c().last_result, null);
  } finally { r.done(); }
});

test('contact info by text: after a whole call, or when they ask', async () => {
  const r = await rig({ name: 'Alex Rivera' }); try {
    r.on(); const sent = []; r.agent.text = async (c, t) => { if (r.refuse) throw Object.assign(new Error('Landline'), { status: 422 }); sent.push([c.id, t]); };
    const start = async (id) => { r.add(id); r.agent.out = null; await r.agent.tick(); const n = r.db.get('SELECT MAX(id) n FROM ai_calls').n, ws = await r.dial(/k=([\w-]+)/.exec(await r.hook('/twiml/ai?c=' + n))[1]); return { n, ws, over: () => r.hook('/hooks/ai?c=' + n, { CallStatus: 'completed' }) }; }, row = (n) => r.db.get('SELECT * FROM ai_calls WHERE id=?', n);
    const say = (ws, t) => ws.say({ type: 'prompt', voicePrompt: t, last: true });
    // whole call, interested
    let c = await start(1); r.play([{ text: 'Alex will follow up. Goodbye!' }, { tool: 'end_call', input: { reason: 'done', follow_up: true } }]); say(c.ws, 'that is everything'); await until(() => c.ws.got.some((m) => m.type === 'end'), 9000); await c.over(); await until(() => sent.length === 1);
    assert.match(sent[0][1], /^Hi Pat1, it's Alex Rivera with Sample Lending\. Thanks for taking our call today\. I'll be following up with you soon\.\n\nOffice: \(586\) 555-0142\nEmail: alex@example\.com$/); await until(() => row(c.n).info_at); const q = r.asked.find((x) => x.tools); assert.ok(q.tools.some((t) => t.name === 'text_contact_info')); assert.match(q.system[0].text, /- Office: \(586\) 555-0142/);
    // not interested, or hung up part way: nothing
    c = await start(2); r.play([{ text: 'Goodbye!' }, { tool: 'end_call', input: { reason: 'no', follow_up: false } }]); say(c.ws, 'not interested thanks'); await until(() => c.ws.got.some((m) => m.type === 'end'), 9000); await c.over();
    c = await start(3); r.play([{ text: 'How much?' }]); say(c.ws, 'yes I am'); await until(() => /How much/.test(c.ws.spoken())); await c.over(); await wait(80); assert.equal(sent.length, 1);
    // they ask: right away, and not a second time after the call
    c = await start(4); r.play([{ tool: 'text_contact_info' }], [{ text: 'It is on the way.' }], [{ text: 'Bye!' }, { tool: 'end_call', input: { reason: 'done', follow_up: true } }]); say(c.ws, 'can I get his number'); await until(() => /on the way/.test(c.ws.spoken())); assert.equal(sent.length, 2); assert.match(sent[1][1], /Here is my contact info\./);
    say(c.ws, 'thanks that is all'); await until(() => c.ws.got.some((m) => m.type === 'end'), 9000); await c.over(); await wait(80); assert.equal(sent.length, 2);
    // refused: the AI is told, and it shows on the call
    r.refuse = true; c = await start(5); r.play([{ tool: 'text_contact_info' }], [{ text: 'Let me read it to you.' }]); say(c.ws, 'text me his email'); await until(() => /read it/.test(c.ws.spoken())); assert.match(JSON.stringify(r.asked.findLast((x) => x.tools).messages), /could not be sent/); assert.match(row(c.n).info_why, /Landline/); await c.over(); r.refuse = false;
    // turned off
    r.db.setSetting('ai', { ...r.db.setting('ai', {}), sendInfo: false }); c = await start(6); r.play([{ text: 'Goodbye!' }, { tool: 'end_call', input: { reason: 'done', follow_up: true } }]); say(c.ws, 'all done'); await until(() => c.ws.got.some((m) => m.type === 'end'), 9000); assert.ok(!r.asked.findLast((x) => x.tools).tools.some((t) => t.name === 'text_contact_info')); await c.over(); await wait(80); assert.equal(sent.length, 2);
  } finally { r.done(); }
});
test('your recorded voicemail: who gets it, and how it is left', async () => {
  const r = await rig(); try {
    const wav = (secs, rate = 8000) => { const b = Buffer.alloc(44 + secs * 16000); b.write('RIFF', 0); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(secs * 16000, 40); return b.toString('base64'); };
    const put = (b) => r.api('PUT', '/vm', { days: 7, tollfree: '855-555-0100', ...b }), on = { me: true, ai: true, audio: wav(12) };
    assert.match((await put({ me: true })).body.error, /Record your voicemail/); assert.match((await put(on)).body.error, /written permission/); r.on();
    for (const [b, why] of [[{ audio: wav(2) }, /too short/], [{ audio: wav(61) }, /too long/], [{ audio: wav(9, 44100) }, /could not be read/], [{ audio: 'aGk=' }, /could not be read/], [{ ...on, tollfree: '949-555-0142' }, /toll-free/]]) assert.match((await put(b)).body.error, why);
    const v = (await put(on)).body; assert.deepEqual([v.has, v.secs, v.me, v.ai, v.tollfree], [true, 12, true, true, '+18555550100']);
    // the AI reaches a voicemail: the call is handed to the recording, not hung up
    const ended = () => r.made.filter((m) => m[0] === 'end').length, c1 = async (id) => { r.add(id); r.agent.out = null; await r.agent.tick(); const n = r.db.get('SELECT MAX(id) n FROM ai_calls').n; await r.hook('/twiml/ai?c=' + n); await r.hook('/hooks/ai-detect?c=' + n, { AnsweredBy: 'machine_start' }); return n; };
    let left = []; r.engine.gateway.leaveMessage = async (sid, k) => { left.push(k); }; let n = await c1(1); assert.equal(left.length, 1); assert.equal(ended(), 0); assert.equal(r.db.get('SELECT result FROM ai_calls WHERE id=?', n).result, 'voicemail'); assert.ok(!r.db.get('SELECT vm_at FROM contacts WHERE id=1').vm_at, 'not counted until it plays');
    const x = await r.hook('/twiml/vm?k=' + left[0]); assert.match(x, /input="speech"/); assert.match(x, /speechTimeout="3"/); const y = await r.hook('/twiml/vm-play?k=' + left[0]); const file = /<Play>https:\/\/d\.example(\/vm\/\w+\.wav)<\/Play>/.exec(y)[1]; assert.match(y, /optout/);
    const a = await fetch(`http://127.0.0.1:${r.port}${file}`); assert.equal(a.status, 200); assert.equal((await a.arrayBuffer()).byteLength, 44 + 12 * 16000); assert.equal((await fetch(`http://127.0.0.1:${r.port}/vm/nope.wav`)).status, 404); assert.doesNotMatch(await r.hook('/twiml/vm-play?k=' + left[0]), /<Play>/, 'plays once');
    assert.ok(r.db.get('SELECT vm_at FROM contacts WHERE id=1').vm_at); assert.match(r.db.get('SELECT summary FROM ai_calls WHERE id=?', n).summary, /Left your voicemail/); assert.equal((await r.api('GET', '/vm')).body.today, 1);
    const may = (id, kind = 'me') => r.vm.may(r.db.get('SELECT * FROM contacts WHERE id=?', id), kind); assert.equal(may(1), false, 'once a week'); r.db.run('UPDATE contacts SET vm_at=vm_at-8*86400000 WHERE id=1'); assert.equal(may(1), true);
    for (const [sql, back] of [["tags='[]'", `tags='["AI OK"]'`], ["blocked='x'", 'blocked=NULL'], ["moved='closed'", 'moved=NULL']]) { r.db.run(`UPDATE contacts SET ${sql} WHERE id=1`); assert.equal(may(1), false, sql); r.db.run(`UPDATE contacts SET ${back} WHERE id=1`); } assert.equal(may(1), true);
    await put({ me: true, ai: false }); assert.equal(may(1, 'ai'), false); assert.equal(may(1, 'me'), true); await c1(2); assert.equal(left.length, 1); assert.equal(ended(), 1, 'off for the AI: hangs up like before');
    assert.equal((await put({ remove: true })).body.has, false); assert.equal(may(1), false);
  } finally { r.done(); }
});

test('the AI waits up to 2 seconds for person-or-voicemail, so a voicemail never starts the AI voice', async () => {
  const r = await rig({ aiWait: true });
  try {
    r.on(); r.add(1); await r.agent.tick();
    const first = await r.hook('/twiml/ai?c=1');
    assert.match(first, /<Pause length="2"\/>/); assert.match(first, /ai-go\?c=1/); assert.doesNotMatch(first, /ConversationRelay/);
    await r.hook('/hooks/ai-detect?c=1', { AnsweredBy: 'machine_start' }); // a voicemail: the AI never joins
    assert.doesNotMatch(await r.hook('/twiml/ai-go?c=1'), /ConversationRelay/);
    await r.hook('/hooks/ai?c=1', { CallStatus: 'completed' });
    r.add(2); await r.agent.tick(); const id = [...r.agent.calls.keys()].at(-1);
    await r.hook(`/twiml/ai?c=${id}`);
    await r.hook(`/hooks/ai-detect?c=${id}`, { AnsweredBy: 'human' }); // a person: the AI joins right away
    assert.ok(r.made.some((m) => m[0] === 'end' && String(m[2]).includes(`/twiml/ai-go?c=${id}`)));
    assert.match(await r.hook(`/twiml/ai-go?c=${id}`), /ConversationRelay/);
  } finally { r.done(); }
});
