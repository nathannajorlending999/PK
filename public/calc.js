// Sheet math for the P&L: =A1+B2, =SUM(B5:D5), AVERAGE, MIN, MAX, ROUND, ABS, IF.
// Used by the page and by the server (for the Excel download), so both get the same answers.
(function (root) {
  const colNum = (s) => [...s.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  const colName = (n) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
  const split = (ref) => { const m = /^\$?([A-Z]{1,3})\$?(\d{1,5})$/i.exec(ref); return m ? { c: colNum(m[1]), r: Number(m[2]) } : null; };
  // A typed value as a number: 1,200  $1,200.50  -45  12%  (300) all count.
  function num(raw) {
    const t = String(raw ?? '').trim(); if (!t) return null;
    const neg = /^\(.*\)$/.test(t), s = t.replace(/^\((.*)\)$/, '$1').replace(/[$,\s]/g, '');
    if (!/^-?\d*\.?\d+%?$/.test(s)) return null;
    let n = parseFloat(s); if (s.endsWith('%')) n /= 100; return neg ? -n : n;
  }
  function tokens(src) {
    const out = []; let i = 0;
    while (i < src.length) {
      const ch = src[i];
      if (/\s/.test(ch)) { i++; continue; }
      let m;
      if ((m = /^\$?[A-Z]{1,3}\$?\d{1,5}(:\$?[A-Z]{1,3}\$?\d{1,5})?/i.exec(src.slice(i))) && src[i + m[0].length] !== '(') { out.push({ t: m[1] ? 'range' : 'ref', v: m[0].replace(/\$/g, '').toUpperCase() }); i += m[0].length; continue; }
      if ((m = /^[A-Z]+(?=\()/i.exec(src.slice(i)))) { out.push({ t: 'fn', v: m[0].toUpperCase() }); i += m[0].length; continue; }
      if ((m = /^\d*\.?\d+(e[+-]?\d+)?%?/i.exec(src.slice(i)))) { out.push({ t: 'num', v: m[0].endsWith('%') ? parseFloat(m[0]) / 100 : parseFloat(m[0]) }); i += m[0].length; continue; }
      if ((m = /^"([^"]*)"/.exec(src.slice(i)))) { out.push({ t: 'str', v: m[1] }); i += m[0].length; continue; }
      if ((m = /^(<=|>=|<>|[-+*/^(),<>=&])/.exec(src.slice(i)))) { out.push({ t: 'op', v: m[0] }); i += m[0].length; continue; }
      throw new Error('bad');
    }
    return out;
  }
  function evaluate(cells) {
    const done = {}, busy = new Set();
    const rangeVals = (r) => { const [a, b] = r.split(':').map(split); const out = []; if (!a || !b) throw new Error('ref'); for (let y = Math.min(a.r, b.r); y <= Math.max(a.r, b.r); y++) for (let x = Math.min(a.c, b.c); x <= Math.max(a.c, b.c); x++) out.push(val(colName(x) + y)); return out; };
    const FN = {
      SUM: (a) => a.flat().reduce((s, v) => s + (typeof v === 'number' ? v : 0), 0),
      AVERAGE: (a) => { const n = a.flat().filter((v) => typeof v === 'number'); return n.length ? n.reduce((s, v) => s + v, 0) / n.length : 0; },
      MIN: (a) => { const n = a.flat().filter((v) => typeof v === 'number'); return n.length ? Math.min(...n) : 0; },
      MAX: (a) => { const n = a.flat().filter((v) => typeof v === 'number'); return n.length ? Math.max(...n) : 0; },
      ROUND: (a) => { const p = 10 ** (toN(a[1]) || 0); return Math.round(toN(a[0]) * p) / p; },
      ABS: (a) => Math.abs(toN(a[0])),
      IF: (a) => (truthy(a[0]) ? a[1] ?? true : a[2] ?? false),
      COUNT: (a) => a.flat().filter((v) => typeof v === 'number').length,
    };
    const toN = (v) => { if (Array.isArray(v)) v = v[0]; if (typeof v === 'number') return v; if (typeof v === 'string' && /^#[A-Z/0!?]+!?$/.test(v)) throw new Error(v); if (v === '' || v == null) return 0; const n = num(v); if (n == null) throw new Error('#VALUE!'); return n; };
    const truthy = (v) => (typeof v === 'number' ? v !== 0 : !!v);
    function run(src) {
      const tk = tokens(src); let p = 0;
      const peek = () => tk[p], eat = (v) => { if (tk[p]?.v === v) { p++; return true; } return false; };
      const cmp = () => { let a = cat(); for (;;) { const o = peek(); if (o?.t === 'op' && ['=', '<>', '<', '>', '<=', '>='].includes(o.v)) { p++; const b = cat(), x = typeof a === 'number' && typeof b === 'number' ? [a, b] : [String(a), String(b)]; a = { '=': x[0] === x[1], '<>': x[0] !== x[1], '<': x[0] < x[1], '>': x[0] > x[1], '<=': x[0] <= x[1], '>=': x[0] >= x[1] }[o.v] ? 1 : 0; } else return a; } };
      const cat = () => { let a = add(); while (eat('&')) a = String(a ?? '') + String(add() ?? ''); return a; };
      const add = () => { let a = mul(); for (;;) { if (eat('+')) a = toN(a) + toN(mul()); else if (eat('-')) a = toN(a) - toN(mul()); else return a; } };
      const mul = () => { let a = pow(); for (;;) { if (eat('*')) a = toN(a) * toN(pow()); else if (eat('/')) { const b = toN(pow()); if (b === 0) throw new Error('#DIV/0!'); a = toN(a) / b; } else return a; } };
      const pow = () => { let a = unary(); while (eat('^')) a = toN(a) ** toN(unary()); return a; };
      const unary = () => { if (eat('-')) return -toN(unary()); if (eat('+')) return toN(unary()); return atom(); };
      const atom = () => {
        const x = tk[p++]; if (!x) throw new Error('bad');
        if (x.t === 'num' || x.t === 'str') return x.v;
        if (x.t === 'ref') { const v = val(x.v); return v === '' ? 0 : v; }
        if (x.t === 'range') return rangeVals(x.v);
        if (x.t === 'fn') { const f = FN[x.v]; if (!f) throw new Error('#NAME?'); eat('('); const args = []; if (!eat(')')) { do args.push(cmp()); while (eat(',')); if (!eat(')')) throw new Error('bad'); } return f(args); }
        if (x.v === '(') { const v = cmp(); if (!eat(')')) throw new Error('bad'); return v; }
        throw new Error('bad');
      };
      const v = cmp(); if (p < tk.length) throw new Error('bad'); return Array.isArray(v) ? v[0] ?? 0 : v;
    }
    function val(ref) {
      if (ref in done) return done[ref];
      const raw = cells[ref]?.v; if (raw == null || raw === '') return (done[ref] = '');
      const s = String(raw);
      if (!s.startsWith('=')) { const n = num(s); return (done[ref] = n == null ? s : n); }
      if (busy.has(ref)) return '#LOOP!';
      busy.add(ref); let out;
      try { out = run(s.slice(1)); if (typeof out === 'number' && !isFinite(out)) out = '#NUM!'; } catch (e) { out = /^#/.test(e.message) ? e.message : '#ERROR'; }
      busy.delete(ref); return (done[ref] = out);
    }
    // A formula shows dollars when what it adds up is in dollars.
    const cash = {}, seenCash = new Set();
    function money(ref) {
      if (ref in cash) return cash[ref]; const c = cells[ref], raw = String(c?.v ?? '').trim();
      if (c?.fmt) return (cash[ref] = c.fmt === '$');
      if (!raw.startsWith('=')) return (cash[ref] = /^\(?-?\$/.test(raw));
      if (seenCash.has(ref)) return false; seenCash.add(ref);
      let any = false; try { for (const t of tokens(raw.slice(1))) { if (t.t === 'ref' && money(t.v)) any = true; if (t.t === 'range') { const [a, b] = t.v.split(':').map(split); for (let y = Math.min(a.r, b.r); y <= Math.max(a.r, b.r) && !any; y++) for (let x = Math.min(a.c, b.c); x <= Math.max(a.c, b.c); x++) if (money(colName(x) + y)) { any = true; break; } } } } catch {}
      return (cash[ref] = any);
    }
    return { val, money };
  }
  // How a value looks in its box.
  function show(v, cell, isMoney) {
    if (v === '' || v == null) return '';
    if (typeof v !== 'number') return String(v);
    const f = cell?.fmt, raw = String(cell?.v || '');
    if (f === '%' || (!f && !raw.startsWith('=') && raw.trim().endsWith('%'))) return (v * 100).toLocaleString('en-US', { maximumFractionDigits: 2 }) + '%';
    if (f === '$' || (!f && (isMoney || /^\(?-?\$/.test(raw.trim())))) return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: Math.abs(v) % 1 ? 2 : 0, maximumFractionDigits: 2 });
    return v.toLocaleString('en-US', { maximumFractionDigits: 4 });
  }
  const api = { evaluate, show, num, colName, colNum, split };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.Calc = api;
})(typeof window !== 'undefined' ? window : globalThis);
