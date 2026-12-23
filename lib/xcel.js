// Xcel: a spreadsheet inside PK CRM. Saved in this copy of PK only, and downloadable as a real Excel file.
const zlib = require('zlib');
const Calc = require('../public/calc');
const { readXlsx } = require('./xlsx');
const { parse: parseCsv } = require('./csv');

const MAX_SHEETS = 25, MAX_ROWS = 2000, MAX_COLS = 52, MAX_CELLS = 60000, MAX_TEXT = 4000;
const FONTS = ['Arial', 'Calibri', 'Times New Roman', 'Georgia', 'Courier New', 'Verdana'];
const color = (v) => (/^#[0-9a-f]{6}$/i.test(v || '') ? v.toLowerCase() : null);
const blankSheet = (n = 1) => ({ id: 's' + Date.now().toString(36) + n, name: `Sheet ${n}`, cells: {}, widths: {}, rows: 60, cols: 20 });

// Keep only what a sheet is allowed to hold.
function clean(doc) {
  if (!doc || !Array.isArray(doc.sheets) || !doc.sheets.length) throw new Error('Something was off with the sheet. Refresh and try again.');
  if (doc.sheets.length > MAX_SHEETS) throw new Error(`Up to ${MAX_SHEETS} tabs.`);
  let total = 0; const names = new Set();
  const sheets = doc.sheets.map((s, i) => {
    let name = String(s.name || `Sheet ${i + 1}`).replace(/[[\]:*?/\\]/g, '').trim().slice(0, 31) || `Sheet ${i + 1}`;
    while (names.has(name.toLowerCase())) name = (name.slice(0, 27) + ' ' + (i + 1)).trim(); names.add(name.toLowerCase());
    const rows = Math.min(MAX_ROWS, Math.max(10, Number(s.rows) || 60)), cols = Math.min(MAX_COLS, Math.max(5, Number(s.cols) || 20)), cells = {};
    for (const [ref, c] of Object.entries(s.cells || {})) {
      const at = Calc.split(ref); if (!at || at.r > rows || at.c > cols || !c || typeof c !== 'object') continue;
      const v = String(c.v ?? '').slice(0, MAX_TEXT), o = {};
      if (v) o.v = v;
      for (const k of ['b', 'i', 'u']) if (c[k]) o[k] = 1;
      if (color(c.color)) o.color = color(c.color); if (color(c.bg)) o.bg = color(c.bg);
      if (Number(c.size) >= 6 && Number(c.size) <= 48) o.size = Math.round(Number(c.size));
      if (FONTS.includes(c.font)) o.font = c.font;
      if (['left', 'center', 'right'].includes(c.align)) o.align = c.align;
      if (['$', '%', 'n'].includes(c.fmt)) o.fmt = c.fmt;
      if (Object.keys(o).length) { cells[ref.toUpperCase()] = o; total++; }
    }
    const widths = {}; for (const [k, w] of Object.entries(s.widths || {})) if (/^[A-Z]{1,2}$/.test(k) && Number(w) >= 30 && Number(w) <= 800) widths[k] = Math.round(Number(w));
    return { id: String(s.id || 's' + i).slice(0, 30), name, cells, widths, rows, cols };
  });
  if (total > MAX_CELLS) throw new Error('That is more than Xcel can hold. Split it into another tab or file.');
  return { sheets, zoom: Math.min(2, Math.max(0.5, Number(doc.zoom) || 1)) };
}

// ---------- Excel file ----------
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
const argb = (hex) => 'FF' + hex.slice(1).toUpperCase();
function zip(files) {
  const parts = [], dir = []; let at = 0;
  for (const [name, text] of files) {
    const raw = Buffer.from(text, 'utf8'), data = zlib.deflateRawSync(raw), crc = zlib.crc32(raw), nb = Buffer.from(name);
    const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(8, 8); head.writeUInt32LE(0x21, 10); head.writeUInt32LE(crc, 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(nb.length, 26);
    const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x0800, 8); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(0x21, 12); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(raw.length, 24); cd.writeUInt16LE(nb.length, 28); cd.writeUInt32LE(at, 42);
    parts.push(head, nb, data); dir.push(cd, nb); at += 30 + nb.length + data.length;
  }
  const cdBuf = Buffer.concat(dir), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, cdBuf, end]);
}
function toXlsx(doc) {
  const fonts = ['<font><sz val="11"/><name val="Arial"/></font>'], fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'], xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'], keys = { '': 0 };
  const idx = (list, x) => { let i = list.indexOf(x); if (i < 0) { list.push(x); i = list.length - 1; } return i; };
  const styleOf = (c, isMoney, typed) => {
    const fmt = c.fmt || (typed === '%' ? '%' : isMoney ? '$' : ''), key = JSON.stringify([c.b, c.i, c.u, c.color, c.bg, c.size, c.font, c.align, fmt]);
    if (key in keys) return keys[key];
    const font = `<font>${c.b ? '<b/>' : ''}${c.i ? '<i/>' : ''}${c.u ? '<u/>' : ''}<sz val="${c.size || 11}"/>${c.color ? `<color rgb="${argb(c.color)}"/>` : ''}<name val="${esc(c.font || 'Arial')}"/></font>`;
    const fill = c.bg ? `<fill><patternFill patternType="solid"><fgColor rgb="${argb(c.bg)}"/><bgColor indexed="64"/></patternFill></fill>` : null;
    const numFmt = fmt === '$' ? 164 : fmt === '%' ? 10 : 0, fontId = idx(fonts, font), fillId = fill ? idx(fills, fill) : 0;
    xfs.push(`<xf numFmtId="${numFmt}" fontId="${fontId}" fillId="${fillId}" borderId="0" xfId="0"${numFmt ? ' applyNumberFormat="1"' : ''}${fontId ? ' applyFont="1"' : ''}${fillId ? ' applyFill="1"' : ''}${c.align ? ` applyAlignment="1"><alignment horizontal="${c.align}"/></xf>` : '/>'}`);
    return (keys[key] = xfs.length - 1);
  };
  const sheetsXml = doc.sheets.map((s) => {
    const e = Calc.evaluate(s.cells), byRow = new Map();
    for (const ref of Object.keys(s.cells)) { const a = Calc.split(ref); if (!byRow.has(a.r)) byRow.set(a.r, []); byRow.get(a.r).push([a.c, ref]); }
    const rows = [...byRow.keys()].sort((a, b) => a - b).map((r) => `<row r="${r}">${byRow.get(r).sort((a, b) => a[0] - b[0]).map(([, ref]) => {
      const c = s.cells[ref], raw = String(c.v ?? ''), v = e.val(ref), typed = !raw.startsWith('=') && /%\s*$/.test(raw) ? '%' : '', st = styleOf(c, e.money(ref), typed), sa = st ? ` s="${st}"` : '';
      if (raw.startsWith('=')) return typeof v === 'number' ? `<c r="${ref}"${sa}><f>${esc(raw.slice(1))}</f><v>${v}</v></c>` : `<c r="${ref}"${sa} t="str"><f>${esc(raw.slice(1))}</f><v>${esc(v)}</v></c>`;
      if (typeof v === 'number') return `<c r="${ref}"${sa}><v>${v}</v></c>`;
      if (!raw) return `<c r="${ref}"${sa}/>`;
      return `<c r="${ref}"${sa} t="inlineStr"><is><t xml:space="preserve">${esc(raw)}</t></is></c>`;
    }).join('')}</row>`).join('');
    const cols = Object.entries(s.widths).map(([k, w]) => [Calc.colNum(k), w]).sort((a, b) => a[0] - b[0]).map(([n, w]) => `<col min="${n}" max="${n}" width="${(w / 7).toFixed(2)}" customWidth="1"/>`).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${rows}</sheetData></worksheet>`;
  });
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/></numFmts><fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${doc.sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${doc.sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${doc.sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${doc.sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', styles],
    ...sheetsXml.map((x, i) => [`xl/worksheets/sheet${i + 1}.xml`, x]),
  ];
  return zip(files);
}

function xcelRoutes({ app, h, db }) {
  const load = () => { const d = db.setting('xcel', null); return d && Array.isArray(d.sheets) && d.sheets.length ? d : { sheets: [blankSheet(1)], zoom: 1 }; };
  app.get('/api/xcel', h(() => ({ doc: load(), at: db.setting('xcelAt', null) })));
  app.put('/api/xcel', h((q) => { const doc = clean(q.body.doc), at = Date.now(); db.setSetting('xcel', doc); db.setSetting('xcelAt', at); return { at }; }));
  app.get('/api/xcel/download', async (req, res) => {
    try {
      const doc = clean(load()), only = String(req.query.sheet || ''), pick = only ? { ...doc, sheets: doc.sheets.filter((s) => s.id === only) } : doc;
      if (!pick.sheets.length) throw new Error('That tab is gone.');
      const name = (only ? pick.sheets[0].name : 'Xcel').replace(/[^\w .-]+/g, '').trim() || 'Xcel';
      res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}.xlsx"` }).send(toXlsx(pick));
    } catch (e) { res.status(400).json({ error: e.message }); }
  });
  // Bring in a spreadsheet as a new tab: words and numbers come in, formatting does not.
  app.post('/api/xcel/import', h((q) => {
    const rows = q.body.file ? readXlsx(Buffer.from(String(q.body.file), 'base64'), { keepBlank: true }) : parseCsv(String(q.body.text || '')).filter((r) => r.some((x) => String(x).trim()));
    if (!rows.some((r) => r.some((x) => String(x ?? '').trim()))) throw new Error('That file looks empty.');
    const cells = {}, width = Math.min(MAX_COLS, Math.max(...rows.map((r) => r.length)));
    rows.slice(0, MAX_ROWS).forEach((r, y) => r.slice(0, MAX_COLS).forEach((v, x) => { const t = String(v ?? '').trim(); if (t) cells[Calc.colName(x + 1) + (y + 1)] = { v: t.slice(0, MAX_TEXT) }; }));
    const name = String(q.body.name || 'Imported').replace(/\.(xlsx|csv)$/i, '').replace(/[[\]:*?/\\]/g, '').slice(0, 31) || 'Imported';
    return { sheet: { id: 's' + Date.now().toString(36), name, cells, widths: {}, rows: Math.max(60, Math.min(MAX_ROWS, rows.length + 20)), cols: Math.max(20, width + 2) } };
  }));
}
module.exports = { xcelRoutes, toXlsx, clean };
