// The one-time setup page. It only runs until the first person finishes it, and only opens with the setup code.
const express = require('express'), path = require('path'), crypto = require('crypto');
const P = require('./phone'), K = require('./keys'), { pages } = require('./brand'), { openDb } = require('./db');

function setupApp(env, { check = K.check, done = () => process.exit(75) } = {}) {
  const app = express(), pub = path.join(__dirname, '..', 'public'), tries = new Map(); let busy = false, finished = false;
  app.disable('x-powered-by'); app.set('trust proxy', 1);
  app.use((req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' }); next(); });
  app.get('/health', (_, res) => res.send('ok'));
  const why = !K.folder(env) ? 'The storage for this copy is missing. Ask the person who sent you this link to add a volume in Railway.' : String(env.SETUP_CODE || '').trim().length < 6 ? 'The setup code for this copy is missing. Ask the person who sent you this link to add SETUP_CODE in Railway, 6 letters or more.' : null;
  app.get('/api/setup', (_, res) => res.json({ open: true, why }));
  const same = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest()), tidy = (v) => String(v || '').trim().toLowerCase();
  app.post('/api/setup', express.json({ limit: '50kb' }), async (req, res) => {
    const no = (error, box) => res.status(400).json({ error, box }), b = req.body || {}, text = (v, n = 80) => String(v || '').replace(/[\x00-\x1f{}]/g, ' ').trim().slice(0, n);
    if (why) return no(why); if (finished || busy) return no('Setup is already being saved. Give it a moment.');
    const now = Date.now(), recent = (tries.get(req.ip) || []).filter((t) => now - t < 15 * 6e4); if (recent.length >= 8) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes.', box: 'code' });
    if (!same(tidy(b.code), tidy(env.SETUP_CODE))) { tries.set(req.ip, [...recent, now]); return no('That setup code is not right.', 'code'); }
    const name = text(b.name, 60), company = text(b.company), phone = P.normalize(b.phone), email = text(b.email, 120), states = [];
    if (!name) return no('Type your name.', 'name'); if (!company) return no('Type your company name.', 'company'); if (!phone) return no('Your phone number does not look right.', 'phone');
    if (email && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) return no('Your email does not look right.', 'email');
    for (const s of [].concat(b.states || []).slice(0, 60).join(',').split(/[\s,]+/).filter(Boolean)) { const c = P.cleanState(s); if (!c) return no(`"${s.slice(0, 20)}" is not a state. Use letters like MI, OH.`, 'states'); if (!states.includes(c)) states.push(c); }
    if (!states.length) return no('Pick the states where you are licensed.', 'states');
    if (String(b.password || '').length < 10) return no('Make the password at least 10 letters or numbers long.', 'password');
    const host = String(req.headers.host || ''), known = env.PUBLIC_URL || env.RAILWAY_PUBLIC_DOMAIN || env.RENDER_EXTERNAL_URL; if (!known && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host)) return no('Open this page from its https:// web address, then try again.');
    const sid = K.clean(b.sid), token = K.clean(b.token), claude = K.clean(b.claude); busy = true;
    try {
      let box = 'sid', trial = false;
      try { if (sid || token) trial = (await check.twilio(sid, token))?.trial; box = 'claude'; if (claude) await check.claude(claude); } catch (e) { return no(e.message, box); }
      const db = openDb(K.folder(env)); db.tx(() => { for (const [k, v] of Object.entries({ agentName: name, company, agentPhone: phone, office: phone, email, states, woman: b.calls === 'she' })) db.setSetting(k, v); }); db.raw.close();
      K.write(env, { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: token, ANTHROPIC_API_KEY: claude, PASSWORD_HASH: K.hash(b.password), PUBLIC_URL: known ? '' : 'https://' + host });
      finished = true; res.json({ ok: true, trial }); setTimeout(done, 400);
    } catch (e) { console.error('Setup could not be saved:', e.message); no('That could not be saved. Try again in a minute.'); } finally { busy = false; }
  });
  app.use('/api', (_, res) => res.status(404).json({ error: 'Finish setup first.' }));
  const show = pages(env, { index: false }); app.get('/', (req, res, next) => { req.url = '/setup.html'; show(req, res, next); });
  app.use(show); app.use((_, res) => res.redirect('/'));
  return app;
}
module.exports = { setupApp };
