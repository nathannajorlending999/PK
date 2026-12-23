// PK CRM. Lives beside the dialer: the PK CRM button opens it, Back to Dialer leaves it.
// Uses the same helpers as app.js (h, put, api, btn, modal, popMenu, talkParts and the rest).
function crmNav() {
  put($nav, h('div', { class: 'logo' }, logo('mark', { alt: '' }), logo('word', { alt: 'PK' })), h('div', { class: 'crmtag' }, 'CRM'),
    Object.entries(myCrm()).map(([k, t]) => h('a', { href: '#' + k, class: (k === S.page ? 'on' : '') + (k === 'add' ? ' addcrm' : ''), 'aria-current': k === S.page ? 'page' : null }, icon(k), t)),
    h('div', { class: 'low' }, h('button', { type: 'button', class: 'crmbtn back', onclick: () => { S.crm = false; location.hash = 'dialer'; } }, icon('back'), 'Back to Dialer'),
      h('button', { type: 'button', class: 'mode', role: 'switch', 'aria-checked': String(isDark()), onclick: () => setDark(!isDark()) }, icon('moon'), 'Dark Mode', h('span', { class: 'sw', 'aria-hidden': 'true' })),
      h('div', { class: 'foot' }, S.me && !S.me.owner ? [S.me.name, ' · ', signOut()] : [S.settings.demo ? 'Practice mode' : S.settings.provider === 'signalwire' ? 'SignalWire connected' : 'Twilio connected', S.me?.team && [' · ', signOut()]])));
}
const fullName = (r) => [r.first, r.last].filter(Boolean).join(' ') || 'No name';

// ---------- Pipeline ----------
// One tab per stage. Click a tab to see its clients in a list. Tabs can be renamed, reordered, colored, added and deleted (only in PK).
const B = { q: '', data: null, undoT: null, req: 0, per: 50, grp: '', key: null, sort: 'created-new', picked: new Map() };
try { B.key = localStorage.getItem('crmTab'); } catch {}
views.pipeline = async () => {
  const search = h('input', { type: 'search', value: B.q, placeholder: 'Search name, phone or email', 'aria-label': 'Search the pipeline', style: 'max-width:320px', oninput: (e) => { B.q = e.target.value; B.per = 50; clearTimeout(search.t); search.t = setTimeout(() => loadBoard().catch((x) => toast(x.message, true)), 250); } });
  put($main, heading('Pipeline', btn('+ Add client', () => { location.hash = 'add'; }, 'main')),
    h('div', { id: 'ptabs', class: 'tabs', role: 'group', 'aria-label': 'Stages' }),
    h('div', { class: 'row', style: 'margin-bottom:14px' }, search, h('div', { class: 'crmseg', role: 'group', 'aria-label': 'Show' }, [['', 'Everyone'], ['responded', 'Texted back']].map(([k, t]) => h('button', { type: 'button', class: B.grp === k ? 'on' : '', 'aria-pressed': String(B.grp === k), onclick: tryDo(async (e) => { B.grp = k; B.per = 50; e.currentTarget.parentNode.querySelectorAll('button').forEach((x) => { x.classList.toggle('on', x === e.currentTarget); x.setAttribute('aria-pressed', String(x === e.currentTarget)); }); await loadBoard(); }) }, t))), h('div', { class: 'grow' }), h('div', { id: 'ppick', class: 'row' })),
    h('div', { id: 'plist' }, h('p', { class: 'hint' }, 'Loading your pipeline…')));
  await loadBoard();
};
async function loadBoard() {
  const mine = ++B.req, d = await api('GET', `/crm/list?key=${encodeURIComponent(B.key || '')}&grp=${B.grp}&q=${encodeURIComponent(B.q)}&sort=${B.sort}&per=${B.per}`); if (mine !== B.req || S.page !== 'pipeline') return;
  B.data = d; B.key = d.key; try { localStorage.setItem('crmTab', d.key || ''); } catch {} drawBoard();
}
const visible = () => B.data.cols.filter((c) => !c.hidden);
const plain = (cols) => cols.map(({ key, name, hidden, local, color }) => ({ key, name, hidden, local, color }));
async function saveCols(cols, undoText, before) {
  await api('PUT', '/crm/board', { cols: plain(cols) }); await loadBoard();
  if (undoText) showUndo(undoText, before);
}
function showUndo(text, before) {
  clearTimeout(B.undoT); document.getElementById('crmundo')?.remove();
  const bar = h('div', { id: 'crmundo', class: 'crmundo', role: 'status' }, h('span', null, text), btn('Undo', async () => { bar.remove(); clearTimeout(B.undoT); await saveCols(before); toast('Put back.'); }, 'small'));
  document.body.append(bar); B.undoT = setTimeout(() => bar.remove(), 30000);
}
const dot = (c) => c && h('i', { class: 'tdot', style: `background:${c}`, 'aria-hidden': 'true' });
function drawBoard() {
  const d = B.data, here = d.cols.find((c) => c.key === d.key);
  put(document.getElementById('ptabs'), visible().map((c) => { const tc = tabColor(c.color); return h('button', { type: 'button', class: 'box' + (tc ? ' tinted' : '') + (c.key === d.key ? ' on' : ''), style: tc ? `--tc:${tc}` : null, 'aria-pressed': String(c.key === d.key), onclick: tryDo(async () => { B.key = c.key; B.per = 50; B.picked.clear(); await loadBoard(); }) }, c.name, h('span', null, (c.n || 0).toLocaleString())); }),
    h('button', { type: 'button', class: 'edit', onclick: () => editStageTabs() }, icon('pencil'), 'Edit tabs'));
  drawPicked();
  const box = document.getElementById('plist'); if (!box) return;
  if (!here) return put(box, h('div', { class: 'card wait' }, h('h2', null, 'No tabs yet'), h('p', null, 'Press Edit tabs to add one.')));
  const can = d.rows.filter((r) => !r.dnc && r.phone), all = h('input', { type: 'checkbox', 'aria-label': 'Pick everyone shown', checked: can.length > 0 && can.every((r) => B.picked.has(r.id)), onchange: (e) => { can.forEach((r) => (e.target.checked ? B.picked.set(r.id, r) : B.picked.delete(r.id))); drawBoard(); } });
  const th = (t, a, b2) => { const on = B.sort === a || B.sort === b2, first = B.sort === a, hi = /-high$|^contact-new$|^created-new$/.test(a); return h('th', { class: /^(cash|value|loan|credit)/.test(a) ? 'money' : null }, h('button', { type: 'button', class: 'sort' + (on ? ' on' : ''), onclick: tryDo(async () => { B.sort = on && first && b2 ? b2 : a; await loadBoard(); }) }, t, h('span', { 'aria-hidden': 'true' }, on ? (first === hi ? ' ▼' : ' ▲') : ' ↕'))); };
  const cash = (v) => h('td', { class: 'num money' }, v ? money(v) : h('span', { class: 'hint' }, '—'));
  put(box, d.rows.length ? h('div', { class: 'card scroll' }, h('table', null,
    h('tr', null, h('th', null, all), th('Name', 'name'), h('th', null, 'Phone'), th('Last contact', 'contact-new', 'contact-old'), th('Date created', 'created-new', 'created-old'), th('Time zone', 'zone-early', 'zone-late'), h('th', { class: 'addrcol' }, 'Address'), th('Cash out', 'cash-high', 'cash-low'), th('Est. value', 'value-high', 'value-low'), th('Current loan', 'loan-high', 'loan-low'), th('Credit', 'credit-high', 'credit-low'), h('th', null, h('span', { class: 'sr' }, 'Options'))),
    d.rows.map((r) => { const ok = !r.dnc && r.phone;
      return h('tr', { class: 'person' + (panel?.id === r.id && !panel.side ? ' sel' : ''), 'data-id': String(r.id), onclick: (e) => { if (!e.target.closest('input,button,a') && !String(getSelection())) crmOpen(r, d.key); } },
        h('td', null, h('input', { type: 'checkbox', disabled: !ok, checked: B.picked.has(r.id), 'aria-label': `Pick ${fullName(r)}`, onchange: (e) => { e.target.checked ? B.picked.set(r.id, r) : B.picked.delete(r.id); drawPicked(); } })),
        h('td', null, h('button', { type: 'button', class: 'name', onclick: () => crmOpen(r, d.key) }, fullName(r)), r.grp === 'responded' && h('span', { class: 'pill warn', style: 'margin-left:6px' }, 'Texted back'), r.email && h('span', { class: 'hint' }, r.email), r.dnc ? h('div', { style: 'margin-top:3px' }, h('span', { class: 'pill bad' }, 'Do not call')) : !r.phone && h('div', { style: 'margin-top:3px' }, h('span', { class: 'pill' }, 'No phone'))),
        h('td', { class: 'num' }, tel(r.phone)),
        h('td', { class: 'num' }, r.last_contact ? [day(r.last_contact), h('span', { class: 'hint' }, since(r.last_contact))] : h('span', { class: 'hint' }, 'Never')),
        h('td', { class: 'num' }, r.created_at ? [day(r.created_at), h('span', { class: 'hint' }, since(r.created_at))] : h('span', { class: 'hint' }, '—')),
        h('td', null, zoneName(r.zone), r.zone && h('span', { class: 'hint num' }, timeThere(r.zone.split('|')) + ' now')),
        h('td', { class: 'addr' }, r.addr ? [h('span', null, r.addr.split(', ')[0]), h('span', { class: 'hint' }, r.addr.split(', ').slice(1).join(', '))] : [r.city, r.state].filter(Boolean).join(', ') || h('span', { class: 'hint' }, '—')),
        cash(r.amt_cash), cash(r.amt_value), cash(r.amt_loan), h('td', { class: 'num money' }, r.amt_credit || h('span', { class: 'hint' }, '—')),
        h('td', null, h('button', { type: 'button', class: 'dots', 'aria-label': `Options for ${r.first || 'this client'}`, 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: (e) => stageMenu([r], e.currentTarget) }, h('i'), h('i'), h('i'))));
    })),
    d.total > d.rows.length && h('div', { class: 'row', style: 'margin-top:12px;justify-content:center' }, btn(`Show more (${(d.total - d.rows.length).toLocaleString()} left)`, async () => { B.per += 100; await loadBoard(); }, 'small'))) :
    h('div', { class: 'card wait' }, h('h2', null, B.q ? 'Nobody matches that search' : `Nobody in ${here.name}${B.grp ? ' with that filter' : ''}`), h('p', null, B.q || B.grp ? 'Clear the search or pick Everyone to see more.' : 'Move someone here with the ⋮ next to their name on another tab.')));
}
function drawPicked() {
  const el = document.getElementById('ppick'); if (!el) return; const n = B.picked.size, here = B.data.cols.find((c) => c.key === B.data.key);
  put(el, n ? [h('span', null, `${n.toLocaleString()} picked`), btn('Move to', (e) => stageMenu([...B.picked.values()], e.currentTarget || e.target), 'soft', { 'aria-haspopup': 'menu', 'aria-expanded': 'false' }), btn('Text them', () => textPeople([...B.picked.values()]), ''), btn(`Call ${plural(n, 'person', 'people')}`, () => { C.picked.clear(); B.picked.forEach((r) => C.picked.set(r.id, r)); S.target = 'picked'; S.crm = false; location.hash = 'dialer'; }, 'main'), btn('Set campaign', () => setCampaign([...B.picked.values()], async () => { B.picked.clear(); await loadBoard(); })), btn('Clear', () => { B.picked.clear(); drawBoard(); }, 'link')]
    : here && [btn(`Text this tab (${(here.n || 0).toLocaleString()})`, () => textColumn(here), '', { disabled: !here.n }), btn(`Call this tab (${(here.n || 0).toLocaleString()})`, () => callColumn(here), 'main', { disabled: !here.n })]);
}
function stageMenu(list, at) {
  const here = B.data.key;
  popMenu(at, list.length > 1 ? `Move ${list.length} people` : `Options for ${list[0].first || 'this client'}`, (show, close) => show(
    h('div', { class: 'hint', style: 'padding:6px 12px;font-weight:700' }, list.length > 1 ? `Move ${list.length} people to` : 'Move to'),
    visible().map((c) => menuItem(c.name, tryDo(async () => { close(); await moveTo(list, c); }), { class: 'opt', disabled: c.key === here && list.length === 1 }, dot(c.color))),
    list.length === 1 && [h('hr'), menuItem('Create Mismo File', tryDo(() => { close(); return toLendingPad(list[0]); }), { class: 'opt', 'data-i': 'doc' })]));
}
async function moveTo(list, c) {
  if (list.length === 1) { await api('POST', '/crm/move', { id: list[0].id, key: c.key }); toast(`Moved to ${c.name}.`); }
  else { const r = await api('POST', '/crm/move-many', { ids: list.map((x) => x.id), key: c.key }); toast(r.failed ? `Moved ${r.moved}. ${r.failed} could not move. ${r.why}` : `Moved ${plural(r.moved, 'person', 'people')} to ${c.name}.`, !!r.failed); B.picked.clear(); }
  await loadBoard(); if (list.some((x) => document.querySelector('.crmpanel')?.dataset.id === String(x.id))) document.dispatchEvent(new Event('crmmoved'));
}
// Ten neon colors for the Pipeline tabs. Colors picked before these show as the nearest one.
const COLORS = ['#ff1f4b', '#ff6a00', '#ffe600', '#c6ff00', '#39ff14', '#00ffa3', '#5ce1ff', '#2d7bff', '#b026ff', '#ff2fd6'];
const TABNAME = { '#ff1f4b': 'Red', '#ff6a00': 'Orange', '#ffe600': 'Yellow', '#c6ff00': 'Lime', '#39ff14': 'Green', '#00ffa3': 'Mint', '#5ce1ff': 'Baby blue', '#2d7bff': 'Blue', '#b026ff': 'Purple', '#ff2fd6': 'Pink' };
const OLDTAB = { '#0ed1f5': '#5ce1ff', '#d64545': '#ff1f4b', '#d5b03c': '#ffe600', '#1f9d55': '#39ff14', '#3b82f6': '#2d7bff', '#7c5cd6': '#b026ff', '#9aa0aa': null };
const tabColor = (c) => (c && c in OLDTAB ? OLDTAB[c] : c || null);
function editStageTabs() {
  const before = plain(B.data.cols); let cols = B.data.cols.map((c) => ({ ...c }));
  const list = h('div', { class: 'etabs' }), shelf = h('div'), err = h('div');
  const draw = () => {
    put(list, cols.filter((c) => !c.hidden).map((c) => {
      const row = h('div', { class: 'etab', draggable: 'true', 'data-key': c.key,
        ondragstart: (e) => { e.dataTransfer.setData('text/tab', c.key); row.classList.add('lift'); }, ondragend: () => row.classList.remove('lift'),
        ondragover: (e) => { if ([...e.dataTransfer.types].includes('text/tab')) { e.preventDefault(); row.classList.add('over'); } }, ondragleave: () => row.classList.remove('over'),
        ondrop: (e) => { e.preventDefault(); row.classList.remove('over'); const k = e.dataTransfer.getData('text/tab'); if (!k || k === c.key) return; const a = cols.findIndex((x) => x.key === k), [m] = cols.splice(a, 1); cols.splice(cols.findIndex((x) => x.key === c.key), 0, m); draw(); } },
        h('span', { class: 'cgrip', title: 'Drag to change the order', 'aria-hidden': 'true' }, '⋮⋮'),
        h('input', { value: c.name, maxlength: 40, 'aria-label': `Name for ${c.name}`, oninput: (e) => { c.name = e.target.value; } }),
        h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': `Color for ${c.name}` }, [null, ...COLORS].map((x) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(tabColor(c.color) === x), 'aria-label': x ? TABNAME[x] : 'No color', title: x ? TABNAME[x] : 'No color', class: 'sw' + (x ? '' : ' none') + (tabColor(c.color) === x ? ' on' : ''), style: x ? `background:${x}` : null, onclick: () => { c.color = x; draw(); } }))),
        h('div', { class: 'row', style: 'gap:4px' }, btn('↑', () => { const i = cols.indexOf(c), j = cols.slice(0, i).map((x, n) => [x, n]).filter(([x]) => !x.hidden).pop()?.[1]; if (j == null) return; [cols[i], cols[j]] = [cols[j], cols[i]]; draw(); }, 'small', { 'aria-label': `Move ${c.name} up` }), c.key !== 'none' && btn('Delete', () => { if (!before.some((b) => b.key === c.key)) cols = cols.filter((x) => x !== c); else c.hidden = true; draw(); }, 'small del')));
      return row;
    }));
    const gone = cols.filter((c) => c.hidden && c.key !== 'none');
    put(shelf, gone.length > 0 && [h('p', { class: 'hint', style: 'margin:12px 0 6px' }, 'Deleted tabs you can bring back:'), h('div', { class: 'row', style: 'flex-wrap:wrap;gap:6px' }, gone.map((c) => btn(`+ ${c.name}`, () => { c.hidden = false; draw(); }, 'small')))]);
  };
  draw();
  const close = modal('Edit tabs', h('p', { class: 'hint' }, 'Drag ⋮⋮ (or press ↑) to change the order. Type to rename. Pick a color. Clients in a deleted tab show under the first tab until you bring it back or move them.'), list,
    h('div', { style: 'border-top:1px solid var(--line);padding-top:10px;margin-top:4px' }, btn('+ Add a tab', async () => { const { key } = await api('POST', '/crm/column'); cols.push({ key, name: 'New tab', hidden: false, local: true, color: null }); draw(); list.querySelector(`[data-key="${key}"] input`)?.select(); }, 'small')), shelf, err,
    h('div', { class: 'row end', style: 'margin-top:14px' }, btn('Cancel', () => close()), btn('Save', async () => {
      if (cols.some((c) => !c.hidden && !String(c.name).trim())) return put(err, h('div', { class: 'msg' }, 'Every tab needs a name.'));
      const removed = before.filter((b) => !b.hidden && !cols.some((c) => c.key === b.key && !c.hidden)).map((b) => b.name);
      close(); await saveCols(cols.map((c) => ({ ...c, name: String(c.name).trim() })), removed.length ? `Deleted ${removed.map((x) => `“${x}”`).join(', ')}.` : null, before); if (!removed.length) toast('Tabs saved.');
    }, 'main')));
}

// ---------- Client panel ----------
let panel = null;
// side: no conversation column and no dark cover, so Messages stays usable beside it.
function crmOpen(r, key, side2 = false) {
  panel?.close();
  const shade = null, side = h('div', { class: 'crmpanel' + (side2 ? ' side' : ''), role: 'dialog', 'aria-modal': 'false', 'aria-label': fullName(r), 'data-id': String(r.id), onkeydown: (e) => { if (e.key === 'Escape' && !e.target.closest('.emoji')) close(); } });
  const left = h('section', { class: 'pleft' }, h('p', { class: 'hint' }, 'Loading…')), right = h('section', { class: 'pright' }), mid = !side2 && h('section', { class: 'pmid' }, h('h2', null, 'Conversation'), ...talkParts(r));
  const mark = (id) => document.querySelectorAll('tr.person').forEach((t) => t.classList.toggle('sel', !!id && t.dataset.id === String(id))); if (!side2) mark(r.id);
  const before = document.activeElement, close = () => { if (!side2 && panel?.id === r.id) mark(null); side.parentElement?.classList.remove('withside'); side.remove(); shade && shade.remove(); document.removeEventListener('crmmoved', reload); document.body.classList.remove('withpanel'); if (panel?.close === close) panel = null; if (!side2 && before?.isConnected && !panel) before.focus?.(); };
  put(side, h('button', { type: 'button', class: 'small pclose', onclick: () => { if (side2) M.noSide = true; close(); } }, '✕ Close'), left, mid, right);
  const inb = side2 && document.querySelector('.inb'); if (inb) { inb.append(side); inb.classList.add('withside'); } else document.body.append(...[shade, side].filter(Boolean)); panel = { close, id: r.id, side: side2 }; if (side2) document.body.classList.add('withpanel');
  const reload = () => draw().catch(() => {}); document.addEventListener('crmmoved', reload);
  const draw = async () => {
    const d = await api('GET', `/clients/${r.id}/info`), f = d.fields; if (d.form.phone) r.phone = '+1' + d.form.phone.replace(/\D/g, '');
    const cols = B.data?.cols || (await api('GET', '/crm/list?per=25')).cols;
    const here = cols.find((c) => c.local && !c.hidden && c.name.toLowerCase() === d.stage.trim().toLowerCase()) || cols.find((c) => c.key === 'none');
    const stage = h('select', { 'aria-label': 'Stage', onchange: tryDo(async (e) => { const c = cols.find((x) => x.key === e.target.value), was = here?.key || ''; try { await api('POST', '/crm/move', { id: r.id, key: c.key }); } catch (x) { e.target.value = was; throw x; } toast(`Moved to ${c.name}.`); if (S.page === 'pipeline') await loadBoard(); await draw(); }) },
      !here && h('option', { value: '' }, d.stage || 'No stage'), cols.filter((c) => !c.hidden).map((c) => h('option', { value: c.key, selected: here?.key === c.key }, c.name)));
    const row = (k, v) => [h('dt', null, k), h('dd', { class: v ? '' : 'none' }, v || '—')];
    put(left, h('div', { class: 'phd' }, h('h2', null, fullName(d)), h('div', { class: 'hint' }, tel(r.phone) || 'No phone'), d.fields.email && h('div', { class: 'hint' }, d.fields.email)),
      d.dnc && h('div', { class: 'msg' }, 'This person is on do not call.'),
      h('div', { class: 'prow' }, h('div', { class: 'chips' }, d.grp === 'responded' && h('span', { class: 'chip hot' }, 'Texted back'), d.tags.slice(0, 4).map((t) => h('span', { class: 'chip' }, t)))),
      h('div', { class: 'pact' }, btn('Call', () => openCall({ ...r, first: d.first || r.first, last: d.last || r.last }), 'main', { disabled: !r.phone || d.dnc }), btn('Text', () => (mid || document).querySelector(mid ? 'textarea' : '.mtalk textarea')?.focus(), '', { disabled: !d.talk }), btn('Email', () => { if (f.email) location.href = 'mailto:' + f.email; else toast('No email on file.', true); }, '', { disabled: !f.email })),
      h('div', { class: 'pinfo' },
        h('div', { class: 'psec' }, h('h4', null, 'Contact', btn('Edit', () => openClient({ ...r, full: true, edit: true }), 'link')), h('dl', null, row('First name', d.first), row('Last name', d.last), row('Birthdate', f.birthday ? birth(f.birthday) : ''), row('Marital status', f.marital), row('Address', f.address))),
        h('div', { class: 'psec' }, h('h4', null, 'Loan', btn('Edit', () => openClient({ ...r, full: true, edit: true }), 'link')), h('dl', null, row('Looking for', f.purpose && String(f.purpose).replace(/_/g, ' ')), row('Amount', money(f.cashOut)), row('Home value', money(f.homeValue)), row('Owes', money(f.loan)), row('Credit', f.credit))),
        h('div', { class: 'psec' }, h('h4', null, 'Other details'), h('dl', null, row('Lead source', f.source), Object.entries(d.extra).filter(([k, v]) => v && k !== 'Stage' && k !== 'Tags').map(([k, v]) => row(k, v))))));
    put(right, assistBox(r), campaignBox(r, d, f, draw),
      notesBox(r, d), h('div', { class: 'pbox' }, h('h4', null, 'Activity'),
        h('label', { class: 'act' }, h('span', null, 'Stage'), stage),
        h('div', { class: 'hint', style: 'margin-top:8px' }, `Last contact: ${d.last_contact ? `${day(d.last_contact)} (${since(d.last_contact).toLowerCase()})` : 'Never'}`)),
      h('div', { class: 'pbox' }, h('h4', null, 'Quick moves'), btn('Create Mismo File', () => toLendingPad(r), 'small wide'), btn('Do not call', () => askDnc(r, draw), 'small wide del', { disabled: d.dnc })));
  };
  draw().catch((e) => put(left, h('div', { class: 'msg' }, `Could not load their details. ${e.message}`)));
  setTimeout(() => side.querySelector('.pclose')?.focus(), 0);
}
// Quick Campaigns: the one they are on, and putting them on another.
const allCamps = () => api('GET', '/qcamps').then((x) => x.list).catch(() => []);
const campOptions = (list, first) => [h('option', { value: '' }, list.length ? first : 'No campaigns yet'), list.map((c) => h('option', { value: c.id }, `${c.name} (${plural(c.steps.length, 'day')})${c.paused ? ', paused' : ''}`))];
async function addQuick(id, ids, name) {
  const r = await api('POST', `/qcamps/${id}/people`, { ids }), skip = [r.already && `${r.already} already on it`, r.dnc && `${r.dnc} on do not call`, r.nophone && `${r.nophone} with no phone`].filter(Boolean);
  toast(`${plural(r.added, 'person is', 'people are')} on ${name} now.${skip.length ? ` Skipped ${skip.join(', ')}.` : ''}`, !r.added);
}
function campaignBox(r, d, f, redraw) {
  const pick = h('select', { 'aria-label': 'Campaign', disabled: true }, h('option', { value: '' }, 'Loading campaigns…')), quick = h('div', null, h('span', { class: 'hint' }, 'Not on a campaign')); let list = [];
  const add = btn('Add', async () => { if (!pick.value) return toast('Pick a campaign first.', true); await addQuick(pick.value, [r.id], list.find((c) => String(c.id) === pick.value)?.name); await redraw(); }, 'small main', { disabled: true });
  api('GET', `/clients/${r.id}/qcamp`).then(({ on: q }) => { if (q) put(quick, h('div', { class: 'qon' }, h('span', null, h('b', null, q.name), ` · ${q.label}`, q.next_at ? h('span', { class: 'hint' }, ` · next text ${when(q.next_at)}`) : null), q.state === 'active' && btn('Take off', async () => { await api('DELETE', `/qcamps/${q.id}/people/${r.id}`); toast('Taken off the campaign.'); await redraw(); }, 'small link'))); }).catch(() => {});
  allCamps().then((l) => { list = l; put(pick, campOptions(l, 'Pick a campaign…')); pick.disabled = add.disabled = !d.talk || !l.length; });
  return h('div', { class: 'pbox' }, h('h4', null, 'Campaign'), quick, h('div', { class: 'row', style: 'gap:6px;margin:10px 0 6px;flex-wrap:nowrap' }, pick, add));
}
function notesBox(r, d) {
  const box = h('textarea', { rows: 3, maxlength: 5000, placeholder: 'Type a note…', 'aria-label': 'New note' }), list = h('div', { class: 'nlist' }, h('p', { class: 'hint' }, 'Loading notes…'));
  const load = async () => { const n = await api('GET', `/crm/notes/${r.id}`); put(list, n.list.length ? n.list.map((x) => h('div', { class: 'nitem' }, h('small', null, [x.at && when(x.at), x.by].filter(Boolean).join(' · ')), x.text)) : h('p', { class: 'hint' }, 'No notes yet.')); };
  load().catch(() => put(list, h('p', { class: 'hint' }, 'Could not load notes.')));
  return h('div', { class: 'pbox' }, h('h4', null, 'Notes'), box, h('div', { class: 'row end', style: 'margin:6px 0 8px' }, btn('Save note', async () => { const t = box.value.trim(); if (!t) return toast('Type a note first.', true); await api('POST', `/crm/notes/${r.id}`, { text: t }); box.value = ''; toast('Note saved.'); await load(); }, 'small main')), list);
}
function askDnc(r, done) {
  const close = modal('Put on do not call?', h('p', null, `${fullName(r)} will never be called or texted by PK again.`),
    h('div', { class: 'row end' }, btn('Cancel', () => close()), btn('Yes, do not call', async () => { await api('POST', '/dnc', { text: r.phone }); close(); toast('Added to do not call.'); await done(); }, 'danger')));
}


// ---------- Call this column ----------
function callColumn(c) {
  const who = h('select', { 'aria-label': 'Who to call' }), slide = h('input', { type: 'range', min: 0, max: 7, step: 1, value: localStorage.getItem('crmDays') || 2, 'aria-label': 'Hide anyone called in the last days' }), shown = h('b'), note = h('div', { class: 'msg ok' }, 'Checking…');
  const go = btn('Go to the Dialer', () => {
    if (!last?.people.length) return toast('Nobody here is ready to call right now.', true);
    C.picked.clear(); last.people.forEach((r) => C.picked.set(r.id, r)); S.target = 'picked'; S.crm = false; close(); location.hash = 'dialer';
  }, 'main', { disabled: true });
  let last = null, req = 0;
  const days = () => Number(slide.value), daysText = () => (days() ? (days() === 1 ? 'Today' : `Last ${days()} days`) : 'Off');
  const check = async () => {
    put(shown, daysText()); try { localStorage.setItem('crmDays', slide.value); } catch {}
    const mine = ++req, d = await api('POST', '/crm/column-call', { key: c.key, grp: who.value || null, days: days() }); if (mine !== req) return; last = d;
    if (!who.options.length || who.dataset.n !== String(d.counts.all)) { const v = who.value; put(who, [['', `Everyone in this tab (${d.counts.all.toLocaleString()})`], ['responded', `Only people who texted back (${d.counts.responded.toLocaleString()})`]].map(([k, t]) => h('option', { value: k }, t))); who.value = v; who.dataset.n = d.counts.all; }
    const o = d.out, why = [o.dnc && `${o.dnc} on Do not call`, o.state && `${o.state} not in your licensed states`, o.since && `${o.since} called ${days() === 1 ? 'today' : `in the last ${days()} days`}`, o.alone && `${o.alone} marked leave alone`, o.bad && `${o.bad} bad numbers`, o.gone && `${o.gone} with no phone`].filter(Boolean);
    put(note, `${d.ready.toLocaleString()} ready to call now.${why.length ? ` ${(d.total - d.ready).toLocaleString()} skipped: ${why.join(', ')}.` : ''}`); note.className = 'msg' + (d.ready ? ' ok' : '');
    go.textContent = d.ready ? `Go to the Dialer with ${d.ready.toLocaleString()} ${d.ready === 1 ? 'person' : 'people'}` : 'Nobody ready to call'; go.disabled = !d.ready;
  };
  who.addEventListener('change', () => check().catch((e) => toast(e.message, true))); slide.addEventListener('input', () => { put(shown, daysText()); clearTimeout(slide.t); slide.t = setTimeout(() => check().catch((e) => toast(e.message, true)), 200); });
  const close = modal(`Call ${c.name}?`, h('p', null, 'PK opens the Dialer with these people, newest first. You pick your lines there, like always.'),
    h('label', { class: 'f' }, 'Who to call', who),
    h('div', { class: 'hrc' }, h('div', { class: 'l' }, h('span', null, 'Hide anyone I called in the'), shown), slide, h('div', { class: 'st', 'aria-hidden': 'true' }, ['Off', 1, 2, 3, 4, 5, 6, 7].map((n) => h('span', null, n)))),
    note, h('div', { class: 'row end' }, btn('Cancel', () => close()), go));
  check().catch((e) => put(note, e.message));
}

// ---------- Set campaign for many ----------
function setCampaign(people, done) {
  const pick = h('select', { 'aria-label': 'Campaign', disabled: true }, h('option', { value: '' }, 'Loading campaigns…')); let list = [];
  const go = btn(`Put ${plural(people.length, 'person', 'people')} on it`, async () => { if (!pick.value) return toast('Pick a campaign first.', true); await addQuick(pick.value, people.map((x) => x.id), list.find((c) => String(c.id) === pick.value)?.name); close(); await done?.(); }, 'main', { disabled: true });
  const close = modal(`Set campaign for ${plural(people.length, 'person', 'people')}`, h('p', null, 'Anyone already on another campaign moves to this one. Make campaigns on the Quick Campaigns page.'), h('label', { class: 'f' }, 'Campaign', pick), h('div', { class: 'row end' }, btn('Cancel', () => close()), go));
  allCamps().then((l) => { list = l; put(pick, campOptions(l, 'Pick a campaign…')); pick.disabled = go.disabled = !l.length; });
}

// ---------- Text this tab ----------
// Hands the people to SMS Blast, which writes, checks and sends the texts with its usual rules.
function textPeople(list) { C.picked.clear(); list.forEach((r) => C.picked.set(r.id, r)); location.hash = 'sms'; }
function textColumn(c) {
  const who = h('select', { 'aria-label': 'Who to text' }), note = h('div', { class: 'msg ok' }, 'Checking…'); let last = null, req = 0;
  const go = btn('Write the text', () => { if (!last?.people.length) return toast('Nobody here can be texted right now.', true); close(); textPeople(last.people); }, 'main', { disabled: true });
  const check = async () => {
    const mine = ++req, d = await api('POST', '/crm/column-call', { key: c.key, grp: who.value || null, days: 0 }); if (mine !== req) return; last = d;
    if (!who.options.length) put(who, [['', `Everyone in this tab (${d.counts.all.toLocaleString()})`], ['responded', `Only people who texted back (${d.counts.responded.toLocaleString()})`]].map(([k, t]) => h('option', { value: k }, t)));
    const o = d.out, why = [o.dnc && `${o.dnc} on Do not call`, o.state && `${o.state} not in your licensed states`, o.alone && `${o.alone} marked leave alone`, o.bad && `${o.bad} bad numbers`, o.gone && `${o.gone} with no phone`].filter(Boolean);
    put(note, `${d.ready.toLocaleString()} can get a text.${why.length ? ` Left out: ${why.join(', ')}.` : ''} SMS Blast also skips anyone who opted out or got a text from you in the last day.`); note.className = 'msg' + (d.ready ? ' ok' : '');
    go.textContent = d.ready ? `Write the text for ${d.ready.toLocaleString()} ${d.ready === 1 ? 'person' : 'people'}` : 'Nobody to text'; go.disabled = !d.ready;
  };
  who.addEventListener('change', () => check().catch((e) => toast(e.message, true)));
  const close = modal(`Text ${c.name}?`, h('p', null, 'Next you write the message in SMS Blast, see exactly what they will get, and press send.'), h('label', { class: 'f' }, 'Who to text', who), note, h('div', { class: 'row end' }, btn('Cancel', () => close()), go));
  check().catch((e) => put(note, e.message));
}

// ---------- Messages ----------
const M = { view: 'all', q: '', list: [], open: null, req: 0, t: null };
views.messages = async () => {
  const search = h('input', { type: 'search', placeholder: 'Search messages', value: M.q, 'aria-label': 'Search messages', oninput: (e) => { M.q = e.target.value; clearTimeout(search.t); search.t = setTimeout(() => loadMsgs().catch((x) => toast(x.message, true)), 250); } });
  put($main, h('div', { class: 'inb' }, h('section', { class: 'mlist' }, h('div', { class: 'mlh' }, h('h1', null, 'Messages')), search, h('div', { id: 'msegs', class: 'segs' }), h('div', { id: 'mrows', class: 'mrows' }, h('p', { class: 'hint', style: 'padding:0 16px' }, 'Loading your conversations…'))),
    h('section', { id: 'mconv', class: 'mconv' }, h('div', { class: 'mempty' }, h('h2', null, 'Pick a conversation'), h('p', { class: 'hint' }, 'Newest are at the top. Blue dots are unread.')))));
  document.body.classList.add('inbox'); await loadMsgs();
  clearInterval(M.t); M.t = setInterval(() => { if (S.page !== 'messages') { clearInterval(M.t); document.body.classList.remove('inbox'); return; } if (!document.hidden) loadMsgs().catch(() => {}); }, 20000);
};
// The three dots on a conversation: hide it, or bring it back. Nothing is deleted.
function msgDots(m) {
  const d = h('span', { class: 'dots mdots', role: 'button', tabindex: '0', 'aria-label': `More for ${m.name}`, 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, h('i'), h('i'), h('i'));
  const set = (hide) => tryDo(async () => { await api('POST', '/crm/messages/hide', { key: m.key, hide }); toast(hide ? `${m.name} is hidden. It comes back if they text again.` : `${m.name} is back in your messages.`); await loadMsgs(); });
  const open = (e) => { e.stopPropagation(); e.preventDefault(); popMenu(d, 'Conversation', (show, close) => show(m.hidden
    ? h('button', { type: 'button', role: 'menuitem', class: 'opt', onclick: () => { close(); set(false)(); } }, h('span', null, 'Show again'))
    : h('button', { type: 'button', role: 'menuitem', class: 'opt', onclick: () => { close(); set(true)(); } }, h('span', null, 'Hide', h('small', { class: 'hint', style: 'display:block' }, 'Comes back if they text again'))))); };
  d.addEventListener('click', open); d.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') open(e); });
  return d;
}
async function loadMsgs() {
  if (!colors) colors = (await api('GET', '/crm/colors').catch(() => ({ colors: {} }))).colors;
  const mine = ++M.req, d = await api('GET', `/crm/messages?view=${M.view}&q=${encodeURIComponent(M.q)}`); if (mine !== M.req || S.page !== 'messages') return; if (M.colors?.size) d.list = d.list.filter((m) => M.colors.has(colorOf(m.bid))); M.list = d.list;
  put(document.getElementById('msegs'), [['all', 'All'], ['unread', `Unread${d.unread ? ' ' + d.unread : ''}`], ['read', 'Read']].map(([k, t]) => h('button', { type: 'button', class: M.view === k ? 'on' : '', 'aria-pressed': String(M.view === k), onclick: tryDo(async () => { M.view = k; await loadMsgs(); }) }, t)),
    h('span', { class: 'cfilter', role: 'group', 'aria-label': 'Show these colors' }, AVC.map((c) => { const on = !!M.colors?.has(c); return h('button', { type: 'button', class: 'cdot' + (on ? ' on' : ''), style: `background:${c}`, title: `${on ? 'Hide' : 'Show'} ${AVN[c].toLowerCase()}`, 'aria-label': AVN[c], 'aria-pressed': String(on), onclick: tryDo(async () => { M.colors ||= new Set(); if (on) M.colors.delete(c); else M.colors.add(c); await loadMsgs(); }) }); })));
  put(document.getElementById('mrows'), d.list.length ? d.list.map((m) => h('button', { type: 'button', class: 'mrow' + (M.open === m.bid ? ' on' : '') + (m.unread ? ' un' : ''), onclick: () => openMsg(m) },
    avatar(m),
    h('span', { class: 'mtx' }, h('span', { class: 'r1' }, h('b', null, m.name), h('small', null, m.last?.at ? short2(m.last.at) : '')), h('span', { class: 'r2' }, m.last ? (m.last.me ? 'You: ' : '') + (m.last.text || '') : 'No messages yet')),
    m.unread ? h('i', { class: 'dot', 'aria-label': `${m.unread} unread` }) : null, msgDots(m))) : h('p', { class: 'hint', style: 'padding:0 16px' }, M.q ? 'Nobody matches that search.' : M.view === 'unread' ? 'You are all caught up.' : M.view === 'hidden' ? 'Nothing hidden.' : 'No conversations yet.'));
  const badge = document.querySelector('nav a[href="#messages"] .badge'); if (badge) badge.remove(); if (d.unread) document.querySelector('nav a[href="#messages"]')?.append(h('span', { class: 'badge' }, d.unread));
}
// The circle by each name: press it to give that person a color.
let colors = null;
const AVC = ['#ff1f4b', '#ffe600', '#39ff14', '#5ce1ff']; // neon red, yellow, green, baby blue
const AVN = { '#ff1f4b': 'Red', '#ffe600': 'Yellow', '#39ff14': 'Green', '#5ce1ff': 'Baby blue' };
// Colors picked before the four neon ones show as the nearest of them.
const OLDC = { '#d64545': '#ff1f4b', '#e8833a': '#ffe600', '#d5b03c': '#ffe600', '#e5bd2c': '#ffe600', '#1f9d55': '#39ff14', '#0ed1f5': '#5ce1ff', '#3b82f6': '#5ce1ff', '#89cff0': '#5ce1ff' };
const colorOf = (bid) => { const c = colors?.[bid]; return c ? OLDC[c] || c : null; };
function avatar(m) {
  const c = colorOf(m.bid), el = h('span', { class: 'av pickable' + (c ? ' colored' : ''), role: 'button', tabindex: '0', title: 'Pick a color', 'aria-label': `Color for ${m.name}`, style: c ? `background:${c}` : null,
    onclick: (e) => { e.stopPropagation(); colorMenu(m, el); }, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); colorMenu(m, el); } } }, c ? '' : m.name.split(' ').filter(Boolean).slice(0, 2).map((x) => x[0]).join('').toUpperCase());
  return el;
}
function colorMenu(m, at) {
  popMenu(at, `Color for ${m.name}`, (show, close) => show(h('div', { class: 'avpick' }, AVC.map((c) => h('button', { type: 'button', class: 'sw' + (colorOf(m.bid) === c ? ' on' : ''), style: `background:${c}`, 'aria-label': AVN[c], title: AVN[c], onclick: tryDo(async () => { close(); await setColor(m, c); }) })), h('button', { type: 'button', class: 'sw none', 'aria-label': 'No color', title: 'No color', onclick: tryDo(async () => { close(); await setColor(m, null); }) }))));
}
async function setColor(m, c) { colors = (await api('PUT', '/crm/colors', { bid: m.bid, color: c })).colors; loadMsgs().catch(() => {}); }
const short2 = (t) => { const d = new Date(t), now = new Date(); return d.toDateString() === now.toDateString() ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : now - d < 6 * 864e5 ? d.toLocaleDateString([], { weekday: 'short' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' }); };
function openMsg(m) {
  M.open = m.bid; document.querySelectorAll('.mrow').forEach((x) => x.classList.toggle('on', x.querySelector('b')?.textContent === m.name));
  const pane = document.getElementById('mconv'); if (!pane) return;
  if (!m.id) { // they texted you, but are not in your clients
    const rb = { bid: m.bid, phone: m.phone ? '+1' + m.phone.replace(/\D/g, '').slice(-10) : '', first: m.name.split(' ')[0], last: '' };
    put(pane, h('div', { class: 'mch' }, h('div', null, h('h2', null, m.name), h('div', { class: 'hint' }, [tel(rb.phone), 'Not in your clients'].filter(Boolean).join(' · ')))), h('div', { class: 'mtalk' }, ...talkParts(rb)));
    if (m.unread) api('POST', `/crm/messages/${m.bid}/read`).then(() => { m.unread = 0; loadMsgs().catch(() => {}); }).catch(() => {});
    return;
  }
  const r = { id: m.id, phone: m.phone ? '+1' + m.phone.replace(/\D/g, '').slice(-10) : '', first: m.name.split(' ')[0], last: m.name.split(' ').slice(1).join(' ') };
  put(pane, h('div', { class: 'mch' }, h('div', null, h('h2', null, m.name), h('div', { class: 'hint' }, [tel(r.phone), m.stage, m.state].filter(Boolean).join(' · '))), h('div', { class: 'row', style: 'gap:8px' }, btn('Call', () => openCall(r), 'small main', { disabled: !r.phone || m.dnc }), btn('Open client', () => crmOpen(r, null, true), 'small openc'))),
    h('div', { class: 'mtalk' }, ...talkParts(r)));
  if (!M.noSide || panel?.side) crmOpen(r, null, true); // client info opens with every conversation unless you closed it
  if (m.unread) api('POST', `/crm/messages/${m.bid}/read`).then(() => { m.unread = 0; loadMsgs().catch(() => {}); }).catch(() => {});
}

// ---------- AI Assist ----------
// Replies to incoming texts as you. Drafts wait for your OK unless you turn that off.
const AI = { tab: 'waiting' };
const HASNAME = { birthdate: 'birthdate', income: 'income', spouse_income: "spouse's income", amount: 'amount', home_value: 'home value', owes: 'what they owe' };
views.assist = async () => {
  const d = await api('GET', '/assist'), c = d.conf;
  const sw = (on, label, fn) => h('button', { type: 'button', role: 'switch', class: 'cs', 'aria-checked': String(on), 'aria-label': label, onclick: tryDo(async (e) => { const b = e.currentTarget, v = b.getAttribute('aria-checked') !== 'true'; await fn(v); b.setAttribute('aria-checked', String(v)); }) }, h('i'));
  const save = async (patch) => { const r = await api('PUT', '/assist', patch); Object.assign(c, r.conf); pill(); };
  const status = h('span', { class: 'pill' }), pill = () => { status.className = 'pill' + (c.mode !== 'off' ? ' live' : ''); status.textContent = c.mode === 'off' ? 'Off' : c.approve ? '● On · waiting for your OK on each reply' : '● On · replying for you'; };
  pill();
  const wait = h('select', { 'aria-label': 'How long to wait', onchange: tryDo((e) => save({ wait: Number(e.target.value) })) }, [5, 10, 15, 30, 60].map((n) => h('option', { value: n, selected: c.wait === n }, n === 60 ? '1 hour' : `${n} minutes`)));
  const mode = (k, title, text) => h('label', { class: c.mode === k ? 'on' : '' }, h('input', { type: 'radio', name: 'aimode', checked: c.mode === k, onchange: tryDo(async (e) => { await save({ mode: k }); e.target.closest('.modes').querySelectorAll('label').forEach((l) => l.classList.toggle('on', l.contains(e.target))); toast(k === 'off' ? 'AI Assist is off.' : 'AI Assist is on. It only answers texts that come in from now on.'); }) }), h('div', null, h('b', null, ...title), h('small', null, text)));
  const list = h('div', { id: 'ailist' }), tabs = h('div', { class: 'tabs2', role: 'group', 'aria-label': 'Show' });
  put($main, heading('AI Assist', status),
    !d.ai && h('div', { class: 'msg' }, 'AI Assist needs the Claude key (ANTHROPIC_API_KEY) in Railway, the same one the AI Agent uses.'),
    h('div', { class: 'ag' },
      h('div', null, h('div', { class: 'card' }, h('h2', null, 'When should it reply?'), h('div', { class: 'modes' },
          mode('off', ['Off'], 'You answer every text yourself.'), mode('wait', ['If I don’t answer in ', wait], 'It waits, then replies if you haven’t.'), mode('all', ['Reply to everything'], 'It answers every new text right away.')),
          h('div', { class: 'srow', style: 'border-top:1px solid var(--line);margin-top:6px' }, h('div', null, h('b', null, 'Let me OK each reply first'), h('div', { class: 'hint' }, 'Replies wait here until you press Send.')), sw(c.approve, 'Let me OK each reply first', (v) => save({ approve: v }))),
          h('div', { class: 'srow' }, h('div', null, h('b', null, 'Only text during calling hours'), h('div', { class: 'hint' }, 'Your calling hours, where they live. No Sundays.')), sw(c.hours, 'Only text during calling hours', (v) => save({ hours: v })))),
        h('div', { class: 'card', style: 'margin-top:14px' }, h('h2', null, 'How it works'), h('div', { class: 'hint', style: 'line-height:1.75' },
          '✓ Texts as you, in first person', h('br'), '✓ Confirms the amount, home value and what they owe if needed', h('br'), '✓ Asks to confirm their birthdate and yearly income (and spouse’s if married)', h('br'), '✓ Pushes back once on a “no”', h('br'), '✓ Then: “I’ll work on your file and follow up before end of day, or worst case within 24 hours.”', h('br'), '✓ Hands rates, approvals and anything it can’t answer to you', h('br'), '✓ Leaves do not call and in-process clients alone', h('br'), '✓ Tells the truth if someone asks if it’s a bot', h('br'),
          h('b', { style: 'color:var(--ink)' }, 'Never asks for a Social Security number.')))),
      h('div', null, h('div', { class: 'card' }, tabs, list))));
  const draw = async () => {
    const r = await api('GET', `/assist/list?tab=${AI.tab}`), n = r.counts;
    put(tabs, [['waiting', `Waiting for you${n.waiting ? ' ' + n.waiting : ''}`], ['ready', `Ready to run${n.ready ? ' ' + n.ready : ''}`], ['sent', 'Everything it sent']].map(([k, t]) => h('button', { type: 'button', class: AI.tab === k ? 'on' : '', 'aria-pressed': String(AI.tab === k), onclick: () => { AI.tab = k; draw().catch((e) => toast(e.message, true)); } }, t)));
    const who = (x) => ({ id: x.contact_id, phone: x.phone, first: x.first, last: x.last });
    if (!r.list.length) return put(list, h('p', { class: 'hint' }, AI.tab === 'waiting' ? (c.mode === 'off' ? 'Nothing here. Turn AI Assist on, or open a client who texted you and press “Draft a reply” in their AI Assist box.' : 'Nothing waiting. New replies show up here.') : AI.tab === 'ready' ? 'No one yet. When a client gives their birthdate and income, they show up here.' : 'Nothing sent yet.'));
    if (AI.tab === 'ready') return put(list, r.list.map((x) => h('div', { class: 'ready' }, h('b', null, fullName(x)), h('span', { class: 'hint' }, `Has ${(x.has || []).map((k) => HASNAME[k]).join(', ') || 'birthdate, income'}`), h('span', { class: 'hint' }, `Got it ${ago(x.ready)}`), h('span', { class: 'rb' }, btn('Open client', () => crmOpen(who(x)), 'small'), btn('Done', async () => { await api('PUT', `/assist/client/${x.contact_id}`, { done: true }); await draw(); }, 'small')))));
    if (AI.tab === 'sent') return put(list, r.list.map((x) => h('div', { class: 'draft' }, h('div', { class: 'h' }, h('b', null, fullName(x)), h('span', { class: 'hint' }, ago(x.done_at))), x.said && h('div', { class: 'them' }, `“${x.said}”`), h('div', { class: 'ai' }, x.sent), h('div', { class: 'b' }, btn('Open client', () => crmOpen(who(x)), 'small')))));
    put(list, r.list.map((x) => {
      const box = h('div', { class: 'draft' + (x.state !== 'waiting' ? ' need' : '') });
      const meta = h('span', { class: 'hint' }, [ago(x.at), x.has.length && `has ${x.has.map((k) => HASNAME[k]).join(', ')}`].filter(Boolean).join(' · '));
      if (x.state !== 'waiting') { put(box, h('div', { class: 'h' }, h('b', null, fullName(x)), meta), x.said && h('div', { class: 'them' }, `“${x.said}”`), h('div', { class: 'needs' }, h('b', null, x.state === 'failed' ? 'Could not write a reply: ' : x.kind === 'stop' ? 'Asked to stop: ' : 'Needs you: '), x.why || ''), h('div', { class: 'b' }, btn('Dismiss', async () => { await api('POST', `/assist/${x.id}/skip`); await draw(); }, 'small'), btn('Open client', () => crmOpen(who(x)), 'small main'))); return box; }
      const text = h('div', { class: 'ai' }, x.draft);
      const send = btn('Send', async () => { const ed = box.querySelector('textarea'); await api('POST', `/assist/${x.id}/send`, { text: ed ? ed.value : x.draft }); toast(`Sent to ${x.first || 'them'}.`); await draw(); }, 'small main');
      const edit = btn('Edit', () => { const ed = h('textarea', { rows: 3, 'aria-label': 'Edit the reply' }, x.draft); text.replaceWith(ed); ed.focus(); edit.remove(); }, 'small');
      put(box, h('div', { class: 'h' }, h('b', null, fullName(x)), meta), x.said && h('div', { class: 'them' }, `“${x.said}”`), text,
        x.why && h('div', { class: 'hint', style: 'margin:6px 0 0 30px' }, (x.kind === 'ready' ? 'Got everything. ' : x.kind === 'handoff' ? 'Flags it for you after sending. ' : '') + x.why),
        h('div', { class: 'b' }, btn('Open client', () => crmOpen(who(x)), 'small link'), btn('Skip', async () => { await api('POST', `/assist/${x.id}/skip`); await draw(); }, 'small'), edit, send));
      return box;
    }));
  };
  await draw(); clearInterval(AI.t); AI.t = setInterval(() => { if (S.page !== 'assist') return clearInterval(AI.t); if (!document.hidden && !$main.querySelector('#ailist textarea')) draw().catch(() => {}); }, 15000);
};
// The AI Assist box on a client.
function assistBox(r) {
  const box = h('div', { class: 'pbox' }, h('h4', null, 'AI Assist'), h('p', { class: 'hint' }, 'Loading…'));
  const draw = async () => {
    const d = await api('GET', `/assist/client/${r.id}`), on = !d.paused;
    const sw = h('button', { type: 'button', role: 'switch', class: 'cs', 'aria-checked': String(on), 'aria-label': 'AI Assist for this client', onclick: tryDo(async () => { await api('PUT', `/assist/client/${r.id}`, { paused: on }); toast(on ? 'AI Assist is paused for this client.' : 'AI Assist can text this client again.'); await draw(); }) }, h('i'));
    const got = d.has.filter((k) => k === 'birthdate' || k === 'income'), need = ['birthdate', 'income'].filter((k) => !got.includes(k));
    put(box, h('h4', null, 'AI Assist'),
      h('div', { class: 'srow', style: 'padding:0;border:0' }, h('div', null, h('b', null, d.ready ? 'Ready to run' : on ? (d.mode === 'off' ? 'Allowed (AI Assist is off)' : 'Replying for you') : 'Paused for this client'), h('div', { class: 'hint' }, d.ready ? `Got their info ${ago(d.ready)}.` : got.length ? `Has ${got.map((k) => HASNAME[k]).join(' and ')}.${need.length ? ` Still needs ${need.map((k) => HASNAME[k]).join(' and ')}.` : ''}` : 'Still needs birthdate and income.')), sw),
      d.why && on && h('div', { class: 'hint', style: 'margin-top:6px' }, d.why),
      d.waiting ? h('div', { class: 'hint', style: 'margin-top:8px' }, 'A reply is waiting for your OK. ', h('a', { href: '#assist' }, 'See it')) : d.theirs && !d.why && btn('Draft a reply', async (e) => { e.target.textContent = 'Writing…'; const x = await api('POST', `/assist/client/${r.id}/draft`); toast(x.state === 'waiting' ? 'Reply ready for your OK in AI Assist.' : x.state === 'handoff' ? 'This one needs you. It is in AI Assist.' : x.state === 'skipped' ? 'You already answered them.' : 'No reply needed.'); await draw(); }, 'small wide', { style: 'margin-top:8px' }),
      d.ready && btn('Start over with them', async () => { await api('PUT', `/assist/client/${r.id}`, { restart: true }); await draw(); }, 'small wide link'));
  };
  draw().catch((e) => put(box, h('h4', null, 'AI Assist'), h('p', { class: 'hint' }, e.message)));
  return box;
}
// Pop-ups for AI Assist: a reply waiting for you, something it handed to you, someone ready to run.
const AP = { since: Date.now(), seen: new Set() };
setInterval(async () => {
  if (!S.settings || document.hidden || !pref('crmAlerts') || S.live.session) return;
  try { const d = await api('GET', `/assist/pings?since=${AP.since}`); AP.since = d.now; for (const x of d.list) { const k = x.id + x.state; if (AP.seen.has(k)) continue; AP.seen.add(k);
    const r = { id: x.contact_id, phone: x.phone, first: x.first, last: x.last }, name = fullName(x);
    const box = popBox(h('div', { class: 'ph' }, h('i'), x.state === 'waiting' ? `AI reply for ${name} needs your OK` : x.state === 'handoff' ? `${name} needs you` : `${name} is ready to run`), h('p', null, x.state === 'waiting' ? `“${String(x.draft || '').slice(0, 140)}”` : x.state === 'handoff' ? x.why : 'Got their birthdate and income. Saved as a note.'),
      h('div', { class: 'pb' }, x.state === 'waiting' ? btn('Review', () => { box.remove(); S.crm = true; AI.tab = 'waiting'; location.hash = 'assist'; if (S.page === 'assist') views.assist(); }, 'w') : null, btn('Open client', () => { box.remove(); S.crm = true; crmOpen(r); }, x.state === 'waiting' ? 'g' : 'w'), btn('Later', () => box.remove(), 'g')));
    setTimeout(() => box.remove(), 60000); } } catch {}
}, 15000);

// ---------- Settings ----------
const pref = (k, d = 'yes') => { try { return (localStorage.getItem(k) || d) === 'yes'; } catch { return d === 'yes'; } };
const setPref = (k, on) => { try { localStorage.setItem(k, on ? 'yes' : 'no'); } catch {} };
views.crmsettings = async () => {
  const d = await api('GET', '/crm/settings');
  const sw = (on, fn, label) => h('button', { type: 'button', role: 'switch', class: 'cs', 'aria-checked': String(on), 'aria-label': label, onclick: tryDo(async (e) => { const b = e.currentTarget, v = b.getAttribute('aria-checked') !== 'true'; await fn(v); b.setAttribute('aria-checked', String(v)); }) }, h('i'));
  const row = (title, text, control) => h('div', { class: 'srow' }, h('div', null, h('b', null, title), h('div', { class: 'hint' }, text)), control);
  put($main, heading('Settings'), h('div', { class: 'card', style: 'max-width:820px' },
    row('Pipeline tabs', 'Rename, reorder, color, add or delete your stage tabs.', btn('Edit tabs', () => { location.hash = 'pipeline'; }, 'small')),
    row('Text pop-ups', 'A pop-up in the corner when a client texts you. Just on this computer.', sw(pref('crmAlerts'), (v) => setPref('crmAlerts', v), 'Text pop-ups')),
    row('Pop-up sound', 'A short beep with each pop-up.', sw(pref('crmSound'), (v) => setPref('crmSound', v), 'Pop-up sound')),
    row('Ring this computer', d.browser ? 'When a client calls one of your PK numbers, ring this computer too, so you can answer here. Your cell still rings.' : 'Not available in practice mode.', d.browser ? sw(d.ring && pref('crmRing', 'no'), async (v) => { if (v) await setupRing(); else device?.unregister?.(); setPref('crmRing', v); await api('PUT', '/crm/settings', { ring: v }); toast(v ? 'This computer will ring for incoming calls.' : 'This computer will not ring.'); }, 'Ring this computer') : h('span', { class: 'pill' }, 'Off'))));
};

// ---------- Pop-ups: texts and calls ----------
const P2 = { since: null, t: null, shown: new Set() };
function startPings() {
  clearInterval(P2.t); P2.since = Date.now();
  P2.t = setInterval(async () => {
    if (document.hidden || !pref('crmAlerts') || S.live.session) return;
    try { const d = await api('GET', `/crm/pings?since=${P2.since}`); P2.since = d.now; for (const t of d.texts.reverse()) if (!P2.shown.has(t.id + ':' + t.at)) { P2.shown.add(t.id + ':' + t.at); textPop(t); } } catch {}
  }, 15000);
}
function popBox(...kids) { const box = h('div', { class: 'cpop', role: 'alert' }, ...kids); let stack = document.getElementById('cpops'); if (!stack) { stack = h('div', { id: 'cpops' }); document.body.append(stack); } stack.prepend(box); if (pref('crmSound')) try { beep(); } catch {} return box; }
function textPop(t) {
  const r = { id: t.id, phone: t.phone, first: t.name.split(' ')[0], last: t.name.split(' ').slice(1).join(' ') };
  const box = popBox(h('div', { class: 'ph' }, h('i'), `New text from ${t.name}`), h('p', null, `“${t.text}”`),
    h('div', { class: 'pb' }, btn('Reply', () => { box.remove(); S.crm = true; crmOpen(r); setTimeout(() => document.querySelector('.crmpanel textarea')?.focus(), 400); }, 'w'), btn('Open client', () => { box.remove(); S.crm = true; crmOpen(r); }, 'g'), btn('Later', () => box.remove(), 'g')));
  setTimeout(() => box.remove(), 60000);
}
async function setupRing() {
  await readyBrowser(); if (!device) throw new Error('Could not start the browser phone.');
  if (device.state !== 'registered') await device.register();
  if (!device._crm) { device._crm = true; device.on('incoming', (call) => ringPop(call).catch(() => {})); device.on('tokenWillExpire', async () => { try { device.updateToken((await api('GET', '/browser-token')).token); } catch {} }); }
}
async function ringPop(call) {
  const from = call.parameters?.From || '', who = (await api('GET', `/crm/who?phone=${encodeURIComponent(from)}`).catch(() => ({}))).person;
  const name = who?.name || tel('+1' + from.replace(/\D/g, '').slice(-10)) || 'Unknown caller', r = who && { id: who.id, phone: who.phone, first: who.first, last: who.last };
  const box = popBox(h('div', { class: 'ph' }, h('i', { class: 'ring' }), 'Incoming call'), h('h3', null, name),
    h('p', null, [who?.phone && tel(who.phone), who?.stage].filter(Boolean).join(' · ') || 'Not in your clients'), who?.said && h('div', { class: 'pf' }, h('b', null, 'Last text: '), `“${who.said.slice(0, 90)}”`),
    h('div', { class: 'pb two' }, btn('📞 Answer', () => { box.remove(); call.accept(); onCall(call, r, name); }, 'ans'), btn('Ignore', () => { box.remove(); call.ignore?.(); }, 'g'), r && btn('Open their info first', () => { S.crm = true; crmOpen(r); }, 'lk')));
  const gone = () => box.remove(); call.on('cancel', gone); call.on('disconnect', gone); call.on('reject', gone);
}
function onCall(call, r, name) {
  if (r) { S.crm = true; crmOpen(r); }
  const t0 = Date.now(), clockEl = h('span', { class: 'ct' }, '0:00'), mute = btn('Mute', () => { call.mute(!call.isMuted()); mute.textContent = call.isMuted() ? 'Unmute' : 'Mute'; }), pad = btn('Keypad', () => { const k = prompt('Press keys (like 1 or #):'); if (k) call.sendDigits(k.replace(/[^0-9*#]/g, '')); });
  const bar = h('div', { class: 'callbar' }, h('i', { class: 'dot' }), h('b', null, `On the line with ${name}`), clockEl, h('div', { class: 'bb' }, mute, pad, btn('Hang up', () => call.disconnect(), 'h')));
  const place = () => { const mid = document.querySelector('.crmpanel .pmid'); if (mid && !mid.contains(bar)) mid.prepend(bar); else if (!mid && !bar.isConnected) { bar.classList.add('float'); document.body.append(bar); } };
  setTimeout(place, 300); const tk = setInterval(() => { clockEl.textContent = clock(Date.now() - t0); place(); }, 1000);
  call.on('disconnect', () => { clearInterval(tk); bar.remove(); toast('Call ended.'); });
}
// Start the pop-ups once PK has loaded and you are signed in.
(function wait() { if (!S.settings) return setTimeout(wait, 1000); startPings(); if (pref('crmRing', 'no') && !S.settings.demo) setupRing().catch(() => {}); })();

// ---------- Call one client ----------
// A square call window with the client's key numbers. It stays open on every page until you close it.
// One fixed size with everything showing. Drag the top bar to move it.
const CP = { r: null, el: null, key: '', t: null, keys: false, info: null, pos: null, size: 380 };
try { CP.pos = JSON.parse(localStorage.getItem('callpop') || 'null'); } catch {}
// holder: draw the call inside that element (the client box's Call tab) instead of its own floating window.
function openCall(r, holder) {
  const s = S.live.session; if (s && !s.manual) return toast('You are in a dialing session. End it first, then call from here.', true);
  if (s?.manual && CP.r && CP.r.id !== r.id) return toast('You are already on a call. Hang up first.', true);
  CP.r = { id: r.id, phone: r.phone, first: r.first, last: r.last, zone: r.zone }; CP.key = ''; CP.keys = false; CP.info = null; CP.ended = null;
  if (holder) { if (CP.el && !CP.inBox) CP.el.remove(); CP.el = holder; CP.inBox = true; holder.className = 'callpop inbox'; }
  else { if (CP.inBox) { CP.el = null; CP.inBox = false; } if (!CP.el) { CP.el = h('div', { class: 'callpop', role: 'dialog', 'aria-label': 'Call' }); document.body.append(CP.el); } sizeCall(); if (CP.pos) placeCall(CP.pos.x, CP.pos.y); }
  drawCall(true);
  api('GET', `/clients/${r.id}/info`).then((d) => { if (CP.r?.id !== r.id) return; CP.info = d; if (d.form?.phone) CP.r.phone = '+1' + d.form.phone.replace(/\D/g, ''); CP.key = ''; drawCall(true); }).catch(() => {});
}
function sizeCall() { Object.assign(CP.el.style, { width: CP.size + 'px', height: 'auto' }); }
function placeCall(x, y) { CP.pos = { x: Math.max(4, Math.min(innerWidth - CP.size - 4, x)), y: Math.max(4, Math.min(innerHeight - CP.size - 4, y)) }; Object.assign(CP.el.style, { left: CP.pos.x + 'px', top: CP.pos.y + 'px', right: 'auto', bottom: 'auto' }); }
function closeCall() { const s = S.live.session; if (s?.manual && !(s.active?.ended)) return toast('Hang up first.', true); clearInterval(CP.t); if (CP.inBox) { CP.inBox = false; CP.el = null; CP.r = null; const back = CP.back; CP.back = null; back?.(); return; } CP.el?.remove(); CP.el = null; CP.r = null; }
// Is a call going on right now?
const liveCall = () => { const s = S.live.session; return !!(s?.manual && !(s.active?.ended)); };
// Drag something with the pointer, calling fn with how far it moved.
function dragBy(el, start, fn, end) { el.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; e.preventDefault(); const st = start(), x0 = e.clientX, y0 = e.clientY; el.setPointerCapture(e.pointerId); const move = (m) => fn(st, m.clientX - x0, m.clientY - y0), up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); end(); }; el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); }); }
function drawCall(force) {
  if (!CP.el || !CP.r) return;
  const s = S.live.session?.manual ? S.live.session : null, a = s?.active, live = a && !a.ended, r = CP.r, d = CP.info, f = d?.fields || {};
  const key = !s ? 'idle' + (CP.ended || '') + !!d : [s.state, s.lines?.[0]?.status, a && a.id, a && !!a.ended, a?.held, s.muted, CP.keys, !!d].join();
  if (key === CP.key && !force) return; CP.key = key;
  const post = (p, b) => () => api('POST', '/session/' + p, b), name = d ? fullName(d) : fullName(r);
  const slot = h('div', { class: 'cpslot' }), top = h('div', { class: 'cph', title: 'Drag to move' }, h('i', { class: 'dot' + (live ? ' on' : '') }), h('div', { class: 'cpwho' }, h('b', null, name), h('span', null, tel(r.phone))), slot, h('button', { type: 'button', class: 'cpx', 'aria-label': 'Close', onclick: closeCall }, '✕'));
  if (!CP.inBox) dragBy(top, () => { const b = CP.el.getBoundingClientRect(); return { x: b.left, y: b.top }; }, (st, dx, dy) => placeCall(st.x + dx, st.y + dy), () => { try { localStorage.setItem('callpop', JSON.stringify(CP.pos)); } catch {} });
  // The numbers that matter on a call.
  const cell = (k, v) => h('div', { class: 'cpcell' }, h('span', null, k), h('b', null, v || '—'));
  const wide = (k, v) => h('div', { class: 'cpwide', title: v || '' }, h('span', null, k), h('b', null, v || '—'));
  const zone = (d?.zone || r.zone || '').split('|')[0];
  const facts = h('div', { class: 'cpfacts' }, cell('Cash out', money(f.cashOut)), cell('Home value', money(f.homeValue)), cell('Owes', money(f.loan)), cell('Credit', f.credit), cell('Birthdate', f.birthday ? birth(f.birthday) : ''), cell('Their time', zone ? new Date().toLocaleTimeString('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }) : (d?.form?.state || '')),
    wide('Address', f.address), wide('Email', f.email), wide('Lead source', f.source));
  if (!s) {
    const seen = h('select', { class: 'cpseen', 'aria-label': 'Number they see' }, h('option', { value: 'local' }, 'Local presence'), h('option', { value: 'main' }, 'My main number'));
    try { seen.value = localStorage.getItem('padseen') || 'local'; } catch {} if (!seen.value) seen.value = 'local';
    const hint = h('span', { class: 'cphint' }), showSeen = async () => { try { const x = await api('GET', `/dial/seen?${new URLSearchParams({ phone: r.phone, local: seen.value === 'local' ? 1 : 0 })}`); put(hint, x.number ? `They see ${tel(x.number)}` : 'Turn on a number first'); } catch {} };
    seen.addEventListener('change', () => { try { localStorage.setItem('padseen', seen.value); } catch {} showSeen(); });
    const via = (() => { let v = ''; try { v = localStorage.getItem('padvia') || ''; } catch {} if (S.settings.demo) return 'phone'; if (v === 'phone' && S.settings.agentPhone && !S.settings.phoneTaken) return 'phone'; return 'browser'; })();
    const call = btn(CP.ended ? 'Call again' : 'Call', async () => {
      audio ||= new AudioContext(); audio.resume(); if (via === 'browser') await readyBrowser();
      const v = await api('POST', '/dial', { phone: r.phone, via, local: seen.value === 'local' }); CP.ended = null;
      if (via === 'browser' && v.session) await joinBrowser(v.session.id).catch(async (e) => { await api('POST', '/session/end-now'); throw e; });
    }, 'cpcall');
    put(slot, CP.ended ? [h('span', { class: 'pill' }, 'Ended'), h('span', { class: 'cpclock' }, CP.ended)] : h('span', { class: 'pill' }, via === 'browser' ? 'Headset' : 'Your phone'));
    put(CP.el, top, h('div', { class: 'cpb' }, facts, h('div', { class: 'cprow' }, seen, hint), call));
    showSeen(); return;
  }
  const status = s.state === 'joining' ? (s.via === 'browser' ? 'Connecting…' : 'Calling your phone…') : a?.ended ? 'Hung up' : a ? (a.held ? 'On hold' : 'On the call') : s.lines?.[0]?.status === 'ringing' ? 'Ringing…' : 'Calling…';
  const clock2 = h('span', { class: 'cpclock' });
  const keys = h('div', { class: 'cpkeys' }, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'].map((k) => h('button', { type: 'button', disabled: !live, onclick: () => sendTone(k) }, k)));
  put(slot, h('span', { class: 'pill ' + (live && !a.held ? 'live' : 'warn') }, status), clock2);
  put(CP.el, top, h('div', { class: 'cpb' }, CP.keys ? keys : facts,
    h('div', { class: 'cptools' }, btn(s.muted ? 'Unmute' : 'Mute', post('mute', { on: !s.muted }), s.muted ? 'danger' : '', { disabled: !live, 'aria-pressed': String(!!s.muted) }), btn(CP.keys ? 'Info' : 'Keypad', () => { CP.keys = !CP.keys; drawCall(true); }, '', { disabled: !live }), live && a.held ? btn('Off hold', post('off-hold'), 'main') : null),
    btn('Hang up', post('hangup'), 'danger cphang')));
  clearInterval(CP.t); const tick = () => { const x = S.live.session?.active; if (x) { CP.last = clock((x.ended || Date.now()) - x.talkStart); clock2.textContent = CP.last; } }; tick(); CP.t = setInterval(tick, 1000);
}

// ---------- Ghosts ----------
// People who went quiet after you asked them something. Each one gets a follow-up written from their conversation.
const G = { tab: 'all', sort: 'new' };
const GTABS = [['all', 'All'], ['1', '1 day'], ['2', '2 days'], ['3', '3 days'], ['4', '4 days'], ['5', '5 days'], ['6', '6 days'], ['7', '7 days'], ['week', 'A week+'], ['no', 'Said no']];
views.ghosts = async () => {
  const d = await api('GET', '/ghosts'); if (S.page !== 'ghosts') return;
  const total = d.list.filter((g) => g.bucket !== 'no').length;
  const tabs = h('div', { class: 'crmseg gtabs', role: 'group', 'aria-label': 'How long they have been quiet' }, GTABS.map(([k, t]) => { const n = k === 'all' ? total : d.counts[k] || 0;
    return h('button', { type: 'button', class: G.tab === k ? 'on' : '', 'aria-pressed': String(G.tab === k), onclick: () => { G.tab = k; views.ghosts(); } }, t, h('span', { class: 'gn' }, String(n))); }));
  const sort = h('select', { 'aria-label': 'Sort', onchange: (e) => { G.sort = e.target.value; views.ghosts(); } }, h('option', { value: 'old', selected: G.sort === 'old' }, 'Quiet longest first'), h('option', { value: 'new', selected: G.sort === 'new' }, 'Quiet newest first'));
  let list = d.list.filter((g) => (G.tab === 'all' ? g.bucket !== 'no' : g.bucket === G.tab)).sort((a, b) => (G.sort === 'old' ? a.said_at - b.said_at : b.said_at - a.said_at));
  const cards = h('div', { class: 'glist' });
  const a = d.auto, setAuto = async (patch) => { await api('PUT', '/ghosts/auto', patch); await views.ghosts(); };
  const autoBar = h('div', { class: 'card gauto' + (a.on ? ' on' : '') },
    h('button', { type: 'button', role: 'switch', class: 'cs', 'aria-checked': String(a.on), 'aria-label': 'Auto follow-up', onclick: tryDo(() => setAuto({ on: !a.on })) }),
    h('div', { class: 'grow' }, h('b', null, a.on ? 'Auto follow-up is on' : 'Auto follow-up is off'),
      h('div', { class: 'hint' }, a.on ? `Anyone still quiet ${a.days} day${a.days > 1 ? 's' : ''} after your last text gets their suggested follow-up, once. Not people who said no. 9 AM to 8 PM their time, never on Sunday.` : 'Turn it on to send each ghost their suggested follow-up by itself, once, if they stay quiet.')),
    h('span', { class: 'hint' }, 'Send after'), h('select', { 'aria-label': 'Days before the auto follow-up', onchange: tryDo((e) => setAuto({ days: Number(e.target.value) })) }, [1, 2, 3, 4, 5, 6, 7].map((n) => h('option', { value: n, selected: a.days === n }, `${n} day${n > 1 ? 's' : ''}`))));
  put($main, heading('Ghosts', h('span', { class: 'hint' }, 'People who went quiet after you asked them something. Updates on its own.')), autoBar,
    h('div', { class: 'row gbar' }, tabs, h('div', { class: 'grow' }), h('span', { class: 'hint' }, 'Sort'), sort), cards);
  if (!list.length) return put(cards, h('div', { class: 'card wait' }, h('h2', null, G.tab === 'no' ? 'Nobody here' : 'No ghosts here'), h('p', { class: 'hint' }, G.tab === 'no' ? 'People whose last reply was a clear no show up here, so you can try once more.' : 'When someone stops answering after you ask them something, they show up here.')));
  put(cards, list.slice(0, 60).map((g) => ghostCard(g, d.ai)));
};
function ghostCard(g, ai) {
  const tone = g.bucket === 'no' ? 'no' : g.days >= 7 ? 'red' : g.days >= 4 ? 'yel' : 'blue';
  const box = h('textarea', { rows: 3, 'aria-label': `Follow-up for ${g.name}`, placeholder: ai ? 'Writing a follow-up…' : 'Write a follow-up' }); box.value = g.suggestion || ''; box.addEventListener('change', () => { if (box.value.trim()) api('PUT', `/ghosts/${g.id}/suggest`, { text: box.value }).catch(() => {}); });
  const card = h('div', { class: 'card gcard' });
  const gone = (msg) => { card.classList.add('done'); put(card, h('div', { class: 'hint' }, msg)); setTimeout(() => card.remove(), 1500); };
  const write = async (fresh) => { idea.disabled = true; idea.textContent = 'Writing…'; try { box.value = (await api('POST', `/ghosts/${g.id}/suggest`, { fresh })).text; } finally { idea.disabled = false; idea.textContent = 'New idea'; } };
  const idea = btn('New idea', () => write(true), 'small');
  const send = btn('Send', async () => {
    const t = box.value.trim(); if (!t) return toast('Write the follow-up first.', true);
    await api('POST', `/clients/${g.id}/text`, { text: t }); toast(`Sent to ${g.name}.`); gone('Sent. They stay off this list until you ask them something new and they go quiet again.');
  }, 'small main');
  const r = { id: g.id, phone: g.phone, first: g.first, last: g.name.split(' ').slice(1).join(' ') };
  put(card, h('div', { class: 'gwho' }, h('b', null, g.name), h('div', { class: 'hint' }, g.stage || 'No stage'), h('span', { class: 'gage ' + tone }, g.bucket === 'no' ? `Said no · ${g.days} day${g.days > 1 ? 's' : ''} ago` : `Quiet ${g.days} day${g.days > 1 ? 's' : ''}`)),
    h('div', { class: 'gtalk' }, h('div', { class: 'hint' }, 'You asked'), h('div', null, g.asked), h('div', { class: 'hint', style: 'margin-top:10px' }, 'They last said'), h('div', null, `“${g.said}”`)),
    h('div', { class: 'gsug' }, h('div', { class: 'hint' }, 'Suggested follow-up'), box, g.auto_sent ? h('div', { class: 'gnote' }, `Auto follow-up sent ${when(g.auto_sent)}`) : g.auto_at ? h('div', { class: 'gnote' }, g.auto_at <= Date.now() ? 'Goes out by itself at the next good time' : `Goes out by itself ${when(g.auto_at)} if they stay quiet. Edit it here first if you want.`) : null),
    h('div', { class: 'gbtns' }, send, idea, btn('Open client', () => crmOpen(r), 'small'),
      btn('Skip 7 days', async () => { await api('POST', `/ghosts/${g.id}/hide`, {}); gone('Skipped. They come back in 7 days if they still have not answered.'); }, 'small'),
      btn('Remove', async () => { await api('POST', `/ghosts/${g.id}/hide`, { remove: true }); gone('Removed. They come back only if you text them again and they go quiet.'); }, 'small link')));
  if (!g.suggestion && ai) write(false).catch(() => { box.placeholder = 'Could not write one. Type your own.'; });
  return card;
}

// ---------- Quick Campaigns ----------
// Short text follow-ups PK sends itself, 1 to 7 days.
const QC = { open: null };
const TIMES = Array.from({ length: 25 }, (_, i) => { const m = 8 * 60 + i * 30; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; }).filter((t) => t <= '20:30');
const clock12 = (t) => { const [hh, mm] = t.split(':').map(Number); return `${hh % 12 || 12}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`; };
views.qcamps = async () => {
  const d = await api('GET', '/qcamps'); if (S.page !== 'qcamps') return;
  if (QC.open !== 'new' && !d.list.some((k) => k.id === QC.open)) QC.open = d.list[0]?.id ?? 'new';
  const side = h('div', { class: 'qside' }, d.list.map((k) => h('button', { type: 'button', class: 'card qitem' + (k.id === QC.open ? ' on' : ''), onclick: () => { QC.open = k.id; views.qcamps(); } },
    h('b', null, k.name, k.paused ? h('span', { class: 'qpause' }, 'Paused') : null), h('div', { class: 'hint' }, `${k.steps.length} day${k.steps.length > 1 ? 's' : ''} · ${k.active} on it · ${k.replied} replied`))),
    !d.list.length && h('p', { class: 'hint' }, 'No Quick Campaigns yet.'));
  const k = d.list.find((x) => x.id === QC.open) || { id: null, name: '', steps: [{ time: '10:00', text: 'Hi {first}, ' }], paused: false };
  put($main, heading('Quick Campaigns', h('span', { class: 'hint' }, 'Short text follow-ups that PK sends for you.'), h('div', { class: 'grow' }), btn('+ New campaign', () => { QC.open = 'new'; views.qcamps(); }, 'main')),
    h('div', { class: 'qgrid' }, side, qEditor(k), k.id ? qPeople(k) : h('div', { class: 'card qppl' }, h('b', null, 'People on this campaign'), h('p', { class: 'hint' }, 'Save the campaign first, then add clients here, from Clients or Pipeline (Set campaign), or from a client\'s panel.'))));
};
function qEditor(k) {
  let steps = k.steps.map((s) => ({ ...s }));
  const name = h('input', { value: k.name, placeholder: 'Campaign name, like "Birthday + income follow-up"', 'aria-label': 'Campaign name', class: 'qname' });
  const len = h('select', { 'aria-label': 'How many days', onchange: () => { const n = Number(len.value); while (steps.length < n) steps.push({ time: steps.at(-1)?.time || '10:00', text: '' }); steps = steps.slice(0, n); drawDays(); } }, [1, 2, 3, 4, 5, 6, 7].map((n) => h('option', { value: n, selected: n === steps.length }, `${n} day${n > 1 ? 's' : ''}`)));
  const days = h('div', { class: 'qdays' });
  const drawDays = () => put(days, steps.map((s, i) => h('div', { class: 'qday' },
    h('div', { class: 'row', style: 'gap:10px;align-items:center;margin-bottom:8px' }, h('b', null, `Day ${i + 1}`), h('div', { class: 'grow' }), h('span', { class: 'hint' }, 'Send at'),
      h('select', { 'aria-label': `Day ${i + 1} time`, onchange: (e) => { s.time = e.target.value; } }, TIMES.map((t) => h('option', { value: t, selected: t === s.time }, clock12(t)))), h('span', { class: 'hint' }, 'their time')),
    (() => { const t = h('textarea', { rows: 2, maxlength: 600, 'aria-label': `Day ${i + 1} text`, oninput: (e) => { s.text = e.target.value; } }); t.value = s.text; return t; })())));
  drawDays();
  const save = btn(k.id ? 'Save' : 'Create campaign', async () => {
    const body = { name: name.value, steps }; const r = k.id ? await api('PUT', `/qcamps/${k.id}`, body) : await api('POST', '/qcamps', body);
    QC.open = r.id; toast(k.id ? 'Saved.' : 'Campaign created. Now add clients to it.'); await views.qcamps();
  }, 'main');
  const pause = k.id && btn(k.paused ? 'Resume' : 'Pause', async () => { await api('PUT', `/qcamps/${k.id}`, { paused: !k.paused }); toast(k.paused ? 'Resumed.' : 'Paused. Nothing goes out until you resume.'); await views.qcamps(); });
  const del = k.id && btn('Delete', () => {
    const close = modal(`Delete ${k.name}?`, h('p', null, `Anyone still on it stops getting its texts. Texts already sent stay in their conversations. This can't be undone.`),
      h('div', { class: 'row end' }, btn('Cancel', () => close()), btn('Yes, delete', async () => { await api('DELETE', `/qcamps/${k.id}`); close(); QC.open = null; toast('Campaign deleted.'); await views.qcamps(); }, 'danger')));
  }, 'del');
  return h('div', { class: 'card qedit' }, h('div', { class: 'row', style: 'gap:12px;align-items:center' }, name, h('span', { class: 'hint' }, 'Length'), len), days,
    h('p', { class: 'hint', style: 'line-height:1.5' }, 'Stops by itself when they text back, text STOP, or go on do not call. Only sends from 8 AM to 9 PM their time, never on Sunday. {first} fills in their first name. Twilio charges for each text.'),
    h('div', { class: 'row', style: 'gap:10px' }, save, pause, h('div', { class: 'grow' }), del));
}
function qPeople(k) {
  const list = h('div', { class: 'qplist' }, h('p', { class: 'hint' }, 'Loading…'));
  const tone = { active: 'blue', replied: 'green', finished: 'gray', stopped: 'gray', optout: 'red' };
  const load = async () => { const d = await api('GET', `/qcamps/${k.id}/people`);
    put(list, d.list.length ? d.list.map((p) => h('div', { class: 'qp' }, h('span', { class: 'dot ' + tone[p.state] }), h('div', { class: 'grow', style: 'min-width:0' }, h('b', null, p.name),
      h('div', { class: 'hint' }, p.state === 'active' ? (p.next_at ? `Next text ${when(p.next_at)}` : 'Waiting') : p.note || (p.sent_at ? `Last text ${when(p.sent_at)}` : ''))),
      h('span', { class: 'qlabel ' + tone[p.state] }, p.label), p.state === 'active' && btn('✕', async () => { await api('DELETE', `/qcamps/${k.id}/people/${p.id}`); await load(); }, 'small link', { 'aria-label': `Take ${p.name} off` })))
      : h('p', { class: 'hint' }, 'Nobody yet. Add clients from Clients or Pipeline with Set campaign, or from a client\'s panel.')); };
  load().catch((e) => put(list, h('p', { class: 'hint' }, e.message)));
  return h('div', { class: 'card qppl' }, h('div', { class: 'row', style: 'align-items:center' }, h('b', null, 'People on this campaign'), h('div', { class: 'grow' }), btn('+ Add clients', () => { S.crm = true; location.hash = 'clients'; toast('Pick clients, then press Set campaign and choose this Quick Campaign.'); }, 'small main')), list);
}
