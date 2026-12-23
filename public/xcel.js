// Xcel: a spreadsheet in PK CRM. Type in any box, style it, and it saves by itself.
const XF = ['Arial', 'Calibri', 'Times New Roman', 'Georgia', 'Courier New', 'Verdana'], XS = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36];
const X = { doc: null, cur: 0, sel: null, edit: null, undo: [], redo: [], saveT: null, dirty: false, at: null, drag: false, full: false };
const sheet = () => X.doc.sheets[X.cur];
const ref = (r, c) => Calc.colName(c) + r;
const box = () => { const s = X.sel; return { r1: Math.min(s.r, s.r2), r2: Math.max(s.r, s.r2), c1: Math.min(s.c, s.c2), c2: Math.max(s.c, s.c2) }; };
const each = (fn) => { const b = box(); for (let r = b.r1; r <= b.r2; r++) for (let c = b.c1; c <= b.c2; c++) fn(r, c, ref(r, c)); };
const widthOf = (c) => sheet().widths[Calc.colName(c)] || (c === 1 ? 160 : 100);

views.xcel = async () => {
  const d = await api('GET', '/xcel'); X.doc = d.doc; X.at = d.at; X.cur = Math.min(X.cur, X.doc.sheets.length - 1); X.sel = { r: 1, c: 1, r2: 1, c2: 1 }; X.undo = []; X.redo = []; X.edit = null;
  drawXcel();
};
function drawXcel() {
  const zoomTxt = h('b', { class: 'xz' }, Math.round(X.doc.zoom * 100) + '%');
  const fontSel = h('select', { 'aria-label': 'Font', title: 'Font', onchange: (e) => style({ font: e.target.value }) }, XF.map((f) => h('option', { value: f }, f)));
  const sizeSel = h('select', { 'aria-label': 'Font size', title: 'Font size', class: 'xsz', onchange: (e) => style({ size: Number(e.target.value) }) }, XS.map((n) => h('option', { value: n }, n)));
  const tool = (label, fn, title, cls = '') => h('button', { type: 'button', class: 'xb ' + cls, title, 'aria-label': title, onmousedown: (e) => e.preventDefault(), onclick: () => { commit(); fn(); } }, label);
  const colorBtn = (label, key, title) => { const inp = h('input', { type: 'color', value: key === 'bg' ? '#fff3c4' : '#d64545', 'aria-label': title, onchange: (e) => { style({ [key]: e.target.value }); bar.style.background = e.target.value; } }), bar = h('i', { style: `background:${inp.value}` }); return h('label', { class: 'xb xcolor', title }, h('span', null, label), bar, inp); };
  put($main, h('div', { class: 'top' }, h('h1', null, 'Xcel'), h('span', { id: 'xsaved', class: 'hint' }, X.at ? `Saved ${ago(X.at)}` : 'Saves by itself as you type'),
      btn('Import from Excel', importXcel), btn('Download as Excel', downloadXcel, 'main')),
    h('div', { class: 'xbar', role: 'toolbar', 'aria-label': 'Formatting' }, fontSel, sizeSel, h('span', { class: 'xsep' }),
      tool(h('b', null, 'B'), () => toggle('b'), 'Bold (Ctrl+B)', 'xbold'), tool(h('i', null, 'I'), () => toggle('i'), 'Italic (Ctrl+I)', 'xital'), tool(h('u', null, 'U'), () => toggle('u'), 'Underline (Ctrl+U)', 'xund'), h('span', { class: 'xsep' }),
      colorBtn('A', 'color', 'Font color'), colorBtn('▧', 'bg', 'Fill color'), tool('⌀', () => style({ bg: null }), 'Take off the fill color'), h('span', { class: 'xsep' }),
      tool('⬅', () => style({ align: 'left' }), 'Align left'), tool('↔', () => style({ align: 'center' }), 'Center'), tool('➡', () => style({ align: 'right' }), 'Align right'), h('span', { class: 'xsep' }),
      tool('$', () => style({ fmt: '$' }), 'Show as dollars'), tool('%', () => style({ fmt: '%' }), 'Show as percent'), tool('Σ Sum', autoSum, 'Add up the numbers above'), tool('Clear', clearStyle, 'Take off all styling from the picked boxes', 'xsmall'), h('span', { class: 'xsep' }),
      tool('↶', undo, 'Undo (Ctrl+Z)'), tool('↷', redo, 'Redo (Ctrl+Y)'), h('span', { class: 'grow' }),
      tool('−', () => zoom(-0.1), 'Zoom out'), zoomTxt, tool('+', () => zoom(0.1), 'Zoom in'), tool(X.full ? '⤡ Exit full screen' : '⤢ Full screen', fullScreen, X.full ? 'Exit full screen' : 'Full screen', 'xfs')),
    h('div', { class: 'xfx' }, h('b', { id: 'xref' }, ''), h('input', { id: 'xformula', 'aria-label': 'What is in the picked box', placeholder: 'Type here, or a formula like =SUM(B2:B10)', onkeydown: (e) => { if (e.key === 'Enter') { setRaw(X.sel.r, X.sel.c, e.target.value); move(1, 0); grid().focus(); } if (e.key === 'Escape') { showSel(); grid().focus(); } } })),
    h('div', { id: 'xgrid', class: 'xgrid', tabindex: '0', 'aria-label': 'Spreadsheet', onkeydown: keys, onpaste: paste, oncopy: (e) => copy(e, false), oncut: (e) => copy(e, true) }),
    h('div', { class: 'xtabs' }, X.doc.sheets.map((s, i) => h('button', { type: 'button', class: i === X.cur ? 'on' : '', title: 'Double-click to rename', onclick: () => { commit(); X.cur = i; X.sel = { r: 1, c: 1, r2: 1, c2: 1 }; drawXcel(); }, ondblclick: () => renameTab(i), oncontextmenu: (e) => { e.preventDefault(); tabMenu(i, e.currentTarget); } }, s.name)),
      h('button', { type: 'button', class: 'add', title: 'Add a tab', onclick: addTab }, '+'), h('span', { class: 'grow' }), h('button', { type: 'button', class: 'more', onclick: (e) => tabMenu(X.cur, e.currentTarget) }, 'Tab options ▾')));
  document.body.classList.toggle('xfull', X.full);
  drawGrid(); showSel();
}
const grid = () => document.getElementById('xgrid');
function drawGrid() {
  const g = grid(); if (!g) return; const s = sheet(), e = Calc.evaluate(s.cells), top = g.scrollTop, left = g.scrollLeft;
  const head = h('tr', null, h('th', { class: 'xcorner' }), Array.from({ length: s.cols }, (_, i) => { const c = i + 1; return h('th', { 'data-c': c, onmousedown: (ev) => { if (ev.target.classList.contains('xres')) return; commit(); X.sel = { r: 1, c, r2: s.rows, c2: c }; showSel(); } }, Calc.colName(c), h('i', { class: 'xres', title: 'Drag to change the width', onmousedown: (ev) => resize(ev, c) })); }));
  const rows = Array.from({ length: s.rows }, (_, i) => { const r = i + 1; return h('tr', null, h('th', { onmousedown: () => { commit(); X.sel = { r, c: 1, r2: r, c2: s.cols }; showSel(); } }, r), Array.from({ length: s.cols }, (_, j) => {
    const c = j + 1, k = ref(r, c), cell = s.cells[k]; if (!cell) return h('td', { 'data-r': r, 'data-c': c });
    const v = e.val(k), txt = Calc.show(v, cell, e.money(k)), isNum = typeof v === 'number';
    const st = [cell.b && 'font-weight:700', cell.i && 'font-style:italic', cell.u && 'text-decoration:underline', cell.color && `color:${cell.color}`, cell.bg && `background:${cell.bg}`, cell.size && `font-size:${cell.size}pt`, cell.font && `font-family:${cell.font}`, `text-align:${cell.align || (isNum ? 'right' : 'left')}`].filter(Boolean).join(';');
    const spill = !isNum && !cell.align && txt && c < s.cols && !s.cells[ref(r, c + 1)]?.v;
    return h('td', { 'data-r': r, 'data-c': c, style: st, class: /^#[A-Z]/.test(txt) ? 'xerr' : spill ? 'xspill' : null, title: /^#/.test(txt) ? errText(txt) : null }, txt);
  })); });
  put(g, h('table', { style: `zoom:${X.doc.zoom}` }, h('colgroup', null, h('col', { style: 'width:44px' }), Array.from({ length: s.cols }, (_, i) => h('col', { style: `width:${widthOf(i + 1)}px` }))), head, rows),
    h('div', { class: 'xmore' }, btn('+ 50 rows', () => grow(50, 0), 'small'), btn('+ 5 columns', () => grow(0, 5), 'small')));
  g.scrollTop = top; g.scrollLeft = left;
  const t = g.querySelector('table');
  t.addEventListener('mousedown', (ev) => { const td = ev.target.closest('td'); if (!td || ev.button) return; if (X.edit && td.querySelector('input')) return; commit(); const r = +td.dataset.r, c = +td.dataset.c; X.sel = ev.shiftKey ? { ...X.sel, r2: r, c2: c } : { r, c, r2: r, c2: c }; X.drag = true; showSel(); g.focus({ preventScroll: true }); ev.preventDefault(); });
  t.addEventListener('mouseover', (ev) => { if (!X.drag) return; const td = ev.target.closest('td'); if (td) { X.sel.r2 = +td.dataset.r; X.sel.c2 = +td.dataset.c; showSel(); } });
  t.addEventListener('dblclick', (ev) => { const td = ev.target.closest('td'); if (td) startEdit(null); });
}
addEventListener('mouseup', () => { X.drag = false; });
const errText = (t) => ({ '#DIV/0!': 'Dividing by zero.', '#LOOP!': 'This box uses itself in its own formula.', '#NAME?': 'That formula name is not one Xcel knows. Try SUM, AVERAGE, MIN, MAX, ROUND, ABS, IF or COUNT.', '#VALUE!': 'This adds or multiplies words, not numbers.' })[t] || 'Something in this formula is not right.';
function showSel() {
  const g = grid(); if (!g || !X.sel) return; const b = box();
  g.querySelectorAll('.xsel,.xact').forEach((x) => x.classList.remove('xsel', 'xact'));
  g.querySelectorAll('th.xhi').forEach((x) => x.classList.remove('xhi'));
  for (let r = b.r1; r <= b.r2; r++) for (let c = b.c1; c <= b.c2; c++) g.querySelector(`td[data-r="${r}"][data-c="${c}"]`)?.classList.add('xsel');
  const act = g.querySelector(`td[data-r="${X.sel.r}"][data-c="${X.sel.c}"]`); act?.classList.add('xact');
  for (let c = b.c1; c <= b.c2; c++) g.querySelector(`thead th[data-c="${c}"], tr th[data-c="${c}"]`)?.classList.add('xhi');
  const cell = sheet().cells[ref(X.sel.r, X.sel.c)] || {};
  const name = document.getElementById('xref'); if (name) name.textContent = b.r1 === b.r2 && b.c1 === b.c2 ? ref(X.sel.r, X.sel.c) : `${ref(b.r1, b.c1)}:${ref(b.r2, b.c2)}`;
  const f = document.getElementById('xformula'); if (f && document.activeElement !== f) f.value = cell.v || '';
  const fs = document.querySelector('.xbar select'), ss = document.querySelector('.xbar .xsz'); if (fs) fs.value = cell.font || 'Arial'; if (ss) ss.value = cell.size || 11;
  document.querySelector('.xbold')?.classList.toggle('on', !!cell.b); document.querySelector('.xital')?.classList.toggle('on', !!cell.i); document.querySelector('.xund')?.classList.toggle('on', !!cell.u);
  if (act && !X.drag) { const gr = g.getBoundingClientRect(), ar = act.getBoundingClientRect(); if (ar.bottom > gr.bottom) g.scrollTop += ar.bottom - gr.bottom + 4; if (ar.top < gr.top + 30) g.scrollTop -= gr.top + 30 - ar.top; if (ar.right > gr.right) g.scrollLeft += ar.right - gr.right + 4; if (ar.left < gr.left + 44) g.scrollLeft -= gr.left + 44 - ar.left; }
}
// ---------- Changing things ----------
function snap() { X.undo.push(JSON.stringify(X.doc)); if (X.undo.length > 150) X.undo.shift(); X.redo = []; }
function changed(redraw = true) { X.dirty = true; clearTimeout(X.saveT); X.saveT = setTimeout(saveXcel, 700); const el = document.getElementById('xsaved'); if (el) el.textContent = 'Saving…'; if (redraw) { drawGrid(); showSel(); } }
async function saveXcel() {
  clearTimeout(X.saveT); if (!X.dirty) return; X.dirty = false;
  try { const r = await api('PUT', '/xcel', { doc: X.doc }); X.at = r.at; const el = document.getElementById('xsaved'); if (el) el.textContent = 'Saved'; }
  catch (e) { X.dirty = true; const el = document.getElementById('xsaved'); if (el) el.textContent = 'Not saved yet. Trying again…'; X.saveT = setTimeout(saveXcel, 5000); toast(e.message, true); }
}
addEventListener('pagehide', () => { if (X.dirty) fetch('/api/xcel', { method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ doc: X.doc }) }); });
addEventListener('hashchange', () => { if (X.dirty) saveXcel(); if (location.hash !== '#xcel') document.body.classList.remove('xfull'); });
function setRaw(r, c, v, keep) {
  const s = sheet(), k = ref(r, c), old = s.cells[k]?.v || ''; if (old === v) return;
  if (!keep) snap(); const cell = { ...(s.cells[k] || {}) }; if (v) cell.v = v; else delete cell.v;
  if (Object.keys(cell).length) s.cells[k] = cell; else delete s.cells[k]; changed();
}
function style(p) {
  snap(); const s = sheet();
  each((r, c, k) => { const cell = { ...(s.cells[k] || {}), ...p }; for (const x in cell) if (cell[x] == null || cell[x] === false) delete cell[x]; if (Object.keys(cell).length) s.cells[k] = cell; else delete s.cells[k]; });
  changed(); grid().focus({ preventScroll: true });
}
function toggle(key) { const on = !sheet().cells[ref(X.sel.r, X.sel.c)]?.[key]; style({ [key]: on ? 1 : null }); }
function clearStyle() { snap(); const s = sheet(); each((r, c, k) => { if (s.cells[k]?.v) s.cells[k] = { v: s.cells[k].v }; else delete s.cells[k]; }); changed(); }
function clearVals() { snap(); const s = sheet(); each((r, c, k) => { const cell = s.cells[k]; if (!cell) return; delete cell.v; if (!Object.keys(cell).length) delete s.cells[k]; }); changed(); }
function undo() { if (!X.undo.length) return toast('Nothing to undo.'); X.redo.push(JSON.stringify(X.doc)); X.doc = JSON.parse(X.undo.pop()); X.cur = Math.min(X.cur, X.doc.sheets.length - 1); changed(false); drawXcel(); }
function redo() { if (!X.redo.length) return toast('Nothing to redo.'); X.undo.push(JSON.stringify(X.doc)); X.doc = JSON.parse(X.redo.pop()); X.cur = Math.min(X.cur, X.doc.sheets.length - 1); changed(false); drawXcel(); }
function zoom(d) { X.doc.zoom = Math.round(Math.min(2, Math.max(0.5, X.doc.zoom + d)) * 10) / 10; const z = document.querySelector('.xz'); if (z) z.textContent = Math.round(X.doc.zoom * 100) + '%'; changed(); }
function fullScreen() { X.full = !X.full; drawXcel(); grid().focus(); }
function grow(rows, cols) { snap(); const s = sheet(); s.rows = Math.min(2000, s.rows + rows); s.cols = Math.min(52, s.cols + cols); changed(); if (rows) { const g = grid(); g.scrollTop = g.scrollHeight; } }
function resize(ev, c) {
  ev.preventDefault(); ev.stopPropagation(); const x0 = ev.clientX, w0 = widthOf(c), col = grid().querySelectorAll('col')[c]; let w = w0, moved = false;
  const mv = (m) => { if (!moved) { snap(); moved = true; } w = Math.max(30, Math.min(800, Math.round(w0 + (m.clientX - x0) / X.doc.zoom))); col.style.width = w + 'px'; };
  const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); if (moved) { sheet().widths[Calc.colName(c)] = w; changed(); } };
  addEventListener('mousemove', mv); addEventListener('mouseup', up);
}
function autoSum() {
  const s = sheet(), e = Calc.evaluate(s.cells), b = box();
  let r = X.sel.r, c = X.sel.c, from;
  if (b.r2 > b.r1 && b.c1 === b.c2) { r = b.r2 + 1; from = b.r1; }
  else { let y = r - 1; while (y >= 1 && typeof e.val(ref(y, c)) !== 'number') y--; const end = y; while (y >= 1 && typeof e.val(ref(y, c)) === 'number') y--; if (end < 1) return toast('Put some numbers above this box first, then press Σ Sum.', true); from = y + 1; setRaw(r, c, `=SUM(${ref(from, c)}:${ref(end, c)})`); X.sel = { r, c, r2: r, c2: c }; return showSel(); }
  if (r > s.rows) s.rows = r; setRaw(r, c, `=SUM(${ref(from, c)}:${ref(r - 1, c)})`); X.sel = { r, c, r2: r, c2: c }; showSel();
}
// ---------- Typing ----------
function startEdit(first) {
  const g = grid(), td = g.querySelector(`td[data-r="${X.sel.r}"][data-c="${X.sel.c}"]`); if (!td) return;
  const raw = sheet().cells[ref(X.sel.r, X.sel.c)]?.v || '', inp = h('input', { class: 'xedit', value: first ?? raw, 'aria-label': `Edit ${ref(X.sel.r, X.sel.c)}` });
  X.edit = { r: X.sel.r, c: X.sel.c, inp }; put(td, inp); inp.focus(); if (first == null) inp.setSelectionRange(inp.value.length, inp.value.length);
  const f = document.getElementById('xformula'); inp.addEventListener('input', () => { if (f) f.value = inp.value; });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(); move(e.shiftKey ? -1 : 1, 0); grid().focus({ preventScroll: true }); }
    else if (e.key === 'Tab') { e.preventDefault(); commit(); move(0, e.shiftKey ? -1 : 1); grid().focus({ preventScroll: true }); }
    else if (e.key === 'Escape') { e.preventDefault(); X.edit = null; drawGrid(); showSel(); grid().focus({ preventScroll: true }); }
    e.stopPropagation();
  });
  inp.addEventListener('blur', () => setTimeout(() => { if (X.edit?.inp === inp) commit(); }, 0));
}
function commit() { const e = X.edit; if (!e) return; X.edit = null; const v = e.inp.value.trim() === '' ? '' : e.inp.value; if (v !== (sheet().cells[ref(e.r, e.c)]?.v || '')) setRaw(e.r, e.c, v); else { drawGrid(); showSel(); } }
function move(dr, dc, extend) {
  const s = sheet(); if (extend) { X.sel.r2 = Math.min(s.rows, Math.max(1, X.sel.r2 + dr)); X.sel.c2 = Math.min(s.cols, Math.max(1, X.sel.c2 + dc)); }
  else { const r = Math.min(s.rows, Math.max(1, X.sel.r + dr)), c = Math.min(s.cols, Math.max(1, X.sel.c + dc)); X.sel = { r, c, r2: r, c2: c }; }
  showSel();
}
function keys(e) {
  if (X.edit || e.target.id !== 'xgrid') return; const mod = e.ctrlKey || e.metaKey, k = e.key;
  if (mod && /^[biu]$/i.test(k)) { e.preventDefault(); return toggle(k.toLowerCase()); }
  if (mod && /^z$/i.test(k)) { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
  if (mod && /^y$/i.test(k)) { e.preventDefault(); return redo(); }
  if (mod && /^a$/i.test(k)) { e.preventDefault(); X.sel = { r: 1, c: 1, r2: sheet().rows, c2: sheet().cols }; return showSel(); }
  const arrows = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
  if (arrows[k]) { e.preventDefault(); return move(...arrows[k], e.shiftKey); }
  if (k === 'Enter') { e.preventDefault(); return e.shiftKey ? move(-1, 0) : startEdit(null); }
  if (k === 'F2') { e.preventDefault(); return startEdit(null); }
  if (k === 'Tab') { e.preventDefault(); return move(0, e.shiftKey ? -1 : 1); }
  if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); return clearVals(); }
  if (k === 'Escape' && X.full) { e.preventDefault(); return fullScreen(); }
  if (!mod && !e.altKey && k.length === 1) { e.preventDefault(); startEdit(k); }
}
function copy(e, cut) {
  if (X.edit) return; e.preventDefault(); const b = box(), s = sheet(), out = [];
  for (let r = b.r1; r <= b.r2; r++) { const row = []; for (let c = b.c1; c <= b.c2; c++) row.push(String(s.cells[ref(r, c)]?.v || '').replace(/[\t\n]/g, ' ')); out.push(row.join('\t')); }
  e.clipboardData.setData('text/plain', out.join('\n')); if (cut) clearVals();
}
function paste(e) {
  if (X.edit) return; const t = e.clipboardData.getData('text/plain'); if (!t) return; e.preventDefault();
  const rows = t.replace(/\r/g, '').replace(/\n$/, '').split('\n').map((l) => l.split('\t')), s = sheet(); snap();
  rows.forEach((row, y) => row.forEach((v, x) => { const r = X.sel.r + y, c = X.sel.c + x; if (r > 2000 || c > 52) return; s.rows = Math.max(s.rows, r); s.cols = Math.max(s.cols, c); const k = ref(r, c), cell = { ...(s.cells[k] || {}) }; if (v.trim()) cell.v = v; else delete cell.v; if (Object.keys(cell).length) s.cells[k] = cell; else delete s.cells[k]; }));
  X.sel = { r: X.sel.r, c: X.sel.c, r2: X.sel.r + rows.length - 1, c2: X.sel.c + Math.max(...rows.map((r) => r.length)) - 1 }; changed();
}
// ---------- Tabs ----------
function addTab() { commit(); snap(); const n = X.doc.sheets.length + 1; let name = `Sheet ${n}`, i = n; while (X.doc.sheets.some((s) => s.name.toLowerCase() === name.toLowerCase())) name = `Sheet ${++i}`; X.doc.sheets.push({ id: 's' + Date.now().toString(36), name, cells: {}, widths: {}, rows: 60, cols: 20 }); X.cur = X.doc.sheets.length - 1; X.sel = { r: 1, c: 1, r2: 1, c2: 1 }; changed(false); drawXcel(); }
function renameTab(i) {
  const inp = h('input', { value: X.doc.sheets[i].name, maxlength: 31, 'aria-label': 'Tab name' });
  const close = modal('Rename tab', h('label', { class: 'f' }, 'Name', inp), h('div', { class: 'row end' }, btn('Cancel', () => close()), btn('Save', () => { const v = inp.value.replace(/[[\]:*?/\\]/g, '').trim(); if (!v) return toast('Type a name.', true); if (X.doc.sheets.some((s, j) => j !== i && s.name.toLowerCase() === v.toLowerCase())) return toast('Another tab has that name.', true); snap(); X.doc.sheets[i].name = v; close(); changed(false); drawXcel(); }, 'main')));
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.closest('.modal').querySelector('button.main').click(); }); inp.select();
}
function tabMenu(i, at) {
  popMenu(at, `Options for ${X.doc.sheets[i].name}`, (show, close) => show(
    menuItem('Rename tab', () => { close(); renameTab(i); }, { class: 'opt', 'data-i': 'pencil' }),
    menuItem('Download this tab as Excel', tryDo(async () => { close(); await saveXcel(); location.href = `/api/xcel/download?sheet=${encodeURIComponent(X.doc.sheets[i].id)}`; }), { class: 'opt', 'data-i': 'doc' }),
    menuItem('Delete tab', () => { close(); if (X.doc.sheets.length === 1) return toast('Keep at least one tab.', true); const name = X.doc.sheets[i].name; snap(); X.doc.sheets.splice(i, 1); X.cur = Math.max(0, Math.min(X.cur, X.doc.sheets.length - 1)); changed(false); drawXcel(); toast(`Deleted “${name}”. Press ↶ to bring it back.`); }, { class: 'opt red', 'data-i': 'trash' })));
}
// ---------- Files ----------
async function downloadXcel() { commit(); await saveXcel(); location.href = '/api/xcel/download'; }
function importXcel() {
  const pick = h('input', { type: 'file', accept: '.xlsx,.csv', hidden: true });
  pick.addEventListener('change', tryDo(async () => {
    const f = pick.files[0]; if (!f) return; if (f.size > 15e6) throw new Error('That file is too big. Keep it under 15 MB.');
    const body = /\.csv$/i.test(f.name) ? { text: await f.text(), name: f.name } : { file: (await b64(f)).split(',')[1], name: f.name };
    const { sheet: s } = await api('POST', '/xcel/import', body); snap();
    let name = s.name, n = 2; while (X.doc.sheets.some((x) => x.name.toLowerCase() === name.toLowerCase())) name = `${s.name.slice(0, 27)} ${n++}`; s.name = name;
    X.doc.sheets.push(s); X.cur = X.doc.sheets.length - 1; X.sel = { r: 1, c: 1, r2: 1, c2: 1 }; changed(false); drawXcel(); toast(`Brought in “${name}” as a new tab. Words and numbers came in; colors and formulas did not.`);
  }));
  document.body.append(pick); pick.click(); setTimeout(() => pick.remove(), 60000);
}
