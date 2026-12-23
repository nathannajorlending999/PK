// The loan file for LendingPad.
const test = require('node:test'), assert = require('node:assert/strict'); const { mismo } = require('../lib/mismo');
const C = { first: 'Ana "AJ"', last: "O'Neil & Sons <x>", email: 'a@x.com', phone: '5865550110', birthday: '1962-05-14', address: '1 Elm St', city: 'Troy', state: 'MI', zip: '48083', loan: 154000, cashOut: 70000, value: 292000 };
test('holds what we know, safely written, and nothing made up', () => {
  const x = mismo(C, { kind: 'heloc', lien: 'SecondLien', amount: 70000, use: 'PrimaryResidence', here: true }, new Date('2026-12-17T22:00:00Z'));
  for (const s of ['<CreatedDatetime>2026-12-17T22:00:00Z<', '<LastName>O\'Neil &amp; Sons &lt;x&gt;<', '<HELOCIndicator>true<', '<BaseLoanAmount>70000.00<', '<LienPriorityType>SecondLien<', '<LiabilityUnpaidBalanceAmount>154000.00<', '<PropertyValuationAmount>292000.00<', '<BorrowerBirthDate>1962-05-14<', '<ContactPointTelephoneValue>5865550110<']) assert.ok(x.includes(s), s);
  assert.ok(!/SocialSecurity|Taxpayer|CreditScore|ApplicationReceived/.test(x)); assert.equal(x.match(/<AddressLineText>/g).length, 2);
  const open = []; for (const [, end, name, self] of x.replace(/<\?.*?\?>/, '').matchAll(/<(\/?)([A-Z_a-z:]+)[^>]*?(\/?)>/g)) if (end) assert.equal(open.pop(), name); else if (!self) open.push(name); assert.equal(open.length, 0);
  const bare = mismo({ first: 'A', last: 'B' }, { kind: 'cashout', lien: 'FirstLien', amount: 1, use: 'Investment', here: false }); assert.ok(!/LIABILIT|ADDRESS|Valuation|BirthDate|CONTACT|RefinanceCashOutAmount|<\w+><\/\w+>/.test(bare)); assert.ok(bare.includes('<HELOCIndicator>false<'));
});
test('the page gets a file, only with the choices made', async () => {
  const { app, db } = require('../server').createApp({ DEMO: '1' }, { memory: true }), srv = app.listen(0), base = `http://127.0.0.1:${srv.address().port}/api`; let cookie = '';
  const post = async (u, b) => { const r = await fetch(base + u, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(b) }); if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0]; return r.json(); };
  try {
    const id = db.get('SELECT id FROM contacts WHERE gone=0 LIMIT 1').id, client = { first: 'Ana', last: 'Li/../x', phone: '586-555-0110', loan: '154000', cashOut: '70000' }, good = { client, kind: 'heloc', lien: 'SecondLien', use: 'PrimaryResidence', amount: '$70,000', here: true };
    assert.match((await post(`/clients/${id}/lendingpad`, good)).error, /sign in/i); await post('/login', { password: 'demo' });
    assert.match((await post(`/clients/${id}/lendingpad`, { ...good, kind: 'toString' })).error, /type of loan/); assert.match((await post(`/clients/${id}/lendingpad`, { ...good, use: '' })).error, /use the home/); assert.match((await post(`/clients/${id}/lendingpad`, { ...good, amount: '' })).error, /amount/); assert.match((await post(`/clients/${id}/lendingpad`, { ...good, client: { first: 'Ana' } })).error, /last name/);
    assert.equal(db.get('SELECT lp_at FROM contacts WHERE id=?', id).lp_at, null); const r = await post(`/clients/${id}/lendingpad`, good); assert.equal(r.name, 'Ana Lix Mismo.xml'); assert.ok(r.xml.includes('>5865550110<')); assert.ok(db.get('SELECT lp_at FROM contacts WHERE id=?', id).lp_at);
  } finally { srv.closeAllConnections(); srv.close(); }
});
