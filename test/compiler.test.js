const { expect } = require('chai');
const { ethers } = require('hardhat');
const fs = require('fs');
const path = require('path');

const tpl = (n) => fs.readFileSync(path.join(__dirname, '..', 'lib', 'templates', n + '.chip'), 'utf8');

// Direct readings of the rule text, written by hand in plain JavaScript. Each returns
// the five outputs and the next latch memory given the inputs and the old memory.
const refs = {
  'hackathon-halves': (i, m) => {
    const pay0 = i.accepted;
    const pay1 = m.paid0 && (i.ok1 || (i.live && i.quiet && !m.objected && !i.object));
    const refund = i.expired && !pay1;
    return { out: [pay0, pay1, 0, 0, refund], next: { paid0: m.paid0 || pay0, objected: m.objected || i.object } };
  },
  'freelance-draft-signoff': (i, m) => {
    const pay0 = i.accepted && i.ok0;
    const pay1 = m.paid0 && (i.ok1 || (i.quiet && !m.objected && !i.object));
    const refund = i.expired && !pay0 && !pay1;
    return { out: [pay0, pay1, 0, 0, refund], next: { paid0: m.paid0 || pay0, objected: m.objected || i.object } };
  },
  'grant-milestones': (i, m) => {
    const pay0 = i.accepted && i.ok0;
    const pay1 = m.paid0 && i.ok1;
    const pay2 = m.paid1 && i.ok2 && i.due;
    const refund = i.expired && !pay0 && !pay1 && !pay2;
    return { out: [pay0, pay1, pay2, 0, refund], next: { paid0: m.paid0 || pay0, paid1: m.paid1 || pay1 } };
  },
};
refs['hackathon-halves'].latches = ['paid0', 'objected'];
refs['freelance-draft-signoff'].latches = ['paid0', 'objected'];
refs['grant-milestones'].latches = ['paid0', 'paid1'];

describe('rule compiler', () => {
  let C, S, P, B;
  before(async () => {
    C = await import('../lib/compiler.js');
    S = await import('../lib/sim.js');
    P = await import('../lib/pins.js');
    B = await import('../lib/blocks.js');
  });

  it('same text gives identical bytes twice', () => {
    for (const n of Object.keys(refs)) {
      const a = C.compile(tpl(n));
      const b = C.compile(tpl(n));
      expect(a.netlistHex).to.equal(b.netlistHex);
      expect(a.netlistHex).to.match(/^0x([0-9a-f]{14}|[0-9a-f]{8})+$/);
    }
    // comments, blank lines and spacing do not change the bytes
    const a = C.compile(tpl('hackathon-halves'));
    const b = C.compile('\n\n  chip   X   # hi\n' + tpl('hackathon-halves').split('\n').slice(2).map((l) => '  ' + l + '   # c').join('\n'));
    expect(a.netlistHex).to.equal(b.netlistHex);
  });

  for (const n of Object.keys(refs)) {
    it(`${n}: all 1,024 inputs times every latch state match the rule text`, () => {
      const res = C.compile(tpl(n));
      const dec = S.decode(res.netlistHex, 10, 5);
      const names = refs[n].latches;
      expect(res.latchNames).to.deep.equal(names);
      expect(dec.nState).to.equal(names.length);
      const gates = `${n}: ${res.nNand} NAND, ${res.nLatch} LATCH`;
      console.log('      gate count ' + gates);
      let checked = 0;
      for (let st = 0; st < 1 << names.length; st++) {
        const mem = {};
        names.forEach((nm, k) => (mem[nm] = (st >> k) & 1));
        for (let x = 0; x < 1024; x++) {
          const inp = {};
          P.INPUT_PINS.forEach((nm, k) => (inp[nm] = (x >> k) & 1));
          const want = refs[n](inp, mem);
          const r = S.step(dec, 10, 5, P.packBits(names.map((nm) => mem[nm])), P.packBits(P.INPUT_PINS.map((nm) => inp[nm])));
          const gotOut = P.unpackBits(r.outputs, 5);
          const wantOut = want.out.map((v) => (v ? 1 : 0));
          expect(gotOut, `${n} out x=${x} st=${st}`).to.deep.equal(wantOut);
          const gotNext = P.unpackBits(r.state, names.length);
          const wantNext = names.map((nm) => (want.next[nm] ? 1 : 0));
          expect(gotNext, `${n} next x=${x} st=${st}`).to.deep.equal(wantNext);
          checked++;
        }
      }
      expect(checked).to.equal((1 << names.length) * 1024);
    });
  }

  it('halves is at most 40 NAND and 2 LATCH', () => {
    const r = C.compile(tpl('hackathon-halves'));
    expect(r.nNand).to.be.at.most(40);
    expect(r.nLatch).to.equal(2);
  });

  it('compiled chips are accepted by the processor double and agree with it', async () => {
    const p = await (await ethers.getContractFactory('MockProcessor')).deploy();
    let id = 1;
    for (const n of Object.keys(refs)) {
      const r = C.compile(tpl(n));
      await p.tapeout(r.netlistHex, 10, 5);
      const dec = S.decode(r.netlistHex, 10, 5);
      const st = new Uint8Array(P.byteLen(dec.nState));
      const inp = P.packInputs({ accepted: 1, ok0: 1, ok1: 1, expired: 1 });
      const [ns, o] = await p.step(id, st, inp);
      const s = S.step(dec, 10, 5, st, inp);
      expect(P.toHex(s.outputs)).to.equal(o);
      expect(P.toHex(s.state)).to.equal(ns);
      id++;
    }
  });

  it('blocks give the same bytes as the rule written out', () => {
    const withBlocks = `chip A
latch paid0 = paid0 | pay0
latch objected = objected | object
out pay0 = accepted
out pay1 = paid0 & LiveOrConfirmed(ok1, objected | object)
out refund = expired & !pay1
`;
    expect(C.compile(withBlocks).netlistHex).to.equal(C.compile(tpl('hackathon-halves')).netlistHex);
    const grant = `chip G
latch paid0 = paid0 | pay0
latch paid1 = paid1 | pay1
out pay0 = accepted & ok0
out pay1 = InOrder(paid0, ok1)
out pay2 = AfterDue(InOrder(paid1, ok2))
out refund = expired & !pay0 & !pay1 & !pay2
`;
    expect(C.compile(grant).netlistHex).to.equal(C.compile(tpl('grant-milestones')).netlistHex);
    const free = `chip F
latch paid0 = paid0 | pay0
latch objected = objected | object
out pay0 = accepted & ok0
out pay1 = paid0 & SilenceIsYes(ok1, objected | object)
out refund = expired & !pay0 & !pay1
`;
    expect(C.compile(free).netlistHex).to.equal(C.compile(tpl('freelance-draft-signoff')).netlistHex);
    // a user block is inlined too, and may override a library block name
    const own = `chip O
block Both(a, b) = a & b
out pay0 = Both(accepted, ok0)
`;
    expect(C.compile(own).netlistHex).to.equal(C.compile('chip O\nout pay0 = accepted & ok0\n').netlistHex);
    for (const nm of Object.keys(B.BLOCKS)) expect(B.blockText(nm)).to.match(/^block /);
  });

  describe('error messages', () => {
    const bad = (src, re, line) => {
      let err;
      try {
        C.compile(src);
      } catch (e) {
        err = e;
      }
      expect(err, 'should have thrown for: ' + src).to.be.instanceOf(C.CompileError);
      expect(err.message).to.match(re);
      if (line !== undefined) {
        expect(err.line).to.equal(line);
        if (line) expect(err.message.startsWith('Line ' + line + ':')).to.equal(true);
      }
    };

    it('unknown name', () => bad('chip A\nout pay0 = accepted\nout pay1 = nothing & ok1\n', /Unknown name "nothing"/, 3));
    it('unknown block', () => bad('chip A\nout pay0 = Whatever(accepted)\n', /Unknown block "Whatever"/, 2));
    it('block with wrong number of values', () => bad('chip A\nout pay0 = InOrder(accepted)\n', /takes 2 value/, 2));
    it('output written twice', () => bad('chip A\nout pay0 = accepted\n\nout pay0 = ok0\n', /written twice/, 4));
    it('loop without a latch', () => bad('chip A\nout pay0 = pay1\nout pay1 = pay0\n', /Loop without a latch/, 3));
    it('output that depends on itself', () => bad('chip A\nout pay0 = accepted & pay0\n', /Loop without a latch/, 2));
    it('a loop through a latch is fine', () => {
      const r = C.compile('chip A\nlatch m = m | accepted\nout pay0 = m\n');
      expect(r.nLatch).to.equal(1);
    });
    it('more than 8 latches', () => {
      let s = 'chip A\n';
      for (let i = 0; i < 9; i++) s += `latch m${i} = m${i} | accepted\n`;
      bad(s, /at most 8 latches/, 10);
    });
    it('more than 2,000 gates', () => {
      // a long chain of distinct XORs against growing sub-results
      const pins = P_NAMES();
      let s = 'chip A\nlatch m = m | accepted\n';
      // a long left-to-right chain: every step adds new gates, so nothing is shared
      let expr = 'm';
      const ops = ['^', '&', '|'];
      for (let i = 0; i < 1500; i++) expr = `(${expr} ${ops[i % 3]} ${pins[(i * 7 + 1) % 10]})`;
      s += 'out pay0 = ' + expr + '\n';
      bad(s, /limit is 2000/, 0);
    });
    it('more than 200 lines', () => {
      let s = 'chip A\n';
      for (let i = 0; i < 200; i++) s += '# filler\n';
      bad(s, /at most 200 lines/, 201);
    });
    it('missing chip line, bad syntax, bad numbers, reserved words', () => {
      bad('out pay0 = accepted\n', /first line must be "chip"/, 1);
      bad('chip A\nout pay0 = (accepted\n', /Expected "\)"/, 2);
      bad('chip A\nout pay0 = accepted &\n', /ends too early/, 2);
      bad('chip A\nout pay0 = 2\n', /only numbers allowed/, 2);
      bad('chip A\nout pay0 = accepted $ ok0\n', /Unexpected character/, 2);
      bad('chip A\nout pay9 = accepted\n', /not an output/, 2);
      bad('chip A\nlatch out = accepted\n', /reserved word/, 2);
      bad('chip A\nlatch accepted = ok0\n', /already the name of a pin/, 2);
      bad('chip A\nlatch m = 1\nlatch m = 0\n', /written twice/, 3);
      bad('chip A\nblock B(x) = B(x)\nout pay0 = B(accepted)\n', /calls itself/, 2);
      bad('', /empty/, 1);
    });
    it('plain constants and unwritten outputs', () => {
      const r = C.compile('chip A\nout pay0 = 1\nout pay1 = 0\n');
      const dec = S.decode(r.netlistHex, 10, 5);
      const o = S.step(dec, 10, 5, new Uint8Array(0), new Uint8Array(2)).outputs;
      expect(P.unpackBits(o, 5)).to.deep.equal([1, 0, 0, 0, 0]);
    });
  });
});

function P_NAMES() {
  return ['accepted', 'ok0', 'ok1', 'ok2', 'ok3', 'live', 'due', 'quiet', 'object', 'expired'];
}
