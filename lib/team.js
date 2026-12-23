// Team: people who sign in to your PK with their own email and password, and the leads each one has claimed.
// The owner keeps signing in with the app password. A teammate joins through a one-time invite link and makes their own password.
const crypto = require('crypto');

// What a teammate can use. The owner always has everything.
const PERMS = ['dialer', 'clients', 'dialpad', 'texting', 'crm', 'sms', 'agent', 'numbers', 'history', 'stats', 'settings'];
const DEFAULT_PERMS = ['dialer', 'clients', 'dialpad', 'texting', 'crm'];
const scryptAsync = (pw, salt) => new Promise((ok, no) => crypto.scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? no(e) : ok(k))));
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const OWNER = { id: 0, name: 'Owner', owner: true, all: true, perms: PERMS, caller: null, phone: null };

function teamSetup(db) {
  db.run(`CREATE TABLE IF NOT EXISTS team(id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, all_leads INTEGER DEFAULT 0, perms TEXT, caller TEXT, phone TEXT,
    pass TEXT, salt TEXT, ver INTEGER DEFAULT 1, invite TEXT, invite_until INTEGER, created_at INTEGER, seen_at INTEGER, gone INTEGER DEFAULT 0)`);
  const cols = new Set(db.all('PRAGMA table_info(contacts)').map((c) => c.name));
  if (!cols.has('claimed_by')) db.run('ALTER TABLE contacts ADD COLUMN claimed_by INTEGER');
  // The first time: everyone already in PK is the owner's. Leads that come in after this wait in the pool until someone claims them.
  if (!db.setting('claimsReady', false)) { db.run('UPDATE contacts SET claimed_by=0 WHERE claimed_by IS NULL'); db.setSetting('claimsReady', Date.now()); }
}

function team(db) {
  const row = (r) => r && { id: r.id, name: r.name, email: r.email, all: !!r.all_leads, perms: (() => { try { return JSON.parse(r.perms || '[]').filter((p) => PERMS.includes(p)); } catch { return []; } })(), caller: r.caller || null, phone: r.phone || null, ver: r.ver, joined: !!r.pass, seen: r.seen_at || null, invited: !!r.invite && (r.invite_until || 0) > Date.now() };
  const t = {
    PERMS,
    list: () => db.all('SELECT * FROM team WHERE gone=0 ORDER BY id').map(row),
    get: (id) => row(db.get('SELECT * FROM team WHERE id=? AND gone=0', Number(id))),
    any: () => !!db.get('SELECT 1 FROM team WHERE gone=0 LIMIT 1'),
    // Who is signed in: 0 is the owner. A teammate's sign-in stops working when they are removed or given a new invite.
    who(uid, ver) { if (!uid) return OWNER; const u = t.get(uid); return u && u.joined && u.ver === ver ? { ...u, owner: false } : null; },
    async login(email, password) {
      const r = db.get('SELECT * FROM team WHERE lower(email)=lower(?) AND gone=0 AND pass IS NOT NULL', String(email || '').trim());
      const salt = r?.salt || 'nobody-here', k = await scryptAsync(String(password || ''), salt), want = Buffer.from(r?.pass || '0'.repeat(128), 'hex');
      if (!r || want.length !== k.length || !crypto.timingSafeEqual(k, want)) return null;
      db.run('UPDATE team SET seen_at=? WHERE id=?', Date.now(), r.id); return row(r);
    },
    add({ name, email, all, perms, caller, phone }) {
      name = String(name || '').trim().slice(0, 60); email = String(email || '').trim().toLowerCase().slice(0, 120);
      if (!name) throw new Error('Type their name.'); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('That email does not look right.');
      if (db.get('SELECT 1 FROM team WHERE lower(email)=? AND gone=0', email)) throw new Error('Someone on your team already uses that email.');
      const r = db.run('INSERT INTO team(name, email, all_leads, perms, caller, phone, created_at) VALUES(?,?,?,?,?,?,?)', name, email, all ? 1 : 0, JSON.stringify(clean(perms)), caller || null, phone || null, Date.now());
      return t.invite(Number(r.lastInsertRowid));
    },
    change(id, b) {
      const u = t.get(id); if (!u) throw new Error('That person is not on your team.');
      const sets = [], args = [];
      if (b.name !== undefined) { const n = String(b.name).trim().slice(0, 60); if (!n) throw new Error('Type their name.'); sets.push('name=?'); args.push(n); }
      if (b.all !== undefined) { sets.push('all_leads=?'); args.push(b.all ? 1 : 0); }
      if (b.perms !== undefined) { sets.push('perms=?'); args.push(JSON.stringify(clean(b.perms))); }
      if (b.caller !== undefined) { sets.push('caller=?'); args.push(b.caller || null); }
      if (b.phone !== undefined) { sets.push('phone=?'); args.push(b.phone || null); }
      if (sets.length) db.run(`UPDATE team SET ${sets.join(', ')} WHERE id=?`, ...args, u.id);
      return t.get(u.id);
    },
    // A new link signs them out everywhere and lets them make a new password.
    invite(id) { const code = crypto.randomBytes(24).toString('base64url'); db.run('UPDATE team SET invite=?, invite_until=?, ver=ver+1 WHERE id=? AND gone=0', sha(code), Date.now() + 7 * 864e5, Number(id)); return { id: Number(id), code }; },
    remove(id) { db.run('UPDATE team SET gone=1, invite=NULL, ver=ver+1 WHERE id=?', Number(id)); db.run('UPDATE contacts SET claimed_by=NULL WHERE claimed_by=?', Number(id)); },
    byInvite(code) { const r = db.get('SELECT * FROM team WHERE invite=? AND gone=0 AND invite_until>?', sha(code), Date.now()); return row(r); },
    async join(code, password) {
      const r = db.get('SELECT * FROM team WHERE invite=? AND gone=0 AND invite_until>?', sha(code), Date.now()); if (!r) throw new Error('This invite link has expired or was already used. Ask for a new one.');
      if (String(password || '').length < 8) throw new Error('Make your password at least 8 characters.');
      const salt = crypto.randomBytes(16).toString('hex'), k = await scryptAsync(String(password), salt);
      db.run('UPDATE team SET pass=?, salt=?, invite=NULL, invite_until=NULL, ver=ver+1, seen_at=? WHERE id=?', k.toString('hex'), salt, Date.now(), r.id); return t.get(r.id);
    },
    // Which leads this person may see, as SQL for a contacts table named c.
    scope(u, a = 'c') { return !u || u.owner || u.all ? '1=1' : `(${a}.claimed_by IS NULL OR ${a}.claimed_by=${Number(u.id)})`; },
    canSee(u, c) { return !!c && (!u || u.owner || u.all || c.claimed_by == null || c.claimed_by === u.id); },
  };
  return t;
}
const clean = (p) => (Array.isArray(p) ? p : DEFAULT_PERMS).map(String).filter((x) => PERMS.includes(x));

// For a teammate: which API calls each thing they can use opens up. Anything not listed is the owner's only.
const ALWAYS = [/^GET \/api\/(live|settings|me|ready|browser-token|quick|vm|crm\/colors|crm\/who|crm\/pings|numbers)$/, /^(GET|POST|PUT|DELETE) \/api\/quick(\/\d+)?$/, /^POST \/api\/logout$/];
const OPENS = {
  clients: [/^GET \/api\/clients$/, /^(GET|PUT|POST) \/api\/clients\/\d+(\/(info|note|more|lendingpad|qcamp))?$/, /^POST \/api\/clients$/, /^POST \/api\/clients\/(claim|move)$/],
  dialer: [/^POST \/api\/session\/start$/, /^POST \/api\/session\/[a-z-]+$/, /^POST \/api\/sessions\/\d+\/(check|resume)$/, /^GET \/api\/dial\/seen$/, /^POST \/api\/dial$/],
  dialpad: [/^POST \/api\/dial$/, /^GET \/api\/dial\/seen$/],
  texting: [/^(GET|POST) \/api\/clients\/\d+\/(talk|text|history-check)$/, /^POST \/api\/sms\/file$/, /^(GET|POST) \/api\/crm\/messages(\/\d+\/(talk|text|read))?$/, /^POST \/api\/crm\/messages\/hide$/],
  crm: [/^(GET|PUT) \/api\/crm\/(board|list|settings)$/, /^POST \/api\/crm\/(move|move-many|column|column-call|campaign-many)$/, /^GET \/api\/crm\/campaigns(\/\d+\/steps)?$/, /^POST \/api\/crm\/(campaign|status)\/\d+$/, /^(GET|POST) \/api\/crm\/(notes|fields)\/\d+$/],
  sms: [/^(GET|POST) \/api\/sms(\/.*)?$/],
  agent: [/ \/api\/ai(\/.*)?$/, / \/api\/vm(\/.*)?$/],
  numbers: [/ \/api\/numbers(\/.*)?$/],
  history: [/^GET \/api\/(history|history\.csv)$/],
  stats: [/^GET \/api\/stats$/],
  settings: [/^PUT \/api\/settings$/, / \/api\/dnc$/],
};
const allowed = (u, method, path) => { if (!u || u.owner) return true; const k = `${method} ${path}`; return ALWAYS.some((r) => r.test(k)) || u.perms.some((p) => (OPENS[p] || []).some((r) => r.test(k))); };

module.exports = { teamSetup, team, allowed, PERMS, DEFAULT_PERMS, OWNER };
