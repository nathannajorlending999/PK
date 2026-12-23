// Real phone calls and texts, through Twilio.
const twilio = require('twilio');
const { APP } = require('./brand');

// Sends every Twilio request to the SignalWire Space instead.
const SW_ACCOUNT = 'AC' + '0'.repeat(32);
class ToSignalWire extends twilio.RequestClient {
  constructor(space, project) { super(); this.space = space; this.project = project; }
  request(o) {
    o.uri = String(o.uri).replace(`https://api.twilio.com/2010-04-01/Accounts/${SW_ACCOUNT}`, `https://${this.space}/api/laml/2010-04-01/Accounts/${this.project}`)
      .replace('https://api.twilio.com/api/laml/', `https://${this.space}/api/laml/`).replace(`/Accounts/${SW_ACCOUNT}`, `/Accounts/${this.project}`);
    return super.request(o);
  }
}
class TwilioGateway {
  // space: a SignalWire Space (yourname.signalwire.com). Then the same Twilio code talks to SignalWire, which copies Twilio's way of doing calls.
  constructor({ sid, token, baseUrl, agentPhone, db, client, space, signing }) {
    Object.assign(this, { sid, token, baseUrl, agentPhone, db, space, signing, provider: space ? 'signalwire' : 'twilio' });
    this.client = client || (space ? twilio(sid, token, { accountSid: SW_ACCOUNT, httpClient: new ToSignalWire(space, sid) }) : twilio(sid, token));
  }
  url(p) { return this.baseUrl + p; }
  async callAgent(session, via) {
    if (via === 'browser') return null; // the browser dials in by itself
    if (!this.agentPhone()) throw new Error('Add your own phone number in Settings first.');
    const from = this.db.setting('mainNumber') || this.db.get('SELECT phone FROM numbers WHERE enabled=1')?.phone;
    const c = await this.client.calls.create({ to: this.agentPhone(), from, url: this.url(`/twiml/agent?s=${session}`), timeout: 40,
      statusCallback: this.url(`/hooks/agent?s=${session}`), statusCallbackEvent: ['completed'] });
    return c.sid;
  }
  async callLead(id, to, from, { plain = false } = {}) { // plain: you dialed it yourself, so no voicemail detection
    try {
      const c = await this.client.calls.create({ to, from, url: this.url(`/twiml/lead?id=${id}`), timeout: plain ? 45 : 25,
        ...(plain ? {} : { machineDetection: 'Enable', asyncAmd: 'true', asyncAmdStatusCallback: this.url(`/hooks/detect?id=${id}`) }),
        statusCallback: this.url(`/hooks/lead?id=${id}`), statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'] });
      return c.sid;
    } catch (e) { if ([21211, 21214, 21217, 13224, 21216].includes(e.code)) e.badNumber = true; throw e; }
  }
  async callAI(id, to, from, { test = false } = {}) {
    try {
      return (await this.client.calls.create({ to, from, url: this.url(`/twiml/ai${test ? '-test' : ''}?c=${id}`), timeout: 25, ...(test ? {} : { machineDetection: 'Enable', asyncAmd: 'true', asyncAmdStatusCallback: this.url(`/hooks/ai-detect?c=${id}`) }),
        statusCallback: this.url(`/hooks/ai?c=${id}`), statusCallbackEvent: ['completed'] })).sid;
    } catch (e) { if ([21211, 21214, 21217, 13224, 21216].includes(e.code)) e.badNumber = true; throw e; }
  }
  // A one-way copy of the sound, for the Listen button.
  async listen(sid, url) { return (await this.client.calls(sid).streams.create({ url, track: 'both_tracks' })).sid; }
  stopListening(sid, stream) { return this.client.calls(sid).streams(stream).update({ status: 'stopped' }).catch(() => {}); }
  // Hand an answered voicemail over to your recording.
  async redirect(sid, path) { await this.client.calls(sid).update({ url: this.url(path), method: 'POST' }); }
  async leaveMessage(sid, k) { await this.client.calls(sid).update({ url: this.url(`/twiml/vm?k=${k}`), method: 'POST' }); }
  async callVoicemailTest(k, to, from) { await this.client.calls.create({ to, from, url: this.url('/twiml/vm-test'), timeout: 55, machineDetection: 'Enable', asyncAmd: 'true', asyncAmdStatusCallback: this.url(`/hooks/vm-test?k=${k}`) }); }
  async whoAnswered(sid) { return (await this.client.calls(sid).fetch()).answeredBy || ''; }
  async sendText({ id, to, from, body, media }) { const m = await this.client.messages.create({ to, from, ...((body || !media) && { body }), ...(media && { mediaUrl: [media] }), statusCallback: this.url(`/hooks/text?m=${id}`) }); return { sid: m.sid }; }
  // A picture a client texted. Only ever fetched from the phone company itself.
  async fetchMedia(url) {
    const u = new URL(url), home = this.space || 'api.twilio.com'; if (u.protocol !== 'https:' || u.hostname !== home) throw new Error('Unknown address');
    const first = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(20000), headers: { authorization: 'Basic ' + Buffer.from(`${this.sid}:${this.token}`).toString('base64') } });
    const r = first.status >= 300 && first.status < 400 ? await fetch(new URL(first.headers.get('location'), u), { signal: AbortSignal.timeout(20000) }) : first; // the file itself lives elsewhere, and never gets your key
    if (!r.ok) throw new Error('Not found'); const type = String(r.headers.get('content-type') || '').split(';')[0];
    return { type: /^(image\/(jpeg|png|gif|webp|heic)|application\/pdf|video\/(mp4|3gpp)|audio\/[\w.-]+)$/.test(type) ? type : 'application/octet-stream', data: Buffer.from(await r.arrayBuffer()) };
  }
  hangup(sid) {
    if (!sid) return;
    const go = (n) => this.client.calls(sid).update({ status: 'completed' }).catch((e) => { if (n && e.status !== 404 && e.code !== 21220) setTimeout(() => go(n - 1), 700); });
    go(3);
  }
  // Mute and hold act on one person's line inside the shared call.
  async participant(session, sid) {
    if (this.room?.session !== session) {
      const [c] = await this.client.conferences.list({ friendlyName: 'dialer-' + session, status: 'in-progress', limit: 1 });
      if (!c) throw new Error('The call is not connected yet. Try again in a second.');
      this.room = { session, sid: c.sid };
    }
    return this.client.conferences(this.room.sid).participants(sid);
  }
  async setMuted(session, sid, muted) { await (await this.participant(session, sid)).update({ muted }); }
  async setHold(session, sid, hold) { await (await this.participant(session, sid)).update({ hold }); }
  // Real key tones only go out on a person's own line, not through the shared call. So step them out, play the keys, and bring them straight back.
  async sendDigits(session, sid, d) {
    const v = new twilio.twiml.VoiceResponse(); v.play({ digits: d });
    v.dial().conference({ beep: false, waitUrl: '', startConferenceOnEnter: true, endConferenceOnExit: false }, 'dialer-' + session);
    await this.client.calls(sid).update({ twiml: v.toString() });
    await new Promise((r) => setTimeout(r, 500 + d.length * (this.keyMs ?? 250))); // let them finish before any more keys cut in
  }
  async callThird(session, id, to, from) {
    const q = `s=${session}&t=${id}`;
    return (await this.client.calls.create({ to, from, url: this.url(`/twiml/third?${q}`), timeout: 30, statusCallback: this.url(`/hooks/third?${q}`), statusCallbackEvent: ['ringing', 'completed'] })).sid;
  }
  // Browser calling: make the Twilio pieces the first time they're needed.
  // If Twilio no longer knows the saved key (deleted in Twilio, or from another account), make new ones.
  async browserToken({ fresh } = {}) {
    if (this.space) { const e = new Error('Taking calls on this computer needs Twilio. With SignalWire, calls ring your phone instead: pick "My phone" in Settings.'); e.status = 400; throw e; }
    let b = this.db.setting('browserPhone');
    if (b && !fresh && b.account === this.sid) { try { await this.client.keys(b.key).fetch(); } catch (e) { if (e.status === 404 || e.status === 401 || e.code === 20404) b = null; } }
    if (!b || fresh || b.account !== this.sid || b.url !== this.baseUrl) {
      const key = await this.client.newKeys.create({ friendlyName: 'Dialer browser phone' });
      const app = await this.client.applications.create({ friendlyName: 'Dialer browser phone', voiceUrl: this.url('/twiml/browser'), voiceMethod: 'POST', statusCallback: this.url('/hooks/browser'), statusCallbackMethod: 'POST' });
      b = { account: this.sid, url: this.baseUrl, key: key.sid, secret: key.secret, app: app.sid };
      this.db.setSetting('browserPhone', b);
    }
    const { AccessToken } = twilio.jwt;
    const t = new AccessToken(this.sid, b.key, b.secret, { identity: 'agent', ttl: 12 * 3600 });
    t.addGrant(new AccessToken.VoiceGrant({ outgoingApplicationSid: b.app, incomingAllow: true }));
    return t.toJwt();
  }
  // Numbers bought on Twilio, plus numbers from elsewhere that were proven to be yours.
  // SignalWire's own API, for the few things its Twilio-style one doesn't do (like proving a number is yours).
  async sw(method, path, body) {
    const r = await fetch(`https://${this.space}/api/relay/rest${path}`, { method, headers: { authorization: 'Basic ' + Buffer.from(`${this.sid}:${this.token}`).toString('base64'), 'content-type': 'application/json', accept: 'application/json' }, body: body && JSON.stringify(body) });
    const t = await r.text(); let j = {}; try { j = t ? JSON.parse(t) : {}; } catch {}
    if (!r.ok) { const why = j.errors?.[0]?.detail || j.errors?.[0]?.message || j.message || j.error || `SignalWire said ${r.status}`; const e = new Error(r.status === 401 || r.status === 403 ? 'SignalWire did not allow that. Make sure your API Token has Calling turned on.' : String(why)); e.status = r.status; e.sw = j; throw e; }
    return j;
  }
  async swProven() { const list = []; let path = '/verified_caller_ids?page_size=100'; for (let i = 0; i < 5 && path; i++) { const j = await this.sw('GET', path); list.push(...(j.data || [])); const nx = j.links?.next; path = nx ? nx.replace(/^https?:\/\/[^/]+\/api\/relay\/rest/, '') : null; } return list; }
  async ownedNumbers() {
    const [own, proven] = await Promise.all([this.client.incomingPhoneNumbers.list({ limit: 1000 }), this.space ? this.swProven().then((l) => l.filter((n) => n.verified).map((n) => ({ phoneNumber: n.number, sid: n.id }))) : this.client.outgoingCallerIds.list({ limit: 200 })]);
    const out = own.filter((n) => n.capabilities?.voice !== false).map((n) => ({ phone: n.phoneNumber, sid: n.sid }));
    for (const n of proven) if (/^\+1\d{10}$/.test(n.phoneNumber) && !out.some((o) => o.phone === n.phoneNumber)) out.push({ phone: n.phoneNumber, sid: 'outside:' + n.sid });
    return out;
  }
  // Twilio calls the number; whoever answers types the code on their keypad.
  // SignalWire works the other way round: it calls the number and reads out a code, which you type into PK.
  async proveNumber(phone) {
    if (this.space) {
      const had = (await this.swProven()).find((n) => n.number === phone);
      if (had?.verified) return { done: true };
      if (had) await this.sw('DELETE', `/verified_caller_ids/${had.id}`).catch(() => {}); // start over with a fresh call
      const n = await this.sw('POST', '/verified_caller_ids', { number: phone, name: APP });
      return n.verified ? { done: true } : { ask: true, id: n.id };
    }
    try { return { code: (await this.client.validationRequests.create({ phoneNumber: phone, friendlyName: APP, callDelay: 8 })).validationCode }; }
    catch (e) { if (e.code === 21450) return { done: true }; throw e; } // already proven
  }
  async confirmNumber(id, code) {
    if (!this.space || !/^[0-9a-f-]{36}$/i.test(String(id))) throw new Error('Start over and ask for a new call.');
    try { const n = await this.sw('PUT', `/verified_caller_ids/${id}/verification`, { verification_code: String(code).replace(/\D/g, '') }); if (n.verified === false) throw new Error('x'); }
    catch (e) { if (e.status === 401 || e.status === 403) throw e; throw new Error('That code did not work. Check it and try again, or close this and ask for a new call.'); }
  }
  routeNumber(sid) { return this.client.incomingPhoneNumbers(sid).update({ voiceUrl: this.url('/twiml/inbound'), voiceMethod: 'POST', voiceApplicationSid: '', smsUrl: this.url('/twiml/sms'), smsMethod: 'POST', smsApplicationSid: '' }); }
  async findNumbers(areaCode) { return (await this.client.availablePhoneNumbers('US').local.list({ areaCode: Number(areaCode), voiceEnabled: true, smsEnabled: true, limit: 5 })).map((n) => ({ phone: n.phoneNumber, place: [n.locality, n.region].filter(Boolean).join(', ') })); }
  async numberPrice() { if (this.space) return null; try { const p = await this.client.pricing.v1.phoneNumbers.countries('US').fetch(); const l = p.phoneNumberPrices.find((x) => /local/i.test(x.number_type || x.numberType)); return l && { amount: Number(l.current_price ?? l.currentPrice), unit: p.priceUnit }; } catch { return null; } }
  async buyNumber(phone) { const n = await this.client.incomingPhoneNumbers.create({ phoneNumber: phone, voiceUrl: this.url('/twiml/inbound'), voiceMethod: 'POST', smsUrl: this.url('/twiml/sms'), smsMethod: 'POST' }); return { phone: n.phoneNumber, sid: n.sid }; }
  validate(req) {
    if (this.space) return twilio.validateRequest(this.signing || '', req.get('X-SignalWire-Signature') || req.get('X-Twilio-Signature') || '', this.baseUrl + req.originalUrl, req.body || {});
    return twilio.validateRequest(this.token, req.get('X-Twilio-Signature') || '', this.baseUrl + req.originalUrl, req.body || {});
  }
}
// Before Twilio is connected: everything else in PK works, and anything that needs a phone line says what to do.
class NoGateway {
  validate() { return false; }
  hangup() {}
  stopListening() {}
  async numberPrice() { return null; }
}
for (const k of ['callAgent', 'callLead', 'callAI', 'callThird', 'callVoicemailTest', 'leaveMessage', 'redirect', 'setMuted', 'setHold', 'sendDigits', 'browserToken', 'ownedNumbers', 'proveNumber', 'confirmNumber', 'routeNumber', 'findNumbers', 'buyNumber', 'sendText', 'fetchMedia'])
  NoGateway.prototype[k] = async () => { throw Object.assign(new Error('Connect Twilio first: Settings, Connections.'), { status: 400 }); };
module.exports = { TwilioGateway, NoGateway };
