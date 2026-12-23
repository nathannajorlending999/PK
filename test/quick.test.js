// Quick replies: starters on first use, then yours to add, edit and delete.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { openDb } = require('../lib/db');
const { quickRoutes, STARTERS } = require('../lib/quick');
test('quick replies: starters, add, edit, delete', () => {
  const db = openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'qr-'))), routes = {};
  const app = Object.fromEntries(['get', 'post', 'put', 'delete'].map((m) => [m, (p, fn) => { routes[`${m} ${p}`] = fn; }]));
  quickRoutes({ app, h: (fn) => fn, db }); const call = (m, p, params = {}, body = {}) => routes[`${m} ${p}`]({ params, body });
  let l = call('get', '/api/quick').list; assert.equal(l.length, STARTERS.length);
  l = call('post', '/api/quick', {}, { name: 'Paystubs', text: 'Hi {first}, can you send your last 2 paystubs?' }).list; assert.equal(l.at(-1).name, 'Paystubs');
  assert.throws(() => call('post', '/api/quick', {}, { name: '', text: 'x' }), /name/);
  l = call('put', '/api/quick/:id', { id: l.at(-1).id }, { name: 'Paystubs', text: 'Send 2 paystubs please' }).list; assert.equal(l.at(-1).text, 'Send 2 paystubs please');
  for (const x of l) l = call('delete', '/api/quick/:id', { id: x.id }).list;
  assert.equal(call('get', '/api/quick').list.length, 0, 'deleting them all keeps it empty, no starters coming back');
});
