// Phone helpers: cleaning numbers, where a number is, legal calling hours, local presence.
const AREA = require('./areacodes.json'); // area code -> [state, [time zones]]

function normalize(raw) {
  let d = String(raw ?? '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) ? '+1' + d : null;
}
const areaOf = (p) => p.slice(2, 5);
const pretty = (p) => p ? `(${p.slice(2, 5)}) ${p.slice(5, 8)}-${p.slice(8)}` : '';
const stateOfNumber = (p) => AREA[areaOf(p)]?.[0] || null;

const STATE_ZONES = {};
for (const [st, zones] of Object.values(AREA)) for (const z of zones) (STATE_ZONES[st] ||= new Set()).add(z);

const NAMES = { alabama:'AL',alaska:'AK',arizona:'AZ',arkansas:'AR',california:'CA',colorado:'CO',connecticut:'CT',delaware:'DE','district of columbia':'DC',florida:'FL',georgia:'GA',hawaii:'HI',idaho:'ID',illinois:'IL',indiana:'IN',iowa:'IA',kansas:'KS',kentucky:'KY',louisiana:'LA',maine:'ME',maryland:'MD',massachusetts:'MA',michigan:'MI',minnesota:'MN',mississippi:'MS',missouri:'MO',montana:'MT',nebraska:'NE',nevada:'NV','new hampshire':'NH','new jersey':'NJ','new mexico':'NM','new york':'NY','north carolina':'NC','north dakota':'ND',ohio:'OH',oklahoma:'OK',oregon:'OR',pennsylvania:'PA','rhode island':'RI','south carolina':'SC','south dakota':'SD',tennessee:'TN',texas:'TX',utah:'UT',vermont:'VT',virginia:'VA',washington:'WA','west virginia':'WV',wisconsin:'WI',wyoming:'WY' };
function cleanState(s) {
  const t = String(s ?? '').trim();
  if (STATE_ZONES[t.toUpperCase()]) return t.toUpperCase();
  return NAMES[t.toLowerCase()] || null;
}

// Every zone the person could be in. People move and keep numbers, so if the
// home state differs from the number's state, both must be inside calling hours.
function zonesFor(phone, state) {
  const a = AREA[areaOf(phone)];
  const z = new Set(a ? a[1] : []);
  if (state && STATE_ZONES[state] && (!a || a[0] !== state)) STATE_ZONES[state].forEach((x) => z.add(x));
  return [...z];
}
// The zone(s) to show as the client's local time. Their home state wins over an
// out-of-state cell number. Two come back only where it truly can't be told apart.
function clockZones(phone, state, hint) {
  const a = AREA[areaOf(phone)];
  let z;
  if (a && (!state || a[0] === state)) z = a[1];
  else if (state) {
    const n = {}; let total = 0;
    for (const [st, zones] of Object.values(AREA)) if (st === state) { total++; for (const x of zones) n[x] = (n[x] || 0) + 1 / zones.length; }
    const order = Object.keys(n).sort((x, y) => n[y] - n[x]);
    z = order.length && n[order[0]] / total >= 0.8 ? order.slice(0, 1) : order;
  } else z = [];
  // Zones that keep the same time count as one; the far Aleutians are left out of the display.
  const same = { 'America/Boise': 'America/Denver', 'America/North_Dakota/Center': 'America/Chicago', 'America/Juneau': 'America/Anchorage' };
  z = [...new Set(z.filter((x) => x !== 'America/Adak').map((x) => same[x] || x))];
  return z.length > 1 && z.includes(hint) ? [hint] : z;
}
// Hours from UTC right now, so daylight saving (and Arizona) sort correctly.
function offsetOf(zone, now = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(now).map((x) => [x.type, +x.value]));
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - now) / 9e5) / 4;
}
// Sorting people. "contact": last time you were in touch. "zone": Eastern (their day starts first) to Hawaii.
const SORTS = ['name', 'contact-old', 'contact-new', 'zone-early', 'zone-late', 'today-yes', 'today-no', 'cash-high', 'cash-low', 'value-high', 'value-low', 'loan-high', 'loan-low', 'credit-high', 'credit-low', 'created-new', 'created-old', 'texted-yes', 'texted-no'];
const MONEY = { cash: 'c.amt_cash', value: 'c.amt_value', loan: 'c.amt_loan', credit: 'c.amt_credit' };
const LAST_CONTACT = "NULLIF(MAX(COALESCE(c.last_contact,0), COALESCE((SELECT MAX(started_at) FROM calls k WHERE k.phone=c.phone AND k.result='talked'),0), COALESCE((SELECT MAX(started_at) FROM ai_calls a WHERE a.phone=c.phone AND a.result IN ('talked','booked','transferred')),0)),0)";
function orderBy(sort, zones) {
  const old = `${LAST_CONTACT} IS NULL, ${LAST_CONTACT}`;
  const m = /^(cash|value|loan|credit)-(high|low)$/.exec(sort || ''); if (m) { const col = `CAST(${MONEY[m[1]]} AS REAL)`; return `(${MONEY[m[1]]} IS NULL OR ${col} <= 0), ${col} ${m[2] === 'high' ? 'DESC' : 'ASC'}, c.first COLLATE NOCASE, c.id`; }
  if (sort === 'created-new' || sort === 'created-old') return `c.created_at IS NULL, c.created_at ${sort === 'created-new' ? 'DESC' : 'ASC'}, c.id`;
  if (sort === 'texted-yes' || sort === 'texted-no') return `COALESCE(c.mine_at,0) >= ${new Date().setHours(0, 0, 0, 0)} ${sort === 'texted-yes' ? 'DESC' : 'ASC'}, c.first COLLATE NOCASE, c.last COLLATE NOCASE, c.id`;
  if (sort === 'contact-old') return `${old}, c.id`;
  if (sort === 'contact-new') return `${old} DESC, c.id`;
  if (sort === 'zone-early' || sort === 'zone-late') {
    const known = zones.filter((z) => /^[A-Za-z_/|]+$/.test(z)).map((z) => { try { return `WHEN '${z}' THEN ${-offsetOf(z.split('|')[0])}`; } catch { return ''; } }).join(' ');
    const rank = known ? `CASE c.zone ${known} END` : 'NULL';
    return `${rank} IS NULL, ${rank} ${sort === 'zone-late' ? 'DESC' : 'ASC'}, ${old}, c.id`;
  }
  if (sort === 'today-yes' || sort === 'today-no') {
    const from = new Date().setHours(0, 0, 0, 0), out = (t, d) => `SELECT phone FROM ${t} WHERE started_at>=${from} AND ${d}='out' AND COALESCE(result,'')<>'failed'`;
    return `c.phone IS NOT NULL AND c.phone IN (${out('calls', 'direction')} UNION ${out('ai_calls', 'dir')}) ${sort === 'today-yes' ? 'DESC' : 'ASC'}, c.first COLLATE NOCASE, c.last COLLATE NOCASE, c.id`;
  }
  return null;
}
const fmts = {};
function localTime(zone, now) {
  const f = fmts[zone] ||= new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
  const o = Object.fromEntries(f.formatToParts(now).map((p) => [p.type, p.value]));
  return { day: o.weekday, hour: +o.hour + +o.minute / 60 };
}
function canCallNow(phone, state, hours, now = Date.now()) {
  const zones = zonesFor(phone, state);
  if (!zones.length) return { ok: false, why: 'unknown location' };
  const start = Math.max(8, hours.start), end = Math.min(21, hours.end); // federal limits can't be loosened
  for (const z of zones) {
    const t = localTime(z, now);
    if (t.hour < start || t.hour >= end) return { ok: false, why: 'outside calling hours' };
    if (t.day === 'Sun' && !hours.sunday) return { ok: false, why: 'Sunday' };
  }
  return { ok: true };
}

// Local presence: same area code, then same state, then the main number.
function pickCallerId(phone, numbers, mainNumber) {
  const by = (f) => numbers.filter(f).sort((a, b) => a.last_used - b.last_used)[0];
  const st = stateOfNumber(phone);
  const area = by((n) => areaOf(n.phone) === areaOf(phone));
  if (area) return { number: area.phone, match: 'area code' };
  const state = st && by((n) => stateOfNumber(n.phone) === st);
  if (state) return { number: state.phone, match: 'state' };
  const main = numbers.find((n) => n.phone === mainNumber) || by(() => true);
  return main ? { number: main.phone, match: 'main number' } : null;
}
module.exports = { normalize, areaOf, pretty, stateOfNumber, cleanState, zonesFor, clockZones, SORTS, LAST_CONTACT, orderBy, canCallNow, pickCallerId };
