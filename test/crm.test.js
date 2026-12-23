// PK CRM: the pipeline board and Xcel.
const test = require('node:test'), assert = require('node:assert/strict');
const express = require('express');
const { openDb } = require('../lib/db'), { crmRoutes } = require('../lib/crm'), { xcelRoutes, toXlsx, clean } = require('../lib/xcel');
const Calc = require('../public/calc'), { readXlsx } = require('../lib/xlsx');

function rig() {
  const db = openDb(null), app = express(); app.use(express.json({ limit: '25mb' }));
  const h = (fn) => async (req, res) => { try { res.json((await fn(req, res)) ?? { ok: true }); } catch (e) { res.status(400).json({ error: e.message }); } };
  crmRoutes({ app, h, db, texts: {}, demo: true }); xcelRoutes({ app, h, db });
  const st = ['', 'Contacted', 'closed'];
  for (let i = 0; i < 9; i++) db.run("INSERT INTO contacts(campaign_id,first,last,phone,stage,grp) VALUES(1,?,?,?,?,?)", 'P' + i, 'L', `+1586555010${i}`, st[i % 3], i % 2 ? 'leads' : 'responded');
  const srv = app.listen(0), url = `http://127.0.0.1:${srv.address().port}`;
  const call = async (m, p, body) => { const r = await fetch(url + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) }; };
  return { db, call, close: () => srv.close() };
}

test('pipeline: starting tabs, stages from a spreadsheet, moves, rename, delete, bring back', async () => {
  const r = rig(), list = async (q = '') => (await r.call('GET', '/api/crm/list?' + q)).body, show = (b) => b.cols.filter((c) => !c.hidden).map((c) => `${c.name}:${c.n}`), stage = (id) => r.db.get('SELECT stage FROM contacts WHERE id=?', id).stage;
  try {
    let b = await list(); assert.deepEqual(show(b), ['New leads:3', 'Contacted:3', 'Follow up:0', 'Appointment set:0', 'In process:0', 'Closed:3']);
    const key = (n) => b.cols.find((c) => c.name === n).key, id = b.rows[0].id;
    r.db.run("UPDATE contacts SET stage='Quoted' WHERE id=?", id); b = await list(); assert.equal(show(b).at(-1), 'Quoted:1', 'a stage from another CRM gets its own tab');
    assert.equal((await r.call('POST', '/api/crm/move', { id, key: key('Follow up') })).status, 200); assert.equal(stage(id), 'Follow up');
    assert.equal((await r.call('POST', '/api/crm/move-many', { ids: [id, 999], key: 'none' })).body.moved, 1); assert.equal(stage(id), ''); assert.equal((await r.call('POST', '/api/crm/move', { id, key: 'nope' })).status, 400);
    // Swap two names at once: people stay with their tab.
    const con = key('Contacted'), clo = key('Closed'); await r.call('PUT', '/api/crm/board', { cols: b.cols.map((c) => (c.key === con ? { ...c, name: 'Closed' } : c.key === clo ? { ...c, name: 'Contacted' } : c)) }); b = await list();
    assert.equal(b.cols.find((c) => c.key === con).n, 3); assert.equal(b.cols.find((c) => c.key === clo).n, 3); assert.equal(r.db.get("SELECT COUNT(*) n FROM contacts WHERE stage='Closed'").n, 3);
    assert.match((await r.call('PUT', '/api/crm/board', { cols: b.cols.map((c) => (c.key === con ? { ...c, name: 'Contacted' } : c)) })).body.error, /Two tabs/);
    // Delete a tab: its people show under the first one, and come back with it.
    await r.call('PUT', '/api/crm/board', { cols: b.cols.map((c) => (c.key === con ? { ...c, hidden: true } : c)) }); b = await list(); assert.equal(b.cols[0].n, 6); await r.call('PUT', '/api/crm/board', { cols: b.cols.map((c) => ({ ...c, hidden: false })) }); b = await list(); assert.equal(b.cols[0].n, 3);
    assert.equal((await list('grp=responded')).cols.reduce((n, c) => n + c.n, 0), 5);
    // Notes: yours and the ones from calls, newest first.
    r.db.run("INSERT INTO calls(contact_id,phone,started_at,result,notes) VALUES(?,'+15865550100',5,'talked','Wants a quote')", id); await r.call('POST', `/api/crm/notes/${id}`, { text: ' Call Friday ' }); assert.equal((await r.call('POST', `/api/crm/notes/${id}`, { text: ' ' })).status, 400);
    assert.deepEqual((await r.call('GET', `/api/crm/notes/${id}`)).body.list.map((n) => n.text), ['Call Friday', 'Wants a quote']);
  } finally { r.close(); }
});

test('Xcel math', () => {
  const cells = { A1: { v: '$1,200' }, A2: { v: '800' }, A3: { v: '=SUM(A1:A2)' }, A4: { v: '=A3*10%' }, A5: { v: '=A5+1' }, A6: { v: '=A1/0' }, A7: { v: '=ROUND(A3/3,2)' }, A8: { v: '=IF(A3>1000,"big","small")' }, B1: { v: '(300)' }, B2: { v: '=AVERAGE(A1:A2)' }, B3: { v: '=FOO(1)' } };
  const e = Calc.evaluate(cells), v = (k) => e.val(k);
  assert.equal(v('A3'), 2000); assert.equal(v('A4'), 200); assert.equal(v('A5'), '#LOOP!'); assert.equal(v('A6'), '#DIV/0!'); assert.equal(v('A7'), 666.67); assert.equal(v('A8'), 'big'); assert.equal(v('B1'), -300); assert.equal(v('B2'), 1000); assert.equal(v('B3'), '#NAME?');
  assert.equal(Calc.show(v('A3'), cells.A3, e.money('A3')), '$2,000');
});

test('Xcel saves, downloads as Excel with styles, and brings a file back in', async () => {
  const r = rig();
  try {
    const doc = { sheets: [{ id: 'a', name: 'P&L 2026', rows: 60, cols: 20, widths: { A: 200 }, cells: { A1: { v: 'Income', b: 1, bg: '#e2f8fd', size: 14 }, B1: { v: '100', fmt: '$' }, B2: { v: '50' }, B3: { v: '=B1+B2', color: '#1f9d55' }, Z99: { v: 'too far' } } }], zoom: 0.8 };
    assert.equal((await r.call('PUT', '/api/xcel', { doc })).status, 200);
    const saved = (await r.call('GET', '/api/xcel')).body.doc; assert.equal(saved.sheets[0].cells.Z99, undefined); assert.equal(saved.zoom, 0.8);
    const file = (await r.call('GET', '/api/xcel/download')).body; assert.equal(file.slice(0, 2).toString(), 'PK');
    const rows = readXlsx(file, { keepBlank: true }); assert.deepEqual(rows.slice(0, 3).map((x) => x.slice(0, 2)), [['Income', '100'], ['', '50'], ['', '150']]);
    const back = (await r.call('POST', '/api/xcel/import', { file: file.toString('base64'), name: 'Old.xlsx' })).body.sheet; assert.equal(back.name, 'Old'); assert.equal(back.cells.B3.v, '150');
    assert.throws(() => clean({ sheets: [] })); assert.ok(toXlsx(clean(doc)).length > 500);
  } finally { r.close(); }
});
