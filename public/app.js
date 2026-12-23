'use strict';
const $app = document.getElementById('app');
// Build elements safely: text is always text, never HTML.
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v; else if (k === 'value') e.value = v; else if (k === 'checked') e.checked = v; else if (k === 'style') e.style.cssText = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c);
  return e;
}
const put = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
let toastT;
function toast(t, bad) { const e = document.getElementById('toast'); e.textContent = t; e.className = 'on' + (bad ? ' bad' : ''); clearTimeout(toastT); toastT = setTimeout(() => (e.className = ''), bad ? 6000 : 3000); }
async function api(method, url, body) {
  const r = await fetch('/api' + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && url !== '/login') { login(); throw new Error('Please sign in.'); }
  if (!r.ok) throw new Error(j.error || 'Something went wrong.');
  if (method !== 'GET' && stream && 'session' in j && 'notice' in j) applyLive(j); // show what you just did right away
  return j;
}
const tryDo = (fn) => async (ev) => { const b = ev?.currentTarget; if (b?.tagName === 'BUTTON') b.disabled = true; try { await fn(ev); } catch (e) { toast(e.message, true); } finally { if (b?.isConnected) b.disabled = false; } };
const btn = (t, fn, cls, extra) => h('button', { type: 'button', class: cls, onclick: tryDo(fn), ...extra }, t);
const tel = (p) => (p ? `(${p.slice(2, 5)}) ${p.slice(5, 8)}-${p.slice(8)}` : '');
const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const when = (t) => new Date(t).toLocaleString([], { ...(new Date(t).getFullYear() !== new Date().getFullYear() && { year: 'numeric' }), month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const label = (id) => S.settings.outcomes.find((o) => o.id === id)?.label;
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');
const plural = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;

const S = { live: { session: null, notice: null }, settings: null, page: 'dialer', draft: null, campaign: null, crm: false };
const CRM_PAGES = { pipeline: 'Pipeline', clients: 'Clients', messages: 'Messages', ghosts: 'Ghosts', assist: 'AI Assist', dialpad: 'Dialpad', qcamps: 'Quick Campaigns', crmsettings: 'Settings', notepad: 'Notes', xcel: 'Xcel', add: 'Add a Client' };
const PAGES = { dialer: 'Dialer', clients: 'Clients', agent: 'AI Agent', numbers: 'Numbers', history: 'Call history', stats: 'Stats', dnc: 'Do not call', dialpad: 'Dialpad', sms: 'SMS Blast', settings: 'Settings', add: 'Add a Client' };

function login() {
  stream?.close(); stream = null; clientBox?.close();
  const pw = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  put($app, h('div', { class: 'login' }, h('form', { onsubmit: async (e) => { e.preventDefault(); try { await api('POST', '/login', { password: pw.value }); boot(); } catch (x) { toast(x.message, true); } } },
    logo('full', { alt: 'PK' }), h('label', { class: 'f' }, 'Password', pw), h('button', { class: 'main', style: 'width:100%' }, 'Sign in'))));
  pw.focus();
}
const lineState = () => (S.settings.links.signalwire ? 'SignalWire connected' : S.settings.links.twilio ? 'Twilio connected' : h('a', { href: '#settings' }, 'Connect Twilio'));
let stream, $main, $nav;
async function boot() {
  try { S.settings = await api('GET', '/settings'); S.me = await api('GET', '/me'); } catch { return; }
  $nav = h('nav'); $main = h('main'); put($app, h('div', { class: 'shell' }, $nav, $main));
  watchLive();
  go(location.hash.slice(1) || 'dialer');
}
// The live feed is what makes calls, timers and Hang up show on screen. If it drops, get it back, whatever the reason.
let heard = 0, tried = 0, feedT, build = null;
function applyLive(v) { const was = S.live.session, ran = S.live.run; S.live = v; if (ran && !v.run) S.ready = null; onLive(was); }
function watchLive() {
  stream?.close(); clearTimeout(feedT); const me = stream = new EventSource('/api/live'); tried = Date.now(); heard ||= tried;
  const ok = () => { heard = Date.now(); feedBar(); };
  me.onmessage = (m) => { if (stream !== me) return; ok(); applyLive(JSON.parse(m.data)); };
  me.addEventListener('beat', (m) => { if (stream !== me) return; build ??= m.data; if (m.data !== build) S.newer = true; ok(); });
  me.onerror = () => { if (stream === me && me.readyState === 2) { clearTimeout(feedT); feedT = setTimeout(watchLive, 2000); } feedBar(); };
}
setInterval(() => { if (!stream) return; if (Date.now() - heard > 30000 && Date.now() - tried > 12000) watchLive(); feedBar(); }, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && stream && (stream.readyState === 2 || Date.now() - heard > 25000)) watchLive(); });
function feedBar() {
  let el = document.getElementById('feedbar'); const lost = !!stream && stream.readyState !== 1 && Date.now() - heard > 6000, want = lost ? 'lost' : S.newer && !S.live.session && !S.live.run ? 'newer' : '';
  if ((el?.dataset.k || '') === want) return; el?.remove(); if (!want) return;
  document.body.append(h('div', { id: 'feedbar', class: 'feedbar', role: 'status', 'data-k': want }, want === 'lost' ? 'Reconnecting to PK…' : ['PK was updated. ', btn('Refresh', () => location.reload(), 'small')]));
}
window.addEventListener('hashchange', () => $main && go(location.hash.slice(1)));
// What the person signed in may open. The owner opens everything.
const PAGE_PERM = { dialer: 'dialer', clients: 'clients', agent: 'agent', numbers: 'numbers', history: 'history', stats: 'stats', dnc: 'settings', dialpad: 'dialpad', sms: 'sms', settings: 'settings', add: 'clients', pipeline: 'crm', messages: 'texting', ghosts: '-', assist: '-', qcamps: '-', crmsettings: '-', notepad: '-', xcel: '-' };
const mayOpen = (k) => !S.me || S.me.owner || PAGE_PERM[k] === '' || (PAGE_PERM[k] && PAGE_PERM[k] !== '-' && S.me.perms.includes(PAGE_PERM[k]));
const only = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => mayOpen(k)));
const myPages = () => only(PAGES), myCrm = () => only(CRM_PAGES), crmOk = () => Object.keys(myCrm()).some((k) => !PAGES[k]);
const signOut = () => h('button', { type: 'button', class: 'link small', onclick: async () => { await api('POST', '/logout').catch(() => {}); location.reload(); } }, 'Sign out');
function go(p) {
  if (CRM_PAGES[p] && !PAGES[p]) S.crm = true; if (S.crm && PAGES[p] && !CRM_PAGES[p] && p !== 'add' && p !== 'sms') S.crm = false;
  const ok = only(S.crm ? { ...CRM_PAGES, add: 1, sms: 1 } : PAGES), first = Object.keys(ok)[0] || 'dialer'; S.page = ok[p] ? p : ok[S.crm ? 'pipeline' : 'dialer'] ? (S.crm ? 'pipeline' : 'dialer') : first;
  document.body.classList.toggle('widelist', S.page === 'pipeline' || S.page === 'messages');
  // The client info panel stays only on Pipeline and Clients (and beside a conversation in Messages).
  if (typeof panel !== 'undefined' && panel && !(panel.side ? S.page === 'messages' : S.page === 'pipeline' || S.page === 'clients')) panel.close();
  nav(); put($main); deskKey = null; views[S.page]().catch((e) => toast(e.message, true));
}
// Line icons for the menu. Drawn here so there is nothing extra to download.
const ICONS = {
  dialer: '<path d="M5 4h4l1.6 4.6-2.4 1.7a12 12 0 0 0 5.5 5.5l1.7-2.4L20 15v4a1.6 1.6 0 0 1-1.7 1.6C10.6 20.1 3.9 13.4 3.4 5.7A1.6 1.6 0 0 1 5 4z"/>',
  clients: '<circle cx="9" cy="8" r="3.5"/><path d="M2.8 19.5c.5-3.4 3-5.3 6.2-5.3s5.7 1.9 6.2 5.3M15.8 4.8a3.5 3.5 0 0 1 0 6.4M18 14.7c1.8.8 2.9 2.5 3.2 4.8"/>',
  agent: '<path d="M4 10v4M8 6.5v11M12 3.5v17M16 7.5v9M20 10.5v3"/>',
  numbers: '<path d="M9.5 4 7.5 20M16.5 4l-2 16M4.5 9h16M3.5 15h16"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.6-5.9M4 4.5v4h4M12 8v4.3l3 1.8"/>',
  stats: '<path d="M5 20v-7M12 20V4M19 20v-10"/>',
  dnc: '<circle cx="12" cy="12" r="8.2"/><path d="m6.3 6.3 11.4 11.4"/>',
  dialpad: '<path d="M6 5h.01M12 5h.01M18 5h.01M6 11h.01M12 11h.01M18 11h.01M6 17h.01M12 17h.01M18 17h.01" stroke-width="3.2"/>',
  sms: '<path d="M4 5h16v11H10.5L6 20v-4H4z"/>',
  settings: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.5"/><circle cx="8" cy="17" r="2.5"/>',
  pipeline: '<path d="M4 5h4v14H4zM10 5h4v9h-4zM16 5h4v6h-4z"/>',
  messages: '<path d="M4 5h16v11H10.5L6 20v-4H4z"/><path d="M8 9.5h8M8 12.5h5"/>',
  campaigns: '<path d="M4 10v4h3l6 4V6L7 10zM17 9.5a3.5 3.5 0 0 1 0 5"/>',
  ghosts: '<path d="M6 20V10a6 6 0 0 1 12 0v10l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5z"/><path d="M10 10h.01M14 10h.01" stroke-width="2.4"/>',
  qcamps: '<path d="M4 10v4h3l6 4V6L7 10z"/><path d="M17 8.5l2-2M17 15.5l2 2M18.5 12H21"/>',
  assist: '<path d="M4 5h16v11H10.5L6 20v-4H4z"/><path d="M12 8.2l.8 1.7 1.7.8-1.7.8-.8 1.7-.8-1.7-1.7-.8 1.7-.8z"/>',
  crmsettings: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.5"/><circle cx="8" cy="17" r="2.5"/>',
  notepad: '<path d="M6 3.5h9l3 3v14H6z"/><path d="M9 9h6M9 12.5h6M9 16h4"/>',
  xcel: '<path d="M4 4h16v16H4zM4 10h16M4 15h16M10 4v16"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  moon: '<path d="M19.5 14.2A8 8 0 0 1 9.8 4.5a8 8 0 1 0 9.7 9.7z"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  pencil: '<path d="M4 20l1-4.5L16.500 4l3.500 3.500L8.500 19z"/>',
  move: '<path d="M3.5 18.5v-13h6l2 2.5h9v10.5z"/><path d="M9 13.3h6M12.7 11l2.3 2.3-2.3 2.3"/>',
  doc: '<path d="M13.5 3.5h-7v17h11v-13zM13.5 3.5v4h4M9.5 12h5M9.5 15.500h5"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.400L17.5 7M10.200 10.5v5.5M13.800 10.5v5.5"/>',
};
const icon = (k) => { const e = h('span', { class: 'ico', 'aria-hidden': 'true' }); e.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICONS[k] || ''}</svg>`; return e; };
// Dark Mode: kept in this browser. index.html turns it on before the page draws, so it never flashes white.
const isDark = () => document.documentElement.classList.contains('dark');
const logo = (k, p) => h('img', { ...p, 'data-logo': k, src: `/logo-${k}${isDark() ? '-light' : ''}.png?v=1` });
function setDark(on, keep = true) {
  document.documentElement.classList.toggle('dark', on);
  if (keep) try { localStorage.setItem('dark', on ? 'yes' : 'no'); } catch {}
  document.querySelectorAll('[data-logo]').forEach((i) => { i.src = `/logo-${i.dataset.logo}${on ? '-light' : ''}.png?v=1`; });
  document.querySelector('.mode')?.setAttribute('aria-checked', String(on));
}
addEventListener('storage', (e) => { if (e.key === 'dark') setDark(e.newValue === 'yes', false); });
function nav() {
  if (S.crm) return crmNav();
  put($nav, h('div', { class: 'logo' }, logo('mark', { alt: '' }), logo('word', { alt: 'PK' })),
    Object.entries(myPages()).map(([k, t]) => h('a', { href: '#' + k, class: (k === S.page ? 'on' : '') + (k === 'add' ? ' adddial' : ''), 'aria-current': k === S.page ? 'page' : null }, icon(k), t)),
    h('div', { class: 'low' }, crmOk() && h('button', { type: 'button', class: 'crmbtn', onclick: () => { S.crm = true; location.hash = 'pipeline'; } }, icon('pipeline'), h('img', { class: 'wm wl', src: '/logo-word-light.png?v=1', alt: 'PK' }), h('img', { class: 'wm wd', src: '/logo-word.png?v=1', alt: '' }), h('span', { class: 'ct' }, 'CRM')), h('button', { type: 'button', class: 'mode', role: 'switch', 'aria-checked': String(isDark()), onclick: () => setDark(!isDark()) }, icon('moon'), 'Dark Mode', h('span', { class: 'sw', 'aria-hidden': 'true' })),
    h('div', { class: 'foot' }, S.me && !S.me.owner ? [S.me.name, ' · ', signOut()] : [S.settings.demo ? 'Practice mode: no real calls are made.' : lineState(), S.me?.team && [' · ', signOut()]])));
}
const heading = (title, ...right) => h('div', { class: 'top' }, h('h1', null, title), ...right);
function modal(title, ...body) {
  const before = document.activeElement;
  const m = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, onkeydown: (e) => e.key === 'Escape' && close() }, h('div', null, h('h1', null, title), ...body));
  const close = () => { m.remove(); before?.focus?.(); };
  document.body.append(m); m.querySelector('input,select,textarea,button')?.focus();
  return close;
}

// ---------- live call screen ----------
let deskKey = null, audio;
// When a client gets on the line: a clear two-note chime, unless you turned it off in Settings.
function pickupSound() {
  try { if (localStorage.getItem('dialSound') === 'no') return; } catch {}
  try { audio ||= new AudioContext(); const t = audio.currentTime; [[660, 0], [990, 0.16]].forEach(([f, d]) => { const o = audio.createOscillator(), g = audio.createGain(); o.type = 'sine'; o.frequency.value = f; g.gain.setValueAtTime(0.0001, t + d); g.gain.exponentialRampToValueAtTime(0.35, t + d + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t + d + 0.32); o.connect(g).connect(audio.destination); o.start(t + d); o.stop(t + d + 0.34); }); } catch {}
}
function beep() { try { audio ||= new AudioContext(); const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = 880; g.gain.setValueAtTime(0.15, audio.currentTime); g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.35); o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.35); } catch {} }
function onLive(was) {
  const a = S.live.session?.active, pad = S.live.session?.manual;
  if (pad) { if (a && !was?.active) pickupSound(); if (!was && S.page !== 'dialpad' && !(typeof CP !== 'undefined' && CP.el)) location.hash = 'dialpad'; }
  else if (a && a.id !== was?.active?.id) { pickupSound(); S.draft = { id: a.id, outcome: null, notes: '' }; if (S.page !== 'dialer') location.hash = 'dialer'; }
  if (a && !pad && was?.active?.id === a.id && was.active.ended && !a.ended) pickupSound(); // they picked up again
  document.title = a ? `On with ${pad ? S.live.session.to.name || tel(a.phone) : a.name}` : pad ? 'Calling…' : S.live.run ? 'AI Agent calling…' : S.live.session ? 'Dialing…' : 'PK';
  if (!S.live.session && was) { hangBrowser(); S.ready = null; }
  if (S.page === 'dialer') drawDialer();
  if (S.page === 'dialpad') drawPad();
  if (typeof CP !== 'undefined' && CP.el) { if (was?.manual && !S.live.session) CP.ended = CP.last || '0:00'; drawCall(); }
}
const views = {};
let loading = null; // fetch the campaign list once, however many updates arrive meanwhile
const loadStart = () => (loading ||= api('GET', '/ready').then((c) => { S.ready = c; }).finally(() => { loading = null; }).then(() => { if (S.page === 'dialer') drawDialer(); }).catch((e) => toast(e.message, true)));
views.dialer = async () => { S.ready = null; if (S.live.session || S.live.run) drawDialer(); else await loadStart(); };

function drawDialer() {
  const s = S.live.session;
  if (s?.manual) { if (deskKey === 'pad') return; deskKey = 'pad'; return put($main, heading('Dialer'), h('div', { class: 'card wait' }, h('h2', null, 'You are on a Dialpad call'), btn('Go to Dialpad', () => { location.hash = 'dialpad'; }, 'main'))); }
  // The AI agent is doing the calling, and nobody is on with you.
  const run = S.live.run;
  if (run && !s?.active) {
    if (deskKey !== 'run') { deskKey = 'run'; put($main, h('div', { id: 'run' })); }
    const j = JSON.stringify([run, s?.state, S.live.notice]), el = document.getElementById('run'); if (el.dataset.k !== j) { el.dataset.k = j; put(el, runPanel(run, s)); }
    return;
  }
  const key = !s ? 'off' + (S.live.notice || '') : s.active ? 'a' + s.active.id : 'w';
  if (!s) { if (deskKey === key) return; if (!S.ready) return loadStart(); deskKey = key; drawStart(); return; }
  // Keep notes and typing in place: only rebuild the big panel when the person changes.
  if (deskKey !== key) {
    deskKey = key;
    put($main, h('div', { id: 'head' }), h('div', { id: 'aibar' }), h('div', { id: 'earslot' }), h('div', { id: 'lines', class: 'lines' }), s.active ? personPanel(s) : h('div', { class: 'card wait', id: 'wait' }));
  }
  put(document.getElementById('head'), head(s)); refreshFacts(); drawAiBar(s); placeEar();
  const L = s.lines, box = document.getElementById('lines'), n = s.standby ? L.length : Math.max(s.linesNow, L.length);
  put(box, ...L.map((l) => lineCard(l, s)), ...Array.from({ length: n - L.length }, () => h('div', { class: 'ln empty' }, 'Open line')));
  const w = document.getElementById('wait');
  if (w) put(w, ...(s.state === 'joining' ? [h('h2', null, s.via === 'browser' ? 'Connecting your headset…' : 'Calling your phone…'), h('p', null, s.via === 'browser' ? 'Allow the microphone if your browser asks.' : 'Pick up and press 1. Stay on that call the whole time.')]
    : s.state === 'paused' ? [h('h2', null, 'Paused'), h('p', null, S.live.notice || 'No new calls until you press Resume.')]
    : S.live.ai?.some((c) => c.going) ? [h('h2', null, `${S.live.ai.find((c) => c.going).name} is coming to you`), h('p', null, 'Stay on the line.')]
    : [h('h2', null, L.length ? 'Ringing…' : 'Getting the next people…'), h('p', null, 'The first person to pick up is connected to you right away.')]));
  tickClock();
}
const ENDS = { booked: ['Booked a call', 'live'], transferred: ['Put through to you', 'live'], talked: ['Talked', 'blue'], voicemail: ['Voicemail', ''], 'no answer': ['No answer', ''], busy: ['Busy', ''], failed: ['Failed', 'bad'], 'do not call': ['Do not call', 'bad'], skipped: ['Skipped', ''] };
function runPanel(r, s) {
  const post = (x) => () => api('POST', '/ai/run/' + x), joining = s?.state === 'joining', n = (k) => r.count[k] || 0;
  return [h('div', { class: 'top' }, h('h1', null, `AI Agent: ${r.label}`), h('span', { class: 'pill' }, `${r.called} of ${r.total} called`), h('span', { class: 'pill live' }, `${n('booked')} booked`), h('span', { class: 'pill live' }, `${n('transferred')} put through`),
    r.stopping ? h('span', { class: 'pill warn' }, 'Stopping') : [r.paused ? btn('Resume', post('resume'), 'main') : btn('Pause', post('pause')), btn('Stop', post('stop'), 'danger')]),
    S.live.notice && h('div', { class: 'msg' }, S.live.notice),
    r.stopping && h('div', { class: 'msg' }, 'No new calls. It stops as soon as the calls below finish.'),
    h('div', { class: 'msg ok' }, joining ? 'Connecting your headset… Allow the microphone if your browser asks.' : r.standby ? 'Your headset is ready. Keep this page open. If someone wants to talk to you, they pop up here.' : 'If someone wants to talk to you, the AI books a time. You can close this page and it keeps going.'),
    h('div', { class: 'lines' }, r.live.length ? r.live.map((c) => h('div', { class: 'ln ' + (c.on ? 'connected' : 'ringing') }, h('b', null, c.name), h('div', { class: 'num' }, tel(c.phone)), h('div', { style: 'margin-top:6px' }, h('span', { class: 'pill ' + (c.on ? 'live' : 'warn') }, c.on ? 'Talking to your AI' : 'Calling')), h('div', { class: 'via' }, `From ${tel(c.from)}`), c.on && h('div', { class: 'row', style: 'gap:6px;margin-top:10px' }, aiButtons(c, s)))) : h('div', { class: 'ln empty' }, joining ? 'Starting…' : r.paused ? 'Paused' : 'Getting the next person…')),
    r.skipped && h('p', { class: 'hint' }, `Left out: ${r.skipped}.`),
    r.log.length > 0 && h('div', { class: 'card' }, h('h2', null, 'Latest calls'), h('table', null, r.log.map((l) => h('tr', null, h('td', null, h('b', null, l.name)), h('td', null, h('span', { class: 'pill ' + (ENDS[l.result]?.[1] || '') }, ENDS[l.result]?.[0] || cap(l.result)), l.why && h('span', { class: 'hint' }, l.why))))), h('p', { class: 'hint', style: 'margin:10px 0 0' }, 'Summaries and transcripts are in the AI Agent tab.'))];
}
// One bar for each client the AI is talking to, with your three buttons.
function drawAiBar(s) {
  const el = document.getElementById('aibar'); if (!el) return;
  const list = s.standby ? (S.live.run?.live || []).filter((c) => c.on) : S.live.ai || [], j = JSON.stringify([list, s.active?.id, s.active?.name, s.active?.ended, ear?.id]);
  if (el.dataset.k === j) return; el.dataset.k = j;
  put(el, list.map((c) => h('div', { class: 'msg ok aibar' }, h('div', { class: 'grow' }, h('b', null, `Your AI Agent is talking to ${c.name}.`),
    (c.going || c.push || c.wants) && h('div', null, c.going ? 'Bringing them to you now…' : c.push ? (s.active ? `They come to you when you finish and save your call with ${s.active.name}.` : 'Telling them you are available…') : s.active ? 'They want to talk to you. Finish up and save this call, or press a button here.' : 'They want to talk to you.')), h('div', { class: 'row', style: 'gap:6px' }, aiButtons(c, s)))));
}
function aiButtons(c, s) {
  return [c.person && btn('Profile', (e) => quickLook(c, e.currentTarget || e.target), 'small', { 'aria-haspopup': 'dialog' }), btn(ear?.id === c.id ? 'Stop listening' : 'Listen', () => (ear?.id === c.id ? stopEar() : listen(c, s)), 'small'),
    c.can && s && !c.going && [btn('Go Live', () => goLive(c), 'small danger', { title: 'Take over the call right now' }), btn(c.push ? 'Cancel transfer' : 'Live Transfer', () => api('POST', `/ai/live/${c.id}/send`, { on: !c.push }), 'small' + (c.push ? '' : ' main'), { title: 'The AI tells them you are available, then sends them to you' })]];
}
// Quick look at the client. It goes away when the cursor leaves the box.
let peekBox = null;
async function quickLook(c, at) {
  const again = peekBox?.id === c.id; peekBox?.close(); if (again) return;
  const r = at.getBoundingClientRect(), body = h('div', null, h('p', { class: 'hint', style: 'margin:0' }, 'Getting their details…')), box = h('section', { class: 'peek', role: 'dialog', 'aria-label': `${c.name}, client details`, tabindex: -1 }, h('h2', { style: 'margin:0 0 10px' }, c.name), body);
  let t = null; const near = (b, x, y, m) => x >= b.left - m && x <= b.right + m && y >= b.top - m && y <= b.bottom + m;
  const move = (e) => { if (e.pointerType === 'touch') return; const inside = near(box.getBoundingClientRect(), e.clientX, e.clientY, 8) || near(r, e.clientX, e.clientY, 6); if (inside) { clearTimeout(t); t = null; } else t ||= setTimeout(close, 250); };
  const down = (e) => { if (!box.contains(e.target) && !near(r, e.clientX, e.clientY, 0)) close(); }, key = (e) => { if (e.key === 'Escape') close(); };
  const me = peekBox = { id: c.id, close: () => close() };
  function close() { clearTimeout(t); box.remove(); removeEventListener('pointermove', move); removeEventListener('pointerdown', down); removeEventListener('keydown', key); removeEventListener('hashchange', close); if (peekBox === me) peekBox = null; }
  addEventListener('pointermove', move); addEventListener('pointerdown', down); addEventListener('keydown', key); addEventListener('hashchange', close);
  document.body.append(box); const w = box.offsetWidth; box.style.left = Math.max(12, Math.min(r.left, innerWidth - w - 12)) + 'px'; box.style.top = r.bottom + 6 + 'px'; box.style.maxHeight = Math.max(200, innerHeight - r.bottom - 18) + 'px'; box.focus({ preventScroll: true });
  const [d, live] = await Promise.all([api('GET', `/clients/${c.person}/info`).catch((e) => ({ error: e.message })), api('GET', '/ai/live/' + c.id).catch(() => null)]); if (peekBox !== me) return;
  if (d.error) return put(body, h('div', { class: 'msg', style: 'margin:0' }, d.error));
  const f = d.fields;
  put(body, h('dl', { class: 'facts money' }, [['Current loan amount', money(f.loan)], ['Cash out amount', money(f.cashOut)], ['Home value', money(f.homeValue)], ['Credit score', f.credit]].map(fact)),
    live?.learned.length > 0 && [h('h3', null, 'What the AI has learned so far'), h('dl', { class: 'facts' }, live.learned.map(fact))],
    h('dl', { class: 'facts' }, [['Date of birth', birth(f.birthday)], ['Phone', tel(f.phone)], ['Email', f.email], ['Address', f.address]].map(fact)),
    h('dl', { class: 'facts more' }, Object.entries(d.extra).filter(([, v]) => v).map(fact)));
}
async function goLive(c) {
  const a = S.live.session?.active, go = async (b) => { await api('POST', `/ai/live/${c.id}/go`, b); stopEar(); };
  if (!a) return go({});
  const d = S.draft?.id === a.id ? S.draft : {}, won = S.settings.outcomes.find((o) => o.id === d.outcome);
  const close = modal(`Switch to ${c.name}?`, h('p', null, a.ended ? `Your call with ${a.name} is over but not saved yet.` : `This hangs up on ${a.name}.`), h('p', { class: 'hint' }, won ? `Your notes are saved, marked “${won.label}”.` : 'Your notes are saved. You did not pick how it went, so they stay on your list to call again.'),
    h('div', { class: 'row end' }, btn('Go back', () => close()), btn(a.ended ? `Go live with ${c.name}` : `Hang up and go live`, async () => { if (S.callEdit && !(await S.callEdit())) return; close(); await go({ leave: true, outcome: d.outcome, notes: d.notes }); }, 'danger')));
}
// ---------- Listen: their words as they are said, plus live sound when Twilio allows it ----------
let ear = null;
const LOUD = { starting: 'Turning on the sound…', on: '🔊 Live sound is on. They cannot hear you.', failed: 'Twilio would not share the sound, so here are the words as they are said.', untested: 'Here are the words as they are said. For sound, press Listen during a “Call my phone” test first, so we know it is safe on a client call.', off: 'Here are the words as they are said.', ended: 'The sound stopped.' };
// On the call screen it sits under the blue bar, so it never covers your notes or Save. Elsewhere it floats in the corner.
function placeEar() { if (!ear) return; const slot = document.getElementById('earslot'), to = slot || document.body; if (ear.box.parentNode !== to) { to.append(ear.box); ear.box.querySelector('.chat').scrollTop = 1e6; } ear.box.classList.toggle('in', !!slot); }
function stopEar() { if (!ear) return; const e = ear; ear = null; clearInterval(e.t); e.ws?.close(); e.ctx?.close().catch(() => {}); e.box.remove(); if (S.page === 'dialer') drawDialer(); if (S.page === 'agent' && S.ai) drawAI(S.ai); }
function listen(c) {
  stopEar();
  const chat = h('div', { class: 'chat', 'aria-live': 'polite' }), note = h('p', { class: 'hint', style: 'margin:0 0 10px' }, LOUD.off), acts = h('div', { class: 'row acts' });
  const e = ear = { id: c.id, next: {}, box: h('section', { class: 'ear', 'aria-label': `Listening to ${c.name}` }, h('div', { class: 'row', style: 'margin-bottom:6px' }, h('h2', { class: 'grow', style: 'margin:0' }, c.name), btn('Close', stopEar, 'small')), note, chat, acts) };
  placeEar(); let k = '', b = '';
  const look = async () => {
    let r; try { r = await api('GET', '/ai/live/' + c.id); } catch { if (ear === e) { clearInterval(e.t); put(acts, h('span', { class: 'hint' }, 'The AI is done with this call.')); setTimeout(() => ear === e && stopEar(), 6000); } return; }
    if (ear !== e) return; placeEar(); const j = JSON.stringify([r.log, r.hearing]); if (j !== k) { k = j; const low = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 60; put(chat, bubbles(r.log), r.hearing && h('div', { class: 'say them', style: 'opacity:.6' }, r.hearing + '…')); if (low) chat.scrollTop = 1e6; }
    const q = JSON.stringify([r.can, r.push, r.going, !!S.live.session]); if (q !== b) { b = q; put(acts, r.going ? h('span', { class: 'hint' }, 'Bringing them to you now…') : aiButtons(r, S.live.session)[2]); }
  };
  e.t = setInterval(look, 1000); look();
  try {
    e.ctx = new AudioContext(); e.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/listen/${c.id}`);
    e.ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.state) { if (d.state !== 'ended' || e.loud) note.textContent = LOUD[d.state]; e.loud ||= d.state === 'on'; return; } playMu(e, d); };
  } catch {}
  if (S.page === 'dialer') drawDialer(); if (S.page === 'agent' && S.ai) drawAI(S.ai);
}
function playMu(e, { t, p }) { // phone sound: 8,000 samples a second, squeezed to one byte each
  const raw = atob(p), buf = e.ctx.createBuffer(1, raw.length, 8000), out = buf.getChannelData(0);
  for (let i = 0; i < raw.length; i++) { const u = ~raw.charCodeAt(i) & 0xff, v = (((u & 15) << 3) + 132 << ((u >> 4) & 7)) - 132; out[i] = (u & 128 ? -v : v) / 32768; }
  const src = e.ctx.createBufferSource(), now = e.ctx.currentTime; src.buffer = buf; src.connect(e.ctx.destination);
  if (!(e.next[t] > now) || e.next[t] > now + 1.5) e.next[t] = now + 0.12; src.start(e.next[t]); e.next[t] += buf.duration;
}
function head(s) {
  const pct = (s.drop.rate * 100).toFixed(1);
  // You're on with someone the AI put through.
  if (s.standby) return h('div', null, h('div', { class: 'top' }, h('h1', null, 'Put through by your AI Agent')), S.live.notice && h('div', { class: 'msg' }, S.live.notice));
  return h('div', null, h('div', { class: 'top' }, h('h1', null, s.campaign.name),
    h('span', { class: 'pill' }, plural(s.count.dials, 'call')), h('span', { class: 'pill live' }, plural(s.count.talks, 'conversation')),
    h('span', { class: 'pill' + ((s.drop.live >= 100 ? s.drop.rate > 0.02 : s.drop.dropped > 1) ? ' warn' : ''), title: 'People who picked up while you were already talking to someone else, last 30 days. The legal limit is 3 out of every 100 who answer.' }, s.drop.live >= 100 ? `Dropped ${pct}%` : `${s.drop.dropped} dropped`),
    s.state === 'paused' ? btn('Resume', () => api('POST', '/session/resume'), 'main') : btn(s.pausing ? 'Pausing after this' : 'Pause', () => api('POST', '/session/pause'), '', { disabled: s.pausing || s.state === 'joining' }),
    btn(s.ending ? 'End right now' : 'End session', () => api('POST', s.ending || s.state === 'joining' ? '/session/end-now' : '/session/end'), s.ending ? 'danger' : '')),
    s.ending && h('div', { class: 'msg' }, 'Ending as soon as the calls already ringing finish.'),
    S.live.notice && s.state !== 'paused' && h('div', { class: 'msg' }, S.live.notice),
    s.linesNow < s.campaign.lines && h('div', { class: 'msg' }, `Using ${plural(s.linesNow, 'line')} instead of ${s.campaign.lines} for now. It goes back to your setting once there is room under the 3% dropped-call limit.`));
}
const LS = { calling: ['Calling', ''], ringing: ['Ringing', 'warn'], holding: ['Picked up', 'warn'], answered: ['Picked up', 'warn'], connected: ['With you', 'live'], dropped: ['Hearing message', 'bad'], ended: ['Ended', ''] };
const lineCard = (l, s) => h('div', { class: 'ln ' + l.status }, h('b', null, l.name), h('div', { class: 'num' }, tel(l.phone)),
  h('div', { style: 'margin-top:6px' }, h('span', { class: 'pill ' + LS[l.status][1] }, l.status === 'ended' ? 'Hung up' : LS[l.status][0])),
  h('div', { class: 'via' }, `From ${tel(l.from)}`, h('br'), l.match === 'area code' ? 'Local area code' : l.match === 'state' ? 'Same state' : 'Main number'));
// Their local time, e.g. "4:46 PM". Shows two only when their area is split between time zones.
const timeThere = (zones) => [...new Set(zones.map((z) => new Date().toLocaleTimeString('en-US', { timeZone: z, hour: 'numeric', minute: '2-digit' })))].join(' or ');
function tickClock() {
  const a = S.live.session?.active, pc = document.getElementById('padclock'); if (pc) pc.textContent = a ? clock((a.ended || Date.now()) - a.talkStart) : '';
  const c = document.getElementById('clock'); if (!a || !c) return;
  c.textContent = clock((a.ended || Date.now()) - a.talkStart); c.className = 'clock' + (a.ended ? ' over' : '');
  // Call is for getting them back; Mute and Hang up are for while you're on.
  const set = (id, on, text) => { const b = document.getElementById(id); if (b.disabled === on) b.disabled = !on; if (b.textContent !== text) b.textContent = text; };
  set('again', a.canAgain, a.again ? 'Calling…' : !a.ended ? 'On the call' : 'Call'); set('mute', !a.ended, S.live.session.muted ? 'Unmute' : 'Mute'); document.getElementById('mute').classList.toggle('danger', !!S.live.session.muted); set('hang', !a.ended || !!a.again, a.again ? 'Stop calling' : 'Hang up');
  document.getElementById('human').hidden = !!a.ended || a.by === 'human';
  drawOver(a);
  const t = timeThere(a.zones); document.getElementById('there').textContent = t && ` · ${t}`;
  drawTools();
}
// After a call ends: pick an outcome, or get them back on the line.
let overKey = '';
function drawOver(a) {
  const el = document.getElementById('over'); if (!el) return; el.hidden = !a.ended; if (!a.ended) return;
  const k = [a.id, a.again, a.againMsg, a.canAgain].join(); if (el.textContent && k === overKey) return; overKey = k;
  put(el, a.again ? `Calling ${a.name} back… ${a.again === 'ringing' ? 'Ringing.' : ''}`
    : `${a.againMsg || 'Call ended.'} ${a.canAgain ? 'Press Call to get them back, or pick' : 'Pick'} an outcome to keep dialing.`);
}
setInterval(tickClock, 500);

const money = (v) => { const n = Number(String(v ?? '').replace(/[$,\s]/g, '')); return v == null || v === '' ? '' : Number.isFinite(n) ? n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }) : String(v); };
const birth = (v) => { const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(v || ''); return m ? `${m[2]}/${m[3]}/${m[1]}` : v || ''; };
const fact = ([k, v]) => h('div', null, h('dt', null, k), h('dd', { class: v ? '' : 'none' }, v || 'Not on file'));
// Mute, add call, merge. Redrawn only when something changes, so typing a number isn't interrupted.
let toolKey = '', adding = false;
function drawTools() {
  const s = S.live.session, a = s?.active, top = document.getElementById('tools'), box = document.getElementById('callbar'); if (!a || !box) return;
  const t = s.third, key = [a.id, !!a.ended, s.muted, a.held, t?.phone, t?.status, t?.merged, adding].join();
  if (key === toolKey) return; toolKey = key;
  const post = (p, b) => () => api('POST', '/session/' + p, b);
  // Add call sits up top; anything longer opens underneath.
  put(top, !a.ended && [!t && !adding && !a.held && btn('Add call', () => { adding = true; drawTools(); })]);
  if (a.ended) { adding = false; return put(box, t && h('div', { class: 'msg' }, `${tel(t.phone)} is still on the line with you. `, btn('Hang up on them', post('drop-added'), 'small'))); }
  if (t) return put(box, h('div', { class: 'row' }, t.merged ? h('span', { class: 'pill live' }, 'Everyone is talking together') : btn('Merge calls', post('merge'), 'main', { disabled: t.status !== 'on' }), btn(t.merged ? 'Drop the person you added' : 'Cancel and go back to client', post('drop-added'))),
    !t.merged && h('div', { class: 'msg', style: 'margin:12px 0 0' }, t.status === 'on' ? `You are talking to ${tel(t.phone)} in private. ${a.name} is on hold.` : `Calling ${tel(t.phone)}… ${a.name} is on hold.`));
  const num = h('input', { type: 'tel', placeholder: 'Phone number', 'aria-label': 'Phone number to add', style: 'width:180px', onkeydown: (e) => { if (e.key === 'Enter') call.click(); if (e.key === 'Escape') { adding = false; drawTools(); } } });
  const call = btn('Call', async () => { await api('POST', '/session/add', { phone: num.value }); adding = false; drawTools(); }, 'main');
  put(box, a.held ? btn('Take off hold', post('off-hold'), 'main') : adding && h('div', { class: 'row' }, num, call, btn('Cancel', () => { adding = false; drawTools(); })),
    adding && h('p', { class: 'hint', style: 'margin:8px 0 0' }, 'Your client hears hold music while you call. Then press Merge calls.'), s.muted && h('p', { class: 'hint', style: 'margin:8px 0 0' }, 'You are muted. Nobody can hear you.'));
  if (adding) num.focus();
}
// The client's details on the call screen. Edit swaps them for boxes right there, so Mute and Hang up stay in reach.
let factKey = '', factMsg = null;
function callFacts(a, msg) {
  const f = a.client.fields;
  return [msg && h('div', { class: 'msg' + (msg.ok ? ' ok' : '') }, msg.text),
    h('dl', { class: 'facts money' }, [['Current loan amount', money(f.loan)], ['Cash out amount', money(f.cashOut)], ['Home value', money(f.homeValue)], ['Credit score', f.credit]].map(fact)),
    h('dl', { class: 'facts' }, [['Date of birth', birth(f.birthday)], ['Phone', tel(f.phone)], ['Email', f.email], ['Address', f.address]].map(fact)),
    a.contactId && h('div', { style: 'margin:0 0 16px' }, btn('Edit details', () => editOnCall(a.id, a.contactId), 'small')),
    h('dl', { class: 'facts more' }, Object.entries({ ...a.client.extra, 'Tried before': a.attempts ? plural(a.attempts, 'time') : 'First call' }).filter(([, v]) => v).map(fact))];
}
function refreshFacts(msg) {
  const a = S.live.session?.active, box = document.getElementById('callfacts'); if (!a || !box) return; const k = JSON.stringify([a.client, a.name]);
  if (msg) factMsg = { ...msg, till: Date.now() + 8000 };
  if (S.callEdit || (k === factKey && !msg)) return; factKey = k; put(box, callFacts(a, factMsg?.till > Date.now() ? factMsg : null));
  document.getElementById('callname').textContent = a.name; document.getElementById('callplace').textContent = [a.city, a.state].filter(Boolean).length ? ' · ' + [a.city, a.state].filter(Boolean).join(', ') : '';
}
async function editOnCall(callId, id) {
  const d = await api('GET', `/clients/${id}/info`), box = document.getElementById('callfacts'); if (!box || S.live.session?.active?.id !== callId) return;
  const { el, boxes } = clientForm(d.form), shut = (msg) => { S.callEdit = null; factKey = ''; refreshFacts(msg); };
  const doSave = async () => { const x = await saveClient(id, d.form, el); if (x === false) return false; shut(x || undefined); return true; };
  S.callEdit = doSave;
  const save = btn('Save changes', async () => { save.textContent = 'Saving…'; try { await doSave(); } finally { save.textContent = 'Save changes'; } }, 'main');
  put(box, h('form', { class: 'calledit', onsubmit: (e) => { e.preventDefault(); save.click(); } }, boxes, h('button', { hidden: true }), h('div', { class: 'row' }, save, btn('Cancel', () => shut())))); el.loan.focus();
}
function personPanel(s) {
  adding = false; toolKey = '';
  S.callEdit = null; const a = s.active; factKey = JSON.stringify([a.client, a.name]); factMsg = null;
  const d = S.draft?.id === a.id ? S.draft : (S.draft = { id: a.id, outcome: null, notes: '' });
  const fill = (t) => t.replace(/\{first\}/gi, a.name.split(' ')[0]).replace(/\{name\}/gi, a.name).replace(/\{me\}/gi, S.settings.agentName).replace(/\{company\}/gi, S.settings.company).replace(/\{city\}/gi, a.city || 'your area');
  const save = btn('Save and keep dialing', async () => {
    if (!d.outcome) throw new Error('Pick an outcome first.');
    if (S.callEdit && !(await S.callEdit())) return; // details still open: save them first
    await api('POST', '/session/outcome', { outcome: d.outcome, notes: d.notes });
  }, 'main', { style: 'width:100%;min-height:48px' });
  const outs = h('div', { class: 'outs', role: 'group', 'aria-label': 'Outcome' }, S.settings.outcomes.map((o) => h('button', { type: 'button', class: (o.id === 'dnc' ? 'no ' : '') + (d.outcome === o.id ? 'on' : ''), 'aria-pressed': String(d.outcome === o.id), onclick: (e) => {
    d.outcome = o.id; [...outs.children].forEach((b) => { b.classList.toggle('on', b === e.currentTarget); b.setAttribute('aria-pressed', String(b === e.currentTarget)); }); } }, o.label)));
  return h('div', { class: 'desk' },
    h('section', { class: 'card' },
      h('div', { class: 'who' }, h('div', { class: 'grow' }, h('h2', { id: 'callname' }, a.name), h('div', null, h('span', { class: 'num' }, tel(a.phone)), h('span', { id: 'callplace' }, [a.city, a.state].filter(Boolean).length ? ' · ' + [a.city, a.state].filter(Boolean).join(', ') : ''), h('span', { id: 'there', class: 'num', title: 'What time it is where the client lives' }))),
        h('div', { id: 'clock', class: 'clock' }), btn('Real person', () => api('POST', '/session/human'), '', { id: 'human', title: 'Press if you are talking to a person, so voicemail detection cannot end the call' }), h('div', { id: 'tools', class: 'row' })),
      h('div', { class: 'phonebar', role: 'group', 'aria-label': 'Phone' }, btn('Call', () => api('POST', '/session/call-back'), 'go', { id: 'again' }), btn('Mute', () => api('POST', '/session/mute', { on: !S.live.session?.muted }), '', { id: 'mute' }), a.contactId && btn('Text', () => callTexts(a), '', { id: 'texts', 'aria-expanded': 'false' }), btn('Hang up', () => api('POST', S.live.session?.active?.again ? '/session/stop-call-back' : '/session/hangup'), 'danger', { id: 'hang' })),
      h('div', { class: 'msg ok aibar', id: 'over', hidden: true, 'aria-live': 'polite' }),
      h('div', { id: 'callbar', class: 'callbar' }),
      h('div', { id: 'callfacts' }, callFacts(a)),
      s.campaign.script && [h('h2', null, 'Script'), h('div', { class: 'script' }, fill(s.campaign.script))],
      a.history.length > 0 && [h('h2', { style: 'margin-top:18px' }, 'Earlier calls'), h('table', null, a.history.map((c) => h('tr', null, h('td', { class: 'num' }, when(c.started_at)), h('td', null, label(c.disposition) || cap(c.result || '')), h('td', null, c.notes || ''))))]),
    h('section', { class: 'card', style: 'margin:0' }, h('h2', null, 'How did it go?'), outs,
      h('label', { class: 'f' }, 'Notes', h('textarea', { rows: 9, oninput: (e) => (d.notes = e.target.value) }, d.notes)), save,
      a.contactId && h('p', { class: 'hint', style: 'margin:10px 0 0' }, 'Your notes are saved on this client.')));
}

// ---------- your recorded voicemail ----------
const mmss = (n) => `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, '0')}`;
// The box on the Dialer page.
function vmRow() {
  const row = h('div', { class: 'vmrow' }), draw = (v) => put(row, h('div', { class: 'grow' }, h('b', null, v.has ? `Voicemail, ${mmss(v.secs)}` : 'Voicemail'), h('span', { class: 'hint' }, v.has ? `${v.me ? 'On' : 'Off'} for my calls. ${v.ai ? 'On' : 'Off'} for my AI Agent.${v.today ? ` Left ${v.today} today.` : ''}` : 'Nothing recorded yet.')), btn(v.has ? 'Edit Voicemail' : 'Add a Voicemail', () => openVM(v, draw)));
  api('GET', '/vm').then(draw).catch(() => {}); return row;
}
// Any recording or sound file, turned into the plain sound that phones play: one channel, 8,000 samples a second.
async function phoneSound(bytes) {
  audio ||= new AudioContext(); let src; try { src = await audio.decodeAudioData(bytes); } catch { throw new Error('That sound file will not open here. Try an MP3 or WAV.'); }
  if (src.duration > 60) throw new Error('That is too long. Keep it under a minute.'); if (src.duration < 3) throw new Error('That is too short. Make it at least 3 seconds.');
  const off = new OfflineAudioContext(1, Math.ceil(src.duration * 8000), 8000), n = off.createBufferSource(); n.buffer = src; n.connect(off.destination); n.start(); const x = (await off.startRendering()).getChannelData(0);
  let top = 0; for (const v of x) top = Math.max(top, Math.abs(v)); if (top < 0.01) throw new Error('I could not hear anything in that. Check your microphone and try again.');
  const gain = Math.min(8, 0.9 / top), out = new DataView(new ArrayBuffer(44 + x.length * 2)), word = (at, t) => [...t].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
  word(0, 'RIFF'); out.setUint32(4, 36 + x.length * 2, true); word(8, 'WAVEfmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true); out.setUint32(24, 8000, true); out.setUint32(28, 16000, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); word(36, 'data'); out.setUint32(40, x.length * 2, true);
  for (let i = 0; i < x.length; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i] * gain)) * 32767, true);
  return out.buffer;
}
function openVM(v, done) {
  let sound = null, fresh = false, rec = null, timer = null, url = null; const top = h('div'), player = new Audio();
  const file = h('input', { type: 'file', accept: 'audio/*,.mp3,.wav,.m4a', hidden: true, 'aria-label': 'Sound file', onchange: tryDo(async () => { const f = file.files[0]; file.value = ''; if (f) await take(await f.arrayBuffer()); }) });
  const take = async (bytes) => { sound = await phoneSound(bytes); fresh = true; show(); };
  const flip = (on, label) => { const b = h('button', { type: 'button', class: 'flip', role: 'switch', 'aria-checked': String(on), 'aria-label': label, onclick: () => b.setAttribute('aria-checked', String(b.getAttribute('aria-checked') !== 'true')) }); return b; }, isOn = (b) => b.getAttribute('aria-checked') === 'true';
  const me = flip(v.me, 'Leave it on my calls'), ai = flip(v.ai, "Leave it on my AI Agent's calls"), days = h('select', { style: 'width:auto' }, [1, 3, 7, 14, 30].map((n) => h('option', { value: n }, n === 1 ? 'day' : `${n} days`))), free = h('input', { type: 'tel', value: v.tollfree ? tel(v.tollfree) : '' }); days.value = v.days; if (!days.value) days.value = 7;
  const line = (b, hint, x) => h('div', { class: 'vmset' }, h('div', { class: 'grow' }, h('b', null, b), h('span', { class: 'hint' }, hint)), x);
  const stopAll = () => { clearInterval(timer); player.pause(); if (rec) { rec.off = true; if (rec.state !== 'inactive') rec.stop(); rec.stream.getTracks().forEach((t) => t.stop()); rec = null; } if (url) URL.revokeObjectURL(url); url = null; };
  const record = async () => {
    stopAll(); const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch((e) => { throw new Error(e.name === 'NotFoundError' ? 'No microphone was found on this computer.' : 'Allow the microphone in your browser, then try again.'); });
    const r = rec = new MediaRecorder(stream), bits = [], began = Date.now(); r.ondataavailable = (e) => bits.push(e.data); r.onstop = tryDo(async () => { stream.getTracks().forEach((t) => t.stop()); clearInterval(timer); if (r.off) return; rec = null; try { await take(await new Blob(bits, { type: r.mimeType }).arrayBuffer()); } catch (e) { show(); throw e; } });
    r.start(); const left = h('span', { class: 'num' }, '0:00'); put(top, h('div', { class: 'vmbox' }, h('span', { class: 'vmlive' }), h('b', { class: 'grow' }, 'Recording… talk now'), left), h('div', { class: 'row', style: 'margin-bottom:16px' }, btn('Stop', () => r.stop(), 'main')));
    timer = setInterval(() => { const s = (Date.now() - began) / 1000; left.textContent = mmss(s); if (s >= 59 && r.state !== 'inactive') r.stop(); }, 200);
  };
  const show = () => {
    stopAll(); if (!sound) return put(top, h('div', { class: 'vmbox' }, h('span', { class: 'hint' }, 'Record up to a minute. Say who you are, why you are calling, the number to call you back, and the toll-free number below for anyone who wants to opt out.')), h('div', { class: 'row', style: 'margin-bottom:16px' }, btn('Record', record, 'main'), btn('Upload a file', () => file.click())));
    const pcm = new Int16Array(sound, 44), step = Math.floor(pcm.length / 36), bars = Array.from({ length: 36 }, (_, i) => { let m = 0; for (let j = i * step; j < (i + 1) * step; j += 8) m = Math.max(m, Math.abs(pcm[j])); return h('i', { style: `height:${Math.max(8, Math.round((m / 32767) * 100))}%` }); }), secs = pcm.length / 8000, at = h('span', { class: 'num' }, `0:00 / ${mmss(secs)}`);
    player.src = url = URL.createObjectURL(new Blob([sound], { type: 'audio/wav' }));
    const play = h('button', { type: 'button', class: 'vmplay', 'aria-label': 'Play', onclick: () => (player.paused ? player.play() : player.pause()) }), face = () => { play.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="${player.paused ? 'M7 4v16l13-8z' : 'M6 4h4v16H6zM14 4h4v16h-4z'}"/></svg>`; play.setAttribute('aria-label', player.paused ? 'Play' : 'Pause'); }; face();
    player.onplay = player.onpause = face; player.ontimeupdate = () => { at.textContent = `${mmss(player.currentTime)} / ${mmss(secs)}`; bars.forEach((b, i) => b.classList.toggle('on', i / 36 < player.currentTime / secs)); };
    put(top, h('div', { class: 'vmbox' }, play, h('span', { class: 'vmbars', 'aria-hidden': 'true' }, bars), at), h('div', { class: 'row', style: 'margin-bottom:16px' }, btn('Record again', record), btn('Upload a file', () => file.click()), h('span', { class: 'grow' }), v.has && btn('Remove', async () => { const n = await api('PUT', '/vm', { remove: true }); shut(); done(n); toast('Voicemail removed.'); }, 'del')));
  };
  const save = async () => { const n = await api('PUT', '/vm', { me: isOn(me), ai: isOn(ai), days: days.value, tollfree: free.value, ...(fresh && { audio: (await b64(new Blob([sound]))).split(',')[1] }) }); fresh = false; v = n; done(n); return n; };
  const close = modal('Your voicemail', top, file,
    line('Leave it on my calls', 'When you dial and get a voicemail, it plays this and you move on to the next person.', me), line("Leave it on my AI Agent's calls", 'When the AI gets a voicemail, it plays this in your voice, then hangs up.', ai),
    line('Toll-free number you say in it', 'For people who want to opt out.', h('div', { style: 'width:170px' }, free)), line('Same person at most once every', `Only people with your ${v.tag} tag get it.`, days),
    h('div', { class: 'row end', style: 'margin-top:14px' }, btn('Test on my phone', async () => { if (!sound) throw new Error('Record your voicemail first.'); await save(); testVM(); }), h('span', { class: 'grow' }), btn('Cancel', () => shut()), btn('Save', async () => { if (!sound) throw new Error('Record your voicemail first.'); await save(); shut(); toast('Voicemail saved.'); }, 'main')));
  const el = top.closest('.modal'), shut = () => { stopAll(); close(); }; new MutationObserver((_, o) => { if (!el.isConnected) { stopAll(); o.disconnect(); } }).observe(document.body, { childList: true });
  if (v.has) { put(top, h('p', { class: 'hint' }, 'Loading…')); fetch('/api/vm/audio').then((r) => r.arrayBuffer()).then((b) => { sound = b; show(); }).catch(() => show()); } else show();
}
function testVM() {
  const phone = h('input', { type: 'tel', placeholder: 'Your cell number' }); try { phone.value = localStorage.getItem('testphone') || ''; } catch {}
  const close = modal('Test it on your phone', h('p', null, 'PK calls you. Don\'t answer. Let it go to your voicemail, then listen to what it left.'), h('label', { class: 'f' }, 'Your own phone', phone), h('div', { class: 'row end' }, btn('Cancel', () => close()), btn('Call me', async () => { await api('POST', '/vm/test', { phone: phone.value }); try { localStorage.setItem('testphone', phone.value); } catch {} close(); toast(S.settings.demo ? 'Practice mode: no call was made.' : 'Calling now. Let it ring.'); }, 'main')));
}

// ---------- start ----------
function drawStart() {
  const d = S.ready, picked = C.picked.size, opts = Object.entries(d.ready);
  const pick = h('select', { onchange: () => paint() }, picked > 0 && h('option', { value: 'picked' }, `${plural(picked, 'person', 'people')} you picked`), opts.map(([g, n]) => h('option', { value: g }, `${d.groups[g]} (${n.toLocaleString()} ready to call)`)));
  let want = S.target; try { want ||= localStorage.getItem('group'); } catch {} S.target = null;
  pick.value = want === 'picked' && !picked ? 'leads' : want || 'leads'; if (!pick.value) pick.value = 'leads';
  const via = h('select', null, h('option', { value: 'phone' }, `My phone ${tel(S.settings.agentPhone)}`), !S.settings.demo && h('option', { value: 'browser' }, 'This computer (headset)'));
  try { via.value = localStorage.getItem('via') || 'phone'; } catch {} if (!via.value) via.value = 'phone';
  // A number clients see can't also be the phone PK rings.
  if (d.on.includes(S.settings.agentPhone) && !S.settings.demo) { via.querySelector('[value=phone]').remove(); via.value = 'browser'; }
  const seen = h('select', { onchange: () => paint(true) }, h('option', { value: 'local' }, 'Local presence (matches their area code)'), h('option', { value: 'main' }, `Always my main number ${tel(d.main)}`)), seenHint = h('small');
  try { seen.value = localStorage.getItem('seen') || 'local'; } catch {} if (!seen.value) seen.value = 'local';
  const paintSeen = () => {
    const g = pick.value, total = g === 'picked' ? picked : d.ready[g], n = g === 'picked' ? [...C.picked.values()].filter((r) => d.areas.includes(r.phone?.slice(2, 5))).length : d.local[g];
    put(seenHint, seen.value === 'main' ? `Everyone sees ${tel(d.main)}.` : [`${n.toLocaleString()} of ${total.toLocaleString()} will see their own area code. The rest see a number from their state if you have one, or ${tel(d.main)}. `, n < total && h('a', { href: '#numbers' }, 'Get more local numbers')]);
  };
  const ord = h('select', null, Object.entries(ORDERS).map(([k, t]) => h('option', { value: k }, t))), ordRow = h('label', { class: 'f' }, 'In what order', ord); ord.value = S.order || C.sort; S.order = null;
  const ok = h('input', { type: 'checkbox' }), okRow = h('label', { class: 'c' }, ok, h('span', null, 'These people gave permission to be called, or I checked them against the National Do Not Call Registry.'));
  const who = h('select', { onchange: () => paint() }, h('option', { value: 'me' }, 'Me'), h('option', { value: 'ai' }, 'My AI Agent')), aiHint = h('small');
  const ready = h('select', null, h('option', { value: 'yes' }, S.settings.demo ? 'Put them through to me' : 'Put them through to me (headset)'), h('option', { value: 'no' }, 'Book a time for me to call')), many = h('select', null, [1, 2, 3].map((n) => h('option', { value: n }, n === 1 ? '1 at a time' : `${n} at once`)));
  try { who.value = localStorage.getItem('who') || 'me'; ready.value = localStorage.getItem('standby') || 'yes'; many.value = localStorage.getItem('aimany') || '1'; } catch {}
  const viaRow = h('label', { class: 'f' }, 'Talk on', via), seenRow = h('label', { class: 'f' }, 'Number they see', seen, seenHint), readyRow = h('label', { class: 'f' }, 'If someone wants to talk to me', ready), manyRow = h('label', { class: 'f' }, 'How many to call', many), okText = okRow.querySelector('span');
  // Same setting as in Settings, right where you need it.
  const lines = h('select', null, [1, 2, 3, 4, 5].map((n) => h('option', { value: n }, n === 1 ? '1 (one at a time)' : `${n} at once`))), linesRow = h('label', { class: 'f' }, 'How many to call at once', lines, h('small', null, 'The first to pick up is yours.')); lines.value = S.settings.lines;
  const paint = (keep) => {
    paintSeen(); if (keep === true) return;
    const ai = who.value === 'ai', g = pick.value; go.disabled = ai && g === 'picked' && !tagged;
    seenRow.hidden = linesRow.hidden = ai; viaRow.hidden = ai || via.options.length < 2; readyRow.hidden = manyRow.hidden = !ai; ordRow.hidden = g === 'picked'; ok.checked = false;
    okRow.hidden = ai ? d.ai.confirmed : !!d.confirmed[g]; go.textContent = ai ? 'Start AI Agent' : 'Start dialing';
    okText.textContent = ai ? `Everyone with the ${d.ai.tag} tag signed or checked a form that agrees to sales calls from my company using an AI or artificial voice, and I can show proof.` : 'These people gave permission to be called, or I checked them against the National Do Not Call Registry.';
    const n = g === 'picked' ? tagged : d.ai.count[g] || 0, total = g === 'picked' ? picked : d.ready[g];
    put(aiHint, ai && (d.ai.ready ? (g === 'picked' ? (n == null ? 'Checking their tags…' : !n ? `${total === 1 ? "This person doesn't have" : 'None of these people have'} the ${d.ai.tag} tag, so your AI Agent can't call ${total === 1 ? 'them' : 'any of them'}.` : `${n.toLocaleString()} of ${total.toLocaleString()} have the ${d.ai.tag} tag. It only calls those.`) : `${n.toLocaleString()} with the ${d.ai.tag} tag are ready. It only calls those.`) : 'The AI agent needs a Claude key first. Add it in Settings, Connections.'));
  };
  const go = btn('Start dialing', async () => {
    const g = pick.value, ai = who.value === 'ai'; try { localStorage.setItem('who', who.value); localStorage.setItem('standby', ready.value); localStorage.setItem('aimany', many.value); localStorage.setItem('via', via.value); localStorage.setItem('seen', seen.value); if (g !== 'picked') localStorage.setItem('group', g); } catch {}
    audio ||= new AudioContext(); audio.resume();
    const people = g === 'picked' ? { ids: [...C.picked.keys()] } : { group: g, sort: ord.value }, standby = ai && ready.value === 'yes', head = !S.settings.demo && (ai ? standby : via.value === 'browser');
    if (head) await readyBrowser();
    const v = ai ? await api('POST', '/ai/run', { ...people, lines: Number(many.value), standby, consent: ok.checked }) : await api('POST', '/session/start', { ...people, via: via.value, local: seen.value === 'local', lines: Number(lines.value), consent: ok.checked }); if (!ai) S.settings.lines = Number(lines.value);
    if (g === 'picked') C.picked.clear();
    if (head) await joinBrowser(v.session.id).catch(async (e) => { await api('POST', '/session/end-now'); throw e; });
  }, 'main', { style: 'width:100%;min-height:48px' });
  // Ask for the tags as they are now, not as they were when you picked these people.
  let tagged = null; if (picked) api('POST', '/clients/aiok/check', { ids: [...C.picked.keys()] }).then((x) => { tagged = x.has; }, () => { tagged = 0; }).then(() => { if (go.isConnected && pick.value === 'picked') { const was = ok.checked; paint(); ok.checked = was; } });
  paint();
  const any = picked || d.ready.all;
  put($main, heading('Dialer'), S.live.notice && h('div', { class: 'msg' }, S.live.notice),
    any ? h('div', { class: 'card', style: 'max-width:520px' }, h('h2', null, 'Start calling'), h('label', { class: 'f' }, 'Who makes the calls', who, aiHint), h('label', { class: 'f' }, 'Who to call', pick), ordRow, linesRow, viaRow, seenRow, readyRow, manyRow, vmRow(), okRow, go)
    : h('div', { class: 'card wait' }, h('h2', null, 'Nobody to call yet'), h('p', null, 'Add a spreadsheet of leads and they show up here.'), btn('Add a spreadsheet', () => { location.hash = 'clients'; setTimeout(addSheet, 400); }, 'main')));
}
let device, bcall;
async function readyBrowser() {
  if (!window.Twilio) await new Promise((ok, no) => document.head.append(h('script', { src: '/voice.js', onload: ok, onerror: () => no(new Error('Could not load browser calling.')) })));
  const mic = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => { throw new Error('Allow the microphone in your browser, then try again.'); }); mic.getTracks().forEach((t) => t.stop());
  const { token } = await api('GET', '/browser-token');
  if (device) device.updateToken(token); else {
    device = new Twilio.Device(token, { logLevel: 'error' });
    // Twilio turned the token down: make brand new browser phone keys once and try again.
    device.on('error', async (e) => {
      if ([20101, 20102, 20103, 20106, 20107, 31202, 31204, 31205].includes(e.code) && !device.fixed) { device.fixed = true; try { const x = await api('GET', '/browser-token?fresh=1'); device.updateToken(x.token); toast('Browser phone was reset. Try the call again.'); return; } catch {} }
      toast('Browser phone: ' + e.message + (e.code === 20101 && device.fixed ? ' Check that your Twilio account is active and paid (not suspended or under review), then refresh.' : ''), true);
    });
  }
}
async function joinBrowser(session) { bcall = await device.connect({ params: { session } }); bcall.on('disconnect', () => { bcall = null; }); }
function hangBrowser() { bcall?.disconnect(); bcall = null; }
window.addEventListener('beforeunload', (e) => { if (bcall) e.preventDefault(); });

// ---------- dialpad ----------
const D = { last: '', num: '', tones: '', adding: false, key: '', queue: '', sending: null };
const KEYS = [['1', ''], ['2', 'ABC'], ['3', 'DEF'], ['4', 'GHI'], ['5', 'JKL'], ['6', 'MNO'], ['7', 'PQRS'], ['8', 'TUV'], ['9', 'WXYZ'], ['*', ''], ['0', ''], ['#', '']];
// Shows (586) 555-0110 as you type it.
const pretty = (v) => { const d = v.replace(/\D/g, '').replace(/^1(?=\d)/, ''); return /[*#]/.test(v) || d.length > 10 ? v : d.length < 4 ? d : d.length < 7 ? `(${d.slice(0, 3)}) ${d.slice(3)}` : `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`; };
// Tones go out in order, a few at a time if you type fast.
const TONES = { 1: [697, 1209], 2: [697, 1336], 3: [697, 1477], 4: [770, 1209], 5: [770, 1336], 6: [770, 1477], 7: [852, 1209], 8: [852, 1336], 9: [852, 1477], '*': [941, 1209], 0: [941, 1336], '#': [941, 1477] };
function keySound(k) { // so you can hear that it took
  try { audio ||= new AudioContext(); audio.resume(); const g = audio.createGain(), t = audio.currentTime; g.gain.value = 0.06; g.connect(audio.destination); for (const f of TONES[k]) { const o = audio.createOscillator(); o.frequency.value = f; o.connect(g); o.start(t); o.stop(t + 0.14); } } catch {}
}
// On a call, the number keys on your keyboard work too.
document.addEventListener('keydown', (e) => {
  if (S.page !== 'dialpad' || !S.live.session?.manual || D.adding || e.repeat || e.ctrlKey || e.metaKey || e.altKey || !/^[0-9*#]$/.test(e.key) || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  const b = [...document.querySelectorAll('.keys button')].find((x) => x.firstChild.textContent === e.key); if (b && !b.disabled) { e.preventDefault(); b.click(); }
});
function sendTone(k) {
  keySound(k);
  D.queue += k; D.sending ||= (async () => { try { while (D.queue) { await new Promise((r) => setTimeout(r, 250)); const digits = D.queue.slice(0, 40); D.queue = D.queue.slice(40); await api('POST', '/session/keys', { digits }); } } catch (e) { D.queue = ''; toast(e.message, true); } finally { D.sending = null; } })();
}
views.dialpad = async () => { D.key = ''; drawPad(); };
function drawPad() {
  const s = S.live.session, a = s?.manual && s.active, t = s?.third;
  if (!s || !a) { D.adding = false; D.tones = ''; }
  const key = !s ? 'off' + (S.live.notice || '') : [s.id, s.manual, s.state, s.lines[0]?.status, a && a.id, a && !!a.ended, a?.held, s.muted, t?.phone, t?.status, t?.merged, D.adding, S.live.notice].join();
  if (key === D.key) return; D.key = key;
  if (s && !s.manual) return put($main, heading('Dialpad'), h('div', { class: 'card wait' }, h('h2', null, 'You are in a dialing session'), h('p', null, 'End it first, then you can dial a number here.'), btn('Go to Dialer', () => { location.hash = 'dialer'; }, 'main')));
  const post = (p, b) => () => api('POST', '/session/' + p, b), typing = !s || D.adding;
  const box = h('input', { type: 'tel', class: 'padnum', value: typing ? D.num : D.tones, readonly: !typing, placeholder: typing ? (D.adding ? 'Who do you want to add?' : 'Enter a number') : '', 'aria-label': typing ? 'Phone number' : 'Keys you pressed', autocomplete: 'off',
    oninput: (e) => { D.num = e.target.value; if (e.target.selectionStart === e.target.value.length) e.target.value = D.num = pretty(D.num); seenNow(); }, onkeydown: (e) => { if (e.key === 'Enter') go.click(); else if (!typing && /^[0-9*#]$/.test(e.key)) press(e.key); } });
  const press = (k) => { if (typing) { box.value = D.num = pretty(D.num + k); seenNow(); } else if (a || t) { sendTone(k); box.value = D.tones = (D.tones + k).slice(-24); } };
  const via = h('select', null, !S.settings.demo && h('option', { value: 'browser' }, 'This computer (headset)'), h('option', { value: 'phone' }, `My phone ${tel(S.settings.agentPhone)}`));
  if ((S.settings.phoneTaken || !S.settings.agentPhone) && !S.settings.demo) via.querySelector('[value=phone]').remove();
  try { via.value = localStorage.getItem('padvia') || ''; } catch {} if (!via.value) via.selectedIndex = 0;
  // Which number they will see, worked out as you type.
  const seen = h('select', { onchange: () => { try { localStorage.setItem('padseen', seen.value); } catch {} seenNow(); } }, h('option', { value: 'local' }, 'Local presence (matches their area code)'), h('option', { value: 'main' }, 'Always my main number')), seenHint = h('small');
  try { seen.value = localStorage.getItem('padseen') || 'local'; } catch {} if (!seen.value) seen.value = 'local';
  const seenNow = async () => {
    if (s) return; const full = D.num.replace(/\D/g, '').replace(/^1/, '').length === 10, ask = `${seen.value} ${full ? D.num : ''}`; if (D.ask === ask && seenHint.childNodes.length) return; D.ask = ask;
    if (seen.value === 'local' && !full) return put(seenHint, 'Type a number to see which of yours they get.');
    try {
      const r = await api('GET', `/dial/seen?${new URLSearchParams({ phone: full ? D.num : '', local: seen.value === 'local' ? 1 : 0 })}`); if (D.ask !== ask) return;
      put(seenHint, !r.number ? 'Turn on a number on the Numbers page first.' : seen.value === 'main' ? `They see ${tel(r.number)}.` : r.match === 'area code' ? `They see ${tel(r.number)}, the same area code.` : r.match === 'state' ? `They see ${tel(r.number)}, a number from their state.` : [`They see ${tel(r.number)}. You have no number from their state. `, h('a', { href: '#numbers' }, 'Get one')]);
    } catch {}
  };
  const go = D.adding ? btn('Call them', async () => { await api('POST', '/session/add', { phone: D.num }); D.adding = false; D.num = ''; drawPad(); }, 'main')
    : btn('Call', async () => {
      if (!D.num.trim()) throw new Error('Enter a number first.');
      try { localStorage.setItem('padvia', via.value); } catch {}
      audio ||= new AudioContext(); audio.resume();
      if (via.value === 'browser') await readyBrowser();
      const v = await api('POST', '/dial', { phone: D.num, via: via.value, local: seen.value === 'local' }); D.last = D.num; D.num = '';
      if (via.value === 'browser' && v.session) await joinBrowser(v.session.id).catch(async (e) => { await api('POST', '/session/end-now'); throw e; });
    }, 'main');
  const live = a && !a.ended, who = s && (s.to.name || tel(s.to.phone));
  const status = !s ? '' : s.state === 'joining' ? (s.via === 'browser' ? 'Connecting your headset…' : 'Calling your phone. Pick up and press 1.') : a?.ended ? 'Hung up' : a ? (a.held ? 'On hold' : 'On the call') : s.lines[0]?.status === 'ringing' ? 'Ringing…' : 'Calling…';
  put($main, heading('Dialpad'), h('div', { class: 'card pad' },
    !s && S.live.notice && h('div', { class: 'msg' }, S.live.notice),
    s && h('div', { class: 'padwho' }, h('h2', null, who), s.to.name && h('div', { class: 'num hint' }, tel(s.to.phone)), h('div', null, h('span', { class: 'pill ' + (live && !a.held ? 'live' : 'warn') }, status), ' ', h('span', { id: 'padclock', class: 'num' }))),
    s && S.live.notice && h('div', { class: 'msg' }, S.live.notice),
    t && h('div', { class: 'msg' + (t.merged ? ' ok' : '') }, t.merged ? `${tel(t.phone)} is on the call with you.` : t.status === 'on' ? `You are talking to ${tel(t.phone)} in private. Press Merge to bring everyone together.` : `Calling ${tel(t.phone)}…`),
    h('div', { class: 'padline' }, box, typing && h('button', { type: 'button', 'aria-label': 'Erase one number', onclick: () => { box.value = D.num = pretty(D.num.replace(/\D*.$/, '')); seenNow(); } }, '⌫')),
    h('div', { class: 'keys' }, KEYS.map(([k, l]) => h('button', { type: 'button', 'aria-label': { '*': 'Star', '#': 'Pound' }[k] || k, disabled: !typing && !live && !(t?.status === 'on'), onclick: () => press(k) }, k, h('small', null, l)))),
    typing && h('div', { class: 'row' }, go, D.adding && btn('Cancel', () => { D.adding = false; D.num = ''; drawPad(); })),
    !s && D.last && btn(`Call ${D.last} back`, () => { D.num = box.value = D.last; go.click(); }, '', { style: 'width:100%;margin-top:10px' }),
    !s && via.options.length > 1 && h('label', { class: 'f', style: 'margin:14px 0 0' }, 'Talk on', via), !s && h('label', { class: 'f', style: 'margin:14px 0 0' }, 'Number they see', seen, seenHint),
    h('div', { class: 'padtools' },
      btn(s?.muted ? 'Unmute' : 'Mute', post('mute', { on: !s?.muted }), s?.muted ? 'danger' : '', { disabled: !live && !(t?.status === 'on'), 'aria-pressed': String(!!s?.muted) }),
      btn('Add caller', () => { D.adding = true; D.num = ''; drawPad(); }, '', { disabled: !live || !!t || D.adding || a.held }),
      btn('Merge', post('merge'), t?.status === 'on' && !t.merged ? 'main' : '', { disabled: !live || t?.status !== 'on' || t.merged })),
    live && a.held && !t && btn('Take off hold', post('off-hold'), 'main', { style: 'width:100%;margin-top:10px' }),
    t && btn(t.merged ? 'Drop the person you added' : 'Cancel and go back', post('drop-added'), '', { style: 'width:100%;margin-top:10px' }),
    s && btn('Hang up', post('hangup'), 'danger', { style: 'width:100%;min-height:48px;margin-top:10px' }),
    s?.muted && h('p', { class: 'hint', style: 'margin:8px 0 0' }, 'You are muted. Nobody can hear you.')));
  seenNow(); tickClock(); if (D.adding || (!s && matchMedia('(hover:hover)').matches)) box.focus();
}

// ---------- clients ----------
const C = { group: 'all', zones: [], today: '', texted: '', q: '', page: 0, per: 50, sort: 'name', picked: new Map(), undo: null };
const ago = (t) => { const m = Math.round((Date.now() - t) / 6e4); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} hr ago` : when(t); };
const summary = (r) => [`${plural(r.added, 'person', 'people')} added.`, r.already && `${r.already} were already here.`, r.doNotCall && `${r.doNotCall} marked do not call.`, r.stopped && `${r.stopped} can't be called: every number is on the Do Not Call Registry, or they opted out.`, r.state && `${r.state} more won't be dialed because they live in states not on your list.`, r.swapped && `${r.swapped} had a first number on the Registry, so another number from the file is used.`, r.noPhone && `${r.noPhone} had no working phone number.`].filter(Boolean).join(' ');
try { C.per = [25, 50, 100, 250, 'all'].find((n) => String(n) === localStorage.getItem('per')) || 50; } catch {}
let clientsReq = 0, syncT;
const day = (t) => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
const since = (t) => { const d = Math.floor((Date.now() - t) / 864e5); return d < 1 ? 'Today' : d < 60 ? plural(d, 'day') + ' ago' : d < 730 ? plural(Math.round(d / 30.4), 'month') + ' ago' : plural(Math.floor(d / 365), 'year') + ' ago'; };
const ZONES = { 'America/New_York': 'Eastern', 'America/Chicago': 'Central', 'America/North_Dakota/Center': 'Central', 'America/Denver': 'Mountain', 'America/Phoenix': 'Arizona', 'America/Los_Angeles': 'Pacific', 'America/Anchorage': 'Alaska', 'America/Juneau': 'Alaska', 'America/Adak': 'Hawaii', 'Pacific/Honolulu': 'Hawaii', 'America/Boise': 'Mountain', 'America/Detroit': 'Eastern' };
const zoneName = (z) => (z ? [...new Set(z.split('|').map((x) => ZONES[x] || x.split('/').pop().replace(/_/g, ' ')))].join(' or ') : 'Unknown');
const ORDERS = { name: 'Usual order', 'contact-old': 'Longest since last contact first', 'contact-new': 'Most recent contact first', 'zone-early': 'Eastern first, then west', 'zone-late': 'Pacific first, then east', 'today-no': 'Not called today first', 'today-yes': 'Called today first', 'cash-high': 'Biggest cash out first', 'cash-low': 'Smallest cash out first', 'value-high': 'Highest home value first', 'value-low': 'Lowest home value first', 'loan-high': 'Biggest current loan first', 'loan-low': 'Smallest current loan first', 'credit-high': 'Highest credit first', 'credit-low': 'Lowest credit first', 'created-new': 'Newest leads first', 'created-old': 'Oldest leads first', 'texted-yes': 'Texted today first', 'texted-no': 'Not texted today first' };
// Click a heading to sort by it; click again to flip it.
function sortTh(text, a, b, cls) {
  const on = C.sort === a || C.sort === b, up = C.sort === a;
  return h('th', { class: cls || null, 'aria-sort': on ? (up !== /-high$/.test(a) ? 'ascending' : 'descending') : null }, h('button', { type: 'button', class: 'sort' + (on ? ' on' : ''), title: ORDERS[b && on && up ? b : a] || '', onclick: tryDo(async () => { C.sort = b && on && up ? b : a; C.page = 0; await loadClients(); }) }, text, h('span', { 'aria-hidden': 'true' }, on ? (up !== /-high$/.test(a) ? ' ▲' : ' ▼') : ' ↕')));
}
views.clients = async () => {
  const search = h('input', { type: 'search', value: C.q, placeholder: 'Search by name, email or phone', 'aria-label': 'Search clients', style: 'max-width:340px', oninput: (e) => { C.q = e.target.value; C.page = 0; clearTimeout(search.t); search.t = setTimeout(() => loadClients().catch((x) => toast(x.message, true)), 250); } });
  put($main, heading('Clients', S.me?.owner !== false && btn('Add a spreadsheet', addSheet, 'main')),
    h('div', { id: 'groups', class: 'tabs', role: 'group', 'aria-label': 'Groups' }), h('div', { class: 'row', style: 'margin-bottom:14px' }, search, h('div', { id: 'filters', class: 'row' }), h('div', { class: 'grow' }), h('div', { id: 'pick', class: 'row' })), h('div', { id: 'tagging' }), h('div', { id: 'people' }));
  await loadClients();
};
// What the list is showing right now. Time zones go by name, so Detroit and New York are both Eastern.
const filtered = () => C.zones.length > 0 || !!C.today || !!C.texted;
const clientQuery = (more) => new URLSearchParams({ group: C.group, q: C.q, page: C.page, per: C.per, sort: C.sort, tz: Object.keys(ZONES).filter((z) => C.zones.includes(ZONES[z])).join(), today: C.today, texted: C.texted, who: C.who ?? '', ...more });
const EAST = ['Eastern', 'Central', 'Mountain', 'Arizona', 'Pacific', 'Alaska', 'Hawaii'];
// C.today: '' is everyone, 'yes' is only people called today, and '1' to '7' hides anyone called in that many days, counting today.
const textBack = () => Number(C.texted) || 0;
// Which columns are showing. Saved in this browser, one list for the Dialer and one for the CRM.
const colKey = () => (S.crm ? 'cols-crm' : 'cols-dialer'), colOffs = () => { try { return new Set(JSON.parse(localStorage.getItem(colKey()) || '[]')); } catch { return new Set(); } }, colOff = (k) => colOffs().has(k);
const colList = () => [['phone', 'Phone'], ['contact', 'Last contact'], ['created', 'Date created'], ['zone', 'Time zone'], ['tags', 'Tags'], ...(S.crm ? [['cash', 'Cash out'], ['value', 'Est. value'], ['loan', 'Current loan'], ['credit', 'Credit']] : [['calling', 'Calling']]), ['called', 'Called today'], ['texted', 'Texted today']];
const daysBack = () => Number(C.today) || 0, backText = (n) => (n > 1 ? `Last ${n} days` : n ? 'Today' : 'Off');
const refilter = tryDo(async () => { C.page = 0; await loadClients(); });
function drawFilters(total) {
  const el = document.getElementById('filters'); if (!el) return;
  if (!el.firstChild) {
    const tick = (on) => h('span', { class: 'tick', 'aria-hidden': 'true' }, on ? '✓' : '');
    // Both choices stay open while you pick. Click anywhere else to close it.
    const pick = (role, on, t, time, fn) => h('button', { type: 'button', role, class: 'opt', 'aria-checked': String(on()), onclick: () => { fn(); box.forEach(([b, f]) => { b.setAttribute('aria-checked', String(f())); b.firstChild.textContent = f() ? '✓' : ''; }); refilter(); } }, tick(on()), h('span', null, t), time && h('span', { class: 'hint num' }, time)); let box = [];
    const add = (...a) => { const b = pick(...a); box.push([b, a[1]]); return b; };
    let slideT; const back = h('b'), slide = h('input', { id: 'back', type: 'range', min: 0, max: 7, step: 1, oninput: () => { C.today = Number(slide.value) ? slide.value : ''; showBack(); box.forEach(([b, f]) => { b.setAttribute('aria-checked', String(f())); b.firstChild.textContent = f() ? '✓' : ''; }); clearTimeout(slideT); slideT = setTimeout(refilter, 200); } });
    const showBack = () => { const n = daysBack(); back.textContent = backText(n); back.classList.toggle('on', n > 0); slide.setAttribute('aria-valuetext', backText(n)); slide.style.setProperty('--at', `${n / 7 * 100}%`); };
    // Hide recently texted: the same slider, for texts (yours, the AI's or a campaign's).
    let tslideT; const tback = h('b'), tslide = h('input', { id: 'tback', type: 'range', min: 0, max: 7, step: 1, oninput: () => { C.texted = Number(tslide.value) ? tslide.value : ''; showTBack(); box.forEach(([b, f]) => { b.setAttribute('aria-checked', String(f())); b.firstChild.textContent = f() ? '✓' : ''; }); clearTimeout(tslideT); tslideT = setTimeout(refilter, 200); } });
    const showTBack = () => { const n = textBack(); tback.textContent = backText(n); tback.classList.toggle('on', n > 0); tslide.setAttribute('aria-valuetext', backText(n)); tslide.style.setProperty('--at', `${n / 7 * 100}%`); };
    const filter = btn('', () => popMenu(filter, 'Filter', (show) => { box = []; slide.value = daysBack(); showBack(); tslide.value = textBack(); showTBack(); show(h('div', { class: 'hint' }, 'Time zone'), EAST.filter((n) => (C.known || []).some((z) => ZONES[z] === n)).map((n) => add('menuitemcheckbox', () => C.zones.includes(n), n, timeThere([Object.keys(ZONES).find((z) => ZONES[z] === n)]), () => { C.zones = C.zones.includes(n) ? C.zones.filter((x) => x !== n) : EAST.filter((x) => x === n || C.zones.includes(x)); })),
      h('div', { class: 'split back' }, h('label', { for: 'back' }, 'Hide recently called'), back, slide, h('div', { class: 'stops num', 'aria-hidden': 'true' }, ['Off', 1, 2, 3, 4, 5, 6, 7].map((n) => h('span', null, n)))), add('menuitemcheckbox', () => C.today === 'yes', 'Only people called today', '', () => { C.today = C.today === 'yes' ? '' : 'yes'; slide.value = 0; showBack(); }),
      h('div', { class: 'split back' }, h('label', { for: 'tback' }, 'Hide recently texted'), tback, tslide, h('div', { class: 'stops num', 'aria-hidden': 'true' }, ['Off', 1, 2, 3, 4, 5, 6, 7].map((n) => h('span', null, n)))), add('menuitemcheckbox', () => C.texted === 'yes', 'Only people texted today', '', () => { C.texted = C.texted === 'yes' ? '' : 'yes'; tslide.value = 0; showTBack(); })); }), 'pickf', { 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
    // Columns: tick the ones you want to see. Each page (Dialer, CRM) remembers its own.
    const colsBtn = btn('Columns', () => popMenu(colsBtn, 'Columns', (show) => show(h('div', { class: 'hint' }, 'Show these columns'), colList().map(([k, t]) => { const b = h('button', { type: 'button', role: 'menuitemcheckbox', class: 'opt', 'aria-checked': String(!colOff(k)), onclick: () => { const off = colOffs(); off.has(k) ? off.delete(k) : off.add(k); try { localStorage.setItem(colKey(), JSON.stringify([...off])); } catch {} b.setAttribute('aria-checked', String(!off.has(k))); b.firstChild.textContent = off.has(k) ? '' : '✓'; loadClients().catch((x) => toast(x.message, true)); } }, h('span', { class: 'tick', 'aria-hidden': 'true' }, colOff(k) ? '' : '✓'), h('span', null, t)); return b; }), h('div', { class: 'hint', style: 'padding:6px 10px 2px;font-size:12.5px' }, 'Name always shows.'))), '', { 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
    put(el, filter, colsBtn, h('span', { class: 'hint' }), btn('Clear filters', () => { C.zones = []; C.today = ''; C.texted = ''; C.page = 0; return loadClients(); }, 'link'));
  }
  const [filter, , count, clear] = el.children;
  filter.textContent = 'Filter'; filter.classList.toggle('on', filtered());
  count.textContent = filtered() ? [C.zones.join(', '), C.today && (C.today === 'yes' ? 'Called today' : daysBack() > 1 ? `Not called in ${daysBack()} days` : 'Not called today'), C.texted && (C.texted === 'yes' ? 'Texted today' : textBack() > 1 ? `Not texted in ${textBack()} days` : 'Not texted today'), plural(total, 'person', 'people')].filter(Boolean).join(' · ') : ''; clear.hidden = !filtered();
}
async function loadClients() {
  if (C.who === undefined) C.who = S.me && !S.me.owner && S.me.team ? 'mine' : '';
  if (C.tabs && !C.groups[C.group]) C.group = 'all';
  const mine = ++clientsReq, d = await api('GET', `/clients?${clientQuery()}`);
  if (mine !== clientsReq || S.page !== 'clients') return;
  for (const r of d.rows) if (C.picked.has(r.id)) C.picked.set(r.id, r); C.aiTag = d.aiTag; C.canAll = d.total > d.rows.length; C.known = d.zones; drawTagging(d.tagging); C.groups = d.groups; C.tabs = d.tabs; C.counts = d.counts; drawFilters(d.total);
  put(document.getElementById('groups'), Object.entries(d.groups).map(([g, t]) => h('button', { type: 'button', class: g === C.group ? 'on' : '', 'aria-pressed': String(g === C.group), onclick: tryDo(async () => { C.group = g; C.page = 0; await loadClients(); }) }, t, h('span', null, d.counts[g].toLocaleString()))), S.me?.owner !== false && h('button', { type: 'button', class: 'edit', onclick: tryDo(editTabs) }, icon('pencil'), 'Edit'));
  const talks = C.group === 'responded', held = ['in-process', 'closed'].includes(C.group), added = C.group.startsWith('t-'), keen = C.group === 'interested' || held || added;
  const st = (r) => r.dnc ? [h('span', { class: 'pill bad' }, 'Do not call'), r.why && r.why !== 'do not call' && h('span', { class: 'hint' }, cap(r.why))] : r.away ? [h('span', { class: 'pill warn' }, 'Not licensed'), h('span', { class: 'hint' }, r.state || 'Their state')] : r.alone ? h('span', { class: 'pill warn' }, 'Leave alone') : !r.phone ? h('span', { class: 'pill' }, 'No phone') : r.status === 'done' ? h('span', { class: r.last_result === 'bad number' ? 'pill bad' : 'pill' }, label(r.last_result) || cap(r.last_result || 'Done')) : r.status === 'retry' && r.next_at > Date.now() ? h('span', { class: 'pill blue' }, 'Again ' + when(r.next_at)) : h('span', { class: 'pill live' }, 'Ready');
  const can = d.rows.filter((r) => !r.dnc && !r.alone && r.phone), all = h('input', { type: 'checkbox', 'aria-label': 'Pick everyone on this page', checked: can.length > 0 && can.every((r) => C.picked.has(r.id)), onchange: (e) => { can.forEach((r) => (e.target.checked ? C.picked.set(r.id, r) : C.picked.delete(r.id))); boxes.forEach(([b, r]) => (b.checked = C.picked.has(r.id))); drawPick(); } }), boxes = [];
  const pages = C.per === 'all' ? 1 : Math.ceil(d.total / C.per), offs = colOffs(), on = (k) => !offs.has(k), yes = (t) => (t ? [h('span', { class: 'pill live' }, 'Yes'), h('span', { class: 'hint num' }, new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))] : h('span', { class: 'pill' }, 'No'));
  // Changing the size keeps you at about the same spot in the list.
  const perPick = h('select', { style: 'width:auto', 'aria-label': 'Clients at a time', onchange: tryDo(async (e) => { const n = e.target.value === 'all' ? 'all' : Number(e.target.value); C.page = n === 'all' || C.per === 'all' ? 0 : Math.floor((C.page * C.per) / n); C.per = n; try { localStorage.setItem('per', n); } catch {} await loadClients(); }) }, [25, 50, 100, 250, 'all'].map((n) => h('option', { value: n }, n === 'all' ? 'All' : n))); perPick.value = C.per;
  put(document.getElementById('people'), d.rows.length ? h('div', { class: 'card scroll' }, h('table', null, h('tr', null, h('th', null, all), sortTh('Name', 'name'), on('phone') && h('th', null, 'Phone'), on('contact') && sortTh('Last contact', 'contact-old', 'contact-new'), on('created') && sortTh('Date created', 'created-new', 'created-old'), on('zone') && sortTh('Time zone', 'zone-early', 'zone-late'), on('tags') && h('th', { class: S.crm ? 'tagcol' : null }, 'Tags'), S.crm ? [on('cash') && sortTh('Cash out', 'cash-high', 'cash-low', 'money'), on('value') && sortTh('Est. value', 'value-high', 'value-low', 'money'), on('loan') && sortTh('Current loan', 'loan-high', 'loan-low', 'money'), on('credit') && sortTh('Credit', 'credit-high', 'credit-low', 'money')] : on('calling') && h('th', null, 'Calling'), on('called') && sortTh('Called today', 'today-yes', 'today-no'), on('texted') && sortTh('Texted today', 'texted-yes', 'texted-no'), h('th', null, h('span', { class: 'sr' }, 'Move or delete')), talks && h('th', null, 'Their last text'), keen && h('th', null, 'Notes')), d.rows.map((r) => {
    const b = h('input', { type: 'checkbox', checked: C.picked.has(r.id), disabled: r.dnc || r.alone || !r.phone, 'aria-label': `Pick ${r.first} ${r.last}`, onchange: (e) => { e.target.checked ? C.picked.set(r.id, r) : C.picked.delete(r.id); all.checked = can.every((x) => C.picked.has(x.id)); drawPick(); } }); if (can.includes(r)) boxes.push([b, r]);
    return h('tr', { class: 'person' + (S.crm && panel?.id === r.id && !panel.side ? ' sel' : ''), 'data-id': String(r.id), onclick: (e) => { if (!e.target.closest('input,button,a') && !e.target.closest('td')?.contains(b) && !String(getSelection())) openClient(r); } }, h('td', null, b), h('td', null, h('button', { type: 'button', class: 'name', onclick: () => openClient(r) }, [r.first, r.last].filter(Boolean).join(' ') || 'No name'), r.email && h('span', { class: 'hint' }, r.email), S.crm && (r.dnc || r.away || r.alone || !r.phone) && h('div', { style: 'margin-top:3px' }, st(r))), on('phone') && h('td', { class: 'num' }, tel(r.phone)), on('contact') && h('td', { class: 'num' }, r.last_contact ? [day(r.last_contact), h('span', { class: 'hint' }, since(r.last_contact))] : h('span', { class: 'hint' }, 'Never')), on('created') && h('td', { class: 'num' }, r.created_at ? [day(r.created_at), h('span', { class: 'hint' }, since(r.created_at))] : h('span', { class: 'hint' }, '—')), on('zone') && h('td', null, zoneName(r.zone), r.zone && h('span', { class: 'hint num' }, timeThere(r.zone.split('|')) + ' now')), on('tags') && h('td', null, r.tags.slice(0, 3).map((t) => h('span', { class: 'pill', style: 'margin:0 4px 3px 0' }, t)), r.tags.length > 3 && `+${r.tags.length - 3}`), S.crm ? [...[['cash', r.amt_cash], ['value', r.amt_value], ['loan', r.amt_loan]].map(([k, v]) => on(k) && h('td', { class: 'num money' }, v ? money(v) : h('span', { class: 'hint' }, '—'))), on('credit') && h('td', { class: 'num money' }, r.amt_credit || h('span', { class: 'hint' }, '—'))] : on('calling') && h('td', null, st(r)), on('called') && h('td', null, yes(r.called_today)), on('texted') && h('td', null, yes(r.texted_today)), h('td', null, h('button', { type: 'button', class: 'dots', 'aria-label': `Move or delete ${r.first || 'this client'}`, 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: (e) => rowMenu(r, e.currentTarget) }, h('i'), h('i'), h('i'))), talks && h('td', null, lastText(r)), keen && h('td', { class: 'notes' }, noteCell(r)));
  }))) : h('div', { class: 'card wait' }, h('h2', null, C.q ? 'Nobody matches that search' : filtered() ? 'Nobody matches those filters' : keen || d.counts.all ? 'Nobody here yet' : 'No clients yet'), h('p', null, filtered() ? 'Press Clear filters to see everyone again.' : C.q ? '' : added ? 'Press the three dots next to someone, pick Move, then pick this tab.' : held ? `Press the three dots next to someone and pick Move, or put them in the ${C.group === 'closed' ? 'Closed' : 'In process'} stage on the Pipeline.` : keen ? 'After a call, pick Interested and save. They show up here.' : talks ? 'People show up here when they text you back.' : d.counts.all ? '' : 'Press Add a spreadsheet to bring in your leads. Any CRM’s export works, as long as it has phone numbers.')),
    d.total > 25 && h('div', { class: 'row', style: 'margin-top:14px' }, pages > 1 && [btn('Back', async () => { C.page--; await loadClients(); scrollTo(0, 0); }, '', { disabled: C.page === 0 }), h('span', null, `Page ${C.page + 1} of ${pages}`), btn('Next', async () => { C.page++; await loadClients(); scrollTo(0, 0); }, '', { disabled: C.page >= pages - 1 })], h('div', { class: 'grow' }), h('label', { class: 'row', style: 'gap:8px' }, 'Show', perPick, 'at a time')));
  drawPick();
}
// Your note on an interested person. Click it to change it. What you typed on the call shows under it.
const noteCell = (r) => [r.note ? h('button', { type: 'button', class: 'said', title: 'Change this note', onclick: () => openNote(r) }, h('span', { class: 'two-lines keep' }, r.note)) : btn('Add note', () => openNote(r), 'small'), r.marked_note && h('span', { class: 'hint two-lines', title: r.marked_note }, `From your call ${day(r.marked_at)}: ${r.marked_note}`)];
function openNote(r) {
  const box = h('textarea', { rows: 6, maxlength: 2000, placeholder: 'Type your note', 'aria-label': 'Your note' }); box.value = r.note || '';
  const close = modal(`Note for ${[r.first, r.last].filter(Boolean).join(' ') || 'this client'}`, r.marked_note && h('p', { class: 'hint keep' }, `From your call ${day(r.marked_at)}: ${r.marked_note}`), box,
    h('div', { class: 'row end', style: 'margin-top:14px' }, btn('Cancel', () => close()), btn('Save note', async () => { await api('PUT', `/clients/${r.id}/note`, { note: box.value }); close(); toast(box.value.trim() ? 'Note saved.' : 'Note removed.'); if (S.page === 'clients') await loadClients(); }, 'main')));
  box.focus(); box.setSelectionRange(box.value.length, box.value.length);
}
// Little menus: the three dots on each row, and Move for everyone you picked.
let menuBox = null;
function popMenu(at, label, fill) {
  const same = menuBox?.at === at; menuBox?.close(); if (same) return;
  const r = at.getBoundingClientRect(), box = h('div', { class: 'menu', role: 'menu', 'aria-label': label });
  const items = () => [...box.querySelectorAll('button:not(:disabled)')];
  const down = (e) => { if (!box.contains(e.target) && !at.contains(e.target)) close(); }, key = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); at.focus(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const l = items(), n = l.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1); l[(n + l.length) % l.length]?.focus(); }
  };
  function close() { box.remove(); at.setAttribute('aria-expanded', 'false'); removeEventListener('pointerdown', down); removeEventListener('keydown', key, true); removeEventListener('scroll', close, true); removeEventListener('hashchange', close); menuBox = null; }
  const show = (...kids) => { put(box, ...kids); box.style.left = Math.max(12, Math.min(r.right - box.offsetWidth, innerWidth - box.offsetWidth - 12)) + 'px'; box.style.top = (r.bottom + 6 + box.offsetHeight > innerHeight ? Math.max(8, r.top - box.offsetHeight - 6) : r.bottom + 6) + 'px'; items()[0]?.focus({ preventScroll: true }); };
  addEventListener('pointerdown', down); addEventListener('keydown', key, true); addEventListener('scroll', close, true); addEventListener('hashchange', close);
  document.body.append(box); at.setAttribute('aria-expanded', 'true'); menuBox = { at, close }; fill(show, close);
}
const menuItem = (t, fn, p = {}, ...more) => h('button', { type: 'button', role: 'menuitem', onclick: fn, ...p }, p['data-i'] && icon(p['data-i']), h('span', null, t), ...more);
function moveItems(list, close) {
  const now = list.length === 1 ? list[0].grp : null;
  const go = (id, t) => tryDo(async () => { close(); const x = await api('POST', '/clients/move', { ids: list.map((c) => c.id), to: id }); S.ready = null; if (list.length === 1) list[0].grp = id; toast(list.length === 1 ? `${list[0].first || 'They'} moved to ${t}.` : `${plural(x.moved, 'person', 'people')} moved to ${t}.`); if (list.length > 1) C.picked.clear(); await loadClients(); });
  return [h('div', { class: 'hint' }, 'Move to'), Object.entries(C.groups).filter(([id]) => id !== 'all').map(([id, t]) => menuItem(t, go(id, t), { disabled: id === now }, id === now && h('span', { class: 'hint' }, 'here now')))];
}
const moveMenu = (list, at) => popMenu(at, 'Move to', (show, close) => show(...moveItems(list, close)));
const rowMenu = (r, at) => popMenu(at, `Options for ${r.first || 'this client'}`, (show, close) => show(
  menuItem('Move', () => show(...moveItems([r], close)), { class: 'opt', 'data-i': 'move' }, h('span', { class: 'hint', 'aria-hidden': 'true' }, '›')), menuItem('Create Mismo File', tryDo(() => { close(); return toLendingPad(r); }), { class: 'opt', 'data-i': 'doc' }), S.me?.owner !== false && menuItem('Delete', () => { close(); askDelete([r.id]); }, { class: 'opt red', 'data-i': 'trash' })));
// Their last message, short. Press it to open the whole conversation.
const SAID = { text: '', email: 'Email: ', voicemail: 'Voicemail: ', call: '' };
function lastText(r) {
  if (!r.said) return h('button', { type: 'button', class: 'said', onclick: () => openTalk(r) }, h('span', { class: 'hint' }, 'None found'));
  const after = r.mine && r.mine_at > r.said_at;
  return h('button', { type: 'button', class: 'said', 'aria-label': `Open the conversation with ${r.first}`, onclick: () => openTalk(r) }, h('span', { class: 'two-lines' }, SAID[r.said_by] + r.said), h('span', { class: 'hint' }, since(r.said_at) + (after ? ', you texted after' : ', waiting on you')));
}
// Everything on file for one person, when you click their row.
// Send only the boxes that changed. Gives back null when there is nothing to save, or false when a box needs fixing.
async function saveClient(id, form, el) {
  const start = Object.fromEntries(Object.entries(clientForm(form).el).map(([k, e]) => [k, e.value.trim()])), diff = Object.fromEntries(Object.entries(el).filter(([k, e]) => e.value.trim() !== start[k]).map(([k, e]) => [k, e.value.trim()])); if (!Object.keys(diff).length) return null;
  for (const k of Object.keys(diff)) if (!el[k].reportValidity()) return false;
  await api('PUT', `/clients/${id}`, diff); S.ready = null;
  return { ok: true, text: 'Saved.' };
}
// The client box floats over PK: drag it by the name, size it by its edges, and it stays open on every page until you close it.
// On a phone there is no room for that, so there it covers the screen like the other windows.
let clientBox = null; // { id, close, busy }
const spot = { x: null, y: 30, w: 640, h: null }; try { Object.assign(spot, JSON.parse(localStorage.getItem('clientbox') || '{}')); } catch {}
const roomy = matchMedia('(min-width:761px)');
function floatBox(title, ...body) {
  const win = h('div', null, h('h1', { title: 'Drag to move' }, title), ...body, ['e', 's', 'se'].map((k) => h('i', { class: 'grip ' + k, 'data-k': k, 'aria-hidden': 'true' })));
  const el = h('div', { class: 'modal float', role: 'dialog', 'aria-label': title, onkeydown: (e) => e.key === 'Escape' && close() }, win), fit = (n, lo, hi) => Math.round(Math.max(lo, Math.min(n, Math.max(lo, hi))));
  const place = () => {
    if (!roomy.matches) return win.removeAttribute('style');
    const w = fit(spot.w, 300, innerWidth - 16); win.style.width = w + 'px'; win.style.height = spot.h ? fit(spot.h, 200, innerHeight - 16) + 'px' : '';
    win.style.left = fit(spot.x ?? (innerWidth - w) / 2, 8, innerWidth - w - 8) + 'px'; win.style.top = fit(spot.y, 8, innerHeight - win.offsetHeight - 8) + 'px';
  };
  win.addEventListener('pointerdown', (e) => {
    const k = e.target.dataset.k || (e.target.closest('h1') ? 'move' : null); if (!k || e.button || !roomy.matches) return;
    e.preventDefault(); const r = win.getBoundingClientRect(), x = e.clientX, y = e.clientY, t = e.target; t.setPointerCapture(e.pointerId); el.classList.add('busy');
    const move = (m) => {
      if (k === 'move') { spot.x = fit(r.left + m.clientX - x, 8, innerWidth - r.width - 8); spot.y = fit(r.top + m.clientY - y, 8, innerHeight - r.height - 8); }
      else { spot.x = r.left; spot.y = r.top; if (k.includes('e')) spot.w = fit(r.width + m.clientX - x, 300, innerWidth - r.left - 8); if (k.includes('s')) spot.h = fit(r.height + m.clientY - y, 200, innerHeight - r.top - 8); }
      place();
    };
    const up = () => { t.removeEventListener('pointermove', move); t.removeEventListener('pointerup', up); t.removeEventListener('pointercancel', up); el.classList.remove('busy'); try { localStorage.setItem('clientbox', JSON.stringify(spot)); } catch {} };
    t.addEventListener('pointermove', move); t.addEventListener('pointerup', up); t.addEventListener('pointercancel', up);
  });
  const watch = new ResizeObserver(place), close = () => { watch.disconnect(); removeEventListener('resize', place); el.remove(); if (clientBox?.close === close) clientBox = null; };
  document.body.append(el); place(); watch.observe(win); addEventListener('resize', place);
  return { close, title: (t) => { win.firstChild.textContent = t; el.setAttribute('aria-label', t); } };
}
function openClient(r) {
  if (r.edit) return editClient(r).catch((e) => toast(e.message, true));
  if (S.crm && !r.full) return crmOpen(r);
  if (clientBox?.busy?.()) return toast('Save or cancel your changes in the open box first.', true);
  clientBox?.close();
  const box = h('div', { class: 'inside' }, h('p', { class: 'hint' }, 'Loading…'));
  const acts = h('div', { class: 'row end', style: 'margin-top:8px' });
  // Info, Call and Texts all happen in this one box, on whatever page you are on.
  const tabs = h('div', { class: 'cbtabs', role: 'tablist', 'aria-label': 'Show' });
  const name = () => [r.first, r.last].filter(Boolean).join(' ') || 'No name', win = floatBox(name(), tabs, box, acts);
  const close = () => { if (typeof CP !== 'undefined' && CP.inBox && CP.r?.id === r.id) { if (liveCall()) return toast('Hang up first, then close.', true); closeCall(); } win.close(); };
  const me = clientBox = { id: r.id, close, busy: null, view: 'info' };
  let info = null, callEl = null;
  const notes = h('textarea', { rows: 3, placeholder: 'Type while you talk…', 'aria-label': 'Call notes' });
  const show = (v, dial) => {
    if (me.busy?.()) return toast('Save or cancel your changes first.', true);
    me.view = v; drawTabs();
    if (v === 'info') { if (info) draw(info); else load(); return; }
    if (v === 'texts') { put(box, talkParts(r)); buttons(info); return; }
    if (typeof CP !== 'undefined' && CP.r && CP.r.id !== r.id && liveCall()) { me.view = 'info'; drawTabs(); return toast('You are already on another call. Hang up first.', true); }
    callEl ||= h('div');
    put(box, callEl, h('div', { class: 'cbnotes' }, h('div', { class: 'hint' }, 'Call notes'), notes, h('div', { class: 'row end', style: 'margin-top:6px' }, btn('Save note', async () => { const t = notes.value.trim(); if (!t) return toast('Type a note first.', true); await api('POST', `/crm/notes/${r.id}`, { text: t }); notes.value = ''; toast('Note saved.'); }, 'small'))));
    if (!(CP.inBox && CP.el === callEl && CP.r?.id === r.id)) { CP.back = () => { callEl = null; if (me.view === 'call' && clientBox === me) show('info'); }; openCall(r, callEl); }
    buttons(info);
    if (dial) setTimeout(() => callEl?.querySelector('.cpcall')?.click(), 50);
  };
  const drawTabs = () => put(tabs, [['info', 'Info'], ['call', 'Call'], ['texts', 'Texts']].map(([k, t]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(me.view === k), class: me.view === k ? 'on' : '',
    disabled: (k === 'call' && (!r.phone || info?.dnc)) || (k === 'texts' && info && !info.talk), onclick: () => show(k) }, t)));
  drawTabs();
  const edit = (d) => {
    const { el, boxes } = clientForm(d.form), save = btn('Save changes', async () => {
      save.textContent = 'Saving…';
      try { const x = await saveClient(r.id, d.form, el); if (x === false) return; if (r.edit) { if (x?.text) toast(x.text, !x.ok); me.busy = null; close(); document.dispatchEvent(new Event('crmmoved')); if (S.page === 'clients') loadClients().catch(() => {}); return; } if (!x) return load();
        Object.assign(r, { first: el.first.value.trim(), last: el.last.value.trim() }); win.title(name()); if (S.page === 'clients') loadClients().catch(() => {}); await load(x.text, !x.ok);
      } finally { save.textContent = 'Save changes'; }
    }, 'main');
    put(box, h('form', { onsubmit: (e) => { e.preventDefault(); save.click(); } }, boxes, h('button', { hidden: true }))); put(acts, btn('Cancel', () => (r.edit ? close() : load())), save); el.first.focus();
    const start = JSON.stringify(Object.values(el).map((e) => e.value)); me.busy = () => el.first.isConnected && JSON.stringify(Object.values(el).map((e) => e.value)) !== start;
  };
  const buttons = (d) => put(acts, d && btn('Move to', (e) => moveMenu([r], e.currentTarget || e.target), 'soft', { 'aria-haspopup': 'menu', 'aria-expanded': 'false' }), btn('Close', () => close(), 'shut'), d && btn('Edit', () => editClient(r, () => load()).catch((e) => toast(e.message, true))), d?.talk && me.view !== 'texts' && btn('Texts', () => show('texts')), d && r.phone && !d.dnc && me.view !== 'call' && btn('Call', () => show('call', true), 'teal'));
  const keep = () => { if (acts.isConnected && (!document.activeElement || document.activeElement === document.body)) (acts.querySelector('.shut') || acts.querySelector('button'))?.focus(); };
  buttons(null);
  const load = (msg, warn) => api('GET', `/clients/${r.id}/info`).then((d) => { info = d; drawTabs(); if (me.view !== 'info') return buttons(d); draw(d, msg, warn); }).catch((e) => { put(box, h('div', { class: 'msg' }, `Could not load their details. ${e.message}`)); buttons(null); keep(); });
  const draw = (d, msg, warn) => {
    const f = d.fields; if (d.form.phone) r.phone = '+1' + d.form.phone.replace(/\D/g, '');
    put(box, msg && h('div', { class: 'msg' + (warn ? '' : ' ok') }, msg), d.dnc && h('div', { class: 'msg' }, 'This person is on do not call.'),
      h('dl', { class: 'facts money' }, [['Current loan amount', money(f.loan)], ['Cash out amount', money(f.cashOut)], ['Estimated value', money(f.homeValue)], ['Credit score', f.credit]].map(fact)),
      h('dl', { class: 'facts' }, [['Date of birth', birth(f.birthday)], ['Phone', tel(f.phone)], ['Email', f.email], ['Address', f.address]].map(fact)),
      h('dl', { class: 'facts more' }, Object.entries({ ...d.extra, 'Last contact': d.last_contact ? `${day(d.last_contact)} (${since(d.last_contact).toLowerCase()})` : 'Never', 'Time zone': r.zone ? `${zoneName(r.zone)}, ${timeThere(r.zone.split('|'))} now` : '' }).filter(([, v]) => v).map(fact)));
    buttons(d); keep(); if (r.edit) edit(d);
  };
  load();
}
const drafts = new Map(); // what you were typing, kept if you close the window
// The conversation itself. Used by the window on Clients and by the column on the call screen.
function talkParts(r, shut) {
  const base = r.id ? `/clients/${r.id}` : `/crm/messages/${encodeURIComponent(r.bid)}`; // someone who texted but is not in your clients
  const seen = new Map(), log = h('div', { class: 'talk', tabindex: '0', 'aria-label': 'Conversation' }, h('p', { class: 'hint mid' }, 'Loading…')), note = h('div'), box = h('textarea', { rows: 3, maxlength: 1000, placeholder: 'Write a reply', 'aria-label': 'Your reply' }), hint = h('span', { class: 'hint grow' }); box.value = drafts.get(r.id) || '';
  let page = 1, more = false, info = null, sure = false, sent = false, timer, file = null, adding = false;
  const send = btn('Send', () => go(), 'main', { disabled: true }), clockThere = () => (info?.zone ? new Date().toLocaleTimeString('en-US', { timeZone: info.zone, hour: 'numeric', minute: '2-digit' }) : '');
  const count = () => { const t = box.value.trim(), fancy = /[^\x00-\x7F]/.test(t.replace(/[‘’“”–—…]/g, '')), n = t.length, p = fancy ? (n <= 70 ? 1 : Math.ceil(n / 67)) : n <= 160 ? 1 : Math.ceil(n / 153); sure = false; send.textContent = 'Send'; drafts.set(r.id, box.value); send.disabled = (!t && !file) || adding || !info || !!info.stop; put(hint, n ? `${plural(n, 'letter')}${p > 1 ? `, counts as ${p} texts` : ''}` : ''); };
  const KIND = { email: 'Email', voicemail: 'Voicemail', call: 'Call' };
  const line = (m) => m.kind === 'call' ? h('p', { class: 'hint mid' }, `${m.me ? 'You called' : 'They called'}, ${when(m.at)}`) : h('div', { class: 'msgline' + (m.me ? ' mine' : '') }, h('div', { class: 'bubble' + (m.me ? ' me' : '') }, m.thumb ? h('img', { class: 'pic', src: m.thumb, alt: m.file }) : m.file && h('div', null, '📄 ' + m.file), m.subject && h('b', null, m.subject + '\n'), m.text, (m.pictures?.length ? m.pictures : m.picture ? [m.picture] : []).map((u) => h('a', { href: u, target: '_blank', rel: 'noopener noreferrer', class: 'picwrap' }, h('img', { class: 'pic', src: u, alt: 'Picture', loading: 'lazy', onerror: (e) => { e.target.replaceWith(document.createTextNode(m.text ? ' See picture' : 'See picture')); } })))),
    h('span', { class: 'hint' }, [KIND[m.kind], m.later ? `Goes out ${when(m.later)}` : when(m.at)].filter(Boolean).join(', '), m.unsure && h('b', { class: 'retrying' }, ' Not confirmed'), m.failed && h('b', { class: 'failed' }, ' Not delivered'), m.failed && m.why && h('span', { class: 'failwhy' }, ` (${m.why})`)));
  const draw = (keep) => {
    const old = log.scrollHeight, top = log.scrollTop, low = old - top - log.clientHeight < 60, list = [...seen.values()].sort((a, b) => a.at - b.at);
    put(log, more && h('div', { class: 'mid' }, btn('Show earlier', async () => { page++; await load(page, 'up'); }, 'small')), list.length ? list.map(line) : h('p', { class: 'hint mid' }, 'No texts with this person yet.'));
    if (keep === 'up') log.scrollTop = log.scrollHeight - old + top; else log.scrollTop = low || keep === 'end' ? log.scrollHeight : top;
  };
  const load = async (p, keep) => {
    const d = await api('GET', `${base}/talk?page=${p}`), before = seen.size; d.list.forEach((m) => seen.set(m.key, m)); if (p === page) more = d.more; const first = !info; info = d;
    if (first || seen.size !== before || keep) draw(first ? 'end' : keep);
    put(note, d.stop && h('div', { class: 'msg' }, d.stop)); if (first) { put(where, [tel(d.phone), d.zone && `${clockThere()} where they live`].filter(Boolean).join(', ')); count(); if (!d.stop && matchMedia('(hover:hover)').matches) box.focus(); } box.disabled = smile.disabled = !!d.stop; attach.disabled = !!d.stop || adding;
  };
  const go = async () => {
    const text = box.value.trim(), f = file; if (!text && !f) return;
    if (info.late && !sure) { sure = true; send.textContent = 'Send anyway'; put(hint, `It is ${clockThere()} for them, outside normal texting hours. Press again to send it now.`); return; }
    send.textContent = 'Sending…';
    try { await api('POST', `${base}/text`, { text, file: f?.id }); } catch (e) { send.textContent = 'Send'; throw e; }
    sent = true; drafts.delete(r.id); box.value = ''; file = null; pop.hidden = true; drawFile(); count(); seen.set('just', { key: 'just', me: true, kind: 'text', text, thumb: f?.thumb, file: f?.name, at: Date.now() }); draw('end');
    // Swap in the saved copy once it is there.
    for (const ms of [2500, 7000]) setTimeout(async () => { if (!log.isConnected || !seen.has('just')) return; try { const d = await api('GET', `${base}/talk?page=1`); if (d.list.some((m) => m.me && (m.text || '') === text && (!f || m.picture || m.file) && m.at > Date.now() - 12e4)) { seen.delete('just'); d.list.forEach((m) => seen.set(m.key, m)); draw('end'); } } catch {} }, ms);
  };
  const pop = emojiBox(box), pick = filePick(), held = h('div'), smile = btn('😊 Emoji', () => { pop.hidden = !pop.hidden; }, 'small'), attach = btn('📎 Photo or file', () => pick.click(), 'small');
  const drawFile = () => put(held, file && h('div', { class: 'row', style: 'margin-top:10px;gap:10px' }, file.thumb ? h('img', { class: 'mini', src: file.thumb, alt: '' }) : h('span', { style: 'font-size:26px' }, '📄'), h('div', { class: 'grow', style: 'min-width:0;overflow-wrap:anywhere' }, h('b', null, file.name), h('div', { class: 'hint' }, file.big ? 'This is big for a text. Some phones may not get it.' : 'Goes out with this text.')), btn('Remove', () => { file = null; drawFile(); count(); }, 'small')));
  const addFile = tryDo(async (f) => {
    if (!f || adding) return; adding = true; attach.disabled = true; attach.textContent = 'Adding…'; count();
    try { file = await readyFile(f); drawFile(); } finally { adding = false; attach.disabled = !!info?.stop; attach.textContent = '📎 Photo or file'; count(); }
  });
  pick.addEventListener('change', () => { const f = pick.files[0]; pick.value = ''; addFile(f); });
  box.addEventListener('paste', (e) => { const f = pasted(e); if (f) { e.preventDefault(); if (!info?.stop) addFile(f); } }); // paste a photo straight into the reply box
  const where = h('p', { class: 'hint num where' }, tel(r.phone));
  box.addEventListener('input', count);
  const fail = (e) => { if (!info) put(log, h('p', { class: 'hint mid' }, `Could not load this conversation. ${e.message}`)); };
  load(1, 'end').catch(fail);
  timer = setInterval(() => { if (!log.isConnected) { clearInterval(timer); if (sent && S.page === 'clients') loadClients().catch(() => {}); return; } if (!document.hidden) load(1).catch(fail); }, 10000);
  return [where, log, note, box, h('div', { class: 'row', style: 'gap:6px;margin-top:8px' }, smile, quickBtn(box, r.first || ''), attach, pick), pop, held, h('div', { class: 'row', style: 'margin-top:10px' }, hint, shut && btn('Close', shut), send)];
}
function openTalk(r) { const close = modal([r.first, r.last].filter(Boolean).join(' ') || 'No name', ...talkParts(r, () => close())); }
// On a call: press Text and the conversation opens in its own column, beside the client's details and never over them.
function callTexts(a) {
  const desk = document.querySelector('.desk'), b = document.getElementById('texts'), open = desk.querySelector('.calltalk'); if (open) open.remove();
  else desk.children[0].after(h('section', { class: 'card calltalk', 'aria-label': 'Text' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'Text'), btn('Hide', () => { callTexts(a); b.focus(); }, 'small')), talkParts({ id: a.contactId, phone: a.phone })));
  desk.classList.toggle('texting', !open); b.classList.toggle('on', !open); b.setAttribute('aria-expanded', String(!open));
}
function modalNote(title, text) { const close = modal(title, h('p', null, text), h('div', { class: 'row end' }, btn('OK', () => close(), 'main'))); }
const pickKey = () => String(clientQuery({ page: 0, per: 'all' }));
async function pickAll() { const key = pickKey(), all = (await api('GET', `/clients?${key}`)).rows.filter((r) => !r.dnc && !r.alone && r.phone); all.forEach((r) => C.picked.set(r.id, r)); C.allOf = key; drawPick(); }
// The AI permission tag, put on or taken off everyone you picked.
async function askTag(ids) {
  const p = await api('POST', '/clients/aiok/check', { ids }), people = (n) => plural(n, 'person', 'people'), L = p.left, out = Object.values(L).reduce((a, b) => a + b, 0), ok = h('input', { type: 'checkbox' });
  const go = async (on) => { const job = await api('POST', '/clients/aiok', { ids, on, consent: ok.checked }); close(); C.picked.clear(); C.allOf = null; S.ready = null; await loadClients(); drawTagging(job); };
  const close = modal(`Add the ${p.tag} tag?`,
    h('p', null, p.add ? [h('b', null, people(p.add)), ` will get the ${p.tag} tag.`] : `Nobody you picked needs the ${p.tag} tag added.`, p.already > 0 && ` ${people(p.already)} already ${p.already === 1 ? 'has' : 'have'} it.`),
    out > 0 && h('div', { class: 'leftout' }, h('b', null, `Left out for you: ${out.toLocaleString()}`), [[L.dnc, 'Do Not Call or opted out'], [L.no, 'not interested'], [L.wrong, 'wrong or bad number'], [L.alone, 'on your leave-alone list']].filter(([n]) => n).map(([n, t]) => h('span', { class: 'hint' }, `${n.toLocaleString()} ${t}`))),
    p.add > 0 && h('label', { class: 'c' }, ok, h('span', null, 'These people signed or checked a form that agrees to sales calls from my company using an AI or artificial voice, and I can show proof.')),
    p.add > 0 && p.calls && h('div', { class: 'msg' }, 'Your AI Agent is set to call people with this tag by itself. It can start calling them as soon as they have it.'),
    h('p', { class: 'hint' }, 'Do Not Call and opted-out people never get this tag.'),
    h('div', { class: 'row end' }, btn('Cancel', () => close()), p.has > 0 && btn(`Take it off ${people(p.has)}`, () => go(false)), p.add > 0 && btn(`Add to ${people(p.add)}`, () => go(true), 'main')));
}
function drawTagging(j) {
  const el = document.getElementById('tagging'); if (!el) return; if (!j) return put(el);
  put(el, h('div', { class: 'msg tagmsg ok', role: 'status' }, h('span', { class: 'grow' }, `${plural(j.done, 'person', 'people')} ${j.on ? 'got' : 'no longer ' + (j.done === 1 ? 'has' : 'have')} the ${j.tag} tag.`), btn('OK', async () => drawTagging((await api('POST', '/clients/aiok/clear', {})).job), 'small')));
}
function drawPick() {
  const n = C.picked.size;
  put(document.getElementById('pick'), n ? [h('span', null, `${n.toLocaleString()} picked`), C.canAll && C.allOf !== pickKey() && document.querySelector('#people th input')?.checked && btn('Pick everyone in this list', pickAll, 'link'), btn('Delete', () => askDelete([...C.picked.keys()]), 'del'), btn('Clear', () => { C.picked.clear(); C.allOf = null; return loadClients(); }), btn('Move', (e) => moveMenu([...C.picked.values()], e.currentTarget || e.target), '', { 'aria-haspopup': 'menu' }), btn('Set campaign', () => setCampaign([...C.picked.values()], async () => { C.picked.clear(); C.allOf = null; await loadClients(); })), C.aiTag && btn(C.aiTag, () => askTag([...C.picked.keys()])), btn(`Text ${plural(n, 'person', 'people')}`, () => { location.hash = 'sms'; }), btn(`Call ${plural(n, 'person', 'people')}`, () => { S.target = 'picked'; location.hash = 'dialer'; }, 'main')]
    : [C.undo && [h('span', null, `${plural(C.undo.length, 'person', 'people')} deleted`), btn('Undo', async () => { await api('POST', '/clients/remove', { ids: C.undo, undo: true }); C.undo = null; await loadClients(); })], !['in-process', 'closed'].includes(C.group) && btn('Call this group', async () => {
        // Everyone here is already marked done for the dialer, so call them as people you picked.
        if (C.group === 'interested') { const all = (await api('GET', `/clients?${clientQuery({ page: 0, per: 'all' })}`)).rows.filter((r) => !r.dnc && !r.alone && r.phone); if (!all.length) throw new Error('Nobody here to call yet.'); all.forEach((r) => C.picked.set(r.id, r)); S.target = 'picked'; location.hash = 'dialer'; return; }
        // With filters on, call exactly who the filters show, as long as they are ready to be called.
        if (filtered()) { const all = (await api('GET', `/clients?${clientQuery({ page: 0, per: 'all' })}`)).rows.filter((r) => !r.dnc && !r.alone && r.phone && ['new', 'retry'].includes(r.status) && r.next_at <= Date.now()); if (!all.length) throw new Error('Nobody in these filters is ready to be called right now.'); C.picked.clear(); all.forEach((r) => C.picked.set(r.id, r)); S.target = 'picked'; location.hash = 'dialer'; return; }
        S.target = C.group; S.order = C.sort; location.hash = 'dialer'; }, 'main')]);
}
// Rename, reorder, delete and add tabs. Nothing is saved until you press Save.
function editTabs() {
  const all = C.tabs.map((t) => ({ ...t })), hide = () => false, list = h('div', { class: 'tablist' }), gone = h('div'); let on = all.filter((t) => !t.off && !hide(t)), off = all.filter((t) => t.off && !hide(t)); const rest = all.filter(hide);
  const count = (t) => (t.id ? (C.counts[t.id] || 0).toLocaleString() : 'New');
  const order = () => { on = [...list.children].map((e) => e.tab); };
  const step = (row, by) => { const to = by < 0 ? row.previousElementSibling : row.nextElementSibling; if (!to) return; by < 0 ? to.before(row) : to.after(row); order(); row.querySelector('.tabgrip').focus(); };
  const line = (t) => {
    const name = h('input', { value: t.name, maxlength: 24, 'aria-label': 'Tab name', placeholder: 'Tab name', oninput: () => { t.name = name.value; } });
    const grip = h('button', { type: 'button', class: 'tabgrip', 'aria-label': `Move ${t.name || 'this tab'}. Drag, or use the up and down arrow keys.`, onkeydown: (e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); step(row, e.key === 'ArrowUp' ? -1 : 1); } } }); grip.innerHTML = '<svg width="14" height="18" viewBox="0 0 14 18" fill="currentColor"><circle cx="4" cy="3" r="1.5"/><circle cx="10" cy="3" r="1.5"/><circle cx="4" cy="9" r="1.5"/><circle cx="10" cy="9" r="1.5"/><circle cx="4" cy="15" r="1.5"/><circle cx="10" cy="15" r="1.5"/></svg>';
    const row = h('div', { class: 'tabrow' }, grip, name, h('span', { class: 'hint num' }, count(t)), t.id === 'all' ? h('span', { class: 'bin' }) : h('button', { type: 'button', class: 'bin', 'aria-label': `Delete ${t.name || 'this tab'}`, onclick: () => drop(t, row) }, icon('trash')));
    row.tab = t;
    grip.addEventListener('pointerdown', (e) => {
      if (e.button) return; e.preventDefault(); grip.focus(); row.classList.add('lift');
      const move = (m) => { const up = row.previousElementSibling, down = row.nextElementSibling, mid = (x) => { const b = x.getBoundingClientRect(); return b.top + b.height / 2; }; if (up && m.clientY < mid(up)) up.before(row); else if (down && m.clientY > mid(down)) down.after(row); };
      const end = () => { row.classList.remove('lift'); removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); order(); grip.focus(); };
      addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
    });
    return row;
  };
  const people = (t) => plural(C.counts[t.id] || 0, 'person', 'people'), one = (t) => C.counts[t.id] === 1;
  const drop = (t, row) => {
    const go = () => { on = on.filter((x) => x !== t); if (t.id && !t.id.startsWith('t-')) off.push(t); row.remove(); drawGone(); };
    if (!t.id || !C.counts[t.id]) return go();
    const text = t.id.startsWith('t-') ? `The ${people(t)} in it ${one(t) ? 'goes' : 'go'} back to the tab they came from. You can't undo this after you save.` : `The ${people(t)} in it ${one(t) ? 'is' : 'are'} not deleted. You can still find them under ${on.concat(off).find((x) => x.id === 'all').name}. You can put this tab back any time.`;
    const shut = modal(`Delete the ${t.name || 'tab'} tab?`, h('p', null, text), h('div', { class: 'row end' }, btn('Cancel', () => shut()), btn('Delete tab', () => { shut(); go(); }, 'danger')));
  };
  const drawGone = () => put(gone, off.length > 0 && h('div', { class: 'gone' }, h('b', null, 'Deleted tabs'), off.map((t) => h('div', { class: 'row' }, h('span', { class: 'grow' }, t.name, ' ', h('span', { class: 'hint', style: 'display:inline' }, people(t))), btn('Put back', () => { off = off.filter((x) => x !== t); t.off = false; on.push(t); list.append(line(t)); drawGone(); }, 'small')))));
  put(list, on.map(line)); drawGone();
  const close = modal('Edit tabs', h('p', { class: 'hint', style: 'margin:0 0 10px' }, 'Drag the dots to change the order. Click a name to change it.'), list,
    btn('+ Add a tab', () => { const t = { id: null, name: '', off: false }, row = line(t); on.push(t); list.append(row); row.querySelector('input').focus(); row.scrollIntoView({ block: 'nearest' }); }, 'addtab'), gone,
    h('div', { class: 'row end', style: 'margin-top:16px' }, btn('Cancel', () => close()), btn('Save', async () => {
      await api('PUT', '/tabs', { tabs: [...on.map((t) => ({ id: t.id, name: t.name, off: false })), ...off.map((t) => ({ id: t.id, name: t.name, off: true })), ...rest] }); close(); C.tabs = null; S.ready = null; if (off.some((t) => t.id === C.group) || (C.group.startsWith('t-') && !on.some((t) => t.id === C.group))) { C.group = 'all'; C.page = 0; } await loadClients(); toast('Tabs saved.');
    }, 'main')));
  document.activeElement?.blur();
}
// A MISMO 3.4 file of this client for LendingPad's Import button.
async function toLendingPad(r) {
  const d = await api('GET', `/clients/${r.id}/info`), f = d.form, name = [f.first, f.last].filter(Boolean).join(' ') || 'this client', num = (v) => Number(String(v || '').replace(/[$,\s]/g, '')) || 0, place = [f.address, f.city, [f.state, f.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const list = (o, label) => h('select', { 'aria-label': label }, h('option', { value: '' }, 'Choose'), Object.entries(o).map(([v, t]) => h('option', { value: v }, t)));
  const kind = list({ heloc: 'HELOC', cashout: 'Cash-out refinance' }, 'Type of loan'), lien = list({ FirstLien: 'First', SecondLien: 'Second' }, 'Lien'), use = list({ PrimaryResidence: 'Primary home', SecondHome: 'Second home', Investment: 'Investment property' }, 'How they use the home'), amount = h('input', { inputmode: 'numeric', placeholder: '250000', 'aria-label': 'New loan amount' }), here = h('input', { type: 'checkbox', checked: !!f.address });
  // A starting point you can change: a HELOC is the cash they want, a cash-out refinance also pays off the old loan.
  let typed = false; amount.addEventListener('input', () => { typed = true; });
  kind.addEventListener('change', () => { if (!kind.value) return; lien.value = kind.value === 'heloc' && num(f.loan) ? 'SecondLien' : 'FirstLien'; if (!typed) amount.value = num(f.cashOut) ? num(f.cashOut) + (kind.value === 'cashout' ? num(f.loan) : 0) : ''; });
  const make = btn('Create Mismo File', async () => {
    const x = await api('POST', `/clients/${r.id}/lendingpad`, { client: f, kind: kind.value, lien: lien.value, use: use.value, amount: amount.value, here: here.checked }), url = URL.createObjectURL(new Blob([x.xml], { type: 'application/xml' })), a = h('a', { href: url, download: x.name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    close(); const done = modal('Your Mismo file is ready', h('p', null, h('b', null, x.name), ' is in your Downloads folder.'), h('ol', { class: 'steps' }, ['In LendingPad, click Pipeline, then Import.', 'Set the type to Lead if it asks, and the format to MISMO 3.4.', 'Drag the file in and click Import. Do it once, or you will get two leads.', 'Open the new lead and check the details.'].map((t) => h('li', null, t))), h('p', { class: 'hint' }, 'The file has private client details, so delete it from Downloads when you are done.'), h('div', { class: 'row end' }, btn('OK', () => done(), 'main')));
  }, 'main');
  const close = modal(`Mismo file for ${name}`, d.lp_at && h('div', { class: 'msg' }, `You already made a file for them on ${when(d.lp_at)}. Importing again can make a second lead.`), h('p', null, 'PK makes a Mismo 3.4 file with these details. You import it in LendingPad.'),
    h('dl', { class: 'facts money' }, [['Current loan amount', money(f.loan)], ['Cash out amount', money(f.cashOut)], ['Home value', money(f.value)]].map(fact)), h('dl', { class: 'facts' }, [['Date of birth', birth(f.birthday)], ['Phone', f.phone], ['Email', f.email], ['Address', place]].map(fact)),
    h('div', { class: 'lpgrid' }, h('label', { class: 'f' }, 'Type of loan', kind), h('label', { class: 'f' }, 'New loan amount', amount), h('label', { class: 'f' }, 'Lien', lien), h('label', { class: 'f' }, 'How they use the home', use)),
    f.address && h('label', { class: 'c' }, here, h('span', null, 'This address is the home the loan is for.')),
    h('p', { class: 'hint' }, 'Credit score is left out, because the one here did not come from a credit report. Wrong details? Cancel, then Edit the client first.'),
    h('div', { class: 'row end' }, btn('Cancel', () => close()), make));
}
function askDelete(ids) {
  const who = plural(ids.length, 'person', 'people');
  const close = modal(`Delete ${who}?`, h('p', null, `This takes them off your PK list, so PK won't call them.`),
    h('div', { class: 'row end' }, btn('Cancel', () => close()), btn(`Delete ${who}`, async () => { await api('POST', '/clients/remove', { ids }); close(); if (ids.includes(clientBox?.id)) clientBox.close(); C.picked.clear(); C.undo = ids; C.page = 0; await loadClients(); }, 'danger')));
}
// Bring in a spreadsheet from any CRM: choose the file, check what each column is, add.
function addSheet() {
  const box = h('div'), file = h('input', { type: 'file', accept: '.csv,.txt,.tsv,text/csv,.xlsx' }); let body = null;
  const close = modal('Add a spreadsheet', box), win = [...document.querySelectorAll('.modal')].pop();
  const start = (err) => put(box, err && h('div', { class: 'msg' }, err), h('p', null, 'Export your leads from your CRM as an Excel or CSV file, then choose it here. It needs a column with phone numbers. Nothing is added until you check it.'), h('label', { class: 'f' }, 'Excel or CSV file', file), h('div', { class: 'row end' }, btn('Cancel', () => close())));
  file.addEventListener('change', async () => {
    const f = file.files[0]; if (!f) return; if (f.size > 15e6) return start('That file is too big. Keep it under 15 MB, or split it in two.');
    put(box, h('p', { class: 'hint' }, `Reading ${f.name}…`));
    try { body = /\.xlsx$/i.test(f.name) ? { file: (await b64(f)).split(',')[1] } : { text: await f.text() }; check(await api('POST', '/clients/csv/look', body), f.name); } catch (e) { file.value = ''; start(e.message); }
  });
  const check = (d, name) => {
    const picks = d.columns.map((c) => h('select', { 'aria-label': `What is ${c.name}?`, disabled: c.secret || d.coded, onchange: () => paint() }, Object.entries(d.fields).map(([k, t]) => h('option', { value: k, selected: k === c.guess }, t))));
    const note = h('div'), add = btn(`Add ${plural(d.rows, 'person', 'people')}`, async () => {
      const r = await api('POST', '/clients/csv', { ...body, map: picks.map((p) => p.value) }); S.ready = null; C.group = 'all'; C.page = 0; if (S.page === 'clients') await loadClients(); else if (S.page === 'dialer') views.dialer();
      put(box, h('div', { class: 'msg ok' }, summary(r)), h('div', { class: 'row end' }, btn('Add another file', () => { file.value = ''; start(); }), btn('Done', () => close(), 'main')));
    }, 'main');
    const paint = () => { const has = (k) => picks.some((p) => p.value === k), miss = !has('phone') && !d.coded; put(note, miss ? h('div', { class: 'msg' }, 'Pick which column is the phone number.') : !has('first') && !has('full') && !d.coded ? h('div', { class: 'msg' }, 'No name column is picked. You can still add them, but they will show as “No name”.') : null); add.disabled = miss; };
    win.classList.add('wide', 'top');
    put(box, h('p', null, h('b', null, name), ` has ${plural(d.rows, 'row')}. `, d.coded ? 'PK knows this kind of lead list, so there is nothing to set.' : 'Check that PK understood each column, and change any that are wrong.'),
      !d.coded && h('div', { class: 'card scroll', style: 'max-height:46vh;overflow:auto;margin-bottom:12px' }, h('table', null, h('tr', null, h('th', null, 'Column in your file'), h('th', null, 'Looks like'), h('th', null, 'Use it as')), d.columns.map((c, i) => h('tr', null, h('td', null, h('b', null, c.name)), h('td', { class: 'hint', style: 'max-width:240px;overflow-wrap:anywhere' }, c.secret ? 'Private number. PK never keeps these.' : c.sample || 'Empty'), h('td', null, picks[i]))))),
      h('p', { class: 'hint' }, 'People marked do not call go on your do not call list. Anyone whose number you already have is skipped.'), note,
      h('div', { class: 'row end' }, btn('Choose another file', () => { file.value = ''; win.classList.remove('wide', 'top'); start(); }), add));
    paint();
  };
  start();
}

// ---------- SMS blast ----------
const T = { message: null, key: '', open: null, file: null };
const EMOJI = '😀 😃 😊 😉 😎 🤩 🥳 😂 🙂 🤔 👋 👍 👏 🙌 🙏 💪 🤝 👉 👇 ✅ ⭐ 🌟 ✨ 🔥 🎉 🎊 🎁 ❤️ 💙 💚 🏠 🏡 🏦 🔑 🔨 🛠️ 🛋️ 💰 💵 💳 🧾 📈 📉 💡 📞 📱 💬 📧 📅 ⏰ ⏳ 📍 🚗 ✈️ 🎓 ☀️ 🍂 ❄️ 🎄 🎃 🦃 🇺🇸'.split(' ');
const b64 = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(new Error('That file could not be read.')); r.readAsDataURL(blob); });
// Phones and carriers drop big pictures, so photos are shrunk to a size that gets through.
async function shrink(file) {
  const img = new Image(), url = URL.createObjectURL(file);
  try { img.src = url; await img.decode(); } catch { throw new Error('That photo type will not open here. Save it as a JPG and try again.'); } finally { URL.revokeObjectURL(url); }
  for (const [side, q] of [[1600, 0.85], [1400, 0.75], [1100, 0.7], [900, 0.6], [640, 0.5]]) {
    const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight)), c = h('canvas', { width: Math.max(1, Math.round(img.naturalWidth * k)), height: Math.max(1, Math.round(img.naturalHeight * k)) }), x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
    const out = await new Promise((r) => c.toBlob(r, 'image/jpeg', q)); if (out && out.size <= 450e3) return out;
  }
  throw new Error('That photo is too big to text.');
}
// Get one photo or file ready to text. Hands back its ticket, and a small picture of it to show.
async function readyFile(f) {
  const pdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name), gif = f.type === 'image/gif'; if ((pdf || gif) && f.size > 1e6) throw new Error('That file is too big to text. Keep it under 1 MB.');
  const small = pdf || gif ? f : await shrink(f), url = await b64(small), r = await api('POST', '/sms/file', { name: f.name, data: url.slice(url.indexOf(',') + 1) });
  return { id: r.id, name: r.name, thumb: pdf ? null : url, big: r.size > 450e3 };
}
const emojiBox = (box) => h('div', { class: 'emoji', hidden: true, role: 'group', 'aria-label': 'Emoji' }, EMOJI.map((e) => h('button', { type: 'button', 'aria-label': 'Add ' + e, onclick: () => { if (box.disabled || box.value.length + e.length > box.maxLength) return; box.setRangeText(e, box.selectionStart, box.selectionEnd, 'end'); box.dispatchEvent(new Event('input')); box.focus(); } }, e)));
// A photo copied to the clipboard (a screenshot, or "Copy image" in a browser). Plain text pastes as usual.
const pasted = (e) => { const it = [...(e.clipboardData?.items || [])].find((x) => x.kind === 'file' && /^image\//.test(x.type)); const f = it?.getAsFile(); return f ? new File([f], f.name && f.name !== 'image.png' ? f.name : `Pasted photo ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/[^\w ]/g, '')}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type }) : null; };
// Quick replies: pick a saved text, add a new one, edit or delete, all in one little box. fill(text) puts it in the reply.
let quickList = null;
function quickBtn(box, first) {
  const b = btn('⚡ Quick replies', () => (pop.isConnected ? shut() : open()), 'small'), pop = h('div', { class: 'qrpop', role: 'dialog', 'aria-label': 'Quick replies' });
  const away = (e) => { if (!pop.contains(e.target) && e.target !== b && !e.target.closest?.('.modal')) shut(); }, key = (e) => { if (e.key === 'Escape') shut(); };
  const shut = () => { pop.remove(); document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', key); };
  const fill = (t) => { const v = first === null ? t : t.replace(/\{first\}/gi, first || 'there'); if (box.value.length + v.length > (box.maxLength > 0 ? box.maxLength : 1e4)) return toast('That is too long to add to this text.', true);
    box.value = box.value.trim() ? `${box.value.replace(/\s+$/, '')} ${v}` : v; box.dispatchEvent(new Event('input', { bubbles: true })); box.focus(); shut(); };
  const place = () => { const r = b.getBoundingClientRect(), w = Math.min(430, innerWidth - 16); pop.style.width = w + 'px'; pop.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
    const hgt = pop.offsetHeight; pop.style.top = (r.top - hgt - 8 > 8 ? r.top - hgt - 8 : Math.min(r.bottom + 8, innerHeight - hgt - 8)) + 'px'; };
  const form = (x) => { const name = h('input', { placeholder: 'Name, like "Ask for paystubs"', maxlength: 60, value: x?.name || '', 'aria-label': 'Quick reply name' }), text = h('textarea', { rows: 3, maxlength: 1000, placeholder: 'Hi {first}, …', 'aria-label': 'Quick reply text' }); text.value = x?.text || '';
    return h('div', { class: 'qrnew' }, h('b', null, x ? 'Edit quick reply' : '+ New quick reply'), name, text, h('div', { class: 'row', style: 'justify-content:space-between;align-items:center;gap:8px' }, h('span', { class: 'hint' }, '{first} fills in their first name'),
      h('div', { class: 'row', style: 'gap:6px' }, x && btn('Cancel', () => draw(), 'small'), btn('Save', async () => { const r = await api(x ? 'PUT' : 'POST', x ? `/quick/${x.id}` : '/quick', { name: name.value, text: text.value }); quickList = r.list; toast(x ? 'Saved.' : 'Quick reply added.'); draw(); }, 'small main')))); };
  const draw = (editing) => { put(pop, h('div', { class: 'qrhead' }, h('b', null, 'Quick replies'), h('span', { class: 'hint' }, 'Click one to put it in your reply')),
    h('div', { class: 'qrlist' }, quickList.length ? quickList.map((x) => editing === x.id ? form(x) : h('div', { class: 'qritem' },
      h('button', { type: 'button', class: 'qrpick', onclick: () => fill(x.text), title: x.text }, h('b', null, x.name), h('span', null, x.text)),
      btn('Edit', () => draw(x.id), 'small'), btn('✕', () => { const close = modal(`Delete "${x.name}"?`, h('p', null, 'This quick reply will be gone for good.'), h('div', { class: 'row end' }, btn('Cancel', () => close()), btn('Yes, delete', async () => { quickList = (await api('DELETE', `/quick/${x.id}`)).list; close(); draw(); }, 'danger'))); }, 'small del', { 'aria-label': `Delete ${x.name}` })))
      : h('p', { class: 'hint', style: 'padding:6px' }, 'No quick replies yet. Add your first one below.')),
    !editing && form(null)); place(); };
  const open = async () => { if (!quickList) quickList = (await api('GET', '/quick')).list; document.body.append(pop); draw(); setTimeout(() => { document.addEventListener('pointerdown', away, true); document.addEventListener('keydown', key); }, 0); };
  return b;
}
const filePick = () => h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/gif,application/pdf,.heic', hidden: true, 'aria-label': 'Photo or file' });
const TEXTED = { sent: ['Sent', 'live'], waiting: ['Waiting', ''], sending: ['Sending', 'warn'], failed: ['Not sent', 'bad'], unsure: ['Not confirmed', 'warn'], skipped: ['Skipped', ''] };
const BLASTS = { running: ['Sending', 'live'], paused: ['Paused', 'warn'], stopped: ['Stopped', ''], done: ['Done', ''] };
let smsT, smsReq = 0;
views.sms = async () => {
  T.message ??= 'Hi {first}, this is {me} with {company}. Are you still looking into using the equity in your home?';
  const d = await api('GET', '/sms'); if (S.page !== 'sms') return;
  const n = C.picked.size, ids = [...C.picked.keys()], box = h('textarea', { rows: 6, maxlength: 600, 'aria-label': 'Your message' }), ok = h('input', { type: 'checkbox' }); box.value = T.message;
  let twice = false; const info = h('div'), send = btn('Review and send', () => review(), 'main', { disabled: true }); let last = null, wait;
  const shown = (r) => [T.file && (T.file.thumb ? h('img', { class: 'pic', src: T.file.thumb, alt: T.file.name }) : h('div', { class: 'bubble', style: 'margin-bottom:6px' }, '📄 ' + T.file.name)), r.sample.text && h('div', { class: 'bubble' }, r.sample.text)];
  const pop = emojiBox(box), pick = filePick(), held = h('div');
  const drawFile = () => put(held, T.file && h('div', { class: 'row', style: 'margin-top:10px;gap:10px' }, T.file.thumb ? h('img', { class: 'mini', src: T.file.thumb, alt: '' }) : h('span', { style: 'font-size:26px' }, '📄'), h('div', { class: 'grow' }, h('b', null, T.file.name), h('div', { class: 'hint' }, T.file.big ? 'This is big for a text. Some phones may not get it, so test it on your own phone first.' : 'Goes out with every text.')), btn('Remove', () => { T.file = null; drawFile(); look(); }, 'small')));
  const attach = btn('📎 Photo or file', () => pick.click(), 'small');
  const addFile = tryDo(async (f) => {
    if (!f) return; attach.disabled = true; attach.textContent = 'Adding…';
    try {
      T.file = await readyFile(f); if (S.page === 'sms') { drawFile(); look(); }
    } finally { attach.disabled = false; attach.textContent = '📎 Photo or file'; }
  });
  pick.addEventListener('change', () => { const f = pick.files[0]; pick.value = ''; addFile(f); });
  box.addEventListener('paste', (e) => { const f = pasted(e); if (f) { e.preventDefault(); addFile(f); } });
  const look = async () => { const mine = ++smsReq; let r; try { r = await api('POST', '/sms/preview', { ids, message: box.value, file: !!T.file, again: twice }); } catch (e) { if (mine === smsReq) { last = null; send.disabled = true; put(info, h('div', { class: 'msg' }, e.message)); } return; }
    if (mine !== smsReq) return; last = r; send.disabled = !r.count || !r.sample;
    put(info, h('h2', null, 'What they will see'), r.sample ? [shown(r), h('p', { class: 'hint' }, `Shown for ${r.sample.name}. ${r.length} letters${r.parts > 1 ? `, so each one counts as ${r.parts} texts` : ''}.${r.fancy ? ' Emoji and special symbols make texts cost more.' : ''}${T.file ? ' Photos and files cost extra.' : ''}`)] : h('p', { class: 'hint' }, r.count ? 'Write your message to see it here.' : 'Nobody in this list can be texted.'),
      h('p', { style: 'margin:14px 0 0' }, h('b', null, `${plural(r.count, 'person', 'people')} will get it.`)), r.skipped.length > 0 && h('p', { class: 'hint', style: 'margin:4px 0 0' }, `Left out: ${r.skipped.map((x) => `${x.n} ${x.why}`).join(', ')}.`), r.twice && h('div', { style: 'margin-top:12px' }, btn('Text them again anyway', () => { twice = true; return look(); }), h('p', { class: 'hint', style: 'margin:8px 0 0' }, 'Handy for testing on your own phone. PK normally waits a day so nobody gets two blasts.')), r.later > 0 && h('p', { class: 'hint', style: 'margin:4px 0 0' }, `It is outside texting hours for ${r.later.toLocaleString()} of them right now. They wait until your calling hours open where they live.`)); };
  box.addEventListener('input', () => { T.message = box.value; send.disabled = true; clearTimeout(wait); wait = setTimeout(look, 350); });
  const add = (w) => btn(w[0], () => { box.setRangeText(`{${w[1]}}`, box.selectionStart, box.selectionEnd, 'end'); box.dispatchEvent(new Event('input')); box.focus(); }, 'small');
  const review = () => { const r = last, text = box.value; if (!r) return; ok.checked = false;
    const close = modal(`Text ${plural(r.count, 'person', 'people')}?`, shown(r), h('p', { class: 'hint', style: 'margin:8px 0 14px' }, `Each person sees their own name. Goes out from your Twilio numbers, and replies show up in Messages. About ${r.total.toLocaleString()} text ${r.total === 1 ? 'part' : 'parts'} in all; Twilio charges for each part${T.file ? ', and more for a photo or file' : ''}.`),
      r.later > 0 && h('div', { class: 'msg' }, r.later === r.count ? 'It is outside texting hours right now. These go out on their own when your calling hours open where they live.' : `${r.later.toLocaleString()} of them go out later, when your calling hours open where they live.`),
      h('label', { class: 'c' }, ok, h('span', null, 'These people agreed to get marketing texts from my company, and I can show proof.')),
      h('div', { class: 'row end' }, btn('Go back', () => close()), btn(`Send to ${plural(r.count, 'person', 'people')}`, async () => { await api('POST', '/sms/start', { ids, message: text, file: T.file?.id, again: twice, consent: ok.checked, count: r.count }); close(); C.picked.clear(); T.message = null; T.file = null; toast(r.later === r.count ? 'Saved. Waiting for texting hours.' : 'Your texts are on the way.'); await views.sms(); }, 'main'))); };
  put($main, heading('SMS Blast'), !d.can && h('div', { class: 'msg' }, 'Turn on a Twilio number on the Numbers page before you send texts.'), h('div', { id: 'smsnow' }),
    n ? h('div', { class: 'two' }, h('div', { class: 'card' }, h('div', { class: 'row', style: 'margin-bottom:12px' }, h('h2', { class: 'grow', style: 'margin:0' }, `Your message to ${plural(n, 'person', 'people')}`), btn('Change who', () => { location.hash = 'clients'; }, 'small')),
        h('div', { class: 'row', style: 'gap:6px;margin-bottom:8px' }, h('span', { class: 'hint' }, 'Fill in:'), [['First name', 'first'], ['City', 'city'], ['My name', 'me'], ['Company', 'company']].map(add)), box,
        h('div', { class: 'row', style: 'gap:6px;margin-top:8px' }, btn('😊 Emoji', (e) => { pop.hidden = !pop.hidden; }, 'small'), quickBtn(box, null), attach, pick), pop, held,
        h('div', { style: 'margin-top:14px' }, send)), h('div', { class: 'card' }, info))
      : h('div', { class: 'card wait' }, h('h2', null, 'Pick who to text'), h('p', null, 'Check people on the Clients tab, then press Text.'), btn('Go to Clients', () => { location.hash = 'clients'; }, 'main')),
    h('div', { class: 'card scroll', style: 'margin-top:14px' }, h('h2', null, 'Past blasts'), h('div', { id: 'smslist' })));
  T.key = ''; drawSms(d); drawFile(); if (n) look();
  clearInterval(smsT); smsT = setInterval(async () => { if (S.page !== 'sms') return clearInterval(smsT); try { const x = await api('GET', '/sms'); if (S.page === 'sms') drawSms(x); } catch {} }, 2500);
};
function drawSms(d) {
  const key = JSON.stringify(d.blasts), now = document.getElementById('smsnow'), list = document.getElementById('smslist'); if (!now || key === T.key) return; T.key = key;
  const b = d.blasts.find((x) => ['running', 'paused'].includes(x.state)), act = (t, w, c) => btn(t, async () => drawSms(await api('POST', '/sms/do/' + w)), c);
  const tally = (x) => Object.entries(x.n).filter(([k]) => k !== 'sending').map(([k, n]) => `${n.toLocaleString()} ${TEXTED[k][0].toLowerCase()}`).join(', ');
  put(now, b && h('div', { class: 'card', style: 'margin-bottom:14px' }, h('div', { class: 'row', style: 'margin-bottom:10px' }, h('h2', { class: 'grow', style: 'margin:0' }, b.state === 'paused' ? 'Paused' : b.asleep ? 'Waiting for texting hours' : 'Sending your texts'), b.asleep && b.total === 1 && btn('Send to my phone now', () => mineNow(b), 'main'), b.state === 'paused' ? act('Resume', 'resume', 'main') : act('Pause', 'pause'), act('Stop', 'stop', 'del')),
    b.note && h('div', { class: 'msg' }, b.note), h('div', { class: 'bar' }, h('i', { style: `width:${100 - ((b.n.waiting || 0) / b.total) * 100}%` })), h('p', { class: 'hint', style: 'margin:8px 0 0' }, tally(b) + '. You can leave this page.')));
  put(list, d.blasts.length ? h('table', null, h('tr', null, ['When', 'Message', 'Result', ''].map((t) => h('th', null, t))), d.blasts.map((x) => h('tr', null, h('td', { class: 'num' }, when(x.created_at)), h('td', { style: 'max-width:420px' }, x.message, x.file_name && h('span', { class: 'hint' }, '📎 ' + x.file_name)), h('td', null, x.asleep ? h('span', { class: 'pill warn' }, 'Waiting for texting hours') : h('span', { class: 'pill ' + BLASTS[x.state][1] }, BLASTS[x.state][0]), h('span', { class: 'hint' }, tally(x))), h('td', { style: 'text-align:right' }, btn('See people', () => smsPeople(x), 'small'))))) : h('p', { class: 'hint', style: 'margin:0' }, 'Nothing sent yet.'));
}
async function mineNow(b) {
  const [p] = await api('GET', '/sms/' + b.id);
  const close = modal('Is this your own phone?', h('p', null, `This goes to ${p.name ? p.name + ' at ' : ''}${tel(p.phone)} right away, even though it is outside texting hours. Only do this for a test to yourself, not a client.`),
    h('div', { class: 'row end' }, btn('Cancel', () => close()), btn('Yes, send it to me', async () => { drawSms(await api('POST', '/sms/do/mine')); close(); toast('Sending it now.'); }, 'main')));
}
async function smsPeople(b) {
  const rows = await api('GET', '/sms/' + b.id);
  const close = modal('Who got it', h('div', { class: 'scroll', style: 'max-height:60vh' }, h('table', null, rows.map((r) => h('tr', null, h('td', null, h('b', null, r.name || 'No name'), h('span', { class: 'hint num' }, tel(r.phone))), h('td', null, h('span', { class: 'pill ' + TEXTED[r.state][1] }, TEXTED[r.state][0]), r.why && h('span', { class: 'hint' }, cap(r.why))), h('td', { class: 'num' }, r.at ? when(r.at) : ''))))), h('div', { class: 'row end', style: 'margin-top:14px' }, btn('Close', () => close())));
}

// ---------- AI agent ----------
let aiT, tryDir = 'out';
const AIR = { booked: ['Booked a call', 'live'], transferred: ['Put through to you', 'live'], talked: ['Talked', 'blue'], 'do not call': ['Do not call', 'bad'], voicemail: ['Voicemail', ''], failed: ['Failed', 'bad'] };
views.agent = async () => {
  const a = await api('GET', '/ai'); if (S.page !== 'agent') return;
  const check = (v, p) => h('input', { type: 'checkbox', checked: v, ...p }), inn = check(a.inbound), out = check(a.outbound), tr = check(a.transfers), tk = check(a.takeover), si = check(a.sendInfo), ok = check(false), info = h('textarea', { rows: 8, maxlength: 900, 'aria-label': 'The text with your contact information' }, a.info);
  const voice = voicePick(a), tag = h('input', { value: a.tag }), max = h('input', { type: 'number', min: 1, max: 200, value: a.maxPerDay }), notes = h('textarea', { rows: 13, placeholder: 'Nothing here yet. Write what you do, the questions it should ask, in what order, and what to do at the end. For example: when to put people through, and when to book a call.' }, a.notes), about = h('input', { value: a.about, maxlength: 160, placeholder: 'life insurance' });
  const okRow = h('label', { class: 'c', hidden: !!a.confirmedAt }, ok, h('span', null, 'Everyone I give this tag signed or checked a form that agrees to sales calls from my company using an AI or artificial voice, and I can show proof.'));
  tag.addEventListener('input', () => { okRow.hidden = !!a.confirmedAt && tag.value.trim().toLowerCase() === a.tag.toLowerCase(); });
  put($main, heading('AI Agent', h('span', { id: 'ailive' }), btn('Save', async () => { await api('PUT', '/ai', { inbound: inn.checked, outbound: out.checked, takeover: tk.checked, voice: voice.value, transfers: tr.checked, tag: tag.value, maxPerDay: max.value, notes: notes.value, about: about.value, sendInfo: si.checked, info: info.value, confirm: ok.checked }); toast('Saved.'); views.agent(); }, 'main')),
    !a.ready && h('div', { class: 'msg' }, 'The AI agent needs a Claude key before it can talk. ', h('a', { href: '#settings' }, 'Connect Claude in Settings')), !a.notes.trim() && h('div', { class: 'msg' }, 'Its instructions are blank, so it stays off. Write them below before you turn anything on.'), h('div', { id: 'aierr' }),
    h('div', { class: 'two' },
      h('div', { class: 'card' }, h('h2', null, 'What it does'),
        h('label', { class: 'c' }, inn, h('span', null, h('b', null, 'Answer calls I miss'), h('span', { class: 'hint' }, 'Your phone rings first. You press 1 to take the call. If you don’t, the AI answers.'))),
        h('label', { class: 'c' }, out, h('span', null, h('b', null, 'Call people who gave written permission'), h('span', { class: 'hint' }, 'It calls each person once they have the tag below. It tries up to 3 times, a day apart, until they talk.'))),
        h('label', { class: 'c' }, tk, h('span', null, h('b', null, 'Take the second pickup when I’m on a call'), h('span', { class: 'hint' }, 'If another client answers while you’re talking, the AI introduces itself and works the lead. Only for people with the tag below. Everyone else hears the recorded message.'))),
        h('label', { class: 'c' }, tr, h('span', null, h('b', null, 'Put people through to me'), h('span', { class: 'hint' }, 'On second pickups, as soon as you finish your call. On its own calls, during your calling hours when you are not dialing.'))),
        h('label', { class: 'f' }, 'Voice', voice, h('small', null, 'Press “Call my phone” below to hear each one.')),
        h('div', { class: 'two', style: 'grid-template-columns:1fr 1fr;gap:0 14px' }, h('label', { class: 'f' }, 'Permission tag', tag), h('label', { class: 'f' }, 'Most calls per day', max)), okRow,
        h('p', { class: 'hint', id: 'aicount', style: 'margin:0' })),
      h('div', { class: 'card' }, h('h2', null, 'What it should know and do'), h('label', { class: 'f' }, 'What people asked about', about, h('small', null, 'Every call opens with: “You had asked about …. Are you still looking into that?” Only use this for people who really did ask.')), h('label', { class: 'f', style: 'margin:0' }, notes, h('small', null, 'It tells people it is an AI if they ask, and never claims to be a person. In Maine, California and Utah it says so in its opening. It never quotes prices, says anyone is approved, or asks for a social. Those rules can’t be turned off here.')))),
    h('div', { class: 'card', style: 'margin-top:14px' }, h('h2', null, 'Text them your contact info'),
      h('label', { class: 'c' }, si, h('span', null, h('b', null, 'Send this text'), h('span', { class: 'hint' }, 'It goes out when someone finishes the whole call with the AI or books a time, or right away if they ask for your information.'))),
      h('label', { class: 'f', style: 'margin:0' }, info, h('small', null, '{first} becomes their first name. {next} becomes the time they booked, or “I\'ll be following up with you soon.”'))),
    h('div', { class: 'card', style: 'margin-top:14px' }, h('div', { class: 'row', style: 'margin-bottom:12px' }, h('h2', { class: 'grow', style: 'margin:0' }, 'Try it'), h('div', { id: 'trybtns', class: 'row' })), h('div', { id: 'chat' })),
    h('div', { class: 'card scroll' }, h('h2', null, 'Its calls'), h('div', { id: 'aicalls' })));
  voice.dataset.voice = ''; S.ai = a; drawTry(null); drawAI(a);
  clearInterval(aiT); aiT = setInterval(async () => { if (S.page !== 'agent') return clearInterval(aiT); try { drawAI(await api('GET', '/ai')); } catch {} }, 4000);
};
let aiKey = '';
function drawAI(a) {
  const el = (i) => document.getElementById(i); if (!el('aicalls')) return;
  put(el('ailive'), a.live.length ? h('span', { class: 'pill live' }, a.live[0].on ? `Talking with ${a.live[0].name}` : `Calling ${a.live[0].name}`, a.live[0].on && btn(ear?.id === a.live[0].id ? 'Stop listening' : 'Listen', () => (ear?.id === a.live[0].id ? stopEar() : listen(a.live[0])), 'small', { style: 'margin-left:8px' })) : a.inbound || a.outbound || a.takeover ? h('span', { class: 'pill live' }, 'On') : h('span', { class: 'pill' }, 'Off'));
  put(el('aierr'), a.error && h('div', { class: 'msg' }, 'Last problem: ' + a.error));
  put(el('aicount'), `${plural(a.tagged, 'person has', 'people have')} this tag. ${a.eligible} can be called right now. ${plural(a.today, 'call')} made today.`);
  const key = JSON.stringify(a.calls); if (key === aiKey && el('aicalls').childNodes.length) return; aiKey = key;
  put(el('aicalls'), a.calls.length ? h('table', null, h('tr', null, ['When', 'Who', 'What happened', 'Summary', ''].map((t) => h('th', null, t))), a.calls.map((c) => { const [t, cls] = AIR[c.result] || [cap(c.result), '']; return h('tr', null, h('td', { class: 'num' }, when(c.started_at), h('span', { class: 'hint' }, c.dir === 'in' ? 'They called' : c.dir === 'test' ? 'Test call' : c.took_over ? 'Second pickup' : 'It called')), h('td', null, h('b', null, [c.first, c.last].filter(Boolean).join(' ') || c.details.full_name || 'Unknown'), h('span', { class: 'hint num' }, tel(c.phone))), h('td', null, h('span', { class: 'pill ' + cls }, t), c.callback_at && h('span', { class: 'hint' }, 'For ' + when(c.callback_at)), c.info_at ? h('span', { class: 'hint' }, 'Texted your contact info') : c.info_why && h('span', { class: 'hint' }, `Contact info not texted: ${c.info_why}`)), h('td', null, c.summary || ''), h('td', null, ['booked', 'transferred', 'talked', 'do not call'].includes(c.result) && btn('Open', () => openAI(c, a.labels), 'small'))); })) : h('p', { class: 'hint', style: 'margin:0' }, 'No calls yet.'));
}
const bubbles = (log) => log.map((l) => h('div', { class: 'say ' + l.who }, h('span', { class: 'hint' }, l.who === 'ai' ? 'AI' : 'Caller'), l.text));
async function openAI(c, labels) {
  const { transcript } = await api('GET', '/ai/calls/' + c.id), d = Object.entries(labels).filter(([k]) => c.details[k]);
  const close = modal([c.first, c.last].filter(Boolean).join(' ') || tel(c.phone), c.summary && h('p', null, c.summary), d.length > 0 && h('dl', { class: 'facts' }, d.map(([k, l]) => fact([l, c.details[k]]))), h('h2', null, 'What was said'), h('div', { class: 'chat' }, bubbles(transcript)), h('div', { class: 'row end', style: 'margin-top:14px' }, btn('Close', () => close())));
}
// The AI calls your own phone. It only talks after the code on this screen is typed in.
const voicePick = (a) => { const v = h('select', null, a.voices.map((x) => h('option', { value: x.id }, x.name))); v.value = a.voice; return v; };
function testCall(a) {
  const voice = voicePick({ ...a, voice: document.querySelector('[data-voice]')?.value || a.voice });
  const phone = h('input', { type: 'tel', placeholder: 'Your cell number' }), box = h('div'), close = modal('Hear it on your phone', box);
  try { phone.value = localStorage.getItem('testphone') || ''; } catch {}
  put(box, h('label', { class: 'f' }, 'Your own phone', phone), h('label', { class: 'f' }, 'Voice to try', voice), h('p', { class: 'hint' }, 'It calls you, so you can talk to it like a client would. This does not add your phone to your numbers or your clients.'),
    h('div', { class: 'row end', style: 'margin-top:14px' }, btn('Cancel', () => close()), btn('Call me', async () => {
      const { code } = await api('POST', '/ai/test-call', { phone: phone.value, voice: voice.value }); try { localStorage.setItem('testphone', phone.value); } catch {}
      put(box, h('p', null, `Calling ${phone.value}. Answer it, then type this code on the keypad:`), h('p', { class: 'num', style: 'font-size:44px;font-weight:700;letter-spacing:.12em;margin:8px 0 14px' }, code), h('p', { class: 'hint' }, 'Then talk to it like a client. When you hang up, the summary shows under “Its calls”.'), h('div', { class: 'row end' }, btn('Close', () => close())));
    }, 'main')));
  phone.focus();
}
function drawTry(t) {
  const start = (dir) => async () => { tryDir = dir; drawTry(await api('POST', '/ai/try', { start: true, dir })); };
  put(document.getElementById('trybtns'), btn('Call my phone', () => testCall(S.ai), 'small main'), btn(t ? 'Start over: it calls you' : 'It calls you', start('out'), 'small'), btn(t ? 'Start over: you call in' : 'You call in', start('in'), 'small'));
  if (!t) return put(document.getElementById('chat'), h('p', { class: 'hint', style: 'margin:0' }, 'Press “Call my phone” to hear it on your own cell. Or pretend to be a client by typing: nobody is called and nothing is saved.'));
  const box = h('input', { placeholder: 'Type what a client would say', 'aria-label': 'What the client says', onkeydown: (e) => { if (e.key === 'Enter') send.click(); } });
  const send = btn('Send', async () => { const text = box.value.trim(); if (!text) return; box.value = ''; list.append(...bubbles([{ who: 'them', text }])); list.scrollTop = 1e6; drawTry(await api('POST', '/ai/try', { text })); }, 'main');
  const list = h('div', { class: 'chat' }, bubbles(t.log));
  const did = [t.callback && `Would book a call for ${when(t.callback)}`, t.dnc && 'Would add them to Do not call', Object.keys(t.details).length && 'Saved details: ' + Object.values(t.details).join(', '), t.over === 'transfer' && 'Would ring your phone to put them through', t.over === 'end' && 'Hung up'].filter(Boolean);
  put(document.getElementById('chat'), list, did.length > 0 && h('div', { class: 'msg ok', style: 'margin:10px 0' }, did.join('. ') + '.'), !t.over && h('div', { class: 'row', style: 'margin-top:10px;flex-wrap:nowrap' }, box, send)); list.scrollTop = 1e6; if (!t.over) box.focus({ preventScroll: true });
}

// ---------- numbers ----------
views.numbers = async () => {
  const { numbers, coverage: v, byState } = await api('GET', '/numbers'); if (S.page !== 'numbers') return;
  const area = h('input', { placeholder: '586', inputmode: 'numeric', maxlength: 3, style: 'width:110px', 'aria-label': 'Area code' }), found = h('div');
  const search = async (a) => {
    area.value = a; const r = await api('GET', '/numbers/search/' + a);
    const price = r.price ? `${r.price.amount.toLocaleString([], { style: 'currency', currency: r.price.unit })} a month` : 'Twilio’s monthly price';
    put(found, r.found.length ? h('table', null, r.found.map((n) => h('tr', null, h('td', { class: 'num' }, tel(n.phone)), h('td', null, n.place), h('td', { style: 'text-align:right' }, btn('Buy', async () => { if (!confirm(`Buy ${tel(n.phone)}? Twilio will charge your account ${price} until you release it.`)) return; await api('POST', '/numbers/buy', { phone: n.phone, confirm: true }); toast('Number added and turned on.'); views.numbers(); }, 'small'))))) : h('p', { class: 'hint', style: 'margin-top:10px' }, `No ${a} numbers are for sale right now. Try a nearby area code.`));
  };
  put($main, heading('Numbers', btn('Use a number I already have', () => proveNumber()), btn('Refresh from Twilio', async () => { await api('POST', '/numbers/refresh'); views.numbers(); })),
    !S.settings.demo && !S.settings.links.twilio && !S.settings.links.signalwire && h('div', { class: 'msg' }, 'Connect Twilio before you add numbers. ', h('a', { href: '#settings' }, 'Go to Settings')),
    h('div', { class: 'two' },
      h('div', { class: 'card' }, h('h2', null, 'Your numbers'), numbers.length ? h('div', { class: 'scroll' }, h('table', null, h('tr', null, ['Use', 'Number', 'State', 'Calls today', ''].map((t) => h('th', null, t))), numbers.map((n) => h('tr', null,
        h('td', null, h('input', { type: 'checkbox', checked: n.enabled, 'aria-label': 'Use ' + tel(n.phone), onchange: async (e) => { const on = e.target.checked; if (on && !n.outside && !confirm(`Use ${tel(n.phone)} in the dialer? Calls to it will ring your own phone, and texts to it will show up in PK, instead of wherever they go now.`)) { e.target.checked = false; return; } try { await api('POST', '/numbers/toggle', { phone: n.phone, enabled: on }); } catch (x) { toast(x.message, true); } views.numbers(); } })),
        h('td', { class: 'num' }, tel(n.phone), n.outside && h('span', { class: 'hint' }, 'Not from Twilio. Calls only, no texts')), h('td', null, n.state || ''), h('td', { class: 'num' }, n.today), h('td', null, n.main ? h('span', { class: 'pill blue' }, 'Main') : n.enabled && btn('Make main', async () => { await api('POST', '/numbers/main', { phone: n.phone }); views.numbers(); }, 'link')))))) : h('p', { class: 'hint' }, 'Search for an area code to buy a local number, or press Refresh from Twilio if your account already has some.'),
        h('p', { class: 'hint', style: 'margin:12px 0 0' }, 'Each person sees a number with their own area code. If you don’t have one, they see one from their state, then your main number. Call-backs ring your phone. Call-backs to a number marked “Not from Twilio” go wherever that number normally rings.')),
      h('div', { class: 'card' }, h('h2', null, 'Get a local number'), h('div', { class: 'row' }, area, btn('Search', () => search(area.value), 'main')), found,
        v.total > 0 && [h('h2', { style: 'margin-top:22px' }, `${Math.round((v.covered / v.total) * 100)}% of your people have a matching area code`), h('div', { class: 'bar', style: 'margin-bottom:12px' }, h('i', { style: `width:${(v.covered / v.total) * 100}%` })),
          v.missing.length > 0 && h('table', null, h('tr', null, ['Area code you’re missing', 'People', ''].map((t) => h('th', null, t))), v.missing.map((m) => h('tr', null, h('td', null, `${m.area} ${m.state || ''}`), h('td', { class: 'num' }, m.people), h('td', { style: 'text-align:right' }, btn('Find one', () => search(m.area), 'small')))))])),
    byState.length > 0 && stateCard(byState));
};
const N = { off: new Set() };
// One popular local number per state: untick what you don't want, then buy the rest together.
function stateCard(list) {
  const need = list.filter((s) => !s.have), sum = h('div', { class: 'grow' }), boxes = []; let price = null;
  const chosen = () => need.filter((s) => !N.off.has(s.state)), usd = (n) => n.toLocaleString('en-US', { style: 'currency', currency: price?.unit || 'USD' });
  const cost = (n) => (price ? `${usd(n * price.amount)} a month` : 'Twilio’s monthly price for each');
  const buy = btn('', async () => reviewStates(chosen(), () => price, cost), 'main');
  const all = h('input', { type: 'checkbox', 'aria-label': 'Every state', onchange: (e) => { need.forEach((s) => (e.target.checked ? N.off.delete(s.state) : N.off.add(s.state))); paint(); } });
  const paint = () => { const n = chosen().length; boxes.forEach(([b, s]) => (b.checked = !N.off.has(s.state))); all.checked = n === need.length; put(sum, h('b', null, plural(n, 'state')), n ? ` · ${cost(n)}` : ''); buy.textContent = 'Review and buy'; buy.disabled = !n; };
  paint(); api('GET', '/numbers/price').then((r) => { price = r.price; paint(); }).catch(() => {});
  return h('div', { class: 'card', style: 'margin-top:14px' }, h('h2', null, 'One local number per state'), h('p', { class: 'hint' }, 'The most popular area code among your people in each state. Uncheck any state where you aren’t licensed.'),
    need.length > 0 && h('div', { class: 'row', style: 'margin:12px 0' }, sum, buy),
    h('div', { class: 'scroll' }, h('table', null, h('tr', null, h('th', null, need.length > 0 && all), ['State', 'Area code', 'People', ''].map((t) => h('th', null, t))), list.map((s) => {
      const b = !s.have && h('input', { type: 'checkbox', 'aria-label': s.state, onchange: (e) => { e.target.checked ? N.off.delete(s.state) : N.off.add(s.state); paint(); } }); if (b) { b.checked = !N.off.has(s.state); boxes.push([b, s]); }
      return h('tr', null, h('td', null, b), h('td', null, h('b', null, s.state)), h('td', { class: 'num' }, s.have ? s.have.slice(2, 5) : s.areas[0]), h('td', { class: 'num' }, s.people.toLocaleString()), h('td', null, s.have && h('span', { class: 'pill live' }, 'You have one')));
    }))));
}
async function reviewStates(list, price, cost) {
  const box = h('div'); let on = true; const close = modal('Review your new numbers', box), shut = () => { on = false; close(); if (S.page === 'numbers') views.numbers(); };
  const got = [], none = [];
  for (const [i, s] of list.entries()) {
    put(box, h('p', null, `Finding a number for each state: ${i + 1} of ${list.length}…`), h('div', { class: 'row end' }, btn('Cancel', shut)));
    let n; try { n = await api('POST', '/numbers/pick', { areas: s.areas }); } catch (e) { if (!on) return; return put(box, h('div', { class: 'msg' }, `Could not search Twilio: ${e.message}`), h('div', { class: 'row end' }, btn('Close', shut))); }
    if (!on || !box.isConnected) return;
    n.phone ? got.push({ ...s, ...n }) : none.push(s.state);
  }
  const missed = none.length > 0 && h('div', { class: 'msg' }, `Nothing for sale right now in ${none.join(', ')}. Try those again another day.`);
  if (!got.length) return put(box, missed, h('div', { class: 'row end' }, btn('Close', shut)));
  put(box, missed, h('div', { class: 'scroll', style: 'max-height:46vh;overflow:auto' }, h('table', null, got.map((n) => h('tr', null, h('td', null, h('b', null, n.state)), h('td', { class: 'num' }, tel(n.phone)), h('td', null, n.place))))),
    h('p', { style: 'margin-top:14px' }, h('b', null, `${plural(got.length, 'number')} · ${cost(got.length)}`), '. Twilio charges your account now, and every month until you release them.'),
    h('div', { class: 'row end' }, btn('Cancel', shut), btn(`Buy ${plural(got.length, 'number')}`, async () => {
      let done = 0;
      for (const n of got) {
        put(box, h('p', null, `Buying ${done + 1} of ${got.length}. Please keep this page open.`));
        try { await api('POST', '/numbers/buy', { phone: n.phone, confirm: true }); done++; }
        catch (e) { return put(box, h('div', { class: 'msg' }, `Bought ${done} of ${got.length}, then stopped at ${n.state}: ${e.message}`), h('div', { class: 'row end' }, btn('Close', shut))); }
      }
      put(box, h('div', { class: 'msg ok' }, `Done. ${plural(done, 'number')} added and turned on.`), h('div', { class: 'row end' }, btn('Close', shut, 'main')));
    }, 'main')));
}

// Prove a number from another service is yours: Twilio calls it, you type a code.
function proveNumber() {
  const phone = h('input', { type: 'tel', placeholder: '949-555-0100', value: '' }), box = h('div'); let on = true;
  const close = modal('Use a number you already have', box), shut = () => { on = false; close(); };
  const finish = () => { shut(); toast('Done. This is now your main number.'); if (S.page === 'numbers') views.numbers(); };
  const check = async () => (await api('POST', '/numbers/proven', { phone: phone.value })).done;
  put(box, h('p', null, 'Any number that can take a call works. It becomes your main number, the one people see when you don’t have a local one for them. It is for calls only: texts need a number from Twilio.'), h('label', { class: 'f' }, 'Phone number', phone),
    h('div', { class: 'row end' }, btn('Cancel', shut), btn('Call me with the code', async () => {
      const r = await api('POST', '/numbers/prove', { phone: phone.value });
      if (r.done) { if (await check()) return finish(); throw new Error('Could not turn that number on.'); }
      if (r.ask) {
        const code = h('input', { inputmode: 'numeric', autocomplete: 'one-time-code', placeholder: '123456', style: 'font-size:26px;letter-spacing:.15em' });
        put(box, h('p', null, `SignalWire is calling ${phone.value} now. Answer it and listen for the code. Then type it here:`), h('label', { class: 'f' }, 'Code from the call', code),
          h('div', { class: 'row end' }, btn('Cancel', shut), btn('Turn it on', async () => { await api('POST', '/numbers/code', { phone: phone.value, id: r.id, code: code.value }); finish(); }, 'main')));
        return code.focus();
      }
      put(box, h('p', null, `Twilio is calling ${phone.value} now. Answer it, and type this code on the keypad:`), h('p', { style: 'font-size:44px;font-weight:700;letter-spacing:.12em;margin:8px 0 14px', class: 'num' }, r.code), h('p', { class: 'hint', id: 'proving' }, 'Waiting for the code…'), h('div', { class: 'row end' }, btn('Cancel', shut)));
      for (let i = 0; i < 40 && on; i++) { await new Promise((ok) => setTimeout(ok, 4000)); if (on && await check()) return finish(); }
      if (on) put(box, h('div', { class: 'msg' }, 'The code was not entered in time. Close this and try again.'), h('div', { class: 'row end' }, btn('Close', shut)));
    }, 'main')));
  phone.focus();
}

// ---------- history / stats / dnc / settings ----------
// Every dialing session, how far you got, and a button to finish it.
const spell = (ms) => { const m = Math.round(ms / 6e4); return m < 1 ? 'Under a minute' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}`; };
const whenDay = (t) => { const d = new Date(t), n = new Date(), y = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1), at = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); return d.toDateString() === n.toDateString() ? `Today, ${at}` : d.toDateString() === y.toDateString() ? `Yesterday, ${at}` : when(t); };
const sessionList = (list) => h('div', { class: 'card scroll' }, list.length ? h('table', null, h('tr', null, ['When', 'Who you called', 'Progress', 'What happened', ''].map((t) => h('th', null, t))), list.map((s) => h('tr', null,
  h('td', { class: 'num' }, whenDay(s.at), h('span', { class: 'hint' }, spell(s.ms) + (s.resumed ? `, resumed ${whenDay(s.resumed).replace(/^[TY]/, (c) => c.toLowerCase())}` : ''))), h('td', null, h('b', null, s.label)),
  h('td', { style: 'min-width:190px' }, h('div', { class: 'num', style: 'margin-bottom:6px' }, `${s.called.toLocaleString()} of ${s.total.toLocaleString()} called`), h('div', { class: 'bar' }, h('i', { style: `width:${s.total ? s.called / s.total * 100 : 0}%` }))),
  h('td', null, plural(s.talks, 'conversation'), h('span', { class: 'hint' }, [s.appointment && `${s.appointment} appointment${s.appointment > 1 ? 's' : ''} set`, s.interested && `${s.interested} interested`, s.callback && `${s.callback} follow up`].filter(Boolean).join(', '))),
  h('td', { style: 'text-align:right;white-space:nowrap' }, s.live ? h('span', { class: 'pill live' }, 'On now') : s.left ? btn(`Resume ${s.left.toLocaleString()} left`, () => askResume(s.id), 'main') : [h('span', { class: 'pill' }, 'Finished'), s.called < s.total && h('span', { class: 'hint' }, `${(s.total - s.called).toLocaleString()} left out`)])))) : h('p', { class: 'hint', style: 'margin:0' }, 'No sessions yet. Each time you dial a list, it shows up here, and you can finish it later if you stop early.'));
const LEFTOUT = { dnc: 'on do not call or opted out', since: 'already called since then', bad: 'with a bad number', alone: 'on your leave-alone list', state: 'in a state you are not licensed in', gone: 'deleted' };
async function askResume(id) {
  const p = await api('POST', `/sessions/${id}/check`, {}), out = Object.entries(p.out).filter(([, n]) => n), n = out.reduce((a, [, x]) => a + x, 0); if (!p.left) { toast('Nobody is left to call in this session.', true); return views.history('sessions'); }
  const close = modal('Resume this session?', h('p', null, h('b', null, plural(p.left, 'person', 'people')), ` ${p.left === 1 ? 'is' : 'are'} left to call. You already called ${p.called.toLocaleString()} of ${p.total.toLocaleString()}.`),
    n > 0 && h('div', { class: 'leftout' }, h('b', null, `Left out for you: ${n.toLocaleString()}`), out.map(([k, x]) => h('span', { class: 'hint' }, `${x.toLocaleString()} ${LEFTOUT[k]}`))),
    h('div', { class: 'row end' }, btn('Cancel', () => close()), btn('Resume calling', async () => {
      const { on } = await api('GET', '/ready'); let via = 'phone'; try { via = localStorage.getItem('via') || 'phone'; } catch {} if (S.settings.demo) via = 'phone'; else if (on.includes(S.settings.agentPhone)) via = 'browser'; // a number clients see can't also be the phone PK rings
      audio ||= new AudioContext(); audio.resume(); if (via === 'browser') await readyBrowser();
      const v = await api('POST', `/sessions/${id}/resume`, { via }); close(); location.hash = 'dialer';
      if (via === 'browser') await joinBrowser(v.session.id).catch(async (e) => { await api('POST', '/session/end-now'); throw e; });
    }, 'main')));
}
const CALLS = { all: 'All calls', hot: 'Interested or gave info', missed: 'Voicemail and no answer', stop: 'Do not call', talked: 'Conversations', in: 'Called you', sessions: 'Sessions' };
const NOCALLS = { all: 'No calls yet.', hot: 'Nobody here yet. People show up when you pick Appointment set, Interested or Follow up after a call, when you write notes, or when they give your AI Agent details.', missed: 'Nobody here yet.', stop: 'Nobody you called has opted out.', talked: 'No conversations yet.', in: 'Nobody has called you back yet.' };
views.history = async (show = S.calls || 'all') => {
  S.calls = show; S.callsSince ||= 'all';
  const since = S.callsSince, today = new Date(); today.setHours(0, 0, 0, 0);
  const from = { today: today.getTime(), 7: today.getTime() - 6 * 864e5, 30: today.getTime() - 29 * 864e5 }[since] || 0;
  const d = await api('GET', `/history?show=${show}&from=${from}`); if (S.page !== 'history' || S.calls !== show || S.callsSince !== since) return;
  const when2 = h('div', { class: 'crmseg hsince', role: 'group', 'aria-label': 'When' }, [['today', 'Today'], ['7', '7 days'], ['30', '30 days'], ['all', 'All time']].map(([k, t]) => h('button', { type: 'button', class: since === k ? 'on' : '', 'aria-pressed': String(since === k), onclick: tryDo(() => { S.callsSince = k; return views.history(show); }) }, t)));
  const pill = (c) => { if (c.disposition === 'dnc' || c.result === 'do not call') return ['Do not call', 'bad']; if (c.ai && AIR[c.result]) return AIR[c.result]; const cls = { appointment: 'live', interested: 'live', callback: 'blue', not_interested: '', wrong_number: '', voicemail: '' }[c.disposition]; return [label(c.disposition) || { abandoned: 'Dropped', practice: 'Practice' }[c.result] || cap(c.result || 'In progress'), cls ?? ({ talked: 'live', abandoned: 'bad', 'called back': 'blue' }[c.result] || '')]; };
  const name = (c) => { const n = [c.first, c.last].filter(Boolean).join(' '); return !n || /^[+\d\s()-]+$/.test(n) ? 'Unknown' : n; };
  put($main, heading('Call history', show !== 'sessions' && when2, btn('Download all', () => { location.href = '/api/history.csv'; })),
    h('div', { class: 'tabs', role: 'group', 'aria-label': 'Sections' }, Object.entries(CALLS).map(([k, t]) => h('button', { type: 'button', class: k === show ? 'on' : '', 'aria-pressed': String(k === show), onclick: tryDo(() => views.history(k)) }, t, h('span', null, d.counts[k].toLocaleString())))),
    show === 'sessions' ? sessionList(d.sessions) : h('div', { class: 'card scroll' }, d.rows.length ? h('table', null, h('tr', null, ['When', 'Who', 'Phone', 'They saw', 'Result', 'Notes'].map((t) => h('th', null, t))),
      d.rows.map((c) => { const [t, cls] = pill(c); return h('tr', null, h('td', { class: 'num' }, when(c.started_at), c.ai === 1 && h('span', { class: 'hint' }, 'AI Agent')), h('td', null, name(c)), h('td', { class: 'num' }, tel(c.phone)), h('td', { class: 'num' }, tel(c.from_num)), h('td', null, h('span', { class: 'pill ' + cls }, t)), h('td', { style: 'white-space:pre-wrap;max-width:380px' }, c.notes || '')); }))
      : h('p', { class: 'hint', style: 'margin:0' }, NOCALLS[show])));
};
views.stats = async (days = 7) => {
  const t = await api('GET', '/stats?days=' + days); if (S.page !== 'stats') return;
  const f = h('select', { style: 'width:auto', 'aria-label': 'Time range', onchange: (e) => views.stats(+e.target.value) }, [[1, 'Today'], [7, 'Last 7 days'], [30, 'Last 30 days']].map(([v, x]) => h('option', { value: v }, x))); f.value = days;
  const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : 'No calls'); const max = Math.max(1, ...t.outcomes.map((o) => o.n));
  const tile = (n, l) => h('div', { class: 'tile' }, h('strong', null, n), h('span', null, l));
  put($main, heading('Stats', f), h('div', { class: 'tiles' }, tile(t.dials.toLocaleString(), 'Calls made'), tile(t.talks.toLocaleString(), 'Conversations'), tile(t.appointments.toLocaleString(), 'Appointments'), tile(clock(t.talks ? t.talkMs / t.talks : 0), 'Average talk time'), tile(t.voicemail.toLocaleString(), 'Voicemails skipped'), t.ai > 0 && tile(t.ai.toLocaleString(), 'Taken by AI Agent'), tile(t.dropped.toLocaleString(), 'Dropped')),
    h('div', { class: 'two' }, h('div', { class: 'card' }, h('h2', null, 'Outcomes'), t.outcomes.length ? t.outcomes.map((o) => h('div', { style: 'margin-bottom:12px' }, h('div', { class: 'row' }, h('span', { class: 'grow' }, o.label), h('b', null, o.n)), h('div', { class: 'bar' }, h('i', { style: `width:${(o.n / max) * 100}%` })))) : h('p', { class: 'hint' }, 'Outcomes show up after your first conversation.')),
      h('div', { class: 'card' }, h('h2', null, 'Does a local number help?'), h('table', null, h('tr', null, ['They saw', 'Calls', 'Picked up'].map((x) => h('th', null, x))), [['Their own area code', t.match.local], ['Another area code', t.match.other]].map(([l, m]) => h('tr', null, h('td', null, l), h('td', { class: 'num' }, m[0]), h('td', { class: 'num' }, pct(m[1], m[0]))))))));
};
views.dnc = async () => {
  const d = await api('GET', '/dnc'); if (S.page !== 'dnc') return; const t = h('textarea', { rows: 5, placeholder: '586-555-0134' });
  put($main, heading('Do not call'), h('div', { class: 'two' }, h('div', { class: 'card' }, h('h2', null, 'Add numbers'), h('label', { class: 'f' }, 'One per line', t), btn('Add to list', async () => { const r = await api('POST', '/dnc', { text: t.value }); toast(`${plural(r.added, 'number')} blocked.` + (r.bad ? ` ${r.bad} did not look right.` : '')); views.dnc(); }, 'main')),
    h('div', { class: 'card' }, h('h2', null, `${plural(d.count, 'number')} will never be called`), h('table', null, d.recent.map((x) => h('tr', null, h('td', { class: 'num' }, tel(x.phone)), h('td', null, cap(x.source)), h('td', { class: 'num' }, when(x.at))))))));
};
// Your Twilio and Claude connections.
const LINKS = { twilio: ['Twilio', 'Your calls and texts', ['Sign in at twilio.com.', 'On the home page, copy the Account SID and the Auth Token.', 'After it connects, go to Numbers to buy a number or bring in ones you have.'], 'A Twilio trial account can only call and text phones you verified there. Upgrade it before you call clients.'],
  signalwire: ['SignalWire', 'Your calls and texts, instead of Twilio', ['In SignalWire, open API in the left menu.', 'Copy your Space URL, Project ID, API Token and Signing Key.'], 'Your old phone numbers come off the list; get new ones on the Numbers page.'],
  claude: ['Claude', 'Your AI Agent and AI Assist', ['Sign in at platform.claude.com and add a payment card.', 'Create an API key and copy it. It starts with sk-ant-.'], 'Optional. The dialer, texting and CRM work without it.'] };
function linkCard(s) {
  const row = (k) => { const [name, what] = LINKS[k], on = s.links[k], say = on ? (k === 'twilio' ? `Connected, ends in ${on}` : k === 'signalwire' ? `Connected: ${on}` : 'Connected') : 'Not connected';
    return h('div', { class: 'vmset' }, h('div', { class: 'grow' }, h('b', null, name), ' ', h('span', { class: 'pill' + (on ? ' live' : '') }, say), h('span', { class: 'hint' }, what + '.')), btn(on ? 'Change' : 'Connect', () => openLink(k), on ? '' : 'main', { disabled: s.demo })); };
  return h('div', { class: 'card', id: 'links', style: 'margin-bottom:14px' }, h('h2', null, 'Connections'),
    s.demo && h('div', { class: 'msg' }, 'Practice mode is on, so real accounts can’t be connected here. Turn it off in Railway (remove the DEMO variable) and these buttons work.'),
    ['twilio', ...(s.links.signalwire ? ['signalwire'] : []), 'claude'].map(row), h('p', { class: 'hint', style: 'margin:10px 0 0' }, 'Each key is checked before it is saved, kept in PK’s own storage, and never shown again.'));
}
function openLink(k) {
  const sw = k === 'signalwire', [name, , steps, more] = LINKS[k], sid = (k === 'twilio' || sw) && h('input', { autocomplete: 'off', placeholder: sw ? '1a2b3c4d-…' : 'AC…' }), key = h('input', { type: 'password', autocomplete: 'off' });
  const space = sw && h('input', { autocomplete: 'off', placeholder: 'yourname.signalwire.com' }), signing = sw && h('input', { type: 'password', autocomplete: 'off' });
  const close = modal(`Connect ${name}`, h('ol', { class: 'steps' }, steps.map((t) => h('li', null, t))), h('p', { class: 'hint' }, more), space && h('label', { class: 'f' }, 'Space URL', space), sid && h('label', { class: 'f' }, sw ? 'Project ID' : 'Account SID', sid), h('label', { class: 'f' }, k === 'twilio' ? 'Auth Token' : sw ? 'API Token' : `${name} key`, key), signing && h('label', { class: 'f' }, 'Signing Key', signing),
    sw && h('p', { class: 'hint' }, 'With SignalWire, the dialer works, and the AI still answers second pickups and missed calls (it takes a message). Taking calls on this computer and AI calls on its own need Twilio.'), h('div', { class: 'row end' }, btn('Cancel', () => close()), btn('Connect', async () => {
    await api('PUT', '/links', { what: k, key: key.value, sid: sid ? sid.value : undefined, space: space ? space.value : undefined, signing: signing ? signing.value : undefined }); close(); toast(`${name} is connected. PK is restarting…`);
    for (let i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 1500)); if (i && (await fetch('/health', { cache: 'no-store' }).catch(() => null))?.ok) return location.reload(); }
  }, 'main')));
}
views.settings = async () => {
  const s = S.settings = await api('GET', '/settings'); if (S.page !== 'settings') return;
  const i = (v, p) => h('input', { value: v ?? '', ...p }), name = i(s.agentName), co = i(s.company), ph = i(tel(s.agentPhone), { type: 'tel' }), st = i(s.states.join(', '), { placeholder: 'MI, OH' });
  const hr = (v) => { const e = h('select', null, Array.from({ length: 14 }, (_, k) => k + 8).map((n) => h('option', { value: n }, `${n % 12 || 12} ${n < 12 ? 'AM' : 'PM'}`))); e.value = v; return e; };
  const a = hr(s.hours.start), b = hr(s.hours.end), su = h('input', { type: 'checkbox', checked: s.hours.sunday }),
    lines = h('select', null, [1, 2, 3, 4, 5].map((n) => h('option', { value: n }, n === 1 ? '1 (one at a time)' : `${n} at once`))), script = h('textarea', { rows: 8, placeholder: 'Nothing here yet. Write what you want to read on each call.' }, s.script), tries = i(s.max_attempts, { type: 'number', min: 1, max: 12 }), gap = i(s.retry_hours, { type: 'number', min: 4, max: 720 });
  lines.value = s.lines;
  const same = (v) => v.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const ticks = (kind) => s.choices[kind].map((v) => h('label', { class: 'c', style: 'margin:0 0 6px' }, h('input', { type: 'checkbox', checked: s.skip[kind].map(same).includes(same(v)), 'data-kind': kind, 'data-v': v }), v));
  const leave = h('div', { class: 'ticks' }, s.choices.stages.length > 0 && [h('b', null, 'Pipeline stages'), ticks('stages')], s.choices.tags.length > 0 && [h('b', null, 'Tags'), ticks('tags')], !s.choices.stages.length && !s.choices.tags.length && h('p', { class: 'hint' }, 'Your pipeline stages and tags show up here.'));
  const left = (kind) => [...leave.querySelectorAll(`[data-kind=${kind}]`)].filter((x) => x.checked).map((x) => x.dataset.v);
  put($main, heading('Settings'), linkCard(s), h('div', { class: 'two' },
    h('div', { class: 'card' }, h('h2', null, 'Script'), h('label', { class: 'f' }, 'What you see on each call', script, h('small', null, 'These fill in by themselves: {first} {city} {me} {company}'))),
    h('div', { class: 'card' }, h('h2', null, 'Dialing'), h('div', { class: 'srow', style: 'padding-top:0;border-top:0;margin-bottom:12px' }, h('div', null, h('b', null, 'Sound when a client picks up'), h('div', { class: 'hint' }, 'A short chime when someone gets on the line. Just on this computer.')), h('button', { type: 'button', role: 'switch', class: 'cs', 'aria-label': 'Sound when a client picks up', 'aria-checked': String((() => { try { return localStorage.getItem('dialSound') !== 'no'; } catch { return true; } })()), onclick: (e) => { const b = e.currentTarget, on = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', String(on)); try { localStorage.setItem('dialSound', on ? 'yes' : 'no'); } catch {} if (on) pickupSound(); } }, h('i'))), h('label', { class: 'f' }, 'How many to call at once', lines, h('small', null, 'More lines is faster, but more people pick up while you are busy. 3 is a good place to start. The legal limit is 3 dropped calls per 100 people who answer, over 30 days. If you reach it, PK dials 1 at a time until there is room again.')), h('div', { class: 'two', style: 'grid-template-columns:1fr 1fr;gap:0 14px' }, h('label', { class: 'f' }, 'Most tries per person', tries), h('label', { class: 'f' }, 'Hours between tries', gap)))),
    h('div', { class: 'two', style: 'margin-top:14px' },
    h('div', { class: 'card' }, h('h2', null, 'Never dial these people'), h('p', { class: 'hint' }, 'Tick anything that means "leave them alone", like people you are already working with.'), leave),
    h('div', { class: 'card' }, h('h2', null, 'You'), h('label', { class: 'f' }, 'Your name', name), h('label', { class: 'f' }, 'Company', co, h('small', null, 'Said in the recorded message if someone picks up while you are busy.')), h('label', { class: 'f' }, 'Your phone', ph, h('small', null, 'The dialer rings this phone, and call-backs go here.'))),
    h('div', { class: 'card' }, h('h2', null, 'Calling rules'), h('div', { class: 'two', style: 'grid-template-columns:1fr 1fr;gap:0 14px' }, h('label', { class: 'f' }, 'Start', a), h('label', { class: 'f' }, 'Stop', b)), h('p', { class: 'hint' }, 'In each person’s own time zone. Federal rules allow 8 AM to 9 PM; some states are stricter.'), h('label', { class: 'c' }, su, 'Call on Sundays'),
      h('label', { class: 'f' }, 'Only call these states', st, h('small', null, 'The states where you are licensed. Leave blank for all.')))),
    h('div', { style: 'margin-top:14px' }, btn('Save settings', async () => { S.settings = await api('PUT', '/settings', { agentName: name.value, company: co.value, agentPhone: ph.value, hours: { start: a.value, end: b.value, sunday: su.checked }, states: st.value, lines: lines.value, script: script.value, max_attempts: tries.value, retry_hours: gap.value, skip: { tags: left('tags'), stages: left('stages') } }); toast('Saved.'); }, 'main')));
};
// ---------- add a client ----------
const STATES = 'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
// The boxes for one client, used to add and to edit.
function clientForm(v = {}) {
  const el = {}, box = (k, name, p = {}) => h('label', { class: 'f' }, name, el[k] = h('input', { autocomplete: 'off', ...p })), cash = (k, name) => box(k, name, { inputmode: 'decimal', placeholder: '$' });
  const state = el.state = h('select', null, h('option', { value: '' }, 'Pick one'), STATES.map((s) => h('option', { value: s }, s))), warn = h('small', { hidden: true }, 'This state is not on your licensed list, so PK won’t call or text them.');
  state.addEventListener('change', () => { const ok = S.settings.states; warn.hidden = !state.value || !ok?.length || ok.includes(state.value); });
  const boxes = [
      h('h2', null, 'Person'), h('div', { class: 'grid2' }, box('first', 'First name (required)', { required: true, maxlength: 50 }), box('last', 'Last name', { maxlength: 50 }), box('phone', 'Phone number', { type: 'tel', placeholder: '586-555-0134' }), box('email', 'Email', { type: 'email' }), box('birthday', 'Date of birth', { type: 'date', min: '1900-01-01', max: new Date().toISOString().slice(0, 10) })),
      h('h2', { style: 'margin-top:8px' }, 'Loan'), h('div', { class: 'grid2' }, cash('loan', 'Current loan amount'), cash('cashOut', 'Cash out amount'), cash('value', 'Estimated value')),
      h('h2', { style: 'margin-top:8px' }, 'Home'), h('div', { class: 'grid2' }, h('div', { style: 'grid-column:1/-1' }, box('address', 'Address', { maxlength: 200 })), box('city', 'City', { maxlength: 200 }), h('label', { class: 'f' }, 'State', state, warn), box('zip', 'Zip', { inputmode: 'numeric', maxlength: 10 }))];
  for (const k in el) if (v[k]) el[k].value = ['loan', 'cashOut', 'value'].includes(k) && Number(v[k]) ? Number(v[k]).toLocaleString('en-US') : v[k];
  return { el, boxes };
}
// Marital status, what they're looking for, credit score and lead source: on Add a Client and the edit window.
const MARITAL = ['Married', 'Single', 'Divorced', 'Separated', 'Widowed'], LOOKFOR = ['HELOC', 'Cash-out refinance', 'Rate and term refinance', 'Debt consolidation', 'Home improvement', 'Reverse mortgage', 'HEI', 'Purchase'];
function moreForm(v = {}, note = '') {
  const more = {}, f = (k, name, input) => h('label', { class: 'f' }, name, more[k] = input), list = 'lookfor' + Math.random().toString(36).slice(2, 7);
  const box = [h('h2', { style: 'margin-top:8px' }, 'More details'), h('div', { class: 'grid2' },
    f('marital', 'Marital status', h('select', null, h('option', { value: '' }, 'Pick one'), [...new Set([...MARITAL, ...(v.marital && !MARITAL.includes(v.marital) ? [String(v.marital)] : [])])].map((x) => h('option', { value: x, selected: String(v.marital || '') === x }, x)))),
    f('purpose', 'Looking for', h('input', { list, maxlength: 80, placeholder: 'HELOC, cash-out refinance…', value: v.purpose ? String(v.purpose).replace(/_/g, ' ') : '' })), h('datalist', { id: list }, LOOKFOR.map((x) => h('option', { value: x }))),
    f('credit', 'Credit score', h('input', { inputmode: 'numeric', maxlength: 3, placeholder: '720', value: v.credit || '' })),
    f('source', 'Lead source', h('input', { maxlength: 120, placeholder: 'Brown, Maroon, Blue, referral…', value: v.source || '' }))),
    note && h('p', { class: 'hint', style: 'margin:-4px 0 10px' }, note)];
  return { more, box };
}
// The edit window: the same layout as Add a Client, with everything filled in.
async function editClient(r, after) {
  const d = await api('GET', `/clients/${r.id}/info`), f = d.fields, name = [d.first || r.first, d.last || r.last].filter(Boolean).join(' ') || 'No name';
  const { el, boxes } = clientForm(d.form), m = moreForm(f);
  const start = { form: JSON.stringify(Object.values(el).map((e) => e.value)), more: Object.fromEntries(Object.entries(m.more).map(([k, e]) => [k, e.value.trim()])) };
  const save = btn('Save changes', async () => {
    save.textContent = 'Saving…';
    try {
      const x = await saveClient(r.id, d.form, el); if (x === false) return;
      const changed = Object.fromEntries(Object.entries(m.more).map(([k, e]) => [k, e.value.trim()]).filter(([k, v]) => v !== start.more[k]));
      const y = Object.keys(changed).length ? await api('POST', `/clients/${r.id}/more`, changed) : null;
      close(); toast(x?.text || (y ? 'Saved.' : 'No changes.'), x ? !x.ok : false);
      Object.assign(r, { first: el.first.value.trim(), last: el.last.value.trim() }); document.dispatchEvent(new Event('crmmoved')); if (S.page === 'clients') loadClients().catch(() => {}); after?.();
    } finally { save.textContent = 'Save changes'; }
  }, 'main');
  const close = modal(`Edit ${name}`, h('form', { onsubmit: (e) => { e.preventDefault(); save.click(); } }, boxes, m.box, h('button', { hidden: true })), h('div', { class: 'row end', style: 'margin-top:6px' }, btn('Cancel', () => close()), save));
  const win = [...document.querySelectorAll('.modal')].pop(); win.classList.add('wide', 'top'); el.first.focus();
}
views.add = async (done) => {
  const { el, boxes } = clientForm();
  // From PK CRM: pick the stage they go in. It starts on the Pipeline tab you came from.
  let stagePick = null;
  { const cols = await api('GET', '/crm/list?per=25').then((x) => x.cols.filter((c) => !c.hidden && c.key !== 'none')).catch(() => []); if (cols.length) { stagePick = h('select', { 'aria-label': 'Stage' }, h('option', { value: '' }, 'No stage'), cols.map((c) => h('option', { value: c.key, selected: S.crm && c.key === B.key }, c.name))); } }
  const { more, box: moreBox } = moreForm({});
  const save = h('button', { class: 'main' }, 'Save client'), send = async (again) => {
    const st = stagePick?.selectedOptions[0], r = await api('POST', '/clients', { ...Object.fromEntries(Object.entries(el).map(([k, e]) => [k, e.value])), ...Object.fromEntries(Object.entries(more).map(([k, e]) => [k, e.value])), again, ...(st?.value && { stageKey: st.value }) });
    if (r.twin) { const close = modal('You may already have this person', h('p', null, `${r.twin} has the same phone or email.${r.dnc ? ' They are on do not call, so they will stay blocked.' : ''}`), h('div', { class: 'row end' }, btn('Go back', () => close()), btn('Add anyway', async () => { close(); await go2(true); }, 'main'))); return; }
    S.ready = null; await views.add(r); scrollTo(0, 0);
  }, go2 = async (again) => { save.disabled = true; save.textContent = 'Saving…'; try { await send(again); } catch (x) { toast(x.message, true); } finally { save.disabled = false; save.textContent = 'Save client'; } };
  put($main, heading('Add a Client'), done && h('div', { class: 'msg ok' }, `${done.added} was added${done.stage ? `, in ${done.stage}` : ''}.`, ' ', btn('See them in Clients', () => { C.group = 'all'; C.q = done.added; C.page = 0; location.hash = 'clients'; }, 'link')),
    h('form', { class: 'card', style: 'max-width:860px', onsubmit: (e) => { e.preventDefault(); go2(false); } },
      boxes, moreBox, stagePick && h('div', { class: 'grid2' }, h('label', { class: 'f' }, 'Pipeline stage', stagePick)),
      h('div', { class: 'row', style: 'margin-top:6px' }, save)));
  if (!done) el.first.focus();
};
boot();
