// The connections this person typed in: where they are kept, and whether they really work.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const NAMES = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'PASSWORD_HASH', 'PUBLIC_URL', 'SIGNALWIRE_SPACE', 'SIGNALWIRE_SIGNING_KEY'];
// The folder that is kept between updates. On Railway that only exists once a volume is added, so never fall back to one that gets wiped.
const folder = (env) => env.DATA_DIR || env.RAILWAY_VOLUME_MOUNT_PATH || (env.RAILWAY_ENVIRONMENT || env.RAILWAY_ENVIRONMENT_NAME ? null : path.join(__dirname, '..', 'data'));
const file = (env) => path.join(folder(env), 'connections.json');
function read(env) { try { return JSON.parse(fs.readFileSync(file(env), 'utf8')); } catch (e) { if (e.code === 'ENOENT' || !folder(env)) return {}; throw new Error('The saved connections could not be read.'); } }
function write(env, add) {
  const all = { ...read(env), ...add }; for (const k of Object.keys(all)) if (!NAMES.includes(k) || !all[k]) delete all[k];
  fs.mkdirSync(folder(env), { recursive: true }); const f = file(env), t = f + '.new'; fs.writeFileSync(t, JSON.stringify(all), { mode: 0o600 }); fs.renameSync(t, f);
}
// Anything set on the host wins, then what was typed in on the setup page.
function load(env) { const saved = folder(env) ? read(env) : {}, out = { ...env }; for (const k of NAMES) if (!out[k] && saved[k]) out[k] = saved[k]; if (folder(env)) out.DATA_DIR = folder(env); return out; }
const complete = (env) => !!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && (env.APP_PASSWORD || env.PASSWORD_HASH));

const scrypt = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
function hash(pw) { const salt = crypto.randomBytes(16).toString('hex'); return `${salt}:${scrypt(pw, salt)}`; }
function matches(pw, saved) { const [salt, want] = saved.split(':'); return crypto.timingSafeEqual(Buffer.from(scrypt(pw, salt), 'hex'), Buffer.from(want, 'hex')); }

// Ask each service whether the key is good before saving it.
const ask = (url, headers) => fetch(url, { headers, signal: AbortSignal.timeout(15000) });
const down = (who) => () => { throw new Error(`${who} did not answer. Wait a minute and try again.`); };
const clean = (v) => String(v || '').replace(/\s+/g, '');
const BASE = { twilio: 'https://api.twilio.com', claude: 'https://api.anthropic.com' };
async function twilio(sid, token, url = BASE.twilio) {
  if (!/^AC[0-9a-f]{32}$/i.test(sid)) throw new Error('The Twilio Account SID starts with AC and has 34 letters and numbers. Copy it again.');
  if (!/^[\x21-\x7e]{16,100}$/.test(token)) throw new Error('The Twilio Auth Token does not look right. Copy it again.');
  const r = await ask(`${url}/2010-04-01/Accounts/${sid}.json`, { Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64') }).catch(down('Twilio'));
  if ([401, 403, 404].includes(r.status)) throw new Error('Twilio did not accept that Account SID and Auth Token. Copy both again from the Twilio home page.'); if (!r.ok) down('Twilio')();
  const a = await r.json().catch(() => ({})); if (a.status && a.status !== 'active') throw new Error('That Twilio account is turned off. Sign in to Twilio to see why.');
  return { trial: a.type === 'Trial' };
}
// SignalWire: a stand-in for Twilio. Same kind of calls, its own account: a Space, a Project ID, an API token, and a Signing Key.
const space = (v) => String(v || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
async function signalwire(where, project, token, signing, url) {
  const host = space(where);
  if (!/^[a-z0-9-]+\.signalwire\.com$/.test(host)) throw new Error('The Space URL looks like yourname.signalwire.com. Copy it from the SignalWire API page.');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(project)) throw new Error('The Project ID has letters and numbers with dashes, like 1a2b3c4d-…. Copy it again.');
  if (!/^[\x21-\x7e]{16,200}$/.test(token)) throw new Error('The API token does not look right. Copy it again.');
  if (!/^[\x21-\x7e]{8,200}$/.test(signing)) throw new Error('Copy the Signing Key from the SignalWire API page too.');
  const r = await ask(`${url || 'https://' + host}/api/laml/2010-04-01/Accounts/${project}.json`, { Authorization: 'Basic ' + Buffer.from(`${project}:${token}`).toString('base64') }).catch(down('SignalWire'));
  if ([401, 403, 404].includes(r.status)) throw new Error('SignalWire did not accept that Project ID and API token. Copy both again from the API page.'); if (!r.ok) down('SignalWire')();
  const a = await r.json().catch(() => ({})); if (a.status && !/active/i.test(a.status)) throw new Error('That SignalWire account is not active yet. Sign in to SignalWire to see why.');
  return { host };
}
async function claude(key, url = BASE.claude) {
  if (!/^sk-ant-[\x21-\x7e]{20,300}$/.test(key)) throw new Error('The Claude key starts with sk-ant-. Copy it again.');
  const r = await ask(`${url}/v1/models`, { 'x-api-key': key, 'anthropic-version': '2023-06-01' }).catch(down('Claude'));
  if ([401, 403].includes(r.status)) throw new Error('Claude did not accept that key. Make a new one and copy all of it.'); if (!r.ok) down('Claude')();
}
module.exports = { folder, load, write, complete, hash, matches, clean, check: { twilio, claude, signalwire }, space };
