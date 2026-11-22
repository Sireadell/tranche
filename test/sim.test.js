const { expect } = require('chai');
const { ethers } = require('hardhat');
const { nand, latch, hex } = require('./helpers/netlist');

// Small seeded random generator so failures can be repeated.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const s3 = (n) => n.toString(16).padStart(6, '0');

describe('lib/sim.js against MockProcessor', function () {
  this.timeout(600000);
  let sim, pins, p;
  before(async () => {
    sim = await import('../lib/sim.js');
    pins = await import('../lib/pins.js');
    p = await (await ethers.getContractFactory('MockProcessor')).deploy();
  });

  it('2,000 random NAND and LATCH netlists give identical bytes', async () => {
    const rand = rng(12345);
    const ri = (n) => Math.floor(rand() * n);
    for (let c = 0; c < 2000; c++) {
      const nIn = 1 + ri(10);
      const nOut = 1 + ri(5);
      const nRec = Math.max(nOut, 1 + ri(60));
      const rec = [];
      let sig = 2 + nIn;
      for (let i = 0; i < nRec; i++) {
        if (rand() < 0.25) rec.push(latch(-1));
        else rec.push(nand(ri(sig), ri(sig)));
        sig++;
      }
      for (const r of rec) if (r.t === 'latch') r.d = ri(sig);
      const nl = hex(rec);
      await p.tapeout(nl, nIn, nOut);
      const id = c + 1;
      const [, , nState] = await p.circuitInfo(id);
      const dec = sim.decode(nl, nIn, nOut);
      expect(dec.nState).to.equal(Number(nState));
      let state = new Uint8Array(pins.byteLen(Number(nState)));
      for (let i = 0; i < state.length; i++) state[i] = ri(256);
      for (let beat = 0; beat < 2; beat++) {
        const inp = new Uint8Array(pins.byteLen(nIn));
        for (let i = 0; i < inp.length; i++) inp[i] = ri(256);
        const [ns, o] = await p.step(id, state, inp);
        const r = sim.step(nl, nIn, nOut, state, inp);
        expect(pins.toHex(r.outputs), `outputs, circuit ${c}`).to.equal(o);
        expect(pins.toHex(r.state), `state, circuit ${c}`).to.equal(ns);
        state = r.state;
      }
    }
  });

  it('REF uses a sub circuit through a resolver', () => {
    // sub: nIn 2, nOut 1, a XOR b in 4 NAND (output last)
    const subNl = hex([nand(2, 3), nand(2, 4), nand(3, 4), nand(5, 6)]);
    const resolver = (proc, id) => {
      expect(proc.toLowerCase()).to.equal('0x' + '11'.repeat(20));
      expect(id).to.equal(7n);
      return { netlist: subNl, nIn: 2, nOut: 1 };
    };
    // parent: nIn 2 (sigs 2,3). sig 4 = REF(2,3). sig 5 = NAND(4,4) = NOT xor
    const ref = '02' + '11'.repeat(20) + (7n).toString(16).padStart(16, '0') + '0201' + s3(2) + s3(3);
    const nl = '0x' + ref + '00' + s3(4) + s3(4);
    for (let x = 0; x < 4; x++) {
      const r = sim.step(nl, 2, 1, new Uint8Array(0), new Uint8Array([x]), resolver);
      const a = x & 1;
      const b = (x >> 1) & 1;
      expect(r.outputs[0]).to.equal((a ^ b) ^ 1);
    }
    expect(() => sim.decode(nl, 2, 1)).to.throw(/REF/);
  });

  it('REF with a latching sub circuit keeps its own memory', () => {
    const subNl = hex([latch(7), nand(3, 2), nand(3, 4), nand(2, 4), nand(5, 6)]);
    const resolver = () => ({ netlist: subNl, nIn: 1, nOut: 1 });
    const nl = '0x02' + '22'.repeat(20) + (1n).toString(16).padStart(16, '0') + '0101' + s3(2);
    const dec = sim.decode(nl, 1, 1, resolver);
    expect(dec.nState).to.equal(1);
    let st = new Uint8Array(1);
    const outs = [];
    for (let i = 0; i < 4; i++) {
      const r = sim.step(dec, 1, 1, st, new Uint8Array([1]));
      st = r.state;
      outs.push(r.outputs[0]);
    }
    expect(outs).to.deep.equal([1, 0, 1, 0]);
  });

  it('rejects wrong lengths and bad shapes', () => {
    const nl = hex([latch(3), nand(2, 3)]);
    expect(() => sim.step(nl, 1, 1, new Uint8Array(2), new Uint8Array(1))).to.throw(/State length/);
    expect(() => sim.step(nl, 1, 1, new Uint8Array(1), new Uint8Array(2))).to.throw(/Input length/);
    expect(() => sim.decode(hex([nand(2, 4)]), 1, 1)).to.throw(/does not exist yet/);
  });
});
