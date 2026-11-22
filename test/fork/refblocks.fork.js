// Rules that use a finished circuit as a black-box block (ref), on a private local copy of X Layer.
// Run: set FORK=1, then `npx hardhat test test/fork/refblocks.fork.js`. Nothing here touches the live chain.
const { expect } = require('chai');
const { ethers } = require('hardhat');
const H = require('../helpers');
const { USDT, time } = H;

const FACTORY = '0x1f09DAeFA827f02CBb40967cc91b259763760761';
const PROCESSOR = '0xCE56B1f17B7C270A0D5e0E8a097Ae5ab71D85BD5';
const PROC_ABI = [
  'function transistors() view returns (address)',
  'function TAPEOUT_FEE() view returns (uint256)',
  'function nextId() view returns (uint256)',
  'function tapeout(bytes,uint32,uint32) payable returns (uint256)',
  'function step(uint256,bytes,bytes) view returns (bytes,bytes)',
  'function circuitInfo(uint256) view returns (uint32,uint32,uint32,uint32)',
  'function netlist(uint256) view returns (bytes)',
  'function ownerOf(uint256) view returns (address)',
];
const TR_ABI = [
  'function mint(uint256,uint256) payable',
  'function mintPrice() view returns (uint256)',
  'function protocolFee() view returns (uint256)',
];
const hx = (n, w) => BigInt(n).toString(16).padStart(w * 2, '0');
const nandR = (a, b) => '00' + hx(a, 3) + hx(b, 3);
const latchR = (d) => '01' + hx(d, 3);
const rng = (seed) => {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
};

describe('ref blocks on the real TapeOut processor', function () {
  let sim, pins, comp, proc, trans, signer, price, pf, fee, majId;

  before(async function () {
    if (!process.env.FORK) this.skip();
    sim = await import('../../lib/sim.js');
    pins = await import('../../lib/pins.js');
    comp = await import('../../lib/compiler.js');
    [signer] = await ethers.getSigners();
    await ethers.provider.send('hardhat_mine', ['0x1']);
    proc = new ethers.Contract(PROCESSOR, PROC_ABI, signer);
    trans = new ethers.Contract(await proc.transistors(), TR_ABI, signer);
    price = await trans.mintPrice();
    pf = await trans.protocolFee();
    fee = await proc.TAPEOUT_FEE();

    // Sub chip 1: majority of 3 (sigs 2,3,4). NAND(NAND(a,b)&NAND(b,c), NAND(a,c)) with AND from two NANDs.
    majId = await tapeReal('0x' + nandR(2, 3) + nandR(3, 4) + nandR(2, 4) + nandR(5, 6) + nandR(8, 8) + nandR(9, 7), 3, 1);
  });

  async function tapeReal(netlistHex, nIn, nOut, extra = 6) {
    const hexs = netlistHex.replace(/^0x/, '');
    let p = 0, nNand = 0, nLatch = 0;
    while (p < hexs.length) {
      const t = hexs.slice(p, p + 2);
      if (t === '00') { nNand++; p += 14; } else if (t === '01') { nLatch++; p += 8; } else { const nI = parseInt(hexs.slice(p + 58, p + 60), 16); p += 62 + 6 * nI; }
    }
    const a = BigInt(nNand + extra), b = BigInt(nLatch + extra);
    await (await trans.mint(0, a, { value: price * a + pf })).wait();
    await (await trans.mint(1, b, { value: price * b + pf })).wait();
    const id = await proc.tapeout.staticCall('0x' + hexs, nIn, nOut, { value: fee });
    await (await proc.tapeout('0x' + hexs, nIn, nOut, { value: fee })).wait();
    return id;
  }

  async function resolverFor(ids) {
    const m = new Map();
    for (const id of ids) {
      const info = await proc.circuitInfo(id);
      m.set(String(id), { netlist: await proc.netlist(id), nIn: Number(info[0]), nOut: Number(info[1]) });
    }
    return (processor, id) => m.get(String(id));
  }

  /** Random beats on the real processor and in lib/sim.js: every byte must match. */
  async function same(id, r, beats, seed, ids) {
    const resolver = await resolverFor(ids);
    const dec = sim.decode(r.netlistHex, r.nIn, r.nOut, resolver);
    const info = await proc.circuitInfo(id);
    expect(Number(info[2])).to.equal(dec.nState);
    const rnd = rng(seed);
    let state = new Uint8Array(pins.byteLen(dec.nState));
    for (let i = 0; i < beats; i++) {
      const inputs = new Uint8Array(pins.byteLen(r.nIn));
      for (let k = 0; k < inputs.length; k++) inputs[k] = Math.floor(rnd() * 256);
      if (r.nIn % 8) inputs[inputs.length - 1] &= (1 << (r.nIn % 8)) - 1;
      if (i % 5 === 4) {
        for (let k = 0; k < state.length; k++) state[k] = Math.floor(rnd() * 256);
        if (dec.nState % 8) state[state.length - 1] &= (1 << (dec.nState % 8)) - 1;
      }
      const real = await proc.step(id, ethers.hexlify(state), ethers.hexlify(inputs));
      const mine = sim.step(dec, r.nIn, r.nOut, state, inputs);
      expect(real[0], 'state beat ' + i).to.equal(ethers.hexlify(mine.state));
      expect(real[1], 'outputs beat ' + i).to.equal(ethers.hexlify(mine.outputs));
      state = mine.state;
    }
    return dec;
  }

  it('a rule using a majority chip as a block compiles to a real REF record and matches the real processor', async function () {
    const text = `chip RefDeal
ref Maj = ${PROCESSOR} ${majId} 3 1
latch paid0 = paid0 | pay0
out pay0 = accepted
out pay1 = paid0 & Maj(ok1, ok2, ok3)
out refund = expired & !pay1
`;
    const r = comp.compile(text);
    expect(r.refs).to.have.length(1);
    expect(r.netlistHex).to.contain(sim.encodeRef(PROCESSOR, majId, 3, 1, [3, 4, 5]).slice(0, 62));
    const id = await tapeReal(r.netlistHex, r.nIn, r.nOut);
    await same(id, r, 300, 7, [majId]);
  });

  it('two uses of the same chip with the same wires share one REF record', async function () {
    const text = `chip Shared
ref Maj = ${PROCESSOR} ${majId} 3 1
out pay0 = Maj(ok0, ok1, ok2)
out pay1 = Maj(ok0, ok1, ok2) & due
out refund = expired & !Maj(ok0, ok1, ok2)
`;
    const r = comp.compile(text);
    expect((r.netlistHex.match(/02ce56b1f17b7c270a0d5e0e8a097ae5ab71d85bd5/gi) || []).length).to.equal(1);
    const id = await tapeReal(r.netlistHex, r.nIn, r.nOut);
    await same(id, r, 150, 11, [majId]);
  });

  it('a chip with memory and two outputs: pick outputs with .0 and .1, memory sits in the parent state', async function () {
    // Build the two-output chip properly: outputs must be the LAST two signals.
    // sigs: 2 a, 3 b, 4 latch(d=2), 5 NAND(2,3), 6 NAND(4,4), 7 NAND(5,5)=a&b, 8 NAND(6,6)=latch   -> outs 7, 8
    const two = await tapeReal('0x' + latchR(2) + nandR(2, 3) + nandR(4, 4) + nandR(5, 5) + nandR(6, 6), 2, 2);
    const text = `chip Mem
ref Two = ${PROCESSOR} ${two} 2 2
latch seen = seen | Two(ok0, ok1).1
out pay0 = Two(ok0, ok1).0
out pay1 = seen & ok2
out refund = expired & !pay1
`;
    const r = comp.compile(text);
    const id = await tapeReal(r.netlistHex, r.nIn, r.nOut);
    const dec = await same(id, r, 300, 23, [two]);
    expect(dec.nState).to.equal(2); // one latch of ours, one inside the used chip
  });

  it('a chip used twice with different wires gets two records and both match', async function () {
    const text = `chip Twice
ref Maj = ${PROCESSOR} ${majId} 3 1
out pay0 = Maj(ok0, ok1, ok2)
out pay1 = Maj(ok1, quiet, due)
out pay2 = Maj(pay0, pay1, expired)
out refund = expired & !pay1
`;
    const r = comp.compile(text);
    expect((r.netlistHex.match(/02ce56b1f17b7c270a0d5e0e8a097ae5ab71d85bd5/gi) || []).length).to.equal(3);
    const id = await tapeReal(r.netlistHex, r.nIn, r.nOut);
    await same(id, r, 200, 31, [majId]);
  });

  it('the deal runs end to end through Tranche on the real processor', async function () {
    const [, payer, payee, c1, c2, c3, feeTo] = await ethers.getSigners();
    const text = `chip RefDeal
ref Maj = ${PROCESSOR} ${majId} 3 1
latch paid0 = paid0 | pay0
out pay0 = accepted
out pay1 = paid0 & Maj(ok1, ok2, ok3)
out refund = expired & !pay1
`;
    const r = comp.compile(text);
    const id = await tapeReal(r.netlistHex, r.nIn, r.nOut);
    const usdt = await (await ethers.getContractFactory('MockUSDT')).deploy();
    const tranche = await (await ethers.getContractFactory('Tranche')).deploy(FACTORY, [await usdt.getAddress()], feeTo.address, 30, 10);
    await usdt.mint(payer.address, USDT(10000));
    await usdt.connect(payer).approve(await tranche.getAddress(), ethers.MaxUint256);
    const now = await time.latest();
    const params = {
      payee: payee.address, token: await usdt.getAddress(), processor: PROCESSOR, circuitId: id,
      amounts: [USDT(500), USDT(500), 0n, 0n], confirmers: [c1.address, c2.address, c3.address], threshold: 1,
      dueAt: now + 86400, quietWindow: 86400, expiry: now + 30 * 86400,
    };
    const tx = await tranche.connect(payer).createDeal(params, { gasLimit: 12_000_000 });
    const rc = await tx.wait();
    const dealId = rc.logs.map((l) => { try { return tranche.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === 'DealCreated').args.id;
    expect((await tranche.getDeal(dealId)).nState).to.equal(1n); // our latch only: the majority chip has no memory
    await tranche.connect(payee).accept(dealId, await tranche.termsHashOf(dealId), { gasLimit: 12_000_000 });
    expect((await tranche.getDeal(dealId)).paidMask).to.equal(1n);
    const eip = await import('../../lib/eip712.js');
    const chainId = (await ethers.provider.getNetwork()).chainId;
    const th = await tranche.termsHashOf(dealId);
    const confirm = async (s, part) => tranche.confirm(dealId, part, s.address,
      await eip.signConfirm(s, { chainId, tranche: await tranche.getAddress(), dealId, part, termsHash: th }), { gasLimit: 12_000_000 });
    await confirm(c1, 1); // ok1 only: majority of (ok1, ok2, ok3) is not met
    expect((await tranche.getDeal(dealId)).paidMask).to.equal(1n);
    await confirm(c2, 2); // two of three: the majority chip says yes and part 1 pays
    const d = await tranche.getDeal(dealId);
    expect(d.state).to.equal(3n);
    expect(await usdt.balanceOf(payee.address)).to.be.gt(USDT(990));
    expect(await usdt.balanceOf(await tranche.getAddress())).to.equal(0n);
  });
});
