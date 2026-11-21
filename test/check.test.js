const { expect } = require('chai');
const fs = require('fs');
const path = require('path');

const tpl = (n) => fs.readFileSync(path.join(__dirname, '..', 'lib', 'templates', n + '.chip'), 'utf8');

// The same three templates with two small fixes that Chip Check asked for:
// a rule must not pay on the beat an objection arrives, and a refund must not be held back
// by a pay pin that stays high after its part was already paid.
const FIXED = {
  halves: `chip H
latch paid0 = paid0 | pay0
latch objected = objected | object
out pay0 = accepted
out pay1 = paid0 & (ok1 | (live & quiet & !objected & !object))
out refund = expired & !pay1`,
  freelance: `chip F
latch paid0 = paid0 | pay0
latch objected = objected | object
out pay0 = accepted & ok0
out pay1 = paid0 & (ok1 | (quiet & !objected & !object))
out refund = expired & !pay1 & !(pay0 & !paid0)`,
  grant: `chip G
latch paid0 = paid0 | pay0
latch paid1 = paid1 | pay1
latch paid2 = paid2 | pay2
out pay0 = accepted & ok0
out pay1 = paid0 & ok1
out pay2 = paid1 & ok2 & due
out refund = expired & !(pay0 & !paid0) & !(pay1 & !paid1) & !(pay2 & !paid2)`,
};

const ans = (r) => Object.fromEntries(Object.entries(r.guarantees).map(([k, g]) => [k, g.answer]));

describe('Chip Check', () => {
  let C, K, S;
  before(async () => {
    C = await import('../lib/compiler.js');
    K = await import('../lib/check.js');
    S = await import('../lib/sim.js');
  });
  const run = (text, opts) => K.checkChip(C.compile(text).netlistHex, opts);

  it('Hackathon halves: the guarantees listed in FINAL_BUILD', () => {
    const r = run(FIXED.halves);
    expect(r.mode).to.equal('exhaustive');
    expect(r.proved).to.equal(true);
    expect(ans(r)).to.deep.equal({ G1: 'yes', G2: 'yes', G3: 'no', G4: 'yes', G5: 'no', G6: 'no', G7: 'no' });
    const g2 = r.guarantees.G2.parts;
    expect(g2[0].answer).to.equal('yes'); // part 0 pays on accept
    expect(g2[0].via).to.deep.equal([]);
    expect(g2[1].answer).to.equal('yes'); // part 1 only through live and silence
    expect(g2[1].via).to.have.members(['live', 'quiet']);
    expect(g2[1].example.some((s) => s.facts.includes('ok1'))).to.equal(false);
  });

  it('Freelancer and grant templates: the guarantees listed in FINAL_BUILD', () => {
    const f = run(FIXED.freelance);
    expect(f.guarantees.G4.answer).to.equal('yes');
    expect(f.guarantees.G5.answer).to.equal('no');
    expect(f.guarantees.G6.answer).to.equal('no');
    const g = run(FIXED.grant);
    expect(g.guarantees.G2.answer).to.equal('no');
    expect(g.guarantees.G3.answer).to.equal('no');
    expect(g.guarantees.G4.answer).to.equal('yes');
    expect(g.guarantees.G5.answer).to.equal('no');
    expect(g.guarantees.G6.answer).to.equal('no');
  });

  it('the shipped template files agree on G1, G2, G3 and G5', () => {
    const h = run(tpl('hackathon-halves'));
    expect(h.guarantees.G1.answer).to.equal('yes');
    expect(h.guarantees.G3.answer).to.equal('no');
    expect(h.guarantees.G4.answer).to.equal('yes');
    expect(h.guarantees.G5.answer).to.equal('no');
    const f = run(tpl('freelance-draft-signoff'));
    expect(f.guarantees.G1.answer).to.equal('yes');
    expect(f.guarantees.G5.answer).to.equal('no');
    const g = run(tpl('grant-milestones'));
    expect(g.guarantees.G2.answer).to.equal('no');
    expect(g.guarantees.G3.answer).to.equal('no');
    expect(g.guarantees.G5.answer).to.equal('no');
  });

  it('a chip whose refund never fires is flagged G4 no, with a timeline that replays', () => {
    const bad = `chip Bad
latch paid0 = paid0 | pay0
out pay0 = accepted
out pay1 = paid0 & ok1`;
    const r = run(bad);
    const g4 = r.guarantees.G4;
    expect(g4.answer).to.equal('no');
    expect(g4.verdict).to.equal('bad');
    expect(g4.example).to.be.an('array').with.length.greaterThan(1);
    expect(g4.example[g4.example.length - 1].facts).to.include('expired');
    // replay the example on the plain escrow model: money is still there at the end
    const model = r.model;
    let st = model.initial();
    for (const step of g4.example) {
      const f = step.facts.reduce((a, n) => a | K.FBIT[n], 0);
      st = model.call(st, f, step.live ? 1 : 0, step.object ? 1 : 0).state;
    }
    expect(st.closed).to.equal(false);
    expect(model.partsMask & ~st.paid).to.not.equal(0);
  });

  it('a chip with 9 latches reports sampled, not proved', () => {
    // 9 latches reading the constant 0, then a helper gate for the expired pin and five outputs
    const rec = [];
    const w = (n) => [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    for (let i = 0; i < 9; i++) rec.push(1, ...w(0));
    rec.push(0, ...w(11), ...w(11)); // signal 21 = not expired
    rec.push(0, ...w(0), ...w(0)); // pay0 = 1
    for (let i = 0; i < 3; i++) rec.push(0, ...w(1), ...w(1)); // pay1..pay3 = 0
    rec.push(0, ...w(21), ...w(21)); // refund = expired
    const hex = '0x' + rec.map((b) => b.toString(16).padStart(2, '0')).join('');
    const r = K.checkChip(hex, { samples: 20000 });
    expect(r.mode).to.equal('sampled');
    expect(r.proved).to.equal(false);
    expect(r.summary).to.match(/Sampled, not proved/);
    expect(r.guarantees.G1.answer).to.equal('yes');
    expect(r.guarantees.G4.answer).to.equal('yes');
    expect(r.guarantees.G4.text).to.match(/not proved/);
  });

  it('halves check finishes under 2 seconds', () => {
    const t = Date.now();
    run(tpl('hackathon-halves'));
    expect(Date.now() - t).to.be.lessThan(2000);
  });

  it('the fast chip evaluator agrees with lib/sim.js', () => {
    const c = C.compile(FIXED.grant);
    const eng = K.makeEngine(c.netlistHex);
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    for (let i = 0; i < 500; i++) {
      const st = rnd() & 7;
      const inp = rnd() & 1023;
      eng.eval(st, inp);
      const ref = S.step(c.netlistHex, 10, 5, Uint8Array.of(st), Uint8Array.of(inp & 255, inp >> 8));
      expect(eng.next).to.equal(ref.state[0]);
      expect(eng.out).to.equal(ref.outputs[0]);
    }
  });
});
