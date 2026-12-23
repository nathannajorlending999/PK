// Made-up people for practice mode. 555-01xx numbers are reserved for fiction.
const P = require('./phone');
module.exports = (db) => {
  const names = 'Dana Whitlock,Marcus Oyler,Priya Raman,Tom Beckwith,Elena Sorto,Greg Haldane,Nina Castellano,Andre Fowler,Lucy Pham,Walt Dempsey,Carla Nuñez,Derek Stahl,Yvonne Tate,Hal Brandt,Mei Larkin,Oscar Pruitt,Renee Colby,Sam Ostrowski,Tanya Wirth,Victor Dunne,Ada Kessler,Ben Farrow,Corinne Yost,Dale Merritt'.split(',');
  const places = [['586', 'Sterling Heights', 'MI'], ['313', 'Detroit', 'MI'], ['248', 'Troy', 'MI'], ['734', 'Ann Arbor', 'MI'], ['419', 'Toledo', 'OH'], ['616', 'Grand Rapids', 'MI']];
  db.run('UPDATE campaigns SET script=? WHERE id=1',
    'Hi {first}, this is {me} with {company}. You had asked about using the equity in your home a while back.\n\nIs that still something you are thinking about, or did you already get it taken care of?\n\nIf still looking: I can check what you would qualify for. It only takes a few minutes. What were you hoping to use the money for?');
  names.forEach((n, i) => { const [first, last] = n.split(' '), p = places[i % places.length];
    db.run('INSERT INTO contacts(campaign_id,first,last,phone,email,city,state,grp,tags,stage,blocked,last_contact,created_at,zone,amt_cash,amt_value,amt_loan,amt_credit,info) VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', first, last, `+1${p[0]}55501${String(10 + i)}`, `${first.toLowerCase()}@example.com`, p[1], p[2], i % 8 === 3 || i % 8 === 6 ? 'responded' : 'leads', JSON.stringify(i % 4 === 0 ? ['Web lead', 'AI OK'] : ['Web lead']), i % 8 === 3 ? 'In process' : i % 5 === 1 ? 'Contacted' : i % 7 === 2 ? 'Follow up' : '', i % 11 === 10 ? 'do not call' : null, i % 7 === 6 ? null : Date.now() - (i * 37 % 200 + 1) * 864e5, Date.now() - (i * 11 % 60 + 1) * 864e5, P.clockZones(`+1${p[0]}5550100`, p[2]).join('|'), String(30000 + (i % 6) * 10000), String(240000 + i * 13000), String(120000 + i * 8500), String(648 + i * 7), JSON.stringify({ 'Looking for': i % 2 ? 'Cash-out refinance' : 'HELOC', 'Current loan amount': String(120000 + i * 8500), 'Cash out amount': String(30000 + (i % 6) * 10000), 'Home value': String(240000 + i * 13000), 'Credit score': String(648 + i * 7), 'Date of birth': `0${1 + (i % 9)}/1${i % 9}/${1958 + i}`, Address: `${101 + i * 12} Sample St`, Zip: '00000', 'Lead source': 'Practice list' })); });
  const said = ['Yes I am still interested. Can you call me after 5?', 'What would the payment be on 50k?', 'Not right now, maybe after the holidays. We are still deciding between the kitchen and paying off the cards first', 'ok thanks'];
  const me = '+15865550199', add = (c, mine, body, at) => db.run("INSERT INTO msgs(contact_id, phone, own, me, body, state, at, seen) VALUES(?,?,?,?,?,?,?,1)", c.id, c.phone, me, mine ? 1 : 0, body, mine ? 'delivered' : 'received', at);
  db.all("SELECT id, first, phone FROM contacts WHERE grp='responded'").forEach((c, i) => {
    const theirs = Date.now() - (i + 1) * 3 * 864e5, ours = Date.now() - (i % 2 ? i : i + 2) * 3 * 864e5, mine = 'Sounds good. When is a good time to talk?';
    add(c, true, `Hi ${c.first}, this is Alex with Sample Lending. Are you still looking into this?`, Math.min(theirs, ours) - 864e5); add(c, false, said[i % 4], theirs); add(c, true, mine, ours);
    db.run("UPDATE contacts SET said=?, said_at=?, said_by='text', mine=?, mine_at=? WHERE id=?", said[i % 4], theirs, mine, ours, c.id);
  });
  for (const a of ['586', '313', '248']) db.run('INSERT INTO numbers VALUES(?,?,1,0)', `+1${a}5550199`, 'SIM');
  db.setSetting('agentName', 'Alex Rivera'); db.setSetting('company', 'Sample Lending');
  db.setSetting('mainNumber', '+15865550199'); db.setSetting('agentPhone', '+15865550100');
};
