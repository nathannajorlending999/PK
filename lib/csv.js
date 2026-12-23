// Spreadsheets of leads, from any CRM. PK guesses what each column is, you can change the guesses, and then it reads the people.
const { normalize, cleanState } = require('./phone');
function parse(text) {
  const rows = []; let row = [], f = '', q = false;
  text = text.replace(/^\uFEFF/, '');
  // Some programs save with semicolons or tabs instead of commas.
  const top = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, ''), n = (c) => top.split(c).length, sep = n('\t') > n(',') ? '\t' : n(';') > n(',') ? ';' : ',';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === sep) { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
// What a column can be. "keep" saves it on the client under its own name; "skip" leaves it out.
const FIELDS = { first: 'First name', last: 'Last name', full: 'Full name', phone: 'Phone', email: 'Email', address: 'Address', city: 'City', state: 'State', zip: 'Zip', birthday: 'Date of birth', stage: 'Stage or status', tags: 'Tags', source: 'Lead source', notes: 'Notes', dnc: 'Do not call', created: 'Date added', keep: 'Keep as a detail', skip: 'Leave out' };
const NAMES = { first: ['firstname', 'first', 'fname', 'givenname', 'contactfirstname', 'leadfirstname'], last: ['lastname', 'last', 'lname', 'surname', 'familyname', 'contactlastname', 'leadlastname'], full: ['fullname', 'name', 'contactname', 'prospectname', 'leadname', 'clientname', 'customername', 'contact'],
  phone: ['phone', 'phonenumber', 'mobile', 'mobilephone', 'mobilenumber', 'cell', 'cellphone', 'cellnumber', 'primaryphone', 'phone1', 'contactphone', 'telephone', 'tel', 'homephone', 'phonehome', 'phonemobile', 'phonecell', 'dayphone', 'eveningphone', 'workphone', 'phone2', 'phone3', 'secondaryphone', 'alternatephone', 'altphone', 'otherphone'],
  email: ['email', 'emailaddress', 'primaryemail', 'email1', 'contactemail'], address: ['address', 'address1', 'addressline1', 'street', 'streetaddress', 'mailingaddress', 'homeaddress', 'mailingstreet'], city: ['city', 'propertycity', 'mailingcity', 'homecity'], state: ['state', 'prospectstate', 'propertystate', 'mailingstate', 'stateprovince', 'homestate', 'region'], zip: ['zip', 'zipcode', 'postalcode', 'postcode', 'mailingzip'],
  birthday: ['dob', 'dateofbirth', 'birthday', 'birthdate'], stage: ['stage', 'status', 'leadstatus', 'leadstage', 'pipelinestage', 'contactstatus', 'dealstage', 'opportunitystage', 'disposition'], tags: ['tags', 'tag', 'labels'], source: ['leadsource', 'source', 'originalsource', 'campaignsource'], notes: ['notes', 'note', 'comments', 'comment'],
  dnc: ['donotcall', 'dnc', 'donotcontact', 'optout', 'optedout', 'unsubscribed', 'dnd'], created: ['createdat', 'datecreated', 'created', 'createddate', 'createdon', 'dateadded', 'leaddate', 'createdate', 'createdtime'] };
// Never kept, whatever you pick: numbers that belong to a person's identity or bank.
const SECRET = /\bssn\b|ssn|social.?(security|sec\b|insurance)|^social$|routing|\b(bank|checking|savings).?account|account.?(no|num|#)|card.?(no|num|#)|\bcvv\b|passport|driver'?s?.?licen[cs]e/i;
const bare = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// Lead lists from a data company come with about 80 coded columns. These are the ones worth seeing, under plain names.
const LIST = { loanbalance: 'Current loan amount', cashoutamount: 'Cash out amount', hcvalue: 'Home value', ficoscore: 'Credit score', birthday: 'Date of birth', addressline1: 'Address', zipcode: 'Zip', currentlender: 'Current lender', currentmtgpayment: 'Mortgage payment', mtgloantype: 'Loan type', ttlbalcombinedrevunsinstalltrds: 'Credit card and other debt', monpmtrevtrds: 'Monthly card payments' };
const MONEY = /amount|value|payment|debt/i, dollars = (v) => (Number.isFinite(Number(v)) ? '$' + Math.round(Number(v)).toLocaleString('en-US') : v);
const tidy = (name, v) => (name === 'Date of birth' ? v.replace(/^(\d{4})(\d\d)(\d\d)$/, '$2/$3/$1') : name === 'Zip' ? v.padStart(5, '0') : MONEY.test(name) ? dollars(v) : v);
function fromList(head, r) {
  const at = (k) => (r[head.indexOf(k)] || '').trim(), info = {}, no = (k) => !/^(n|no|0|false)$/i.test(at(k));
  for (const [k, name] of Object.entries(LIST)) if (at(k)) info[name] = tidy(name, at(k)).slice(0, 200);
  // Up to three numbers, each marked if it is on the Do Not Call Registry. Use the first one that is clear.
  const nums = [['phonenumber', 'phone1indnclist'], ['phone2', 'phone2indnclist'], ['phone3', 'phone3indnclist']].map(([p, d]) => ({ phone: normalize(at(p)), dnc: no(d) })).filter((x) => x.phone), ok = nums.find((x) => !x.dnc);
  const stop = /opt(ed)?[ -]?out|stop|unsub/i.test(at('smsstatus')) ? 'opted out of texts on the lead list' : /^(y|yes|true|1)$/i.test(at('inlitigatorlist')) ? 'on the list of people who sue callers' : !ok && nums.length ? 'on the Do Not Call Registry' : null;
  return { phone: (ok || nums[0])?.phone || null, info, blocked: stop, swapped: !!ok && ok !== nums[0], listed: true };
}
const isCoded = (head) => head.includes('phone1indnclist') && head.includes('phonenumber');
const rowsOf = (text) => { const rows = Array.isArray(text) ? text : parse(text); if (rows.length < 2) throw new Error('That file has no rows in it.'); return rows; };
// What each column probably is.
function guess(rows) {
  const head = rows[0].map(bare), out = head.map(() => null), once = new Set();
  // Go through the names in order, so "Status" does not beat "Stage" and "Name" does not beat "Full name".
  for (const [field, names] of Object.entries(NAMES)) for (const n of names) head.forEach((h, i) => { if (h !== n || out[i] || SECRET.test(rows[0][i]) || (field !== 'phone' && once.has(field))) return; out[i] = field; once.add(field); });
  if (once.has('first')) out.forEach((f, i) => { if (f === 'full') out[i] = 'keep'; });
  const look = (i, test) => { const v = rows.slice(1, 40).map((r) => String(r[i] || '').trim()).filter(Boolean); return v.length > 0 && v.filter(test).length >= v.length * 0.6; };
  head.forEach((h, i) => {
    if (out[i]) return;
    if (SECRET.test(rows[0][i])) out[i] = 'skip';
    else if (/phone|mobile|cell/.test(h) && !/type|dnc|status|ext/.test(h) && look(i, normalize)) out[i] = 'phone';
    else if (/email/.test(h) && !once.has('email') && look(i, (v) => /@/.test(v))) { out[i] = 'email'; once.add('email'); }
    else out[i] = look(i, () => true) ? 'keep' : 'skip';
  });
  return out;
}
// The columns of a file, a few samples of each, and PK's guesses.
function look(text) {
  const rows = rowsOf(text), coded = isCoded(rows[0].map(bare)), g = guess(rows);
  return { rows: rows.length - 1, coded, fields: FIELDS, columns: rows[0].map((name, i) => ({ name: name.trim() || `Column ${i + 1}`, guess: g[i], secret: SECRET.test(name), sample: SECRET.test(name) ? '' : [...new Set(rows.slice(1, 30).map((r) => String(r[i] || '').trim()).filter(Boolean))].slice(0, 2).join(', ').slice(0, 60) })) };
}
// Excel keeps dates as a count of days.
const dateOf = (v) => { const s = String(v || '').trim(); if (/^\d{4,5}(\.\d+)?$/.test(s) && Number(s) > 366) return new Date(Date.UTC(1899, 11, 30) + Math.round(Number(s) * 864e5)); const m = /^(\d{4})-?(\d\d)-?(\d\d)$/.exec(s); const t = m ? Date.UTC(+m[1], m[2] - 1, +m[3]) : Date.parse(s); return Number.isFinite(t) ? new Date(t) : null; };
const birthOf = (v) => { const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(v); if (m) return `${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${m[3]}`; const d = /^\d{4,8}(\.\d+)?$|^\d{4}-\d\d-\d\d/.test(v) ? dateOf(v.slice(0, 10)) : null; return d ? `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}/${d.getUTCFullYear()}` : v; };
const YES = /^(1|y|yes|true|x|on|dnc|do not (call|contact)|opted? ?out|unsubscribed|stop)$/i, NOCALL = /\b(do not (call|contact)|dnc|opted? ?out|unsubscribed)\b/i;
function toContacts(text, map) {
  const rows = rowsOf(text), head = rows[0].map(bare);
  const coded = isCoded(head), g = guess(rows), use = rows[0].map((name, i) => (SECRET.test(name) ? 'skip' : Array.isArray(map) && FIELDS[map[i]] ? map[i] : g[i]));
  if (!coded && !use.includes('phone')) throw new Error('Pick which column is the phone number.');
  const at = (r, f) => { for (let i = 0; i < use.length; i++) if (use[i] === f && String(r[i] || '').trim()) return String(r[i]).trim(); return ''; };
  return rows.slice(1).map((r) => {
    let first = at(r, 'first').slice(0, 50), last = at(r, 'last').slice(0, 50);
    if (!first && at(r, 'full')) { const n = at(r, 'full'), p = /^([^,]+),\s*(\S.*)$/.exec(n); const w = p ? [...p[2].split(/\s+/), p[1]] : n.split(/\s+/); first = w.shift(); last ||= w.join(' '); }
    const base = { first, last, email: at(r, 'email').slice(0, 200), city: at(r, 'city').slice(0, 200), state: cleanState(at(r, 'state')) };
    if (coded) return { ...base, tags: [], ...fromList(head, r) };
    const info = {}, nums = [];
    rows[0].forEach((name, i) => {
      const v = String(r[i] || '').trim(); if (!v) return;
      if (use[i] === 'phone') { const p = normalize(v); if (p && !nums.includes(p)) nums.push(p); }
      else if (use[i] === 'keep' && Object.keys(info).length < 60) info[name.trim() || `Column ${i + 1}`] = v.slice(0, 500);
    });
    for (const [f, name] of [['address', 'Address'], ['zip', 'Zip'], ['source', 'Lead source']]) if (at(r, f)) info[name] = at(r, f).slice(0, 200);
    if (at(r, 'birthday')) info['Date of birth'] = birthOf(at(r, 'birthday')).slice(0, 40);
    nums.slice(1).forEach((p, i) => { info[`Phone ${i + 2}`] = p.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3'); });
    const stage = at(r, 'stage').slice(0, 80), tags = [...new Set(at(r, 'tags').split(/[,;|]/).map((t) => t.trim().slice(0, 60)).filter(Boolean))].slice(0, 30), made = dateOf(at(r, 'created'));
    return { ...base, phone: nums[0] || null, info, stage, tags, notes: at(r, 'notes').slice(0, 5000), created: made && made < Date.now() + 864e5 ? +made : null,
      blocked: YES.test(at(r, 'dnc')) || NOCALL.test(stage) || tags.some((t) => NOCALL.test(t)) ? 'do not call' : null };
  });
}
module.exports = { parse, toContacts, look, FIELDS };
