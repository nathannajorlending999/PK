// Notes: your own notepad in the CRM, with fonts, sizes, bold, colors, lists and to-dos. Saves as you type.
const NP = { id: null, t: null, busy: false };
const NFONTS = [['Figtree', 'Figtree, system-ui, sans-serif'], ['Arial', 'Arial, sans-serif'], ['Verdana', 'Verdana, sans-serif'], ['Trebuchet', '"Trebuchet MS", sans-serif'], ['Georgia', 'Georgia, serif'], ['Times', '"Times New Roman", serif'], ['Courier', '"Courier New", monospace'], ['Comic Sans', '"Comic Sans MS", cursive']];
const NSIZES = [['Small', '2'], ['Normal', '3'], ['Large', '5'], ['Huge', '6']];
const NCOLORS = ['#0c0d0f', '#6b7280', '#ff1f4b', '#ff6a00', '#e5b800', '#1f9d55', '#2d7bff', '#b026ff', '#ff2fd6'];
const NMARKS = ['#fff59d', '#b9f6ca', '#b3e5fc', '#f8bbd0', '#ffe0b2'];
views.notepad = async () => {
  const d = await api('GET', '/notepad'); if (!NP.id || !d.notes.some((n) => n.id === NP.id)) NP.id = d.notes[0].id;
  const list = h('div', { class: 'nplist' }), status = h('span', { class: 'hint npsave', role: 'status' }), title = h('input', { class: 'nptitle', maxlength: 80, 'aria-label': 'Note title' });
  const ed = h('div', { class: 'npedit', contenteditable: 'true', role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Note', spellcheck: 'true' });
  const note = () => d.notes.find((n) => n.id === NP.id);
  const drawList = () => put(list, d.notes.map((n) => h('button', { type: 'button', class: 'npitem' + (n.id === NP.id ? ' on' : ''), onclick: async () => { await flush(); NP.id = n.id; open(); } }, h('b', null, n.title || 'Untitled'), h('span', { class: 'hint' }, ago(n.at)))));
  const flush = async () => { clearTimeout(NP.t); if (!NP.dirty) return; NP.dirty = false; const n = note(); n.html = ed.innerHTML; n.title = title.value.trim() || 'Untitled'; status.textContent = 'Saving…'; try { const r = await api('PUT', `/notepad/${n.id}`, { title: n.title, html: n.html }); n.at = r.at; status.textContent = 'Saved'; drawList(); } catch (e) { NP.dirty = true; status.textContent = 'Not saved. ' + e.message; } };
  const later = () => { NP.dirty = true; status.textContent = 'Typing…'; clearTimeout(NP.t); NP.t = setTimeout(flush, 800); };
  const open = () => { const n = note(); title.value = n.title; ed.innerHTML = n.html || ''; status.textContent = n.html ? `Saved ${ago(n.at)}` : ''; drawList(); ed.focus(); };
  // Formatting buttons.
  const run = (cmd, val) => { ed.focus(); try { document.execCommand('styleWithCSS', false, true); } catch {} document.execCommand(cmd, false, val); later(); };
  const tool = (label, tip, fn, extra = {}) => h('button', { type: 'button', class: 'nptool', title: tip, 'aria-label': tip, onmousedown: (e) => e.preventDefault(), onclick: fn, ...extra }, label);
  const pick = (label, opts, fn) => h('select', { class: 'npsel', 'aria-label': label, title: label, onchange: (e) => { if (e.target.value) fn(e.target.value); e.target.value = ''; } }, h('option', { value: '' }, label), opts.map(([t, v]) => h('option', { value: v, style: label === 'Font' ? `font-family:${v}` : null }, t)));
  const swatches = (label, colors, cmd) => { const b = tool(label, label === 'A' ? 'Text color' : 'Highlight', (e) => popMenu(e.currentTarget, label === 'A' ? 'Text color' : 'Highlight', (show, close) => show(h('div', { class: 'avpick' }, colors.map((c) => h('button', { type: 'button', class: 'sw', style: `background:${c}`, 'aria-label': c, onmousedown: (x) => x.preventDefault(), onclick: () => { close(); run(cmd, c); } })), cmd === 'hiliteColor' && h('button', { type: 'button', class: 'sw none', 'aria-label': 'No highlight', title: 'No highlight', onmousedown: (x) => x.preventDefault(), onclick: () => { close(); run(cmd, 'transparent'); } }))))); if (label === 'A') b.innerHTML = '<span style="border-bottom:3px solid #ff1f4b;font-weight:800">A</span>'; else b.innerHTML = '<span style="background:#fff59d;padding:0 3px;border-radius:3px">ab</span>'; return b; };
  const todo = () => { ed.focus(); document.execCommand('insertHTML', false, '<ul class="todo"><li>&#8203;</li></ul>'); later(); };
  const bar = h('div', { class: 'npbar', role: 'toolbar', 'aria-label': 'Formatting' },
    pick('Font', NFONTS, (v) => run('fontName', v)), pick('Size', NSIZES, (v) => run('fontSize', v)), h('i', { class: 'npsep' }),
    tool(h('b', null, 'B'), 'Bold (Ctrl+B)', () => run('bold')), tool(h('i', null, 'I'), 'Italic (Ctrl+I)', () => run('italic')), tool(h('u', null, 'U'), 'Underline (Ctrl+U)', () => run('underline')), tool(h('s', null, 'S'), 'Strikethrough', () => run('strikeThrough')), h('i', { class: 'npsep' }),
    swatches('A', NCOLORS, 'foreColor'), swatches('H', NMARKS, 'hiliteColor'), h('i', { class: 'npsep' }),
    tool('• List', 'Bullet list', () => run('insertUnorderedList')), tool('1. List', 'Numbered list', () => run('insertOrderedList')), tool('☑ To-do', 'To-do list: click a box to check it off', todo), h('i', { class: 'npsep' }),
    tool('⟸', 'Align left', () => run('justifyLeft')), tool('≡', 'Center', () => run('justifyCenter')), tool('⟹', 'Align right', () => run('justifyRight')), h('i', { class: 'npsep' }),
    tool('↶', 'Undo (Ctrl+Z)', () => run('undo')), tool('↷', 'Redo (Ctrl+Y)', () => run('redo')), tool('Clear', 'Clear formatting', () => run('removeFormat')));
  ed.addEventListener('input', later); title.addEventListener('input', later); title.addEventListener('blur', () => flush());
  // Check a to-do off by clicking its box.
  ed.addEventListener('click', (e) => { const li = e.target.closest('ul.todo > li'); if (li && e.clientX - li.getBoundingClientRect().left < 26) { li.classList.toggle('done'); later(); } });
  ed.addEventListener('paste', (e) => { const t = e.clipboardData?.getData('text/plain'); if (t != null && !e.clipboardData.types.includes('text/html')) return; e.preventDefault(); document.execCommand('insertText', false, t || ''); });
  put($main, heading('Notes', status),
    h('div', { class: 'npwrap' },
      h('aside', { class: 'card npside' }, btn('+ New note', async () => { await flush(); const n = await api('POST', '/notepad'); d.notes.unshift(n); NP.id = n.id; open(); title.select(); }, 'main wide'), list),
      h('section', { class: 'card npmain' }, h('div', { class: 'row', style: 'gap:8px;margin-bottom:10px' }, title, btn('Delete note', async () => { const n = note(); if (!confirm(`Delete "${n.title}"? This can't be undone.`)) return; clearTimeout(NP.t); NP.dirty = false; await api('DELETE', `/notepad/${n.id}`); const fresh = await api('GET', '/notepad'); d.notes = fresh.notes; NP.id = d.notes[0].id; open(); toast('Note deleted.'); }, 'small del')), bar, ed, h('p', { class: 'hint', style: 'margin-top:8px' }, 'Saves as you type. Only you can see your notes.'))));
  open();
  const leave = () => { if (S.page !== 'notepad') { flush(); removeEventListener('hashchange', leave); } }; addEventListener('hashchange', leave);
  addEventListener('beforeunload', () => { if (NP.dirty) flush(); }, { once: true });
};
