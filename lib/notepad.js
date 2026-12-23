// Notes: a private notepad with formatting. Kept in this copy only.
const crypto = require('crypto');

const TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'strike', 'br', 'p', 'div', 'span', 'font', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'blockquote', 'hr', 'mark', 'sub', 'sup']);
const STYLE = /^(color|background-color|font-size|font-family|font-weight|font-style|text-decoration(-line)?|text-align)$/;
// Keep only formatting: no scripts, links, pictures or event handlers.
function clean(html) {
  let s = String(html || '').slice(0, 400000);
  s = s.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|iframe|object|embed|svg|math|template|noscript)[\s\S]*?<\/\1\s*>/gi, '');
  return s.replace(/<\/?([a-zA-Z0-9]+)([^>]*)>/g, (all, tag, attrs) => {
    const t = tag.toLowerCase(); if (!TAGS.has(t)) return '';
    if (all.startsWith('</')) return `</${t}>`;
    const keep = [];
    const style = /\sstyle\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attrs);
    if (style) { const ok = (style[2] ?? style[3] ?? '').split(';').map((x) => x.split(':')).filter(([k, v]) => k && v && STYLE.test(k.trim().toLowerCase()) && !/url\(|expression|javascript|[<>"]/i.test(v)).map(([k, v]) => `${k.trim().toLowerCase()}:${v.trim()}`); if (ok.length) keep.push(`style="${ok.join(';')}"`); }
    const cls = /\sclass\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attrs); if (cls) { const c = (cls[2] ?? cls[3] ?? '').split(/\s+/).filter((x) => ['todo', 'done'].includes(x)); if (c.length) keep.push(`class="${c.join(' ')}"`); }
    if (t === 'font') { const color = /\scolor\s*=\s*"?(#[0-9a-f]{3,8}|[a-z]+)"?/i.exec(attrs), face = /\sface\s*=\s*"([^"<>]{1,60})"/i.exec(attrs), size = /\ssize\s*=\s*"?([1-7])"?/i.exec(attrs); if (color) keep.push(`color="${color[1]}"`); if (face) keep.push(`face="${face[1]}"`); if (size) keep.push(`size="${size[1]}"`); }
    return `<${t}${keep.length ? ' ' + keep.join(' ') : ''}>`;
  });
}

function notepadRoutes({ app, h, db }) {
  const all = () => db.setting('notepad', null) || { notes: [{ id: 'n1', title: 'My notes', html: '', at: Date.now() }] };
  const save = (d) => { if (JSON.stringify(d).length > 2_000_000) throw new Error('Your notes are too big to save. Delete an old note first.'); db.setSetting('notepad', d); };
  app.get('/api/notepad', h(() => all()));
  app.post('/api/notepad', h(() => { const d = all(); if (d.notes.length >= 200) throw new Error('That is a lot of notes. Delete some first.'); const n = { id: 'n' + crypto.randomBytes(5).toString('hex'), title: 'New note', html: '', at: Date.now() }; d.notes.unshift(n); save(d); return n; }));
  app.put('/api/notepad/:id', h((q) => {
    const d = all(), n = d.notes.find((x) => x.id === q.params.id); if (!n) throw new Error('That note is gone. Refresh the page.');
    if (typeof q.body.title === 'string') n.title = q.body.title.trim().slice(0, 80) || 'Untitled';
    if (typeof q.body.html === 'string') n.html = clean(q.body.html);
    n.at = Date.now(); save(d); return { ok: true, at: n.at };
  }));
  app.delete('/api/notepad/:id', h((q) => { const d = all(); d.notes = d.notes.filter((x) => x.id !== q.params.id); if (!d.notes.length) d.notes.push({ id: 'n1', title: 'My notes', html: '', at: Date.now() }); save(d); return { ok: true }; }));
}
module.exports = { notepadRoutes, clean };
