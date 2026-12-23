// Quick replies: your saved texts, picked from a button next to Emoji. Kept in this copy of PK only.
const crypto = require('crypto');
const STARTERS = [
  { name: 'Birthdate + income', text: 'Hi {first}, when you get a sec, can you confirm your date of birth and yearly income before taxes?' },
  { name: 'Missed your call', text: 'Hi {first}, I just missed your call. Is now a good time to talk?' },
  { name: 'Working on your file', text: 'Thanks {first}! I am working on your file now and will follow up before end of day.' },
];
function quickRoutes({ app, h, db }) {
  const all = () => { let l = db.setting('quickReplies', null); if (!Array.isArray(l)) { l = STARTERS.map((x) => ({ id: crypto.randomUUID(), ...x })); db.setSetting('quickReplies', l); } return l; };
  const read = (b) => { const name = String(b.name || '').trim().slice(0, 60), text = String(b.text || '').trim().slice(0, 1000); if (!name) throw new Error('Give it a short name.'); if (!text) throw new Error('Write the text first.'); return { name, text }; };
  app.get('/api/quick', h(() => ({ list: all() })));
  app.post('/api/quick', h((q) => { const l = all(); if (l.length >= 100) throw new Error('You have 100 quick replies. Delete one first.'); l.push({ id: crypto.randomUUID(), ...read(q.body) }); db.setSetting('quickReplies', l); return { list: l }; }));
  app.put('/api/quick/:id', h((q) => { const l = all(), x = l.find((r) => r.id === q.params.id); if (!x) throw new Error('That quick reply is gone. Refresh the page.'); Object.assign(x, read(q.body)); db.setSetting('quickReplies', l); return { list: l }; }));
  app.delete('/api/quick/:id', h((q) => { const l = all().filter((r) => r.id !== q.params.id); db.setSetting('quickReplies', l); return { list: l }; }));
}
module.exports = { quickRoutes, STARTERS };
