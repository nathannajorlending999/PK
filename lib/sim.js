// Practice mode: pretend phone calls so the dialer can be tried without Twilio.
const kindOf = (c) => c.kind;
class SimGateway {
  constructor({ speed = 1, script } = {}) { this.speed = speed; this.script = script; this.live = new Map(); this.n = 0; this.agents = new Map(); }
  attach(engine) { this.engine = engine; }
  after(ms, fn) { const t = setTimeout(fn, ms / this.speed); t.unref?.(); return t; }
  async callAgent(session) { const sid = 'SIM-agent-' + session; this.agents.set(sid, session); this.after(1200, () => this.engine.agentJoined(session, sid)); return sid; }
  async callLead(id, to, from, { plain } = {}) {
    const sid = 'SIM' + ++this.n, c = { id, sid, timers: [] };
    this.live.set(sid, c);
    const at = (ms, fn) => c.timers.push(this.after(ms, () => { if (this.live.has(sid)) fn(); }));
    const roll = Math.random();
    const kind = this.script?.shift() || (plain ? 'human' : roll < 0.22 ? 'human' : roll < 0.6 ? 'machine' : roll < 0.66 ? 'busy' : 'none');
    at(700 + Math.random() * 800, () => this.engine.status(id, 'ringing'));
    if (kind === 'busy') at(3000, () => this.end(sid, 'busy'));
    else if (kind === 'none') at(22000, () => this.end(sid, 'no-answer'));
    else at((kind === 'human' ? 4000 : 9000) + Math.random() * 7000, () => this.pickup(c, kind));
    return sid;
  }
  pickup(c, kind) {
    c.kind = kind;
    const react = (r) => {
      if (r.do === 'wait') this.after(1000, () => this.live.has(c.sid) && react(this.engine.waited(c.id)));
      if (r.do === 'message') this.after(9000, () => this.end(c.sid, 'completed'));
      if (r.do === 'hangup') this.end(c.sid, 'completed');
      if (r.do === 'ai') this.chat(r.call, c);
    };
    react(this.engine.answered(c.id));
    this.after(2500, () => this.live.has(c.sid) && !this.agentAI?.byLine(c.id) && this.engine.detected(c.id, kind === 'human' ? 'human' : 'machine_start'));
  }
  end(sid, status) { const c = this.live.get(sid); if (!c) return; this.live.delete(sid); c.timers.forEach(clearTimeout); this.engine.status(c.id, status); }
  async leaveMessage(sid) { this.after(6000, () => this.end(sid, 'completed')); }
  hangup(sid) { const c = this.live.get(sid); if (c) this.after(150, () => this.end(sid, 'completed')); }
  // A pretend AI call: a made-up person chats back for a few turns.
  async callAI(id) {
    const a = this.agentAI; this.after(5000, async () => {
      if (id % 3 === 2) { a.detected(id, 'machine_start'); const c = a.calls.get(id); if (c) c.machine = true; return a.finish(id); }
      const c = a.link(id); if (!c) return; const t = c.talk = a.talk(c); c.details = { money_for: 'A new kitchen', home_address: '12 Sample St', yearly_income: '$96,000' };
      for (const line of ['Yes, I am still looking.', 'I want to redo my kitchen.', 'It is 12 Sample Street.', 'About 96 thousand.', 'Can you get me approved today?', 'That works. Bye!']) { await new Promise((r) => this.after(2500, r)); await t.hear(line); }
      a.finish(id);
    });
    return 'SIM-ai-' + id;
  }
  // Practice for "take over when I'm on a call".
  async chat(call, c) {
    const a = this.agentAI; a.link(call.id); if (kindOf(c) !== 'human') { call.machine = true; a.finish(call.id); return this.end(c.sid, 'completed'); }
    const t = call.talk = a.talk(call); call.details = { money_for: 'A new kitchen' }; let gone = false;
    const over = () => { gone = true; call.accepted = true; if (a.engine.takeBack(call.line)) a.finish(call.id); else { a.finish(call.id); this.end(c.sid, 'completed'); } };
    call.ctrl = { over: () => gone, quiet: () => true, go: () => this.after(600, over), bring: (line) => { t.add(line); this.after(2500, over); } }; a.engine.changed();
    for (const line of ['Yes, I am still looking.', 'I want to redo my kitchen.', 'It is 12 Sample Street.', 'That works. Bye!']) { await new Promise((r) => this.after(this.chatGap || 3000, r)); if (gone || call.going) return; if (call.push && line.endsWith('Bye!')) { while (call.push && !gone && !call.going) await new Promise((r) => this.after(500, r)); if (gone || call.going) return; } await t.hear(line); }
    a.finish(call.id); this.end(c.sid, 'completed');
  }
  async sendText({ id }) { this.after(1500, () => this.onText?.(id, 'delivered')); return { sid: 'SIM-text-' + id }; }
  async fetchMedia() { throw new Error('Not in practice mode'); }
  async setMuted() {}
  async setHold() {}
  async sendDigits() {}
  async callThird(session, id) {
    const sid = 'SIM-third-' + ++this.n; this.third = { sid, session, id };
    this.after(800, () => this.engine.thirdStatus(session, id, 'ringing')); this.after(3000, () => this.engine.thirdAnswered(session, id)); return sid;
  }
  async ownedNumbers() { return []; }
  async routeNumber() {}
  async proveNumber() { return { code: '123456' }; }
  async numberPrice() { return { amount: 1.15, unit: 'USD' }; }
  async findNumbers(a) { return [1, 2, 3].map((i) => ({ phone: `+1${a}555018${i}`, place: 'Practice number' })); }
  async buyNumber(phone) { return { phone, sid: 'SIM' }; }
}
module.exports = { SimGateway };
