const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

function openDb(dir) {
  let file = ':memory:';
  if (dir) { fs.mkdirSync(dir, { recursive: true }); file = path.join(dir, 'dialer.db'); }
  const db = new DatabaseSync(file);
  db.exec(`
  PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT);
  CREATE TABLE IF NOT EXISTS campaigns(id INTEGER PRIMARY KEY, name TEXT, lines INTEGER, script TEXT, questions TEXT,
    max_attempts INTEGER, retry_hours INTEGER, consent_confirmed_at INTEGER, created_at INTEGER, archived INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS contacts(id INTEGER PRIMARY KEY, campaign_id INTEGER, first TEXT, last TEXT,
    phone TEXT, email TEXT, city TEXT, state TEXT, info TEXT, status TEXT DEFAULT 'new', attempts INTEGER DEFAULT 0,
    next_at INTEGER DEFAULT 0, last_result TEXT,
    grp TEXT, tags TEXT DEFAULT '[]', stage TEXT, blocked TEXT, gone INTEGER DEFAULT 0, seen INTEGER,
    ai_tries INTEGER DEFAULT 0, ai_next INTEGER DEFAULT 0, ai_done INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS ai_calls(id INTEGER PRIMARY KEY, contact_id INTEGER, dir TEXT, phone TEXT, from_num TEXT, started_at INTEGER, answered_at INTEGER, ended_at INTEGER,
    result TEXT, summary TEXT, details TEXT, transcript TEXT, callback_at INTEGER);
  CREATE INDEX IF NOT EXISTS ai_phone ON ai_calls(phone, started_at);
  CREATE INDEX IF NOT EXISTS contact_phone ON contacts(phone);
  CREATE TABLE IF NOT EXISTS calls(id INTEGER PRIMARY KEY, campaign_id INTEGER, contact_id INTEGER, direction TEXT DEFAULT 'out',
    phone TEXT, from_num TEXT, sid TEXT, started_at INTEGER, answered_at INTEGER, ended_at INTEGER, answered_by TEXT,
    result TEXT, disposition TEXT, notes TEXT, answers TEXT);
  CREATE INDEX IF NOT EXISTS calls_time ON calls(started_at);
  CREATE INDEX IF NOT EXISTS calls_phone ON calls(phone);
  CREATE TABLE IF NOT EXISTS dnc(phone TEXT PRIMARY KEY, source TEXT, at INTEGER);
  CREATE TABLE IF NOT EXISTS clips(k TEXT PRIMARY KEY, data BLOB, secs REAL, token TEXT, at INTEGER);
  CREATE TABLE IF NOT EXISTS numbers(phone TEXT PRIMARY KEY, sid TEXT, enabled INTEGER DEFAULT 0, last_used INTEGER DEFAULT 0);
  `);
  // Added later: bring an existing database up to date without touching what's in it.
  // Dialing sessions: who was on the list, so you can finish it later.
  db.exec('CREATE TABLE IF NOT EXISTS sessions(id INTEGER PRIMARY KEY, started_at INTEGER, opened_at INTEGER, ended_at INTEGER, ms INTEGER DEFAULT 0, label TEXT, picked INTEGER, local INTEGER DEFAULT 1, people TEXT)');
  if (!db.prepare('PRAGMA table_info(calls)').all().some((c) => c.name === 'session_id')) db.exec('ALTER TABLE calls ADD COLUMN session_id INTEGER');
  db.exec('CREATE INDEX IF NOT EXISTS calls_session ON calls(session_id) WHERE session_id IS NOT NULL');
  const has = new Set(db.prepare('PRAGMA table_info(contacts)').all().map((c) => c.name));
  if (!has.has('last_contact')) db.exec('ALTER TABLE contacts ADD COLUMN last_contact INTEGER');
  if (!has.has('zone')) db.exec('ALTER TABLE contacts ADD COLUMN zone TEXT');
  if (!has.has('removed')) db.exec('ALTER TABLE contacts ADD COLUMN removed INTEGER DEFAULT 0');
  // Where the conversation left off: their last message and yours.
  for (const c of ['created_at INTEGER', 'said TEXT', 'said_at INTEGER', 'said_by TEXT', 'mine TEXT', 'mine_at INTEGER', 'moved TEXT', 'unkeen INTEGER', 'note TEXT', 'vm_at INTEGER', 'moved_was TEXT', 'lp_at INTEGER', 'amt_loan TEXT', 'amt_cash TEXT', 'amt_value TEXT', 'amt_credit TEXT', 'addr TEXT']) if (!has.has(c.split(' ')[0])) db.exec(`ALTER TABLE contacts ADD COLUMN ${c}`);
  // Calls in a row that could not go through at all. Three marks it as a bad number.
  const newFails = !has.has('fails'); if (newFails) db.exec('ALTER TABLE contacts ADD COLUMN fails INTEGER DEFAULT 0');
  db.exec('CREATE INDEX IF NOT EXISTS calls_contact ON calls(contact_id)');
  if (!db.prepare('PRAGMA table_info(ai_calls)').all().some((c) => c.name === 'took_over')) db.exec('ALTER TABLE ai_calls ADD COLUMN took_over INTEGER DEFAULT 0');
  for (const c of ['info_at INTEGER', 'info_why TEXT']) if (!db.prepare('PRAGMA table_info(ai_calls)').all().some((x) => x.name === c.split(' ')[0])) db.exec(`ALTER TABLE ai_calls ADD COLUMN ${c}`);
  if (newFails) db.exec("UPDATE contacts SET fails=MIN(2,(SELECT COUNT(*) FROM calls k WHERE k.contact_id=contacts.id AND k.result='failed' AND k.sid IS NOT NULL)+(SELECT COUNT(*) FROM ai_calls k WHERE k.contact_id=contacts.id AND k.result='failed' AND k.dir='out'))");
  // One calling program: the script, lines and 3% dropped-call limit cover everyone you call.
  db.prepare("INSERT OR IGNORE INTO campaigns(id,name,lines,script,questions,max_attempts,retry_hours,created_at) VALUES(1,'Clients',3,?,'[]',5,24,?)").run('Hi {first}, this is {me} with {company}. ', Date.now());
  const cache = new Map();
  const api = {
    raw: db,
    all(sql, ...p) { return stmt(sql).all(...p); },
    get(sql, ...p) { return stmt(sql).get(...p); },
    run(sql, ...p) { return stmt(sql).run(...p); },
    tx(fn) { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } },
    setting(k, d) { const r = api.get('SELECT v FROM settings WHERE k=?', k); return r ? JSON.parse(r.v) : d; },
    setSetting(k, v) { api.run('INSERT INTO settings VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, JSON.stringify(v)); },
  };
  function stmt(sql) { let s = cache.get(sql); if (!s) cache.set(sql, s = db.prepare(sql)); return s; }
  return api;
}
module.exports = { openDb };
