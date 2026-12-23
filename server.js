process.env.TZ ||= 'America/New_York'; // "today" means your day, not the server's
const express = require('express');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const twilio = require('twilio');
const { openDb } = require('./lib/db');
const { Tagger } = require('./lib/tagger');
const { Sessions } = require('./lib/sessions');
const { mismo, KINDS: LOANS, LIENS, USES } = require('./lib/mismo');
const { GROUP_OF, HELD, stageTab, clientInfo, Engine, OUTCOMES, DEFAULT_SKIP, skipTest, plain } = require('./lib/engine');
const { TwilioGateway, NoGateway } = require('./lib/twilio');
const { SimGateway } = require('./lib/sim');
const { Texts } = require('./lib/texts');
const { toContacts, look: lookSheet } = require('./lib/csv');
const { readXlsx } = require('./lib/xlsx');
const P = require('./lib/phone');
const { Voicemail, LEFT } = require('./lib/voicemail');
const { WebSocketServer } = require('ws');
const { crmRoutes } = require('./lib/crm');
const { Assist, assistRoutes, isStop } = require('./lib/assist');
const { followupRoutes } = require('./lib/followup');
const { teamSetup, team, allowed } = require('./lib/team');
const { xcelRoutes } = require('./lib/xcel');
const { notepadRoutes } = require('./lib/notepad');
const { quickRoutes } = require('./lib/quick');
const K = require('./lib/keys');
const { APP, pages } = require('./lib/brand');
const { Blast } = require('./lib/sms');
const { AI_DUE, VOICES, voiceFor, SAMPLE, Agent, Claude, PretendAI, LABELS, noteText } = require('./lib/agent');

function createApp(env = process.env, inject = {}) {
  const demo = env.DEMO === '1';
  const password = env.APP_PASSWORD || (demo ? 'demo' : '');
  if (!demo && !env.PASSWORD_HASH && password.length < 10) throw new Error('Set APP_PASSWORD (at least 10 characters) before starting.');
  const baseUrl = (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || (env.RAILWAY_PUBLIC_DOMAIN && 'https://' + env.RAILWAY_PUBLIC_DOMAIN) || '').replace(/\/$/, '');
  if (!demo && !/^https:\/\//.test(baseUrl)) throw new Error('Set PUBLIC_URL to this app\'s https:// address.');

  const db = openDb(inject.memory || demo ? null : env.DATA_DIR || path.join(__dirname, 'data'));
  const settings = () => ({ agentName: '', company: '', mainNumber: null, hours: { start: 9, end: 20, sunday: false }, states: [], agentPhone: P.normalize(env.AGENT_PHONE), ...Object.fromEntries(db.all("SELECT k,v FROM settings WHERE k<>'browserPhone'").map((r) => [r.k, JSON.parse(r.v)])) });
  let dialAs = null; // the teammate running the dialer right now (their phone rings), or null for the owner
  const gateway = inject.gateway || (demo ? new SimGateway({ speed: Number(env.DEMO_SPEED) || 1 }) : !(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN) ? new NoGateway() : new TwilioGateway({ sid: env.TWILIO_ACCOUNT_SID, token: env.TWILIO_AUTH_TOKEN, space: env.SIGNALWIRE_SPACE, signing: env.SIGNALWIRE_SIGNING_KEY, baseUrl, db, agentPhone: () => dialAs?.phone || settings().agentPhone, client: inject.client }));
  const bare = (v) => String(v ?? '').replace(/[$,\s]/g, '').replace(/\.0+$/, '');
  const engine = new Engine({ db, gateway, agentPhone: () => dialAs?.phone || settings().agentPhone, ignoreHours: demo || inject.ignoreHours });
  const sessions = engine.sessions = new Sessions(db, skipTest); sessions.tidy();
  // RESET_DROPS in Railway: every dropped call so far was practice. Done once per value, so later drops still count.
  if (env.RESET_DROPS && db.setting('dropsReset', null) !== env.RESET_DROPS) { db.run("UPDATE calls SET result='practice' WHERE result='abandoned' AND direction='out'"); db.setSetting('dropsReset', env.RESET_DROPS); }
  gateway.attach?.(engine);
  // Texts go out from, and come in to, your Twilio numbers. Someone who texts STOP goes on do not call at once.
  const texts = new Texts({ db, gateway, isStop, onStop: (phone) => engine.addDnc(phone, 'texted stop') });
  const model = inject.model || (demo ? new PretendAI() : env.ANTHROPIC_API_KEY ? new Claude(env.ANTHROPIC_API_KEY, inject.claudeUrl) : null);
  const agent = new Agent({ db, engine, gateway, settings, model, demo, ignoreHours: demo || inject.ignoreHours, text: (c, t) => texts.send(c, t) });
  // Second pickup on SignalWire: same rules as the AI agent (turned on, permission box ticked, tagged), but SignalWire's own AI talks to them.
  const swTakeover = (l) => { const ai = agent.conf(), c = l.contact, tag = plain(ai.tag); if (!ai.takeover || !ai.confirmedAt || !tag || !c?.id) return null;
    return JSON.parse(c.tags || '[]').some((t) => plain(t) === tag) ? { sw: true, contact: c } : null; };
  engine.takeover = (l) => (env.SIGNALWIRE_SPACE ? swTakeover(l) : ((demo || baseUrl) && agent.takeover(l)) || null);
  const vm = new Voicemail({ db, gateway, agent, demo }); engine.leaveVoicemail = agent.leaveVoicemail = (x) => vm.leave(x);
  engine.aiLines = () => agent.busyWith();
  engine.aiRun = () => agent.runView();
  const blast = new Blast({ db, engine, settings, ignoreHours: demo || inject.ignoreHours, gap: demo ? 700 : 2000, send: (c, text, file) => texts.send(c, text, file) });
  if (!inject.memory) blast.watch();
  const handed = new Map(); // AI calls you took over: their hang-up belongs to your call screen now
  if (demo) { gateway.agentAI = agent; gateway.onText = (id, st) => texts.status(id, st); require('./lib/demo')(db); }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' }); next(); });
  app.get('/health', (_, res) => res.send('ok'));

  // Twilio fetches your recording from here. The long random name changes every time you record a new one.
  app.get('/vm/:file', (req, res) => { const t = vm.clip()?.token; if (!t || req.params.file !== t + '.wav') return res.sendStatus(404); res.type('audio/wav').send(vm.data()); });
  // ---------- Twilio talks to these ----------
  const hooks = express.Router();
  hooks.use(express.urlencoded({ extended: false }), (req, res, next) => (gateway.validate?.(req) ? next() : res.status(403).send('Invalid signature')));
  const xml = (res, v) => res.type('text/xml').send(v.toString());
  const VR = twilio.twiml.VoiceResponse;
  const room = (v, session, isAgent) => v.dial().conference({ beep: false, waitUrl: '', startConferenceOnEnter: true, endConferenceOnExit: isAgent, participantLabel: isAgent ? 'agent' : undefined }, 'dialer-' + session);

  hooks.post('/twiml/agent', (req, res) => {
    const v = new VR();
    const g = v.gather({ numDigits: 1, timeout: 8, action: `/twiml/agent-ok?s=${encodeURIComponent(req.query.s)}` });
    g.say('Your dialer is ready. Press 1 to start.'); g.pause({ length: 2 }); g.say('Press 1 to start.');
    v.hangup(); xml(res, v);
  });
  hooks.post('/twiml/agent-ok', (req, res) => {
    const v = new VR(), s = String(req.query.s);
    if (req.body.Digits === '1' && engine.agentJoined(s, req.body.CallSid)) { v.say('You are on. Stay on the line.'); room(v, s, true); } else v.hangup();
    xml(res, v);
  });
  hooks.post('/twiml/browser', (req, res) => {
    const v = new VR(), s = String(req.body.session || '');
    if (req.body.From === 'client:agent' && engine.agentJoined(s, req.body.CallSid)) room(v, s, true); else v.hangup();
    xml(res, v);
  });
  hooks.post('/hooks/agent', (req, res) => { engine.agentLeft(String(req.query.s)); res.sendStatus(204); });

  hooks.post('/hooks/browser', (req, res) => { if (engine.s && engine.s.agentSid === req.body.CallSid) engine.agentLeft(engine.s.id); res.sendStatus(204); });

  const act = (res, r, req) => {
    const v = new VR(), id = Number(req.query.id);
    if (r.do === 'connect') room(v, r.session, false);
    else if (r.do === 'ai' && r.call.sw) return res.type('text/xml').send(swAnswer(r.call.contact.phone, 'second'));
    else if (r.do === 'ai') { agent.link(r.call.id); relay(v, r.call); }
    else if (r.do === 'wait') { v.pause({ length: 1 }); v.redirect(`/twiml/lead-wait?id=${id}`); }
    else if (r.do === 'message') {
      const back = P.normalize(req.body.From) || settings().mainNumber;
      const say = `Hello. This call was made for telemarketing purposes by ${settings().company}. To reach us, call ${back ? back.slice(2).split('').join(' ') : 'this number'}. To be put on our do not call list, press 9 now.`;
      const g = v.gather({ numDigits: 1, timeout: 4, action: `/twiml/optout?id=${id}` }); g.say(say);
      v.hangup();
    } else v.hangup();
    xml(res, v);
  };
  hooks.post('/twiml/lead', (req, res) => act(res, engine.answered(req.query.id), req));
  hooks.post('/twiml/lead-wait', (req, res) => act(res, engine.waited(req.query.id), req));
  hooks.post('/twiml/optout', (req, res) => {
    const v = new VR();
    if (req.body.Digits === '9') { engine.addDnc(req.body.To, 'pressed 9'); v.say('You have been removed. Goodbye.'); }
    v.hangup(); xml(res, v);
  });
  // Your recording on a voicemail: let their greeting finish (3 quiet seconds, so the beep has gone), then play it. 9 still opts out, in case it is a person.
  hooks.post('/twiml/vm', (req, res) => {
    const v = new VR(), k = String(req.query.k || ''); if (!vm.going.has(k)) { v.hangup(); return xml(res, v); }
    v.gather({ input: 'speech', timeout: 5, speechTimeout: '3', speechModel: 'phone_call', actionOnEmptyResult: true, action: `/twiml/vm-play?k=${k}` }); v.redirect(`/twiml/vm-play?k=${k}`); xml(res, v);
  });
  hooks.post('/twiml/vm-test', (req, res) => { const v = new VR(); v.pause({ length: 5 }); v.say(`This is your ${APP} voicemail test. Next time, let it ring and go to your voicemail.`); v.pause({ length: 20 }); xml(res, v); });
  hooks.post('/hooks/vm-test', (req, res) => { vm.testHeard(String(req.query.k || ''), String(req.body.CallSid || ''), req.body.AnsweredBy || ''); res.sendStatus(204); });
  hooks.post('/twiml/vm-play', (req, res) => {
    const v = new VR(), file = vm.played(String(req.query.k || ''));
    if (file) v.gather({ numDigits: 1, timeout: 2, action: '/twiml/optout' }).play(baseUrl + file);
    v.hangup(); xml(res, v);
  });
  // Someone you added with "Add call" picked up.
  hooks.post('/twiml/third', (req, res) => { const v = new VR(), s = String(req.query.s); if (engine.thirdAnswered(s, String(req.query.t))) room(v, s, false); else v.hangup(); xml(res, v); });
  hooks.post('/hooks/third', (req, res) => { engine.thirdStatus(String(req.query.s), String(req.query.t), req.body.CallStatus); res.sendStatus(204); });
  hooks.post('/hooks/lead', (req, res) => { const c = agent.byLine(req.query.id); if (c) agent.status(c.id, req.body.CallStatus); engine.status(req.query.id, req.body.CallStatus); res.sendStatus(204); });
  hooks.post('/hooks/detect', (req, res) => { const c = agent.byLine(req.query.id); if (c) agent.detected(c.id, req.body.AnsweredBy || ''); else engine.detected(req.query.id, req.body.AnsweredBy || 'unknown'); res.sendStatus(204); });
  // Someone calls one of your local numbers back: ring your own phone, then the AI agent if it's on.
  const screens = new Map(); // "press 1 to take it", so your voicemail can't swallow the call
  const screen = (v, to, callerId, text, action, accept) => {
    const k = crypto.randomBytes(12).toString('hex'); screens.set(k, { text, accept }); setTimeout(() => screens.delete(k), 120000).unref();
    v.dial({ timeout: 25, callerId, action }).number({ url: `/twiml/screen?k=${k}` }, to);
  };
  hooks.post('/twiml/screen', (req, res) => { const v = new VR(), s = screens.get(String(req.query.k)); if (s) v.gather({ numDigits: 1, timeout: 7, action: `/twiml/screen-ok?k=${req.query.k}` }).say(`${s.text} Press 1 to take it.`); v.hangup(); xml(res, v); });
  hooks.post('/twiml/screen-ok', (req, res) => { const v = new VR(), s = screens.get(String(req.query.k)); if (s && req.body.Digits === '1') s.accept(); else v.hangup(); xml(res, v); });
  const aiReady = () => !!model && (demo || !!baseUrl) && !env.SIGNALWIRE_SPACE; // the AI's voice runs on a Twilio-only service
  const relay = (v, call) => v.connect({ action: `/twiml/ai-after?c=${call.id}` }).conversationRelay({ url: `${baseUrl.replace(/^http/, 'ws')}/voice-link?k=${call.token}`, welcomeGreeting: agent.hello(call), welcomeGreetingInterruptible: 'dtmf', dtmfDetection: true, ignoreBackchannel: true, interruptSensitivity: 'low', echoPromptFiltering: true,
    // Flux listens and judges "are they done talking?" in one step: quicker answers, fewer false cut-offs from noise.
    transcriptionProvider: 'Deepgram', speechModel: 'flux', eotThreshold: '0.7', speechTimeout: '2000', partialPrompts: true, hints: [settings().company, settings().agentName].map((x) => String(x || '').replace(/,/g, ' ').trim()).filter(Boolean).join(', '), ...voiceFor(call.voice || agent.conf().voice) });
  const sorry = (v) => v.say(`You have reached ${settings().agentName} with ${settings().company}. Sorry we missed you. We will call you back.`);
  const taken = new Set();
  hooks.post('/twiml/inbound', (req, res) => {
    const v = new VR(), from = P.normalize(req.body.From), to = settings().agentPhone, sid = String(req.body.CallSid || ''), ai = (aiReady() || swAI()) && agent.conf().inbound;
    const c = from && db.get('SELECT * FROM contacts WHERE phone=? ORDER BY id DESC', from);
    db.run("INSERT INTO calls(campaign_id,contact_id,direction,phone,from_num,sid,started_at,ended_at,result) VALUES(?,?,'in',?,?,?,?,?,'called back')", c?.campaign_id ?? null, c?.id ?? null, from, P.normalize(req.body.To), sid, Date.now(), Date.now());
    if (ai && (!to || from === to || engine.s)) v.redirect('/twiml/inbound-missed');
    else if (ai) screen(v, to, req.body.From, `Call from ${c?.first ? [c.first, c.last].join(' ') : 'someone new'}.`, '/twiml/inbound-missed', () => taken.add(sid));
    // PK CRM: with "Ring this computer" on, the browser rings too. Whichever answers first gets the call.
    else { const ring = db.setting('crmRing', false) && db.setting('browserPhone', null) && !engine.s; if ((to && from !== to) || ring) { const d = v.dial({ timeout: 25, callerId: req.body.From }); if (ring) d.client('agent'); if (to && from !== to) d.number(to); } sorry(v); }
    xml(res, v);
  });
  // On SignalWire, missed calls go to SignalWire's built-in AI agent (Twilio's AI service isn't there). It takes a message; PK saves it.
  const swAI = () => !!env.SIGNALWIRE_SPACE && !!agent.conf().inbound;
  const swKey = () => { let k = db.setting('swAiKey', null); if (!k) { k = require('crypto').randomBytes(18).toString('hex'); db.setSetting('swAiKey', k); } return k; };
  const esc = (t) => String(t || '').replace(/[<>&"']/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[ch]));
  function swAnswer(from, mode = 'missed') {
    const s = settings(), a = agent.conf(), me = s.agentName || 'the owner', co = s.company || 'our office', who = (VOICES[a.voice]?.[0] || 'Jessica').split(' ')[0];
    const c = from && db.get('SELECT first, last FROM contacts WHERE phone=? AND gone=0 ORDER BY id DESC', from);
    const second = mode === 'second', prompt = second ? `You are ${who}, ${me}'s AI assistant at ${co}. You are on a recorded phone call that ${me}'s office placed to ${c?.first || 'this person'}. ${me} is talking with another client right now.
Start with: "Hi${c?.first ? ' ' + c.first : ''}, this is ${who}, ${me}'s AI assistant at ${co}, on a recorded line. ${me} is finishing up with another client. ${a.about ? `This is about ${a.about}. ` : ''}Is now a good time?" Always be honest that you are an AI assistant.
If yes: find out what they need, one question at a time, then ask the best time today for ${me} to call. Say ${me} will call them back shortly.
If they are not interested, thank them and end. If they want to stop getting calls, say you will make sure of that and end.
Never quote prices, rates or payments, never say anyone is approved, never ask for a Social Security number or bank details. Keep it short and natural.
${a.notes ? 'What to know: ' + a.notes : ''}` : `You are ${who}, an AI assistant answering the phone for ${me} at ${co}. ${me} could not get to the phone right now.
Start with: "Hi, this is ${who}, ${me}'s AI assistant at ${co}. ${me} can't get to the phone right now, but I can take a message." Always be honest that you are an AI assistant.
${c?.first ? `The caller is probably ${[c.first, c.last].filter(Boolean).join(' ')}.` : 'Ask for their name.'} Find out what they are calling about and the best time for ${me} to call them back. Keep it short, warm and natural: one question at a time.
Never quote prices, rates or payments, never say anyone is approved, never ask for a Social Security number or bank details. If they want to stop getting calls, tell them you will make sure of that.
When you have their name, reason and a callback time, say ${me} will call them back, thank them and say goodbye.
${a.notes ? 'What to know: ' + a.notes : ''}`;
    const post = `Summarize this call in 2 or 3 plain sentences for ${me}: who called, what they want, and the best time to call back. On the last line write exactly "DO NOT CALL: yes" if they asked to stop being called, otherwise "DO NOT CALL: no".`;
    const url = `${baseUrl}/sw-ai?k=${swKey()}&m=${second ? 'second' : 'missed'}&from=${encodeURIComponent(from || '')}`;
    return `<?xml version="1.0" encoding="UTF-8"?><Response><Connect><AI postPromptURL="${esc(url)}"><Prompt>${esc(prompt)}</Prompt><PostPrompt>${esc(post)}</PostPrompt></AI></Connect></Response>`;
  }
  // SignalWire's AI sends its summary here when the call ends. Checked by a secret in the address, since this one is sent as JSON.
  app.post('/sw-ai', express.json({ limit: '2mb' }), (req, res) => {
    if (!env.SIGNALWIRE_SPACE || !req.query.k || req.query.k !== db.setting('swAiKey', null)) return res.sendStatus(403);
    try {
      const b = req.body || {}, raw = String(b.post_prompt_data?.raw || b.post_prompt_data?.substituted || b.summary || '').trim(), from = P.normalize(String(req.query.from || '')), now = Date.now();
      const stop = /DO NOT CALL:\s*yes/i.test(raw), summary = raw.replace(/\n?\s*DO NOT CALL:\s*(yes|no)\s*$/i, '').trim().slice(0, 2000) || 'They called and the AI answered, but no message came through.';
      const c = from && db.get('SELECT * FROM contacts WHERE phone=? AND gone=0 ORDER BY id DESC', from);
      const talk = (b.conversation || b.call_log || []).filter?.((m) => m.role === 'user' || m.role === 'assistant').map((m) => `${m.role === 'user' ? 'Caller' : 'AI'}: ${m.content}`).join('\n').slice(0, 20000) || null;
      const second = req.query.m === 'second';
      db.run("INSERT INTO ai_calls(contact_id, dir, phone, started_at, answered_at, ended_at, result, summary, transcript, took_over) VALUES(?,?,?,?,?,?,?,?,?,?)", c?.id ?? null, second ? 'out' : 'in', from, now, now, now, stop ? 'do not call' : 'talked', `${second ? 'Second pickup, talked to the AI while you were on another call' : 'Answered by the AI'} (SignalWire): ${summary}`, talk, second ? 1 : 0);
      if (stop && from) engine.addDnc(from, 'asked the AI');
      res.json({ ok: true });
    } catch (e) { console.error('SignalWire AI summary:', e.message); res.json({ ok: false }); }
  });
  hooks.post('/twiml/inbound-missed', (req, res) => {
    const v = new VR(), sid = String(req.body.CallSid || ''), from = P.normalize(req.body.From);
    if (taken.delete(sid)) v.hangup();
    else if (swAI()) return res.type('text/xml').send(swAnswer(from)); // SignalWire's own AI answers, and sends PK a summary after
    else if (aiReady() && agent.conf().inbound && agent.calls.size < 5) { const call = agent.open({ dir: 'in', phone: from, from: P.normalize(req.body.To), contact: from && db.get('SELECT * FROM contacts WHERE phone=? AND gone=0 ORDER BY id DESC', from), sid }); agent.link(call.id); relay(v, call); }
    else sorry(v);
    xml(res, v);
  });
  // The AI agent's own calls
  // ---------- texts ----------
  hooks.post('/twiml/sms', (req, res) => {
    const b = req.body, media = Array.from({ length: Math.min(10, Number(b.NumMedia) || 0) }, (_, i) => String(b['MediaUrl' + i] || '')).filter((u) => /^https:\/\//.test(u));
    texts.inbound({ phone: P.normalize(b.From), to: P.normalize(b.To), body: b.Body, sid: String(b.MessageSid || b.SmsSid || ''), media, stop: b.OptOutType === 'STOP' });
    xml(res, new twilio.twiml.MessagingResponse());
  });
  hooks.post('/hooks/text', (req, res) => { texts.status(req.query.m, String(req.body.MessageStatus || req.body.SmsStatus || ''), req.body.ErrorCode); res.sendStatus(204); });
  hooks.post('/twiml/ai-test', (req, res) => { const v = new VR(), c = Number(req.query.c); const g = v.gather({ numDigits: 4, timeout: 15, action: `/twiml/ai-test-ok?c=${c}` }); g.say(`This is your ${APP} test call. Type the four digit code on your screen.`); v.hangup(); xml(res, v); });
  hooks.post('/twiml/ai-test-ok', (req, res) => { const v = new VR(), call = agent.calls.get(Number(req.query.c)); if (call?.dir === 'test' && req.body.Digits === call.code && agent.link(call.id)) relay(v, call); else { v.say('That code is not right. Goodbye.'); v.hangup(); } xml(res, v); });
  hooks.post('/twiml/ai', (req, res) => {
    const v = new VR(), call = agent.calls.get(Number(req.query.c))?.dir !== 'test' && agent.link(req.query.c);
    if (!call) v.hangup();
    // Calls the AI places: wait up to 2 seconds for Twilio to say person or voicemail, so a voicemail never starts the (pricier) AI voice.
    else if (call.dir === 'out' && !call.line && !demo && (inject.aiWait ?? !inject.memory)) { call.waiting = true; v.pause({ length: 2 }); v.redirect({ method: 'POST' }, `/twiml/ai-go?c=${call.id}`); }
    else relay(v, call);
    xml(res, v);
  });
  hooks.post('/twiml/ai-go', (req, res) => {
    const v = new VR(), call = agent.calls.get(Number(req.query.c));
    if (!call) v.hangup(); else if (call.machine) v.pause({ length: 30 }); // the recorded voicemail is taking over
    else if (call.talk) v.pause({ length: 1 }); else { call.waiting = false; relay(v, call); }
    xml(res, v);
  });
  hooks.post('/twiml/ai-after', (req, res) => {
    const v = new VR(), call = agent.calls.get(Number(req.query.c)); let how; try { how = JSON.parse(req.body.HandoffData || '{}').how; } catch {}
    if (req.body.SessionStatus === 'failed') agent.error = req.body.ErrorMessage || 'Twilio could not start the AI voice.';
    const back = call?.line && how === 'transfer' && engine.takeBack(call.line);
    const mine = !back && call && !call.line && how === 'transfer' && engine.takeIn(call);
    if (mine) { call.accepted = true; handed.set(call.id, mine.line); agent.finish(call.id); room(v, mine.session, false); }
    else if (back) { call.accepted = true; agent.finish(call.id); room(v, back, false); }
    else if (call && how === 'transfer' && agent.canTransfer(call.dir)) screen(v, settings().agentPhone, call.from, `Your AI assistant has ${call.contact?.first || 'a client'} on the line. ${call.reason || ''}.`, `/twiml/ai-transfer?c=${call.id}`, () => { call.accepted = true; });
    else { if (call && how === 'transfer') sorry(v); v.hangup(); if (call?.dir === 'in' || call?.line) agent.finish(call.id); }
    xml(res, v);
  });
  hooks.post('/twiml/ai-transfer', (req, res) => { const v = new VR(), call = agent.calls.get(Number(req.query.c)); if (!call?.accepted) v.say(`${settings().agentName} could not pick up just now. ${settings().woman ? 'She' : 'He'} will call you back. Goodbye.`); v.hangup(); xml(res, v); });
  hooks.post('/hooks/ai', (req, res) => { const l = handed.get(Number(req.query.c)); if (l && req.body.CallStatus === 'completed') { handed.delete(Number(req.query.c)); engine.status(l, 'completed'); } agent.status(req.query.c, req.body.CallStatus); res.sendStatus(204); });
  hooks.post('/hooks/ai-detect', (req, res) => { agent.detected(req.query.c, req.body.AnsweredBy || ''); res.sendStatus(204); });
  app.use((req, res, next) => (/^\/(twiml|hooks)\//.test(req.path) ? hooks(req, res, next) : next()));

  // ---------- sign in ----------
  const secret = crypto.createHash('sha256').update('dialer-cookie:' + (password || env.PASSWORD_HASH)).digest();
  const sign = (exp, uid = 0, ver = 0) => { const body = uid ? `${exp}.${uid}.${ver}` : String(exp); return body + '.' + crypto.createHmac('sha256', secret).update(body).digest('base64url'); };
  const same = (a, b) => { const x = crypto.createHash('sha256').update(a).digest(), y = crypto.createHash('sha256').update(b).digest(); return crypto.timingSafeEqual(x, y); };
  // The cookie says who is signed in: the owner, or a teammate (their id, and which sign-in of theirs is still good).
  teamSetup(db); const T = team(db);
  const authed = (req) => { const t = /(?:^|; )dialer=([^;]+)/.exec(req.headers.cookie || '')?.[1]; if (!t) return null; const p = t.split('.'), [exp, uid, ver] = p.length === 4 ? [p[0], Number(p[1]), Number(p[2])] : [p[0], 0, 0];
    if (!(same(t, sign(exp, uid, ver)) && Number(exp) > Date.now())) return null; const u = T.who(uid, ver); return u && (u.owner ? { ...u, name: settings().agentName || 'Owner' } : u); };
  const setCookie = (res, uid = 0, ver = 0) => res.cookie('dialer', sign(Date.now() + 14 * 864e5, uid, ver), { httpOnly: true, sameSite: 'strict', secure: !demo, maxAge: 14 * 864e5, encode: String });
  const tries = new Map();
  app.use('/api', express.json({ limit: '25mb' }));
  app.post('/api/login', async (req, res) => {
    const now = Date.now(), recent = (tries.get(req.ip) || []).filter((t) => now - t < 15 * 6e4);
    if (recent.length >= 8) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes.' });
    const typed = String(req.body?.password ?? '').slice(0, 500), email = String(req.body?.email ?? '').trim();
    // A teammate signs in with their email. The owner leaves it empty and uses the app password.
    const u = email ? await T.login(email, typed).catch(() => null) : null;
    if (email ? !u : !(password ? same(typed, password) : K.matches(typed, env.PASSWORD_HASH))) { recent.push(now); tries.set(req.ip, recent); return res.status(401).json({ error: email ? 'That email or password is not right.' : 'That password is not right.' }); }
    tries.delete(req.ip);
    if (u) setCookie(res, u.id, u.ver); else setCookie(res);
    res.json({ ok: true });
  });
  // Joining from an invite link: they make their own password and are signed in.
  app.get('/api/join/:code', (req, res) => { const u = T.byInvite(req.params.code); if (!u) return res.status(404).json({ error: 'This invite link has expired or was already used. Ask for a new one.' }); res.json({ name: u.name, email: u.email, owner: settings().agentName || '', company: settings().company || '' }); });
  app.post('/api/join', async (req, res) => {
    const now = Date.now(), recent = (tries.get(req.ip) || []).filter((t) => now - t < 15 * 6e4); if (recent.length >= 8) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes.' });
    try { const u = await T.join(String(req.body?.code || ''), String(req.body?.password || '')); setCookie(res, u.id, u.ver); res.json({ ok: true }); } catch (e) { recent.push(now); tries.set(req.ip, recent); res.status(400).json({ error: e.message }); }
  });
  app.post('/api/logout', (req, res) => { res.clearCookie('dialer'); res.json({ ok: true }); });
  app.use('/api', (req, res, next) => { const u = authed(req); if (!u) return res.status(401).json({ error: 'Please sign in.' }); req.user = u; if (!allowed(u, req.method, req.baseUrl + req.path)) return res.status(403).json({ error: `You don't have access to that. Ask ${settings().agentName || 'the owner'}.` }); next(); });
  // A teammate only opens the people they may see.
  const seeOr403 = (req, res, next, c) => (T.canSee(req.user, c) ? next() : res.status(403).json({ error: 'That client belongs to someone else on your team.' }));
  app.use('/api/clients/:id', (req, res, next) => (/^\d+$/.test(req.params.id) ? ((c) => (c ? seeOr403(req, res, next, c) : next()))(db.get('SELECT claimed_by FROM contacts WHERE id=?', Number(req.params.id))) : next()));
  app.use('/api/crm/messages/:bid', (req, res, next) => (/^\d{6,15}$/.test(req.params.bid) ? ((c) => (c ? seeOr403(req, res, next, c) : next()))(db.get('SELECT claimed_by FROM contacts WHERE phone=? AND gone=0', '+' + req.params.bid)) : next()));
  const h = (fn) => async (req, res) => { try { const r = await fn(req, res); if (!res.headersSent) res.json(r ?? { ok: true }); } catch (e) { if (!res.headersSent) res.status(400).json({ error: e.message }); } };

  // ---------- team ----------
  const teamView = (u) => ({ ...u, link: undefined });
  app.get('/api/me', h((q) => ({ owner: !!q.user.owner, id: q.user.id, name: q.user.name, perms: q.user.perms, all: !!q.user.all, team: T.any() ? [{ id: 0, name: settings().agentName || 'Owner' }, ...T.list().filter((u) => u.joined).map((u) => ({ id: u.id, name: u.name }))] : null })));
  app.get('/api/team', h(() => ({ list: T.list().map(teamView), perms: T.PERMS, numbers: db.all('SELECT phone FROM numbers WHERE enabled=1').map((n) => n.phone), main: settings().mainNumber || null })));
  const link = (code, q) => `${baseUrl || `${q.protocol}://${q.get('host')}`}/join.html#${code}`;
  app.post('/api/team', h((q) => { const r = T.add(q.body || {}); return { person: T.get(r.id), link: link(r.code, q) }; }));
  app.put('/api/team/:id', h((q) => T.change(q.params.id, q.body || {})));
  app.post('/api/team/:id/invite', h((q) => { if (!T.get(q.params.id)) throw new Error('That person is not on your team.'); return { link: link(T.invite(q.params.id).code, q) }; }));
  app.delete('/api/team/:id', h((q) => { T.remove(q.params.id); }));
  // Claim leads, hand them to someone, or put them back in the pool. A teammate can only take unclaimed leads, or let go of their own.
  app.post('/api/clients/claim', h((q) => {
    const u = q.user, ids = (Array.isArray(q.body.ids) ? q.body.ids : []).map(Number).filter(Number.isInteger).slice(0, 5000); if (!ids.length) throw new Error('Pick some people first.');
    let to = q.body.to === 'pool' ? null : q.body.to === 'me' || q.body.to === undefined ? u.id : Number(q.body.to);
    if (!u.owner && to !== u.id && to !== null) throw new Error('You can only claim leads for yourself.');
    if (to && !T.get(to)) throw new Error('That person is not on your team.');
    let n = 0; db.tx(() => { for (const id of ids) { const c = db.get('SELECT claimed_by FROM contacts WHERE id=? AND gone=0', id); if (!c) continue;
      if (!u.owner && !(to === u.id ? c.claimed_by == null : c.claimed_by === u.id)) continue; db.run('UPDATE contacts SET claimed_by=? WHERE id=?', to, id); n++; } });
    return { moved: n };
  }));

  // ---------- live updates ----------
  const build = crypto.createHash('sha1').update(fs.readFileSync(path.join(__dirname, 'public/app.js'))).update(fs.readFileSync(path.join(__dirname, 'public/style.css'))).digest('hex').slice(0, 10); // lets an open page notice it's out of date
  const clients = new Set(); let queued = false;
  engine.on('change', () => { if (queued) return; queued = true; setTimeout(() => { queued = false; const m = `data: ${JSON.stringify(engine.view())}\n\n`; clients.forEach((c) => c.write(m)); }, 60); });
  app.get('/api/live', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    const beat = () => res.write(`event: beat\ndata: ${build}\n\n`);
    res.write(`data: ${JSON.stringify(engine.view())}\n\n`); beat(); clients.add(res);
    const t = setInterval(beat, 10000);
    req.on('close', () => { clearInterval(t); clients.delete(res); });
  });

  // ---------- dialing ----------
  app.post('/api/session/start', h(async (q) => {
    const ids = Array.isArray(q.body.ids) ? [...new Set(q.body.ids.map(Number).filter(Number.isInteger))].slice(0, 10000) : null;
    const group = ids ? 'picked' : okGroup(String(q.body.group));
    if (agent.run) throw new Error('Your AI Agent is calling right now. Stop it first.');
    if (ids && !ids.length) throw new Error('Pick at least one person.');
    const confirmed = settings().confirmed || {};
    if (!confirmed[group]) {
      if (q.body.consent !== true) throw new Error('Please tick the box to confirm you are allowed to call these people.');
      if (group !== 'picked') db.setSetting('confirmed', { ...confirmed, [group]: Date.now() });
    }
    const many = Number(q.body.lines); if (!engine.s && Number.isInteger(many) && many >= 1 && many <= 5) db.run('UPDATE campaigns SET lines=? WHERE id=1', many);
    // A teammate dials only the people they may see, shows the number set for them (the main number unless you gave them one), and their own phone rings.
    const u = q.user, via = q.body.via === 'browser' && !demo ? 'browser' : 'phone', team = u.owner ? {} : { scope: T.scope(u), caller: u.caller || settings().mainNumber || null };
    if (!u.owner && via === 'phone' && !u.phone) throw new Error('Pick "This computer (headset)" under Talk on, or ask for your phone number to be added in Team.');
    const okIds = ids && (u.owner ? ids : ids.filter((id) => T.canSee(u, db.get('SELECT claimed_by FROM contacts WHERE id=?', id))));
    if (ids && !okIds.length) throw new Error('None of those people are yours to call.');
    const local = u.owner ? q.body.local !== false : false;
    if (engine.s) throw new Error('Someone is already dialing on this PK. Only one dialer can run at a time for now.');
    dialAs = u.owner ? null : u;
    await engine.start(ids ? { ids: okIds, local, ...team, label: okIds.length === 1 ? '1 person you picked' : `${okIds.length} people you picked` } : { group, local, ...team, sort: P.SORTS.includes(q.body.sort) ? q.body.sort : null, label: groups()[group] + (group === 'all' ? ' clients' : '') }, via);
    return engine.view();
  }));
  // Pick up a session where you left off: the same people, in the same order, minus anyone who should not be called now.
  app.post('/api/sessions/:id/check', h((q) => { const r = sessions.row(q.params.id), x = sessions.look(r); return { label: r.label, picked: !!r.picked, total: x.total, called: x.called, left: x.left.length, out: x.out }; }));
  app.post('/api/sessions/:id/resume', h(async (q) => {
    if (agent.run) throw new Error('Your AI Agent is calling right now. Stop it first.'); if (engine.s) throw new Error('A dialing session is already running.');
    const r = sessions.row(q.params.id), { left } = sessions.look(r); if (!left.length) throw new Error('Nobody is left to call in this session.');
    const u = q.user, via = q.body.via === 'browser' && !demo ? 'browser' : 'phone', mine = u.owner ? left : left.filter((id) => T.canSee(u, db.get('SELECT claimed_by FROM contacts WHERE id=?', id)));
    if (!mine.length) throw new Error('Nobody left in this session is yours to call.'); if (!u.owner && via === 'phone' && !u.phone) throw new Error('Pick "This computer (headset)" under Talk on, or ask for your phone number to be added in Team.');
    dialAs = u.owner ? null : u;
    await engine.start({ ids: mine, local: u.owner ? !!r.local : false, ...(u.owner ? {} : { scope: T.scope(u), caller: u.caller || settings().mainNumber || null }), label: r.label, session: r.id }, via); return engine.view();
  }));
  // The AI agent calls the people you picked. With standby, your headset waits for anyone who asks for you.
  app.post('/api/ai/run', h(async (q) => {
    if (!aiReady()) throw new Error('Add your Claude key first (Settings, Connections).');
    if (engine.s || agent.run) throw new Error('Something is already running. End it first.');
    let ids = Array.isArray(q.body.ids) ? [...new Set(q.body.ids.map(Number).filter(Number.isInteger))].slice(0, 10000) : null, label;
    if (ids) label = ids.length === 1 ? '1 person you picked' : `${ids.length} people you picked`;
    else {
      const group = okGroup(String(q.body.group));
      const by = P.orderBy(P.SORTS.includes(q.body.sort) ? q.body.sort : 'name', db.all('SELECT DISTINCT zone FROM contacts WHERE zone IS NOT NULL').map((r) => r.zone)) || 'c.next_at, c.id';
      ids = db.all(`SELECT c.id FROM contacts c WHERE c.gone=0 AND c.phone IS NOT NULL AND c.status IN ('new','retry') AND ${AI_DUE} AND ${inGroup(group)} ORDER BY ${by}`, Date.now()).map((r) => r.id); label = groups()[group] + (group === 'all' ? ' clients' : '');
    }
    if (!agent.conf().confirmedAt) { if (q.body.consent !== true) throw new Error('Please tick the box about written permission first.'); db.setSetting('ai', { ...db.setting('ai', {}), confirmedAt: Date.now() }); }
    const standby = q.body.standby === true;
    agent.startRun({ ids, lines: q.body.lines, label, standby });
    if (standby) try { await engine.start({ standby: true, label: 'AI Agent' }, demo ? 'phone' : 'browser'); } catch (e) { agent.run = null; engine.changed(); throw e; }
    return engine.view();
  }));
  // ---------- Listen, Go Live, Live Transfer ----------
  app.get('/api/ai/live/:id', h((q) => agent.peek(q.params.id)));
  app.post('/api/ai/live/:id/go', h((q) => { agent.goLive(q.params.id, q.body); return engine.view(); }));
  app.post('/api/ai/live/:id/send', h((q) => { agent.send(q.params.id, q.body.on !== false); return engine.view(); }));
  app.post('/api/ai/run/:do', h((q) => { if (!['pause', 'resume', 'stop'].includes(q.params.do)) throw new Error('Unknown action'); agent.runDo(q.params.do); return engine.view(); }));
  app.get('/api/dial/seen', h((q) => { const p = P.normalize(q.query.phone), c = engine.callerFor(p || '+10000000000', !!p && q.query.local !== '0'); return { number: c?.number || null, match: p ? c?.match : null }; }));
  app.post('/api/dial', h(async (q) => { await engine.dial(q.body.phone, q.body.via === 'browser' && !demo ? 'browser' : 'phone', q.body.local !== false); return engine.view(); }));
  app.post('/api/session/:do', h(async (q) => {
    const f = { pause: () => engine.pause(), resume: () => engine.resume(), end: () => engine.finish(), 'end-now': () => engine.stop(), hangup: () => engine.hangup(), human: () => engine.confirmHuman(), mute: () => engine.mute(q.body.on), add: () => engine.addCall(q.body.phone), merge: () => engine.merge(), keys: () => engine.keys(q.body.digits), 'drop-added': () => engine.dropThird(), 'off-hold': () => engine.resumeClient(), 'call-back': () => engine.callAgain(), 'stop-call-back': () => engine.endAgain(), outcome: () => engine.outcome(q.body) }[q.params.do];
    if (!f) throw new Error('Unknown action'); await f(); return engine.view();
  }));
  app.get('/api/browser-token', h(async (q) => { if (!gateway.browserToken) throw new Error('Not available in practice mode.'); return { token: await gateway.browserToken({ fresh: q.query.fresh === '1' }) }; }));

  // ---------- clients ----------
  const BASE = { all: 'All', leads: 'Leads', responded: 'Texted back', interested: 'Interested', 'in-process': 'In Process', closed: 'Closed' };
  const BLOCKED = '(c.blocked IS NOT NULL OR c.phone IN (SELECT phone FROM dnc))';
  const tagger = new Tagger({ db, tag: () => agent.conf().tag, groupOf: GROUP_OF, blocked: BLOCKED, alone: () => skipTest(db) });
  // Dropped calls from the last 30 days that Twilio never told us about in time: ask it who really answered.
  const recheckDrops = async () => { if (!gateway.whoAnswered) return; for (const c of db.all("SELECT id, sid FROM calls WHERE result='abandoned' AND answered_by IS NULL AND sid IS NOT NULL AND started_at>?", Date.now() - 30 * 864e5)) try { engine.lateAnswer(c.id, await gateway.whoAnswered(c.sid)); } catch {} };
  if (!inject.memory) { setTimeout(recheckDrops, 10000).unref(); setInterval(recheckDrops, 6 * 36e5).unref(); }
  const inGroup = (g) => (g === 'all' ? `NOT ${BLOCKED}` : `${GROUP_OF}='${g}' AND NOT ${BLOCKED}`);
  // Your tabs: your own names and order, tabs you deleted ("off"), and ones you added (t-...). The rules behind the built-in ones never change.
  const MINE = /^t-[a-z0-9]{8}$/;
  const tabs = () => { const saved = db.setting('tabs', []).filter((t) => BASE[t.id] || MINE.test(t.id)); return [...saved, ...Object.keys(BASE).filter((id) => !saved.some((t) => t.id === id)).map((id) => ({ id, name: BASE[id], off: false }))]; };
  const groups = () => Object.fromEntries(tabs().filter((t) => !t.off).map((t) => [t.id, t.name]));
  const okGroup = (g) => { if (!groups()[g]) throw new Error(BASE[g] || MINE.test(g) ? 'That tab is gone. Pick another one.' : 'Pick a group.'); return g; };
  const zoneOf = (phone, state, hint) => (phone ? P.clockZones(phone, state, hint).join('|') || null : null);
  // The money columns and the address, copied out of a person's details so lists can sort by them.
  const stash = (id) => { const c = db.get('SELECT * FROM contacts WHERE id=?', id), f = clientInfo(c).fields, n = (v) => { const x = Number(bare(v)); return v && isFinite(x) && x > 0 ? String(x) : null; }, info = JSON.parse(c.info || '{}');
    db.run('UPDATE contacts SET amt_loan=?, amt_cash=?, amt_value=?, amt_credit=?, addr=? WHERE id=?', n(f.loan), n(f.cashOut), n(f.homeValue), f.credit ? String(f.credit).trim().slice(0, 20) : null, Object.keys(info).some((k) => /address|street/i.test(k)) ? String(f.address).slice(0, 160) : null, id); };
  if (!inject.memory) setInterval(() => agent.tick(), 15000 / (Number(env.DEMO_SPEED) || 1)).unref();
  const counts = (more = '1=1') => Object.fromEntries(tabs().map(({ id: g }) => [g, db.get(`SELECT COUNT(*) n FROM contacts c WHERE c.gone=0 AND ${inGroup(g)} AND ${more}`).n]));
  app.get('/api/clients', h((q) => {
    const g = okGroup(String(q.query.group || 'all')), text = String(q.query.q || '').trim().slice(0, 100), digits = text.replace(/\D/g, ''), page = Math.max(0, Math.floor(Number(q.query.page)) || 0), per = q.query.per === 'all' ? 10000 : [25, 50, 100, 250].includes(Number(q.query.per)) ? Number(q.query.per) : 50, alone = skipTest(db);
    const like = '%' + text.replace(/[\\%_]/g, '\\$&') + '%', tel = digits.length >= 3 ? '%' + digits + '%' : '-';
    const sort = P.SORTS.includes(q.query.sort) ? q.query.sort : 'name', by = P.orderBy(sort, db.all('SELECT DISTINCT zone FROM contacts WHERE zone IS NOT NULL').map((r) => r.zone)) || 'c.first COLLATE NOCASE, c.last COLLATE NOCASE, c.id';
    // Called today, by you or the AI Agent. Goes by phone number, so a couple sharing one counts for both.
    const callsSince = (since) => new Map(db.all("SELECT phone, MAX(t) t FROM (SELECT phone, started_at t FROM calls WHERE started_at>=? AND direction='out' AND COALESCE(result,'')<>'failed' UNION ALL SELECT phone, started_at FROM ai_calls WHERE started_at>=? AND dir='out' AND COALESCE(result,'')<>'failed') GROUP BY phone", since, since).map((r) => [r.phone, r.t])), midnight = (back) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - back); return +d; }, called = callsSince(midnight(0));
    // The Time zone and Hide recently called filters. 1 hides anyone called today, 2 today and yesterday, up to 7. Someone who could be in two zones counts for both.
    const all = [...new Set(db.all('SELECT DISTINCT zone FROM contacts WHERE zone IS NOT NULL AND gone=0').map((r) => r.zone))], tz = String(q.query.tz || '').split(',').filter(Boolean), today = q.query.today === 'yes' ? 'yes' : q.query.today === 'no' ? '1' : /^[1-7]$/.test(q.query.today) ? q.query.today : '', recent = today > '1' && today !== 'yes' ? callsSince(midnight(today - 1)) : called;
    // Hide recently texted works the same way: 1 hides anyone texted today (by you, the AI or a campaign), up to 7. "yes" is only people texted today.
    const texted = q.query.texted === 'yes' ? 'yes' : /^[1-7]$/.test(q.query.texted) ? q.query.texted : '';
    const only = (tz.length ? ' AND c.zone IN (SELECT value FROM json_each(?))' : '') + (today ? ` AND COALESCE(c.phone,'') ${today === 'yes' ? '' : 'NOT '}IN (SELECT value FROM json_each(?))` : '') + (texted ? ` AND COALESCE(c.mine_at,0) ${texted === 'yes' ? '>=' : '<'} ${midnight(texted === 'yes' ? 0 : texted - 1)}` : '');
    // Team: who can see what, and the Mine / New leads / someone's switch.
    const u = q.user, who = String(q.query.who || ''), visible = T.scope(u) + (who === 'pool' ? ' AND c.claimed_by IS NULL' : who === 'mine' ? ` AND c.claimed_by=${Number(u.id)}` : u.owner && /^\d+$/.test(who) ? ` AND c.claimed_by=${Number(who)}` : '');
    const where = `c.gone=0 AND ${visible} AND ${inGroup(g)} AND (?='' OR c.first||' '||c.last LIKE ? ESCAPE '\\' OR c.email LIKE ? ESCAPE '\\' OR c.phone LIKE ?)${only}`, args = [text, like, like, tel, ...(tz.length ? [JSON.stringify(all.filter((z) => z.split('|').some((x) => tz.includes(x))))] : []), ...(today ? [JSON.stringify([...recent.keys()].filter(Boolean))] : [])];
    const out = { aiTag: agent.conf().tag, tagging: tagger.view(), groups: groups(), tabs: tabs(), counts: counts(visible), pool: T.any() ? db.get(`SELECT COUNT(*) n FROM contacts c WHERE c.gone=0 AND c.claimed_by IS NULL AND ${inGroup('all')}`).n : null, zones: [...new Set(all.flatMap((z) => z.split('|')))], total: db.get(`SELECT COUNT(*) n FROM contacts c WHERE ${where}`, ...args).n,
      rows: db.all(`SELECT c.id,c.first,c.last,c.phone,c.email,c.city,c.state,${GROUP_OF} grp,c.moved,c.blocked why,c.tags,c.stage,c.status,c.attempts,c.next_at,c.last_result,c.zone,c.said,c.said_at,c.said_by,c.mine,c.mine_at,c.note,c.amt_loan,c.amt_cash,c.amt_value,c.amt_credit,c.created_at,c.claimed_by,${P.LAST_CONTACT} last_contact,${BLOCKED} dnc FROM contacts c WHERE ${where} ORDER BY ${by} LIMIT ? OFFSET ?`, ...args, per, page * per).map((r) => ({ ...r, alone: alone(r), tags: JSON.parse(r.tags || '[]') })) };
    const mine = db.setting('states', []); for (const r of out.rows) r.away = mine.length > 0 && !!r.phone && !mine.includes(r.state || P.stateOfNumber(r.phone));
    for (const r of out.rows) { r.called_today = called.get(r.phone) || null; r.texted_today = (r.mine_at || 0) >= midnight(0) ? r.mine_at : null; }
    if (g === 'interested' || HELD.includes(g)) for (const r of out.rows) Object.assign(r, db.get("SELECT started_at marked_at, notes marked_note FROM calls WHERE contact_id=? AND TRIM(COALESCE(notes,'')) NOT IN ('',?) ORDER BY id DESC LIMIT 1", r.id, LEFT) || {});
    return out;
  }));
  // How many people each group could be called from right now.
  app.get('/api/ready', h(() => { const mine = db.setting('states', []), alone = skipTest(db), recent = agent.recent(), aiTag = plain(agent.conf().tag), aiCount = {}, on = db.all('SELECT phone FROM numbers WHERE enabled=1').map((n) => n.phone), areas = [...new Set(on.map(P.areaOf))], local = {}; return { groups: groups(), confirmed: settings().confirmed || {}, areas, on, ai: { ready: aiReady(), confirmed: !!agent.conf().confirmedAt, tag: agent.conf().tag, count: aiCount }, main: on.includes(settings().mainNumber) ? settings().mainNumber : on[0] || null, local, ready: Object.fromEntries(Object.keys(groups()).filter((g) => g !== 'interested' && !HELD.includes(g)).map((g) => { const list = db.all(`SELECT c.phone, c.tags, c.stage, c.moved, c.state FROM contacts c WHERE c.gone=0 AND c.phone IS NOT NULL AND c.status IN ('new','retry') AND c.next_at<=? AND ${inGroup(g)} AND NOT ${BLOCKED}`, Date.now()).filter((c) => !alone(c) && (!mine.length || mine.includes(c.state || P.stateOfNumber(c.phone)))); aiCount[g] = db.all(`SELECT c.phone, c.tags, c.stage, c.moved FROM contacts c WHERE c.gone=0 AND c.phone IS NOT NULL AND c.status IN ('new','retry') AND ${AI_DUE} AND ${inGroup(g)} AND NOT ${BLOCKED}`, Date.now()).filter((c) => JSON.parse(c.tags || '[]').some((t) => plain(t) === aiTag) && !alone(c) && !agent.tooSoon(c.phone, recent)).length; local[g] = list.filter((c) => areas.includes(P.areaOf(c.phone))).length; return [g, list.length]; })) }; }));
  // The whole conversation with one person, and replying to it.
  const person = (q) => { const c = db.get(`SELECT c.*, ${BLOCKED} dnc FROM contacts c WHERE c.id=?`, Number(q.params.id)); if (!c) throw new Error('Person not found.'); return c; };
  const replying = new Set();
  const late = (c) => !(demo || inject.ignoreHours) && !!c.phone && !P.canCallNow(c.phone, c.state, { start: 8, end: 21, sunday: true }).ok;
  // The same details, one value per box, for the Edit form.
  const COLS = { loan: ['Current loan amount', /current.*(loan|balance)|loan.*(amount|amt|balance)|mortgage.*balance/i], cashOut: ['Cash out amount', /cash.?out/i], value: ['Home value', /(home|property|house).*value/i], birthday: ['Date of birth', /birth|dob/i], address: ['Address', /address|street/i], zip: ['Zip', /^zip|postal/i] };
  const formOf = (c) => {
    const info = JSON.parse(c.info || '{}'), col = (k) => info[Object.keys(info).find((x) => COLS[k][1].test(x))] || '', f = clientInfo(c).fields, at = { address: col('address'), city: c.city || '', state: c.state || '', zip: col('zip') };
    const iso = (v) => { const t = String(v || ''), m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : /^\d{4}-\d\d-\d\d/.test(t) ? t.slice(0, 10) : ''; };
    return { first: c.first || '', last: c.last || '', phone: c.phone ? P.pretty(c.phone) : '', email: f.email || '', birthday: iso(f.birthday), loan: bare(f.loan), cashOut: bare(f.cashOut), value: bare(f.homeValue), address: at.address || '', city: at.city || '', state: P.cleanState(at.state) || '', zip: at.zip || '' };
  };
  const saving = new Set();
  // If you're on the phone with them, the call screen gets the new details too. The number being called stays as it was.
  const onCall = (id) => { const a = engine.s?.active; if (a?.contact.id !== id) return; Object.assign(a.contact, db.get('SELECT first, last, email, city, state, info FROM contacts WHERE id=?', id)); engine.changed(); };
  // From the edit window: marital status, what they're looking for, credit score and lead source.
  app.post('/api/clients/:id/more', h(async (q) => {
    const c = db.get('SELECT * FROM contacts WHERE id=? AND gone=0', Number(q.params.id)); if (!c) throw new Error('Person not found.');
    const b = q.body || {}, word = (k, n) => String(b[k] ?? '').trim().slice(0, n), LABEL = { marital: 'Marital status', purpose: 'Looking for', credit: 'Credit score', source: 'Lead source' };
    const v = Object.fromEntries(Object.keys(LABEL).filter((k) => k in b).map((k) => [k, k === 'marital' ? word(k, 20) : word(k, k === 'source' ? 120 : 80)]));
    if (v.credit && !(/^\d{3}$/.test(v.credit) && +v.credit >= 300 && +v.credit <= 850)) throw new Error('Credit score should be a number from 300 to 850.');
    if (!Object.keys(v).length) return { ok: true };
    const info = JSON.parse(c.info || '{}'), COL = { marital: /marital/i, purpose: /loan.?(type|purpose)|looking.?for/i, credit: /credit|fico/i, source: /lead.?source|^source/i };
    for (const k in v) { const old = Object.keys(info).filter((x) => COL[k].test(x)); if (v[k]) info[old[0] || LABEL[k]] = v[k]; else old.forEach((x) => delete info[x]); }
    db.run('UPDATE contacts SET info=? WHERE id=?', JSON.stringify(info), c.id); stash(c.id); onCall(c.id);
    return { ok: true };
  }));
  app.put('/api/clients/:id', h(async (q) => {
    const c = db.get('SELECT * FROM contacts WHERE id=? AND gone=0', Number(q.params.id)); if (!c) throw new Error('Person not found.');
    const sent = Object.keys(q.body).filter((k) => ['first', 'last', 'phone', 'email', 'birthday', 'loan', 'cashOut', 'value', 'address', 'city', 'state', 'zip'].includes(k)); if (!sent.length) return { ok: true };
    const all = readForm({ first: c.first || 'x', ...Object.fromEntries(sent.map((k) => [k, q.body[k]])) }), f = Object.fromEntries(sent.map((k) => [k, all[k]]));
    if (f.phone && f.phone !== c.phone) { const t = db.get(`SELECT c.first, c.last FROM contacts c WHERE c.phone=? AND c.id<>? AND c.gone=0`, f.phone, c.id); if (t) throw new Error(`${[t.first, t.last].filter(Boolean).join(' ') || 'Someone else'} already has that phone number.`); }
    if (saving.has(c.id)) throw new Error('Still saving. Give it a moment.'); saving.add(c.id);
    try {
      const info = JSON.parse(c.info || '{}'); for (const k of sent) if (COLS[k]) { const old = Object.keys(info).filter((x) => COLS[k][1].test(x)), name = old[0] || COLS[k][0]; if (f[k]) info[name] = String(f[k]); else old.forEach((x) => delete info[x]); }
      const v = { ...c, ...f }; db.run('UPDATE contacts SET first=?, last=?, phone=?, email=?, city=?, state=?, info=?, zone=? WHERE id=?', v.first, v.last, v.phone, v.email, v.city, v.state, JSON.stringify(info), zoneOf(v.phone, v.state), c.id);
      stash(c.id); onCall(c.id);
      return { ok: true };
    } finally { saving.delete(c.id); }
  }));
  // Your own note on someone. Stays in PK.
  app.put('/api/clients/:id/note', h((q) => {
    const text = String(q.body.note ?? '').trim(); if (text.length > 2000) throw new Error('That note is too long. Keep it under 2,000 letters.');
    if (!db.run('UPDATE contacts SET note=? WHERE id=? AND gone=0', text || null, Number(q.params.id)).changes) throw new Error('Person not found.');
    return { note: text };
  }));
  // Everything on file for one person.
  app.get('/api/clients/:id/info', h(async (q) => {
    const c = db.get(`SELECT c.*, ${BLOCKED} dnc, ${P.LAST_CONTACT} talked FROM contacts c WHERE c.id=?`, Number(q.params.id)); if (!c) throw new Error('Person not found.');
    return { ...clientInfo(c), form: formOf(c), lp_at: c.lp_at, dnc: !!c.dnc, talk: !!c.phone, last_contact: c.talked, grp: c.grp, stage: c.stage || '', tags: JSON.parse(c.tags || '[]'), first: c.first || '', last: c.last || '' };
  }));
  const crm = crmRoutes({ app, h, db, texts, demo, sessions, noteText, late, scope: (q, a) => T.scope(q.user, a), canSee: (u, c) => T.canSee(u, c) });
  // AI Assist: replies to incoming texts as you, when you want it to.
  const talkOf = async (c) => texts.talk(c.phone).list;
  const assist = new Assist({ db, texts, model, settings, demo, ignoreHours: demo || inject.ignoreHours, talk: talkOf, note: (id, text) => crm.addNote(id, text, 'AI Assist') });
  // Ghosts and Quick Campaigns.
  const sendText = (c, text) => texts.send(c, text);
  const follow = followupRoutes({ app, h, db, assist, settings, sendText, blocked: BLOCKED, demo, enabled: () => texts.numbers().length > 0 });
  if (!inject.memory) setInterval(() => follow.tick().catch((e) => console.error('Quick Campaigns:', e.message)), 60000).unref();
  assist.onStop = (c) => { if (c?.phone) engine.addDnc(c.phone, 'texted stop'); };
  assistRoutes({ app, h, assist });
  if (!inject.memory) setInterval(() => assist.tick().catch(() => {}), 20000).unref();
  xcelRoutes({ app, h, db }); notepadRoutes({ app, h, db }); quickRoutes({ app, h, db });
  // A loan file for LendingPad. PK makes the file; you import it there.
  app.post('/api/clients/:id/lendingpad', h((q) => {
    const c = db.get('SELECT id FROM contacts WHERE id=? AND gone=0', Number(q.params.id)), b = q.body; if (!c) throw new Error('Person not found.');
    const f = readForm(b.client || {}); if (!f.last) throw new Error('LendingPad needs a last name. Add it with Edit first.');
    if (!Object.hasOwn(LOANS, b.kind)) throw new Error('Pick the type of loan.'); if (!Object.hasOwn(LIENS, b.lien)) throw new Error('Pick first or second lien.'); if (!Object.hasOwn(USES, b.use)) throw new Error('Pick how they use the home.');
    const amount = Number(String(b.amount || '').replace(/[$,\s]/g, '')); if (!(amount > 0 && amount < 1e8)) throw new Error('New loan amount should be a number, like 250000.');
    const xml = mismo({ ...f, phone: f.phone?.slice(2) }, { kind: b.kind, lien: b.lien, use: b.use, amount, here: b.here === true }), at = Date.now(); db.run('UPDATE contacts SET lp_at=? WHERE id=?', at, c.id);
    return { xml, at, name: `${[f.first, f.last].join(' ').replace(/[^\w -]+/g, '').trim() || 'Client'} Mismo.xml` };
  }));
  app.get('/api/clients/:id/talk', h(async (q) => {
    const c = person(q), zone = (c.zone || '').split('|')[0], t = texts.talk(c.phone, Math.max(1, Math.floor(Number(q.query.page)) || 1)); texts.read(c.phone);
    return { ...t, name: [c.first, c.last].filter(Boolean).join(' ') || 'No name', phone: c.phone, zone, stop: c.dnc ? 'This person is on do not call or opted out, so you can\'t text them.' : !c.phone ? 'No working phone number, so you can\'t text them.' : null, late: late(c) };
  }));
  app.post('/api/clients/:id/text', h(async (q) => {
    const c = person(q), text = String(q.body.text || '').trim(), file = q.body.file ? files.get(String(q.body.file)) : null; if (q.body.file && !file) throw new Error('PK was updated since you added your photo. Remove it and add it again.'); if (!text && !file) throw new Error('Write your reply first.'); if (text.length > 1000) throw new Error('That is too long for a text. Keep it under 1,000 letters.');
    if (c.dnc || !c.phone) throw new Error(c.dnc ? 'This person is on do not call or opted out, so you can\'t text them.' : 'No working phone number.');
    if (replying.has(c.id)) throw new Error('Still sending your last one. Give it a moment.'); replying.add(c.id);
    try {
      await texts.send(c, text, file?.path);
    } finally { replying.delete(c.id); }
  }));
  // A picture a client sent you.
  app.get('/api/media/:id/:n', async (q, r) => { try { const m = await texts.media(q.params.id, q.params.n); if (!m) return r.sendStatus(404); r.set({ 'Content-Type': m.type, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" }).send(m.data); } catch { r.sendStatus(502); } });
  // The boxes on the Add and Edit forms, checked and tidied.
  const readForm = (b) => {
    const t = (k, n) => String(b[k] ?? '').trim().slice(0, n), cash = (k, name) => { const v = t(k, 30).replace(/[$,\s]/g, ''); if (!v) return null; const m = /^(\d+(?:\.\d+)?)(k|m)?$/i.exec(v); if (!m) throw new Error(`${name} should be a number, like 250000.`); return Math.round(Number(m[1]) * ({ k: 1e3, m: 1e6 }[m[2]?.toLowerCase()] || 1)); };
    const f = { first: t('first', 50), last: t('last', 50), email: t('email', 200), birthday: t('birthday', 10), address: t('address', 200), city: t('city', 200), zip: t('zip', 10), state: null, phone: null, loan: cash('loan', 'Current loan amount'), cashOut: cash('cashOut', 'Cash out amount'), value: cash('value', 'Estimated value') };
    if (!f.first) throw new Error('First name is required.');
    if (t('phone', 40) && !(f.phone = P.normalize(b.phone))) throw new Error('That phone number does not look right. It needs 10 digits.');
    if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) throw new Error('That email does not look right.');
    if (t('state', 30) && !(f.state = P.cleanState(b.state))) throw new Error('Pick a state from the list.');
    if (f.zip && !/^\d{5}(-\d{4})?$/.test(f.zip)) throw new Error('The zip code needs 5 digits.');
    if (f.birthday && (!/^\d{4}-\d\d-\d\d$/.test(f.birthday) || !(Date.parse(f.birthday) < Date.now()) || f.birthday < '1900')) throw new Error('That date of birth does not look right.');
    return f;
  };
  // Add one person by hand.
  app.post('/api/clients', h(async (q) => {
    const b = q.body, f = readForm(b);
    // From the CRM: marital status, what they're looking for, credit score and lead source.
    const word = (k, n) => String(b[k] ?? '').trim().slice(0, n), more = { marital: ['Married', 'Single', 'Divorced', 'Separated', 'Widowed'].includes(b.marital) ? b.marital : '', purpose: word('purpose', 80), credit: word('credit', 3), source: word('source', 120) };
    if (more.credit && !(/^\d{3}$/.test(more.credit) && +more.credit >= 300 && +more.credit <= 850)) throw new Error('Credit score should be a number from 300 to 850.');
    const twin = b.again !== true && db.get(`SELECT c.first, c.last, ${BLOCKED} dnc FROM contacts c WHERE (c.gone=0 OR c.removed=1) AND ((? IS NOT NULL AND c.phone=?) OR (?<>'' AND lower(c.email)=lower(?))) ORDER BY c.gone LIMIT 1`, f.phone, f.phone, f.email, f.email);
    if (twin) return { twin: [twin.first, twin.last].filter(Boolean).join(' ') || 'Someone', dnc: !!twin.dnc };
    const info = {}, date = f.birthday && f.birthday.replace(/^(\d+)-(\d+)-(\d+)$/, '$2/$3/$1');
    for (const [name, v] of [['Current loan amount', f.loan], ['Cash out amount', f.cashOut], ['Home value', f.value], ['Date of birth', date], ['Address', f.address], ['Zip', f.zip], ['Marital status', more.marital], ['Looking for', more.purpose], ['Credit score', more.credit], ['Lead source', more.source]]) if (v) info[name] = String(v);
    const col = crm.columns().find((x) => x.local && x.key === String(b.stageKey || '')), now = Date.now();
    const id = Number(db.run("INSERT INTO contacts(campaign_id,first,last,phone,email,city,state,info,zone,grp,stage,created_at,claimed_by) VALUES(1,?,?,?,?,?,?,?,?,'leads',?,?,?)", f.first, f.last, f.phone, f.email, f.city, f.state, JSON.stringify(info), zoneOf(f.phone, f.state), col?.name || '', now, T.any() ? q.user?.id ?? 0 : null).lastInsertRowid);
    stash(id); return { id, added: [f.first, f.last].filter(Boolean).join(' '), ...(col && { stage: col.name }) };
  }));
  app.put('/api/tabs', h((q) => {
    const was = tabs(), list = Array.isArray(q.body.tabs) ? q.body.tabs.slice(0, 60) : [], next = [], names = new Set();
    for (const t of list) {
      const old = t?.id && was.find((x) => x.id === t.id), name = String(t?.name ?? '').replace(/[\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 24); if (t?.id && !old) throw new Error('Your tabs changed in another window. Close this and open it again.');
      if (!name) throw new Error('Every tab needs a name.'); if (names.has(name.toLowerCase())) throw new Error(`Two tabs are called "${name}". Give one a different name.`); names.add(name.toLowerCase());
      if (old && next.some((x) => x.id === old.id)) continue;
      next.push({ id: old ? old.id : 't-' + crypto.randomBytes(4).toString('hex'), name, off: !!t.off && t.id !== 'all' && !!BASE[t.id] });
    }
    for (const id of Object.keys(BASE)) if (!next.some((t) => t.id === id)) throw new Error('Your tabs changed in another window. Close this and open it again.');
    if (next.filter((t) => MINE.test(t.id)).length > 20) throw new Error('You can add up to 20 tabs.');
    // A tab you added and then deleted is gone for good. Its people go back to the tab they came from.
    db.tx(() => {
      for (const t of was) if (MINE.test(t.id) && !next.some((x) => x.id === t.id)) db.run("UPDATE contacts SET moved=CASE WHEN moved_was IS NULL OR moved_was=grp THEN NULL ELSE moved_was END, moved_was=NULL WHERE moved=?", t.id);
      db.setSetting('tabs', next);
    });
    return { groups: groups(), tabs: next };
  }));
  // Put someone in another tab.
  app.post('/api/clients/aiok/check', h((q) => { const p = tagger.plan(idList(q)), a = agent.conf(); return { tag: tagger.name(), add: p.go.length, has: p.has.length, already: p.already, left: p.left, calls: !!a.outbound && !!a.confirmedAt }; }));
  app.post('/api/clients/aiok', h((q) => {
    const ids = idList(q), on = q.body.on !== false; if (!ids.length) throw new Error('Pick at least one person first.');
    if (on && q.body.consent !== true) throw new Error('Please tick the box about their written permission first.');
    return tagger.start(ids, on);
  }));
  app.get('/api/clients/aiok', h(() => ({ job: tagger.view() })));
  app.post('/api/clients/aiok/clear', h(() => ({ job: tagger.clear() })));
  app.post('/api/clients/move', h((q) => {
    const to = String(q.body.to), list = [...new Set((Array.isArray(q.body.ids) ? q.body.ids : []).map(Number))].filter(Number.isInteger).slice(0, 10000); if (to === 'all' || !groups()[to]) throw new Error('Pick a group.'); if (!list.length) throw new Error('Pick at least one person first.');
    const last = db.get('SELECT COALESCE(MAX(id),0) n FROM calls').n, now = Date.now(); let n = 0;
    db.tx(() => { for (const id of list) {
      const c = db.get(`SELECT c.*, ${GROUP_OF} at, ${stageTab('c.stage')} held FROM contacts c WHERE c.id=? AND c.gone=0`, id); if (!c || c.at === to) continue; n++;
      db.run('UPDATE contacts SET moved=?, unkeen=?, moved_was=? WHERE id=?', to === (c.held || c.grp) ? null : to, to === 'interested' ? c.unkeen : last, MINE.test(to) ? (MINE.test(c.moved) ? c.moved_was : c.at) : null, id); // moved_was: where they go back to if you delete that tab
      // The dialer leaves Interested people to you. Taking someone out of Interested lets it call them again, a day after the last call.
      if (to === 'interested') db.run("UPDATE contacts SET status='done', last_result='interested' WHERE id=? AND status IN ('new','retry')", id);
      else if (!HELD.includes(to) && (c.at === 'interested' || HELD.includes(c.at)) && c.status === 'done' && c.last_result === 'interested') db.run("UPDATE contacts SET status='retry', next_at=? WHERE id=?", Math.max(now, (db.get('SELECT MAX(started_at) t FROM calls WHERE contact_id=?', id).t || 0) + 864e5), id);
    } }); return { moved: n };
  }));
  app.post('/api/clients/remove', h((q) => {
    const ids = [...new Set((Array.isArray(q.body.ids) ? q.body.ids : []).map(Number).filter(Number.isInteger))].slice(0, 10000), back = q.body.undo === true;
    if (!ids.length) throw new Error('Pick at least one person.');
    let n = 0;
    db.tx(() => { for (const id of ids) n += Number(db.run(back ? 'UPDATE contacts SET removed=0,gone=0 WHERE id=? AND removed=1' : 'UPDATE contacts SET removed=1,gone=1 WHERE id=? AND gone=0', id).changes); });
    return { count: n };
  }));
  // A spreadsheet from any CRM. First a look at its columns, then the import with what you said each one is.
  const sheetOf = (q) => (q.body.file ? readXlsx(Buffer.from(String(q.body.file), 'base64')) : String(q.body.text || ''));
  app.post('/api/clients/csv/look', h((q) => lookSheet(sheetOf(q))));
  app.post('/api/clients/csv', h((q) => {
    const out = { added: 0, already: 0, noPhone: 0, doNotCall: 0, stopped: 0, swapped: 0, state: 0 }, mine = db.setting('states', []), now = Date.now();
    const list = toContacts(sheetOf(q), q.body.map);
    db.tx(() => { for (const c of list) {
      if (!c.phone) { out.noPhone++; continue; }
      if (c.blocked && !c.listed) { out.doNotCall++; engine.addDnc(c.phone, 'spreadsheet'); continue; }
      if (db.get('SELECT 1 x FROM contacts WHERE phone=? AND gone=0', c.phone)) { out.already++; continue; }
      const old = db.get('SELECT id FROM contacts WHERE phone=? AND removed=1 ORDER BY id DESC LIMIT 1', c.phone), v = [c.first, c.last, c.phone, c.email, c.city, c.state, JSON.stringify(c.info || {}), zoneOf(c.phone, c.state), c.stage || '', JSON.stringify(c.tags || []), c.created || now, c.blocked || null]; let id = old?.id;
      if (old) db.run("UPDATE contacts SET removed=0,gone=0,grp='leads',moved=NULL,status='new',attempts=0,next_at=0,first=?,last=?,phone=?,email=?,city=?,state=?,info=?,zone=?,stage=?,tags=?,created_at=?,blocked=? WHERE id=?", ...v, id);
      else id = Number(db.run("INSERT INTO contacts(campaign_id,grp,first,last,phone,email,city,state,info,zone,stage,tags,created_at,blocked) VALUES(1,'leads',?,?,?,?,?,?,?,?,?,?,?,?)", ...v).lastInsertRowid);
      stash(id); if (c.notes) crm.addNote(id, c.notes, 'From the spreadsheet', c.created || now);
      out.added++; if (c.blocked) out.stopped++; else { if (c.swapped) out.swapped++; if (mine.length && !mine.includes(c.state || P.stateOfNumber(c.phone))) out.state++; }
    } });
    return out;
  }));

  // ---------- SMS blast ----------
  const idList = (q) => [...new Set((Array.isArray(q.body.ids) ? q.body.ids : []).map(Number).filter(Number.isInteger))].slice(0, 10000);
  app.get('/api/sms', h(() => ({ can: texts.numbers().length > 0, demo, blasts: blast.list() })));
  app.get('/api/sms/:id', h((q) => blast.people(q.params.id)));
  app.post('/api/sms/preview', h((q) => blast.preview(idList(q), String(q.body.message || ''), !!q.body.file, q.body.again === true)));
  const files = new Map(); // waiting to go out with the next blast
  const KINDS = [['image/jpeg', 'jpg', (b) => b[0] === 0xff && b[1] === 0xd8], ['image/png', 'png', (b) => b.subarray(1, 4).toString('latin1') === 'PNG'], ['image/gif', 'gif', (b) => b.subarray(0, 4).toString('latin1') === 'GIF8'], ['application/pdf', 'pdf', (b) => b.subarray(0, 5).toString('latin1') === '%PDF-']];
  // A photo or file you text is kept here under a long random name, where Twilio picks it up. Old ones are cleared after 90 days.
  db.run('CREATE TABLE IF NOT EXISTS pub_files(id TEXT PRIMARY KEY, type TEXT, data BLOB, at INTEGER)');
  db.run('DELETE FROM pub_files WHERE at<?', Date.now() - 90 * 864e5);
  app.get('/pub/:file', (q, r) => { const m = /^([a-f0-9]{32})\.(?:gif|jpg|png|pdf)$/.exec(q.params.file), f = m && db.get('SELECT type, data FROM pub_files WHERE id=?', m[1]); if (!f) return r.status(404).end(); r.set({ 'Content-Type': f.type, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }).send(Buffer.from(f.data)); });
  app.post('/api/sms/file', h(async (q) => {
    const data = Buffer.from(String(q.body.data || ''), 'base64'), kind = KINDS.find(([, , is]) => is(data));
    if (!kind) throw new Error(`${APP} can send photos (JPG or PNG), GIFs and PDFs.`);
    if (data.length > 1e6) throw new Error('That file is too big to text. Keep it under 1 MB.');
    const name = `${String(q.body.name || 'file').replace(/\.[^.]*$/, '').replace(/[^\w-]+/g, ' ').trim().slice(0, 60) || 'file'}.${kind[1]}`;
    const pid = crypto.randomBytes(16).toString('hex'), path = `${baseUrl}/pub/${pid}.${kind[1]}`; db.run('INSERT INTO pub_files(id, type, data, at) VALUES(?,?,?,?)', pid, kind[0], data, Date.now());
    const id = crypto.randomUUID();
    files.set(id, { path, name }); if (files.size > 50) files.delete(files.keys().next().value);
    return { id, name, path, size: data.length };
  }));
  app.post('/api/sms/start', h((q) => {
    if (!texts.numbers().length) throw new Error('Turn on a Twilio number first (Numbers page).');
    if (q.body.consent !== true) throw new Error('Please tick the box about permission first.');
    const file = q.body.file ? files.get(String(q.body.file)) : null; if (q.body.file && !file) throw new Error(`${APP} was updated since you added your photo. Remove it and add it again.`);
    blast.start(idList(q), String(q.body.message || ''), q.body.count, file, q.body.again === true); return { can: true, demo, blasts: blast.list() };
  }));
  app.post('/api/sms/do/:do', h((q) => { blast.do(q.params.do); return { can: true, demo, blasts: blast.list() }; }));

  // ---------- AI agent ----------
  const aiView = () => { const a = agent.conf(), P2 = agent.candidates();
    return { ...a, voices: Object.entries(VOICES).map(([id, [name]]) => ({ id, name })), ready: aiReady(), demo, error: agent.error, ear: { works: db.setting('earWorks', null), note: db.setting('earNote', null) }, live: [...agent.calls.values()].map((c) => ({ id: c.id, dir: c.dir, name: [c.contact?.first, c.contact?.last].filter(Boolean).join(' ') || P.pretty(c.phone), on: !!c.talk })), today: agent.today(), eligible: P2.length,
      tagged: db.all("SELECT tags FROM contacts WHERE gone=0 AND tags<>'[]'").filter((c) => JSON.parse(c.tags).some((x) => plain(x) === plain(a.tag))).length, labels: LABELS,
      calls: db.all('SELECT a.id,a.dir,a.phone,a.started_at,a.answered_at,a.ended_at,a.result,a.summary,a.details,a.callback_at,a.took_over,a.info_at,a.info_why,c.first,c.last FROM ai_calls a LEFT JOIN contacts c ON c.id=a.contact_id WHERE a.ended_at IS NOT NULL ORDER BY a.id DESC LIMIT 60').map((c) => ({ ...c, details: JSON.parse(c.details || '{}') })) }; };
  app.get('/api/vm', h(() => vm.view()));
  app.get('/api/vm/audio', (q, res) => (vm.clip() ? res.type('audio/wav').set('Cache-Control', 'no-store').send(vm.data()) : res.sendStatus(404)));
  app.put('/api/vm', h((q) => { if (q.body.remove) vm.remove(); else { if (q.body.audio) vm.save(Buffer.from(String(q.body.audio), 'base64')); vm.set(q.body, P.normalize); } return vm.view(); }));
  app.post('/api/vm/test', h((q) => vm.test(P.normalize(q.body.phone), settings().mainNumber || db.get('SELECT phone FROM numbers WHERE enabled=1')?.phone)));
  app.get('/api/ai', h(aiView));
  app.get('/api/ai/calls/:id', h((q) => { const c = db.get('SELECT transcript FROM ai_calls WHERE id=?', Number(q.params.id)); if (!c) throw new Error('Call not found.'); return { transcript: JSON.parse(c.transcript || '[]') }; }));
  app.put('/api/ai', h((q) => {
    const b = q.body, was = agent.conf(), tag = String(b.tag || '').trim().slice(0, 60);
    if (!plain(tag)) throw new Error('The permission tag cannot be blank.');
    if (env.SIGNALWIRE_SPACE && b.outbound) throw new Error('On SignalWire, the AI can answer missed calls and second pickups, but it cannot make calls on its own. That part needs Twilio.');
    if ((b.inbound || b.outbound || b.takeover) && !model && !env.SIGNALWIRE_SPACE) throw new Error('Add your Claude key first (Settings, Connections).');
    const confirmedAt = plain(tag) === plain(was.tag) && was.confirmedAt ? was.confirmedAt : b.confirm === true ? Date.now() : null;
    if ((b.outbound || b.takeover) && !confirmedAt) throw new Error('Please tick the box about written permission first.');
    const notes = String(b.notes ?? was.notes).slice(0, 6000), about = String(b.about ?? was.about).replace(/\s+/g, ' ').trim().slice(0, 160);
    if ((b.inbound || b.outbound || b.takeover) && !notes.trim()) throw new Error('Write what it should know and do before you turn it on.');
    if ((b.outbound || b.takeover) && !about) throw new Error('Write what the call is about before you let it call people.');
    db.setSetting('ai', { inbound: !!b.inbound, outbound: !!b.outbound, takeover: !!b.takeover, voice: VOICES[b.voice] ? b.voice : was.voice, transfers: !!b.transfers, tag, maxPerDay: Math.min(200, Math.max(1, Math.round(Number(b.maxPerDay)) || 40)), notes, about, sendInfo: b.sendInfo === undefined ? was.sendInfo : !!b.sendInfo, info: b.info === undefined ? was.info : String(b.info).trim().slice(0, 900), confirmedAt });
    agent.error = null; return aiView();
  }));
  app.post('/api/ai/test-call', h(async (q) => {
    if (!aiReady()) throw new Error('Add your Claude key first (Settings, Connections).');
    const phone = P.normalize(q.body.phone), nums = db.all('SELECT * FROM numbers WHERE enabled=1'); if (!phone) throw new Error('That phone number does not look right.');
    if (!nums.length) throw new Error('Turn on at least one phone number first (Numbers page).');
    if (nums.some((n) => n.phone === phone)) throw new Error('That is one of your caller ID numbers. Use a different phone, like your cell.');
    if (db.get('SELECT 1 x FROM dnc WHERE phone=?', phone)) throw new Error('This number is on your do not call list.');
    return { code: await agent.test(phone, P.pickCallerId(phone, nums, settings().mainNumber).number, VOICES[q.body.voice] ? q.body.voice : null) };
  }));
  // Typed practice conversation. Nothing is called, booked or saved.
  let tryout = null;
  app.post('/api/ai/try', h(async (q) => {
    if (!model) throw new Error('Add your Claude key first (Settings, Connections).');
    if (q.body.start || !tryout) { const call = { id: 0, dir: q.body.dir === 'in' ? 'in' : 'out', phone: '+15865550110', contact: q.body.dir === 'in' ? null : { first: 'Pat', phone: '+15865550110', state: 'MI', details: SAMPLE }, details: {} }; tryout = { call, talk: agent.talk(call, true) }; }
    const t = tryout, text = String(q.body.text || '').trim().slice(0, 500);
    if (text && !t.talk.over) { if (t.busy) throw new Error('One moment, it is still answering.'); t.busy = true; try { await t.talk.hear(text); } finally { t.busy = false; } }
    return { log: t.talk.log, over: t.talk.over, details: t.call.details, callback: t.call.callback || null, dnc: !!t.call.dnc };
  }));

  // ---------- numbers ----------
  const numbers = () => {
    const main = settings().mainNumber;
    const since = new Date(); since.setHours(0, 0, 0, 0);
    return db.all('SELECT n.*, (SELECT COUNT(*) FROM calls c WHERE c.from_num=n.phone AND c.direction=\'out\' AND c.started_at>?) today FROM numbers n ORDER BY phone', +since).map((n) => ({ ...n, enabled: !!n.enabled, outside: String(n.sid).startsWith('outside:'), area: P.areaOf(n.phone), state: P.stateOfNumber(n.phone), main: n.phone === main }));
  };
  app.get('/api/numbers', h(() => {
    const own = db.all('SELECT phone FROM numbers WHERE enabled=1').map((n) => P.areaOf(n.phone)), m = {};
    for (const c of db.all("SELECT c.phone FROM contacts c WHERE c.gone=0 AND c.blocked IS NULL AND c.phone IS NOT NULL AND c.status<>'done'")) { const a = P.areaOf(c.phone); m[a] = (m[a] || 0) + 1; }
    const only = settings().states;
    const total = Object.values(m).reduce((a, b) => a + b, 0);
    const covered = Object.entries(m).reduce((a, [k, v]) => a + (own.includes(k) ? v : 0), 0);
    return { numbers: numbers(), coverage: { total, covered, missing: Object.entries(m).filter(([a]) => !own.includes(a)).map(([area, people]) => ({ area, people, state: P.stateOfNumber('+1' + area) })).sort((a, b) => b.people - a.people).slice(0, 12) }, byState: stateList(m).filter((s) => !only.length || only.includes(s.state)) };
  }));
  // Every state you have people in, with its most popular area codes first.
  const stateList = (m) => {
    const st = {}, own = db.all('SELECT phone FROM numbers WHERE enabled=1').map((n) => n.phone);
    for (const [area, people] of Object.entries(m)) { const s = P.stateOfNumber('+1' + area); if (s) ((st[s] ||= { state: s, people: 0, areas: [] }).people += people, st[s].areas.push([area, people])); }
    return Object.values(st).map((s) => ({ ...s, areas: s.areas.sort((a, b) => b[1] - a[1]).slice(0, 4).map(([a]) => a), have: own.find((p) => P.stateOfNumber(p) === s.state) || null })).sort((a, b) => b.people - a.people);
  };
  app.get('/api/numbers/price', h(async () => ({ price: await gateway.numberPrice() })));
  // First area code on the list that has a number for sale.
  app.post('/api/numbers/pick', h(async (q) => {
    const areas = (Array.isArray(q.body.areas) ? q.body.areas : []).map(String).filter((a) => /^[2-9]\d{2}$/.test(a)).slice(0, 4);
    for (const a of areas) { const [n] = await gateway.findNumbers(a); if (n) return n; }
    return { phone: null };
  }));
  app.post('/api/numbers/refresh', h(async () => { const own = await gateway.ownedNumbers(); db.tx(() => { for (const n of own) db.run('INSERT INTO numbers(phone,sid) VALUES(?,?) ON CONFLICT(phone) DO UPDATE SET sid=excluded.sid', n.phone, n.sid); if (!demo) for (const n of db.all('SELECT phone FROM numbers')) if (!own.some((o) => o.phone === n.phone)) db.run('DELETE FROM numbers WHERE phone=?', n.phone); }); return numbers(); }));
  // Use a number from another service as your main caller ID.
  const refreshNumbers = async () => { const own = await gateway.ownedNumbers(); db.tx(() => { for (const n of own) db.run('INSERT INTO numbers(phone,sid) VALUES(?,?) ON CONFLICT(phone) DO UPDATE SET sid=excluded.sid', n.phone, n.sid); }); return own; };
  app.post('/api/numbers/prove', h(async (q) => {
    const p = P.normalize(q.body.phone); if (!p) throw new Error('That phone number does not look right.');
    if ((await refreshNumbers()).some((n) => n.phone === p)) return { done: true };
    return gateway.proveNumber(p);
  }));
  app.post('/api/numbers/code', h(async (q) => {
    const p = P.normalize(q.body.phone); if (!p) throw new Error('That phone number does not look right.');
    if (!/\d{4,}/.test(String(q.body.code || ''))) throw new Error('Type the code you heard on the call.');
    await gateway.confirmNumber(q.body.id, q.body.code);
    if (!(await refreshNumbers()).some((n) => n.phone === p)) throw new Error('SignalWire has not finished turning it on. Wait a few seconds and click Turn it on again.');
    db.run('UPDATE numbers SET enabled=1 WHERE phone=?', p); db.setSetting('mainNumber', p); return { done: true };
  }));
  app.post('/api/numbers/proven', h(async (q) => {
    const p = P.normalize(q.body.phone);
    if (!p || !(await refreshNumbers()).some((n) => n.phone === p)) return { done: false };
    db.run('UPDATE numbers SET enabled=1 WHERE phone=?', p); db.setSetting('mainNumber', p); return { done: true };
  }));
  app.post('/api/numbers/toggle', h(async (q) => {
    const n = db.get('SELECT * FROM numbers WHERE phone=?', String(q.body.phone)); if (!n) throw new Error('Number not found.');
    if (q.body.enabled && !String(n.sid).startsWith('outside:')) await gateway.routeNumber(n.sid); // so call-backs reach you
    db.run('UPDATE numbers SET enabled=? WHERE phone=?', q.body.enabled ? 1 : 0, n.phone);
    if (q.body.enabled && !settings().mainNumber) db.setSetting('mainNumber', n.phone);
  }));
  app.post('/api/numbers/main', h((q) => { if (!db.get('SELECT 1 x FROM numbers WHERE phone=? AND enabled=1', String(q.body.phone))) throw new Error('Turn that number on first.'); db.setSetting('mainNumber', q.body.phone); }));
  app.get('/api/numbers/search/:area', h(async (q) => { if (!/^[2-9]\d{2}$/.test(q.params.area)) throw new Error('Enter a 3-digit area code.'); const [found, price] = await Promise.all([gateway.findNumbers(q.params.area), gateway.numberPrice()]); return { found, price }; }));
  app.post('/api/numbers/buy', h(async (q) => {
    const p = P.normalize(q.body.phone); if (!p || q.body.confirm !== true) throw new Error('Purchase not confirmed.');
    const n = await gateway.buyNumber(p);
    db.run('INSERT OR REPLACE INTO numbers(phone,sid,enabled) VALUES(?,?,1)', n.phone, n.sid);
    if (!settings().mainNumber) db.setSetting('mainNumber', n.phone);
  }));

  // ---------- history, stats, do-not-call, settings ----------
  const histSql = `SELECT c.*, k.first, k.last FROM calls c LEFT JOIN contacts k ON k.id=c.contact_id`;
  // Every call in one list, yours and the AI agent's, sorted into sections. Do not call always wins over the others.
  const stopped = (p) => `(${p} IN (SELECT phone FROM dnc) OR EXISTS(SELECT 1 FROM contacts b WHERE b.phone=${p} AND b.blocked IS NOT NULL AND (b.gone=0 OR b.removed=1)))`;
  const allCalls = `WITH every AS (
    SELECT 'c'||c.id id, c.contact_id, c.direction dir, c.phone, c.from_num, c.started_at, c.result, c.disposition, c.notes, NULL details, 0 ai,
      CASE WHEN c.disposition='dnc' OR ${stopped('c.phone')} THEN 'stop' WHEN c.disposition IN ('appointment','interested','callback') THEN 'hot' WHEN c.disposition IN ('not_interested','wrong_number') THEN '' WHEN c.disposition='voicemail' OR c.result IN ('voicemail','no answer','busy') THEN 'missed' WHEN c.result='talked' AND trim(COALESCE(c.notes,''))<>'' THEN 'hot' ELSE '' END sect
    FROM calls c WHERE c.result IS NOT 'ai'
    UNION ALL SELECT 'a'||a.id, a.contact_id, a.dir, a.phone, a.from_num, a.started_at, a.result, NULL, a.summary, a.details, 1,
      CASE WHEN a.result='do not call' OR ${stopped('a.phone')} THEN 'stop' WHEN a.result IN ('booked','transferred') OR COALESCE(a.details,'{}') NOT IN ('{}','') THEN 'hot' WHEN a.result IN ('voicemail','no answer','busy') THEN 'missed' ELSE '' END
    FROM ai_calls a WHERE a.dir<>'test' AND a.ended_at IS NOT NULL)`;
  const SECTIONS = { all: '1=1', hot: "sect='hot'", missed: "sect='missed'", stop: "sect='stop'", talked: "result IN ('talked','booked','transferred')", in: "dir='in'" };
  app.get('/api/history', h((q) => {
    const from = Math.max(0, Number(q.query.from) || 0); // Today, 7 days, 30 days: only calls since then
    const show = SECTIONS[q.query.show] ? q.query.show : 'all', n = db.get(`${allCalls} SELECT ${Object.entries(SECTIONS).map(([k, w]) => `COALESCE(SUM(${w}),0) "${k}"`).join(', ')} FROM every WHERE started_at>=?`, from);
    n.sessions = db.get('SELECT COUNT(*) n FROM sessions').n; if (q.query.show === 'sessions') return { show: 'sessions', counts: { ...n }, sessions: sessions.list(Date.now(), engine.s?.row) };
    return { show, counts: { ...n }, rows: db.all(`${allCalls} SELECT e.*, k.first, k.last FROM every e LEFT JOIN contacts k ON k.id=e.contact_id WHERE e.started_at>=? AND ${SECTIONS[show].replace(/\b(sect|result|dir)\b/, 'e.$1')} ORDER BY e.started_at DESC, e.id DESC LIMIT 500`, from).map((c) => { const d = JSON.parse(c.details || '{}'); return { ...c, details: undefined, notes: [c.notes, ...Object.entries(LABELS).filter(([k]) => d[k]).map(([k, l]) => `${l}: ${d[k]}`)].filter(Boolean).join('\n') }; }) };
  }));
  app.get('/api/history.csv', h((q, res) => {
    const cell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
    const iso = (t) => (t ? new Date(t).toISOString() : '');
    const rows = db.all(`${histSql} ORDER BY c.id`).map((c) => [iso(c.started_at), iso(c.answered_at), iso(c.ended_at), c.direction, c.first, c.last, c.phone, c.from_num, c.answered_by, c.result, OUTCOMES[c.disposition]?.label, c.notes, c.sid].map(cell).join(','));
    res.type('text/csv').attachment('call-history.csv').send('Started (UTC),Answered,Ended,Direction,First,Last,Phone,Caller ID,Detected,Result,Outcome,Notes,Twilio ID\n' + rows.join('\n'));
  }));
  app.get('/api/stats', h((q) => {
    const days = Math.min(90, Number(q.query.days) || 7), since = new Date(); since.setHours(0, 0, 0, 0); since.setDate(since.getDate() - days + 1);
    const rows = db.all("SELECT * FROM calls WHERE direction='out' AND started_at>=?", +since);
    const nums = db.all('SELECT phone FROM numbers').map((n) => n.phone);
    const t = { dials: rows.length, talks: 0, voicemail: 0, ai: 0, dropped: 0, missed: 0, appointments: 0, talkMs: 0 }, out = {}, match = { local: [0, 0], other: [0, 0] };
    for (const c of rows) {
      if (c.result === 'talked') { t.talks++; t.talkMs += Math.max(0, (c.ended_at || 0) - (c.answered_at || c.ended_at || 0)); }
      else if (c.result === 'ai') t.ai++; else if (c.result === 'voicemail') t.voicemail++; else if (c.result === 'abandoned') t.dropped++; else t.missed++;
      if (c.disposition === 'appointment') t.appointments++;
      if (c.disposition) out[c.disposition] = (out[c.disposition] || 0) + 1;
      const m = c.from_num && P.areaOf(c.from_num) === P.areaOf(c.phone) ? 'local' : 'other';
      match[m][0]++; if (['talked', 'abandoned'].includes(c.result)) match[m][1]++;
    }
    return { ...t, outcomes: Object.entries(out).map(([k, n]) => ({ label: OUTCOMES[k].label, n })).sort((a, b) => b.n - a.n), match, numbers: nums.length };
  }));
  app.get('/api/dnc', h(() => ({ count: db.get('SELECT COUNT(*) n FROM dnc').n, recent: db.all('SELECT * FROM dnc ORDER BY at DESC LIMIT 200') })));
  app.post('/api/dnc', h((q) => { let n = 0, bad = 0; db.tx(() => { for (const x of String(q.body.text || '').split(/[\n,;]+/)) { if (!x.replace(/\D/g, '')) continue; engine.addDnc(x, 'added by you') ? n++ : bad++; } }); return { added: n, bad }; }));
  // Tags and stages to tick in Settings: everything your clients have, plus your pipeline tabs.
  const uniq = (list) => [...new Map(list.map((v) => [plain(v), v])).values()].sort((a, b) => a.localeCompare(b));
  const choices = () => ({ tags: uniq(['In process', ...db.all('SELECT DISTINCT j.value v FROM contacts c, json_each(c.tags) j WHERE c.gone=0').map((r) => r.v)]), stages: uniq([...crm.columns().filter((c) => c.local && !c.hidden).map((c) => c.name), ...db.all("SELECT DISTINCT stage v FROM contacts WHERE gone=0 AND stage<>''").map((r) => r.v)]) });
  const pub = () => { const s = settings(), k = db.get('SELECT lines, script, max_attempts, retry_hours FROM campaigns WHERE id=1'); return { ...s, ...k, phoneTaken: !!s.agentPhone && !!db.get('SELECT 1 x FROM numbers WHERE enabled=1 AND phone=?', s.agentPhone), skip: s.skip || DEFAULT_SKIP, choices: choices(), demo, links: { twilio: demo || env.SIGNALWIRE_SPACE || !(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN) ? '' : String(env.TWILIO_ACCOUNT_SID).slice(-4), signalwire: env.SIGNALWIRE_SPACE || '', claude: !demo && !!env.ANTHROPIC_API_KEY }, provider: env.SIGNALWIRE_SPACE ? 'signalwire' : 'twilio', outcomes: Object.entries(OUTCOMES).map(([id, o]) => ({ id, label: o.label })), publicUrl: baseUrl }; };
  app.get('/api/settings', h(pub));
  // Add or change a connection. It is checked first, then PK restarts to use it.
  app.put('/api/links', h(async (q) => {
    const b = q.body || {}, check = inject.check || K.check, v = K.clean(b.key); if (demo) throw new Error('Practice mode has no real connections.'); if (!env.DATA_DIR) throw new Error('There is nowhere to save this.');
    const idle = () => { if (engine.s || agent.calls.size || agent.run) throw new Error(`Finish your calls first. ${APP} has to restart for this.`); };
    idle(); let add;
    if (b.what === 'claude') { await check.claude(v); add = { ANTHROPIC_API_KEY: v }; }
    else if (b.what === 'twilio') { const sid = K.clean(b.sid); if (!env.SIGNALWIRE_SPACE && sid !== env.TWILIO_ACCOUNT_SID && db.get('SELECT 1 x FROM numbers')) throw new Error('Your phone numbers belong to the Twilio account you use now. Use that same account.'); await check.twilio(sid, v); add = { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: v, SIGNALWIRE_SPACE: '', SIGNALWIRE_SIGNING_KEY: '' }; }
    // Switch this copy's calling to SignalWire. The old account's numbers can't be used there, so they come off the list.
    else if (b.what === 'signalwire') { const sid = K.clean(b.sid), signing = K.clean(b.signing); const { host } = await check.signalwire(b.space, sid, v, signing); add = { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: v, SIGNALWIRE_SPACE: host, SIGNALWIRE_SIGNING_KEY: signing }; }
    else throw new Error('Pick a connection.');
    const fixed = Object.keys(add).find((k) => process.env[k]); if (fixed) throw new Error('This one is set in Railway, so change it there.');
    idle(); if ((add.SIGNALWIRE_SPACE || '') !== (env.SIGNALWIRE_SPACE || '') || add.TWILIO_ACCOUNT_SID && add.TWILIO_ACCOUNT_SID !== env.TWILIO_ACCOUNT_SID) { db.run('DELETE FROM numbers'); db.setSetting('mainNumber', null); db.setSetting('browserPhone', null); }
    K.write(env, add); setTimeout(inject.restart || (() => process.exit(75)), 400); return { ok: true, restarting: true };
  }));
  app.put('/api/settings', h((q) => {
    const b = q.body, hr = (v, d) => Math.min(21, Math.max(8, Number(v) || d));
    const company = String(b.company || '').trim(); if (!company) throw new Error('Company name is required: the recorded message has to say it.');
    const phone = P.normalize(b.agentPhone); if (b.agentPhone && !phone) throw new Error('Your phone number does not look right.');
    const start = hr(b.hours?.start, 9), end = hr(b.hours?.end, 20); if (end <= start) throw new Error('The end time must be after the start time.');
    const states = String(b.states || '').split(/[\s,]+/).filter(Boolean).map((s) => { const c = P.cleanState(s); if (!c) throw new Error(`"${s}" is not a state. Use letters like MI, OH.`); return c; });
    db.setSetting('company', company.slice(0, 80)); db.setSetting('agentName', String(b.agentName || '').slice(0, 60)); db.setSetting('agentPhone', phone);
    db.setSetting('hours', { start, end, sunday: !!b.hours?.sunday }); db.setSetting('states', states);
    const list = (v) => (Array.isArray(v) ? v.map(String).slice(0, 500) : []); db.setSetting('skip', { tags: list(b.skip?.tags), stages: list(b.skip?.stages) });
    const int = (v, d, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(v)) || d));
    db.run('UPDATE campaigns SET lines=?, script=?, max_attempts=?, retry_hours=? WHERE id=1', int(b.lines, 3, 1, 5), String(b.script || '').slice(0, 10000), int(b.max_attempts, 5, 1, 12), int(b.retry_hours, 24, 4, 720));
    return pub();
  }));

  app.get('/voice.js', (_, res) => res.sendFile(path.join(__dirname, 'node_modules/@twilio/voice-sdk/dist/twilio.min.js')));
  app.use(pages(env));
  app.use((err, req, res, next) => { res.status(err.status || 500).json({ error: err.status === 413 ? 'That file is too big.' : 'Something went wrong.' }); });
  // Live voice link: only opens with the one-time key we just gave Twilio for that call.
  // Listening in. Twilio sends a one-way copy of the sound here and it goes on to your browser. Nobody on the call hears a thing.
  // Twilio's guides say this may not work next to an AI call, so it must work on a test call to your own phone before it is ever tried on a client.
  const ears = new Map();
  const tell = (ear, m) => { const j = JSON.stringify(m); for (const ws of ear.out) if (ws.readyState === 1) ws.send(j); };
  async function hear(ws, call) {
    const say = (state) => ws.readyState === 1 && ws.send(JSON.stringify({ state }));
    ws.on('error', () => {});
    if (demo || !gateway.listen || !call.sid) return say('off');
    if (call.dir !== 'test' && !db.setting('earWorks')) return say('untested');
    let ear = ears.get(call.id);
    if (!ear) ears.set(call.id, ear = { call, out: new Set(), key: crypto.randomBytes(24).toString('base64url'), heard: {} });
    ear.out.add(ws); say(ear.on ? 'on' : 'starting');
    ws.on('close', () => { ear.out.delete(ws); if (!ear.out.size) { ears.delete(call.id); if (ear.stream) gateway.stopListening(call.sid, ear.stream); } });
    if (ear.asked) return; ear.asked = true;
    try { ear.stream = await gateway.listen(call.sid, `${baseUrl.replace(/^http/, 'ws')}/ear/${ear.key}`); if (!ears.has(call.id)) gateway.stopListening(call.sid, ear.stream); }
    catch (e) { db.setSetting('earNote', String(e.message).slice(0, 300)); tell(ear, { state: 'failed' }); return; }
    setTimeout(() => { if (!ear.on && ears.get(call.id) === ear) { db.setSetting('earNote', 'Twilio sent no sound'); tell(ear, { state: 'failed' }); } }, 8000).unref?.();
  }
  function sound(ws, ear) {
    ws.on('error', () => {});
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; } if (m.event !== 'media') return;
      const t = m.media.track === 'outbound' ? 'outbound' : 'inbound'; if (!ear.on) { ear.on = true; tell(ear, { state: 'on' }); }
      if (!ear.heard[t] && Buffer.from(m.media.payload, 'base64').some((b) => (b & 0x7f) < 0x60)) { ear.heard[t] = true; if (ear.call.dir === 'test' && ear.heard.inbound && ear.heard.outbound) db.setSetting('earWorks', Date.now()); db.setSetting('earNote', 'Heard: ' + Object.keys(ear.heard).join(', ')); }
      tell(ear, { t, p: m.media.payload });
    });
    ws.on('close', () => { if (ears.get(ear.call.id) === ear) tell(ear, { state: 'ended' }); });
  }
  function voice(server) {
    const wss = new WebSocketServer({ noServer: true, maxPayload: 65536 });
    server.on('upgrade', (req, socket, head) => {
      const at = new URL(req.url, 'http://x').pathname, mine = /^\/listen\/(\d+)$/.exec(at), theirs = /^\/ear\/([\w-]+)$/.exec(at);
      if (mine) { let ok = false; try { ok = authed(req) && new URL(req.headers.origin).host === req.headers.host; } catch {} const c = ok && agent.calls.get(Number(mine[1])); return c?.talk ? wss.handleUpgrade(req, socket, head, (ws) => hear(ws, c)) : socket.destroy(); }
      if (theirs) { const ear = [...ears.values()].find((e) => e.key === theirs[1] && !e.used); if (!ear) return socket.destroy(); ear.used = true; return wss.handleUpgrade(req, socket, head, (ws) => sound(ws, ear)); }
      const u = new URL(req.url, 'http://x'), call = u.pathname === '/voice-link' && agent.byToken(u.searchParams.get('k') || '');
      if (!call) return socket.destroy();
      wss.handleUpgrade(req, socket, head, (ws) => agent.attach(ws, call));
    });
  }
  return { app, engine, db, blast, gateway, texts, agent, voice, vm, recheckDrops };
}

if (require.main === module) {
  const env = K.load(process.env), port = process.env.PORT || 3000;
  if (env.DEMO !== '1' && !K.complete(env)) { require('./lib/setup').setupApp(env).listen(port, () => console.log(`Waiting for setup on port ${port}`)); return; }
  let made;
  try { made = createApp(env); } catch (e) { console.error('\nCould not start: ' + e.message + '\n'); process.exit(1); }
  made.voice(made.app.listen(port, () => console.log(`Dialer running on port ${port}`)));
  const bye = () => { made.engine.stop('The dialer restarted.'); setTimeout(() => process.exit(0), 1500); };
  process.on('SIGTERM', bye); process.on('SIGINT', bye);
}
module.exports = { createApp };
