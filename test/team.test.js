const test = require('node:test'), assert = require('node:assert/strict');
const { createApp } = require('../server');

test('team: invite, join, sign in, claim leads, only see your own, pages locked, removed means signed out', async () => {
  const x = createApp({ APP_PASSWORD: 'long-enough-pw', TWILIO_ACCOUNT_SID: 'AC' + '1'.repeat(32), TWILIO_AUTH_TOKEN: 't', PUBLIC_URL: 'https://d.example', AGENT_PHONE: '586-555-0100' }, { memory: true, client: {} });
  const db = x.db, srv = x.app.listen(0), u = 'http://127.0.0.1:' + srv.address().port;
  const as = (jar) => async (m, p, b) => { const r = await fetch(u + '/api' + p, { method: m, headers: { 'content-type': 'application/json', ...(jar.c && { cookie: jar.c }) }, body: b && JSON.stringify(b) }); const c = r.headers.get('set-cookie'); if (c) jar.c = c.split(';')[0]; return { status: r.status, body: await r.json().catch(() => ({})) }; };
  const owner = as({}), jake = as({});
  try {
    // Two people already in PK (the owner's), then one new lead.
    for (const [i, n] of [[1, 'Old'], [2, 'Older']]) db.run("INSERT INTO contacts(campaign_id,first,phone,grp,status,claimed_by) VALUES(1,?,?,'leads','new',0)", n, '+1586555010' + i);
    db.run("INSERT INTO contacts(campaign_id,first,phone,grp,status) VALUES(1,'Fresh','+15865550103','leads','new')");
    assert.equal((await owner('POST', '/login', { password: 'long-enough-pw' })).status, 200);
    assert.equal((await owner('GET', '/me')).body.team, null);
    const add = await owner('POST', '/team', { name: 'Jake', email: 'Jake@Example.com', perms: ['clients', 'dialer', 'texting', 'crm'] }); assert.equal(add.status, 200, JSON.stringify(add.body));
    const code = add.body.link.split('#')[1]; assert.match(add.body.link, /^https:\/\/d\.example\/join\.html#/);
    assert.equal((await fetch(u + '/api/join/' + code)).status, 200);
    assert.equal((await jake('POST', '/join', { code, password: 'short' })).status, 400);
    assert.equal((await jake('POST', '/join', { code, password: 'jakes-own-pass' })).status, 200);
    assert.equal((await fetch(u + '/api/join/' + code)).status, 404, 'an invite works once');
    // Sign in again with email.
    const jake2 = as({}); assert.equal((await jake2('POST', '/login', { email: 'jake@example.com', password: 'nope' })).status, 401); assert.equal((await jake2('POST', '/login', { email: 'jake@example.com', password: 'jakes-own-pass' })).status, 200);
    const me = (await jake2('GET', '/me')).body; assert.deepEqual([me.owner, me.name, me.team.length], [false, 'Jake', 2]);
    // He sees only the new lead. The owner sees everyone.
    let r = await jake2('GET', '/clients?group=all'); assert.deepEqual(r.body.rows.map((c) => c.first), ['Fresh']); assert.equal(r.body.pool, 1);
    assert.equal((await owner('GET', '/clients?group=all')).body.total, 3);
    const fresh = db.get("SELECT id FROM contacts WHERE first='Fresh'").id, old = db.get("SELECT id FROM contacts WHERE first='Old'").id;
    assert.equal((await jake2('GET', `/clients/${old}/info`)).status, 403);
    assert.equal((await jake2('POST', '/clients/claim', { ids: [old], to: 'me' })).body.moved, 0, 'cannot take the owner\'s lead');
    assert.equal((await jake2('POST', '/clients/claim', { ids: [fresh], to: 'me' })).body.moved, 1);
    assert.equal((await owner('GET', '/clients?group=all&who=pool')).body.total, 0); assert.equal((await owner('GET', `/clients?group=all&who=${me.id}`)).body.rows[0].first, 'Fresh');
    // Pages he was not given stay closed.
    assert.equal((await jake2('PUT', '/settings', {})).status, 403); assert.equal((await jake2('GET', '/team')).status, 403); assert.equal((await jake2('POST', '/numbers/buy', {})).status, 403);
    // All leads on: he sees everyone.
    await owner('PUT', `/team/${me.id}`, { all: true }); assert.equal((await jake2('GET', '/clients?group=all')).body.total, 3);
    // Removed: signed out, and his leads go back to the pool.
    await owner('DELETE', `/team/${me.id}`); assert.equal((await jake2('GET', '/clients?group=all')).status, 401); assert.equal(db.get('SELECT claimed_by FROM contacts WHERE id=?', fresh).claimed_by, null);
    assert.equal((await owner('GET', '/me')).status, 200, 'the owner is unaffected');
  } finally { srv.close(); }
});
