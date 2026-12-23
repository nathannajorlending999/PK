'use strict';
const f = document.getElementById('f'), go = document.getElementById('go'), why = document.getElementById('why');
const warn = (t) => { why.textContent = t; why.hidden = !t; };
fetch('/api/setup').then((r) => r.json()).then((j) => { if (j.why) { warn(j.why); go.disabled = true; } }).catch(() => {});
const grid = document.querySelector('.states'), count = document.getElementById('count');
for (const s of 'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ')) {
  const l = document.createElement('label'), i = document.createElement('input'); i.type = 'checkbox'; i.name = 'states'; i.value = s; l.append(i, s); grid.append(l);
}
grid.addEventListener('change', () => { const n = grid.querySelectorAll(':checked').length; count.textContent = n ? `${n} picked.` : 'Click each one.'; });
document.getElementById('peek').addEventListener('change', (e) => { f.elements.password.type = e.target.checked ? 'text' : 'password'; });
function clear() { f.querySelectorAll('.oops').forEach((e) => e.remove()); f.querySelectorAll('[aria-invalid]').forEach((e) => e.removeAttribute('aria-invalid')); warn(''); }
f.addEventListener('submit', async (e) => {
  e.preventDefault(); clear(); go.disabled = true; go.textContent = 'Checking your connections…';
  try {
    const r = await fetch('/api/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...Object.fromEntries(new FormData(f)), states: new FormData(f).getAll('states') }) }), j = await r.json().catch(() => ({}));
    if (r.ok) return finish(j);
    const box = j.box === 'states' ? grid.querySelector('input') : f.elements[j.box], text = j.error || 'Something went wrong. Try again.';
    if (box) { const o = document.createElement('span'); o.className = 'oops'; o.setAttribute('role', 'alert'); o.textContent = text; const d = box.closest('details'); if (d) d.open = true; (box.closest('fieldset') || box.closest('label')).append(o); box.setAttribute('aria-invalid', 'true'); box.focus(); box.scrollIntoView({ block: 'center' }); } else { warn(text); scrollTo(0, 0); }
  } catch { warn('PK did not answer. Check your internet and try again.'); scrollTo(0, 0); }
  go.disabled = false; go.textContent = 'Finish setup';
});
async function finish(j) {
  const card = document.createElement('div'); card.className = 'card'; const t = document.createElement('h2'), p = document.createElement('p'); t.textContent = 'You’re all set'; p.textContent = (j.trial ? 'Your Twilio account is still a trial, so it can only call phones you have verified there. Upgrade it before you call clients. ' : '') + 'PK is starting. This takes a few seconds.'; card.append(t, p);
  f.querySelectorAll('.card,#go,h1,p.hint').forEach((x) => x.remove()); f.append(card);
  const b = document.createElement('button'); b.type = 'button'; b.className = 'main'; b.textContent = 'Open PK'; b.onclick = () => location.replace('/#settings');
  for (let i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 1500)); try { if ((await fetch('/api/setup', { cache: 'no-store' })).status === 401) { p.textContent = p.textContent.replace('PK is starting. This takes a few seconds.', 'Next, sign in with your new password. Then connect Twilio in Settings, if you haven’t yet.'); b.onclick = () => { location.hash = 'settings'; location.reload(); }; card.append(b); b.focus(); return; } } catch {} }
  p.textContent = 'PK is taking longer than usual. Refresh this page in a minute.';
}
