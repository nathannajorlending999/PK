// Ghosts and Quick Campaigns.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { openDb } = require('../lib/db');
const { followupRoutes, localAt } = require('../lib/followup');

function rig() {
  const db = openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'fu-'))), routes = {}, sent = [];
  const app = Object.fromEntries(['get', 'post', 'put', 'delete'].map((m) => [m, (p, fn) => { routes[`${m} ${p}`] = fn; }]));
  const call = (m, p, params = {}, body = {}) => routes[`${m} ${p}`]({ params, body, query: {} });
  const BLOCKED = '(c.blocked IS NOT NULL OR c.phone IN (SELECT phone FROM dnc))';
  const f = followupRoutes({ app, h: (fn) => fn, db, assist: { model: null }, settings: () => ({ agentName: 'Alex' }), sendText: async (c, t) => { sent.push([c.first, t]); db.run('UPDATE contacts SET mine=?, mine_at=? WHERE id=?', t, Date.now(), c.id); }, blocked: BLOCKED, demo: false, enabled: () => true });
  let n = 0;
  const add = (first, x = {}) => { n++; db.run('INSERT INTO contacts(first, last, phone, state) VALUES(?,?,?,?)', first, 'Test', `+1313555${String(100 + n).padStart(4, '0')}`, 'MI'); const id = db.get('SELECT max(id) id FROM contacts').id; const s = Object.entries(x); if (s.length) db.run(`UPDATE contacts SET ${s.map(([k]) => `${k}=?`).join(', ')} WHERE id=?`, ...s.map(([, v]) => v), id); return id; };
  return { db, call, f, sent, add };
}
const D = 864e5;

test('Ghosts: quiet after you asked something, sorted into days, said no apart, skip and remove', () => {
  const r = rig(), now = Date.now();
  const ann = r.add('Ann', { said: 'Yes', said_at: now - 3 * D, mine: 'Can you confirm your date of birth?', mine_at: now - 3 * D + 6e4 });
  r.add('Bob', { said: 'Thanks', said_at: now - 2 * D, mine: 'No problem, you too.', mine_at: now - 2 * D + 6e4 }); // you didn't ask anything
  const cy = r.add('Cy', { said: 'No thanks', said_at: now - 9 * D, mine: 'Are you sure?', mine_at: now - 9 * D + 6e4 });
  r.add('Di', { said: 'Is it fixed?', said_at: now - 2 * D, mine: null, mine_at: null }); // they asked, you did not answer yet
  const ed = r.add('Ed', { said: 'Ok', said_at: now - 10 * D, mine: 'What is your income?', mine_at: now - 10 * D + 6e4 });
  const d = r.call('get', '/api/ghosts');
  assert.deepEqual(d.list.map((g) => [g.name, g.bucket]).sort(), [['Ann Test', '3'], ['Cy Test', 'no'], ['Ed Test', 'week']]);
  r.call('post', '/api/ghosts/:id/hide', { id: ann }, {}); r.call('post', '/api/ghosts/:id/hide', { id: ed }, { remove: true });
  assert.deepEqual(r.call('get', '/api/ghosts').list.map((g) => g.id), [cy]);
  r.db.run('UPDATE contacts SET mine=?, mine_at=? WHERE id=?', 'Did you see my text?', now - 3 * 36e5 - 1000, ed); // you asked again: back on the list
  assert.ok(r.call('get', '/api/ghosts').list.some((g) => g.id === ed));
});

test('Quick Campaigns: one text a day at the set time, stops when they reply, opt out, delete', async () => {
  const r = rig(), tue10am = Date.UTC(2026, 11, 22, 15, 0); // Tuesday, 10 AM in Michigan
  const k = r.call('post', '/api/qcamps', {}, { name: 'Follow up', steps: [{ time: '10:00', text: 'Hi {first}, day one' }, { time: '13:00', text: 'Hi {first}, day two' }, { time: '11:00', text: 'Day three' }] });
  assert.throws(() => r.call('post', '/api/qcamps', {}, { name: 'Bad', steps: [{ time: '10:00', text: '' }] }), /Day 1/);
  const ann = r.add('Ann'), bob = r.add('Bob'), cy = r.add('Cy', { blocked: 'do not call' });
  assert.deepEqual(r.call('post', '/api/qcamps/:id/people', { id: k.id }, { ids: [ann, bob, cy, ann] }), { added: 2, already: 1, dnc: 1, nophone: 0 });
  r.db.run('UPDATE qcamp_people SET next_at=0, added_at=?', tue10am - 1000);
  await r.f.tick(tue10am);
  assert.deepEqual(r.sent, [['Ann', 'Hi Ann, day one'], ['Bob', 'Hi Bob, day one']]);
  const next = r.db.get('SELECT next_at FROM qcamp_people WHERE contact_id=?', ann).next_at;
  assert.equal(next, Date.UTC(2026, 11, 23, 18, 0), 'day two goes out the next day at 1 PM their time');
  r.db.run('UPDATE contacts SET said=?, said_at=? WHERE id=?', 'Who is this?', tue10am + 5000, bob); // Bob answered
  await r.f.tick(next);
  assert.deepEqual(r.sent.slice(2), [['Ann', 'Hi Ann, day two']]);
  assert.equal(r.call('get', '/api/qcamps/:id/people', { id: k.id }).list.find((p) => p.id === bob).state, 'replied');
  assert.equal(r.call('get', '/api/qcamps').list[0].active, 1);
  // Sunday: nothing goes out.
  const sun = Date.UTC(2026, 11, 27, 16, 0); r.db.run('UPDATE qcamp_people SET next_at=0 WHERE contact_id=?', ann);
  await r.f.tick(sun); assert.equal(r.sent.length, 3);
  // Deleting it stops everyone.
  r.call('delete', '/api/qcamps/:id', { id: k.id });
  assert.equal(r.call('get', '/api/qcamps').list.length, 0);
  assert.equal(r.db.get('SELECT state FROM qcamp_people WHERE contact_id=?', ann).state, 'stopped');
});

test('local time: 10 AM in a place, even across time changes', () => {
  assert.equal(localAt('America/New_York', Date.UTC(2026, 6, 1, 12), 0, '10:00'), Date.UTC(2026, 6, 1, 14));
  assert.equal(localAt('America/Los_Angeles', Date.UTC(2026, 11, 1, 20), 1, '09:30'), Date.UTC(2026, 11, 2, 17, 30));
});

test('Ghosts auto follow-up: off until turned on, once per silence, after the days you pick, never to a no', async () => {
  const r = rig(), now = Date.UTC(2026, 11, 22, 16, 0); // Tuesday 11 AM in Michigan
  const ann = r.add('Ann', { said: 'Sure', said_at: now - 3 * 864e5, mine: 'Can you confirm your income?', mine_at: now - 3 * 864e5 + 6e4 });
  r.add('Bo', { said: 'Yes', said_at: now - 864e5, mine: 'What is your birthday?', mine_at: now - 864e5 + 6e4 }); // only 1 day
  r.add('Cy', { said: 'No thanks', said_at: now - 4 * 864e5, mine: 'Are you sure?', mine_at: now - 4 * 864e5 + 6e4 });
  await r.f.autoTick(now); assert.equal(r.sent.length, 0, 'off by default');
  r.call('put', '/api/ghosts/auto', {}, { on: true, days: 2 });
  r.call('put', '/api/ghosts/:id/suggest', { id: ann }, { text: 'Hi Ann, just checking in on that income number.' });
  await r.f.autoTick(now);
  assert.deepEqual(r.sent, [['Ann', 'Hi Ann, just checking in on that income number.']]);
  r.db.run('UPDATE contacts SET mine_at=? WHERE id=?', now - 3 * 864e5, ann); // pretend days passed again with no reply
  await r.f.autoTick(now + 3 * 864e5); assert.deepEqual(r.sent.map((x) => x[0]), ['Ann', 'Bo'], 'Ann only once for the same silence; Bo once his 2 days are up');
  r.db.run('UPDATE contacts SET said_at=?, mine=?, mine_at=? WHERE id=?', now + 3 * 864e5, 'What is your birthday?', now + 3 * 864e5 + 6e4, ann); // Ann answered, then you asked again
  await r.f.autoTick(Date.UTC(2026, 11, 27, 16, 0)); assert.equal(r.sent.length, 2, 'never on Sunday');
  await r.f.autoTick(Date.UTC(2026, 11, 28, 16, 0)); assert.deepEqual(r.sent.map((x) => x[0]), ['Ann', 'Bo', 'Ann'], 'a new silence gets a new follow-up');
});
