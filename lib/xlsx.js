// Reads the first sheet of an Excel file into rows of text. Only what a list of people needs.
const zlib = require('zlib');
const MAX = 60e6;
function unzip(buf) {
  let e = -1; for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65600); i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('That is not an Excel file I can read. Save it as .xlsx or .csv and try again.');
  const files = new Map(); let p = buf.readUInt32LE(e + 16);
  for (let n = buf.readUInt16LE(e + 10); n > 0 && p + 46 <= buf.length && buf.readUInt32LE(p) === 0x02014b50; n--) {
    const how = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), at = buf.readUInt32LE(p + 42);
    files.set(buf.toString('utf8', p + 46, p + 46 + nl), () => {
      const from = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28), raw = buf.subarray(from, from + size);
      return (how === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: MAX }) : raw).toString('utf8');
    });
    p += 46 + nl + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return (name) => files.get(name)?.();
}
const text = (s) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|amp|quot|apos));/gi, (_, x, d, n) => (n ? { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[n.toLowerCase()] : String.fromCodePoint(Math.min(0x10ffff, x ? parseInt(x, 16) : +d))));
const words = (x) => text([...x.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)].map((m) => m[1] || '').join(''));
function readXlsx(buf, opts = {}) {
  let get, book, sheet;
  try {
    get = unzip(buf); book = get('xl/workbook.xml') || '';
    const id = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(book)?.[1], rel = [...(get('xl/_rels/workbook.xml.rels') || '').matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((r) => r.includes(`Id="${id}"`));
    const to = /Target="([^"]+)"/.exec(rel || '')?.[1] || 'worksheets/sheet1.xml'; sheet = get(to.startsWith('/') ? to.slice(1) : 'xl/' + to);
  } catch (e) { throw /Excel file/.test(e.message) ? e : new Error('That Excel file could not be opened. Save it as .csv and try again.'); }
  if (!sheet) throw new Error('I could not find a sheet in that Excel file.');
  const shared = [...(get('xl/sharedStrings.xml') || '').matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map((m) => words(m[1] || '')), rows = [];
  for (const r of sheet.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const at = Number(/\br="(\d+)"/.exec(r[1])?.[1]); if (opts.keepBlank && at > rows.length + 1 && at < 100000) while (rows.length < at - 1) rows.push([]);
    const row = []; let next = 0;
    for (const c of (r[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /\br="([A-Z]{1,3})\d+"/.exec(c[1])?.[1], i = ref ? [...ref].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0) - 1 : next, kind = /\bt="(\w+)"/.exec(c[1])?.[1], v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(c[2] || '')?.[1]; next = i + 1;
      row[i] = kind === 's' ? shared[+v] ?? '' : kind === 'inlineStr' ? words(c[2] || '') : v == null ? '' : kind ? text(v) : /e/i.test(v) || /\.0+$/.test(v) ? String(Number(v)) : v;
    }
    rows.push(Array.from(row, (x) => x ?? ''));
  }
  return opts.keepBlank ? rows : rows.filter((r) => r.some((x) => String(x).trim()));
}
module.exports = { readXlsx };
