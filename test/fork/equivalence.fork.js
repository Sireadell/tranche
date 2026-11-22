// The real TapeOut processor on a private local copy of X Layer versus lib/sim.js.
// Run with `npm run test:fork` (sets FORK=1). Nothing here touches the live chain: the fork
// reads X Layer and keeps every change on this computer, using Hardhat's own test accounts.
const { expect } = require('chai');
const { ethers } = require('hardhat');
const H = require('../helpers');

const FACTORY = '0x1f09DAeFA827f02CBb40967cc91b259763760761';
// A real processor with plenty of transistor supply left (the cheapest one is fully minted).
const PROCESSOR = '0xCE56B1f17B7C270A0D5e0E8a097Ae5ab71D85BD5';

const PROC_ABI = [
  'function transistors() view returns (address)',
  'function TAPEOUT_FEE() view returns (uint256)',
  'function nextId() view returns (uint256)',
  'function tapeout(bytes,uint32,uint32) payable returns (uint256)',
  'function step(uint256,bytes,bytes) view returns (bytes,bytes)',
  'function eval(uint256,bytes) view returns (bytes)',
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
const s3 = (n) => hx(n, 3);
const nandR = (a, b) => '00' + s3(a) + s3(b);
const latchR = (d) => '01' + s3(d);

// Small seeded random numbers so a failure can be replayed.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const bytesHex = (b) => ethers.hexlify(b);

describe('Real TapeOut processor on a fork versus lib/sim.js', function () {
  let sim, pins, proc, trans, signer, price, pf, fee, chainOk;

  before(async function () {
    if (!process.env.FORK) {
      this.skip();
    }
    sim = await import('../../lib/sim.js');
    pins = await import('../../lib/pins.js');
    [signer] = await ethers.getSigners();
    // One local block, so calls run on a block this node made (it has a known rule set).
    await ethers.provider.send('hardhat_mine', ['0x1']);
    proc = new ethers.Contract(PROCESSOR, PROC_ABI, signer);
    trans = new ethers.Contract(await proc.transistors(), TR_ABI, signer);
    price = await trans.mintPrice();
    pf = await trans.protocolFee();
    fee = await proc.TAPEOUT_FEE();
    const factory = new ethers.Contract(FACTORY, ['function isCPU(address) view returns (bool)'], signer);
    chainOk = await factory.isCPU(PROCESSOR);
  });

  /** Tape a netlist out on the real processor. Returns the new circuit id. */
  async function tapeReal(netlistHex, nIn, nOut, extra = 6) {
    const hexs = netlistHex.replace(/^0x/, '');
    // Count NAND and LATCH records (REF records carry their own pins, skip them by size).
    let p = 0, nNand = 0, nLatch = 0;
    while (p < hexs.length) {
      const t = hexs.slice(p, p + 2);
      if (t === '00') { nNand++; p += 14; }
      else if (t === '01') { nLatch++; p += 8; }
      else { const nI = parseInt(hexs.slice(p + 58, p + 60), 16); p += 62 + 6 * nI; }
    }
    const a = BigInt(nNand + extra);
    const b = BigInt(nLatch + extra);
    await (await trans.mint(0, a, { value: price * a + pf })).wait();
    await (await trans.mint(1, b, { value: price * b + pf })).wait();
    const id = await proc.tapeout.staticCall('0x' + hexs, nIn, nOut, { value: fee });
    await (await proc.tapeout('0x' + hexs, nIn, nOut, { value: fee })).wait();
    return id;
  }

  const cache = new Map();
  async function resolverFor(ids) {
    const m = new Map();
    for (const id of ids) {
      const info = await proc.circuitInfo(id);
      m.set(String(id), { netlist: await proc.netlist(id), nIn: Number(info[0]), nOut: Number(info[1]) });
    }
    return (processor, id) => {
      expect(processor.toLowerCase()).to.equal(PROCESSOR.toLowerCase());
      return m.get(String(id));
    };
  }

  /** Run `beats` random beats on the real processor and in lib/sim.js; compare every byte. */
  async function compare(id, nlHex, nIn, nOut, beats, seed, resolver) {
    const dec = sim.decode(nlHex, nIn, nOut, resolver);
    const info = await proc.circuitInfo(id);
    expect(Number(info[0])).to.equal(nIn);
    expect(Number(info[1])).to.equal(nOut);
    expect(Number(info[2])).to.equal(dec.nState);
    const rnd = rng(seed);
    let state = new Uint8Array(pins.byteLen(dec.nState));
    for (let i = 0; i < beats; i++) {
      const inputs = new Uint8Array(pins.byteLen(nIn));
      for (let k = 0; k < inputs.length; k++) inputs[k] = Math.floor(rnd() * 256);
      if (nIn % 8) inputs[inputs.length - 1] &= (1 << (nIn % 8)) - 1;
      // Every few beats, jump to a random memory so odd states are covered too.
      if (i % 5 === 4) {
        for (let k = 0; k < state.length; k++) state[k] = Math.floor(rnd() * 256);
        if (dec.nState % 8) state[state.length - 1] &= (1 << (dec.nState % 8)) - 1;
      }
      const real = await proc.step(id, bytesHex(state), bytesHex(inputs));
      const mine = sim.step(dec, nIn, nOut, state, inputs);
      expect(real[0], `state, beat ${i}, seed ${seed}`).to.equal(bytesHex(mine.state));
      expect(real[1], `outputs, beat ${i}, seed ${seed}`).to.equal(bytesHex(mine.outputs));
      state = mine.state;
    }
    return dec;
  }

  it('is a registered processor and the real call shapes are what the code assumes', async function () {
    expect(chainOk).to.equal(true);
    // tapeout takes (bytes, uint32, uint32); the id handed back is the new circuit id,
    // and nextId() afterwards is that same id (the LAST id, not the next one).
    const before = await proc.nextId();
    const id = await tapeReal('0x' + nandR(2, 3), 3, 1);
    expect(id).to.equal(before + 1n);
    expect(await proc.nextId()).to.equal(id);
    expect(await proc.ownerOf(id)).to.equal(signer.address);
    const info = await proc.circuitInfo(id);
    expect(info.map(Number)).to.deep.equal([3, 1, 0, 1]); // nIn, nOut, nState, gateCount
    // step returns (newState, outputs) in that order. NAND of pins 0 and 1: 0 only when both are 1.
    for (let v = 0; v < 8; v++) {
      const r = await proc.step(id, '0x', ethers.toBeHex(v, 1));
      expect(r[0]).to.equal('0x');
      expect(r[1]).to.equal(ethers.toBeHex((v & 3) === 3 ? 0 : 1, 1));
    }
  });

  it('bit packing: a 1-gate chip per input pin shows pin i is bit (i mod 8) of byte (i div 8), LSB first', async function () {
    for (let i = 0; i < 10; i++) {
      // output = NAND(pin i, constant 1) = NOT pin i
      const id = await tapeReal('0x' + nandR(2 + i, 1), 10, 1);
      for (const v of [0, 1 << i, 0x3ff & ~(1 << i), 0x3ff]) {
        const bytes = new Uint8Array([v & 255, v >> 8]);
        const r = await proc.step(id, '0x', bytesHex(bytes));
        expect(r[1], `pin ${i} value ${v}`).to.equal(ethers.toBeHex((v >> i) & 1 ? 0 : 1, 1));
      }
    }
  });

  it('bit packing: output pin k is bit k of the output byte, and the last signals are the outputs', async function () {
    // 3 outputs: sig 4 = NAND(2,2) = NOT in0, sig 5 = NAND(3,3) = NOT in1, sig 6 = NAND(4,5)
    const nl = '0x' + nandR(2, 2) + nandR(3, 3) + nandR(4, 5);
    const id = await tapeReal(nl, 2, 3);
    for (let v = 0; v < 4; v++) {
      const a = v & 1, b = (v >> 1) & 1;
      const want = (a ^ 1) | ((b ^ 1) << 1) | ((((a ^ 1) & (b ^ 1)) ^ 1) << 2);
      expect((await proc.step(id, '0x', ethers.toBeHex(v, 1)))[1]).to.equal(ethers.toBeHex(want, 1));
    }
  });

  it('latch: shows last beat memory, stores the new value after; state bit k is latch k in record order; d may point forward', async function () {
    // in0 = sig 2. sig 3 = latch(d=5) (forward), sig 4 = latch(d=2), sig 5 = NAND(3,4).
    const nl = '0x' + latchR(5) + latchR(2) + nandR(3, 4);
    const id = await tapeReal(nl, 1, 1);
    const real = async (st, v) => proc.step(id, ethers.toBeHex(st, 1), ethers.toBeHex(v, 1));
    // state 0b00, in=1: out = NAND(0,0) = 1; new state: latch0 = sig5 = 1, latch1 = in0 = 1 -> 0b11
    let r = await real(0, 1);
    expect([r[0], r[1]]).to.deep.equal(['0x03', '0x01']);
    // state 0b11, in=0: out = NAND(1,1) = 0; new: latch0 = 0, latch1 = 0
    r = await real(3, 0);
    expect([r[0], r[1]]).to.deep.equal(['0x00', '0x00']);
    // state 0b01 (latch0 only), in=1: out = NAND(1,0) = 1; new: latch0 = 1, latch1 = 1
    r = await real(1, 1);
    expect([r[0], r[1]]).to.deep.equal(['0x03', '0x01']);
    // state 0b10 (latch1 only), in=0: out = NAND(0,1) = 1; new: latch0 = 1, latch1 = 0
    r = await real(2, 0);
    expect([r[0], r[1]]).to.deep.equal(['0x01', '0x01']);
    // the mock-free evaluator agrees
    const dec = sim.decode(nl, 1, 1);
    for (const st of [0, 1, 2, 3]) for (const v of [0, 1]) {
      const a = await real(st, v);
      const b = sim.step(dec, 1, 1, new Uint8Array([st]), new Uint8Array([v]));
      expect(a[0]).to.equal(bytesHex(b.state));
      expect(a[1]).to.equal(bytesHex(b.outputs));
    }
  });

  it('refuses what lib/sim.js refuses: a NAND reading a later wire, a latch reading a wire that does not exist', async function () {
    await expect(proc.tapeout.staticCall('0x' + nandR(3, 2), 1, 1, { value: fee })).to.be.reverted;
    expect(() => sim.decode('0x' + nandR(3, 2), 1, 1)).to.throw();
    await expect(proc.tapeout.staticCall('0x' + latchR(9) + nandR(2, 3), 1, 1, { value: fee })).to.be.reverted;
    expect(() => sim.decode('0x' + latchR(9) + nandR(2, 3), 1, 1)).to.throw();
    // Unlike lib/sim.js, the real step does NOT refuse odd lengths: missing bytes read as 0 and extra bytes are ignored.
    const id = await tapeReal('0x' + nandR(2, 3), 3, 1);
    expect((await proc.step(id, '0x', '0x'))[1]).to.equal('0x01');
    expect((await proc.step(id, '0x', '0x0303'))[1]).to.equal('0x00');
    expect((await proc.step(id, '0x0000', '0x03'))[1]).to.equal('0x00');
    // little-endian signal numbers would read as huge numbers: refused
    await expect(proc.tapeout.staticCall('0x00' + '020000' + '030000', 3, 1, { value: fee })).to.be.reverted;
  });

  for (const name of ['hackathon-halves', 'freelance-draft-signoff', 'grant-milestones']) {
    it(`template ${name}: 500 random beats give identical bytes from the real step and lib/sim.js`, async function () {
      const c = await H.compileChip(name);
      const id = await tapeReal(c.netlistHex, c.nIn, c.nOut);
      const dec = await compare(id, c.netlistHex, c.nIn, c.nOut, 500, 7);
      expect(dec.nNand).to.equal(c.nNand);
      expect(dec.nLatch).to.equal(c.nLatch);
      // the real processor reports the same gate count the compiler printed
      const info = await proc.circuitInfo(id);
      expect(Number(info[3])).to.equal(c.nNand + c.nLatch);
      expect(await proc.netlist(id)).to.equal(c.netlistHex);
    });
  }

  it('40 random chips with up to 12 latches (forward and backward latch reads): 25 beats each match', async function () {
    const rnd = rng(12345);
    for (let n = 0; n < 40; n++) {
      const nIn = 1 + Math.floor(rnd() * 12);
      const records = 3 + Math.floor(rnd() * 25);
      const kinds = [];
      let nLatch = 0;
      for (let i = 0; i < records; i++) {
        const isLatch = rnd() < 0.3 && nLatch < 12;
        if (isLatch) nLatch++;
        kinds.push(isLatch);
      }
      const total = 2 + nIn + records;
      let nl = '';
      for (let i = 0; i < records; i++) {
        const self = 2 + nIn + i;
        nl += kinds[i] ? latchR(Math.floor(rnd() * total)) : nandR(Math.floor(rnd() * self), Math.floor(rnd() * self));
      }
      const nOut = 1 + Math.floor(rnd() * Math.min(records, 10));
      const id = await tapeReal('0x' + nl, nIn, nOut, 2);
      await compare(id, '0x' + nl, nIn, nOut, 25, 1000 + n);
    }
  });

  describe('REF: a chip that uses another taped-out chip', function () {
    let subId, sub2Id, subNl;
    before(async function () {
      // sub: nIn 3 (sigs 2,3,4), nOut 2, one latch. sigs: 5 latch(d=8), 6 NAND(2,5), 7 NAND(3,4), 8 NAND(6,7), 9 NAND(5,8)
      subNl = '0x' + latchR(8) + nandR(2, 5) + nandR(3, 4) + nandR(6, 7) + nandR(5, 8);
      subId = await tapeReal(subNl, 3, 2);
      // sub2: nIn 0, nOut 1, one latch that flips every beat (the shape of the live chips)
      sub2Id = await tapeReal('0x' + latchR(3) + nandR(2, 2), 0, 1);
    });

    it('record layout: 0x02, address (20), id (8 bytes), nIn (1), nOut (1), one 3-byte wire per input', async function () {
      const wires = [4, 2, 3];
      const rec = sim.encodeRef(PROCESSOR, subId, 3, 2, wires);
      expect(rec.length / 2).to.equal(31 + 9);
      const nl = '0x' + rec;
      const id = await tapeReal(nl, 3, 2);
      const info = await proc.circuitInfo(id);
      expect(info.map(Number)).to.deep.equal([3, 2, 1, 5]); // the REF carries the sub chip memory and gate count
      await compare(id, nl, 3, 2, 200, 21, await resolverFor([subId]));
      // The old guess (32-byte id, no pin counts) is refused by the real processor.
      const old = '02' + PROCESSOR.slice(2).toLowerCase() + hx(subId, 32) + s3(2) + s3(3) + s3(4);
      await expect(proc.tapeout.staticCall('0x' + old, 3, 2, { value: fee })).to.be.reverted;
      // Wrong pin counts in the record are refused, here and in lib/sim.js.
      const bad1 = '02' + PROCESSOR.slice(2).toLowerCase() + hx(subId, 8) + '0302' + wires.map(s3).join('').replace(/^/, '');
      const wrongIn = '02' + PROCESSOR.slice(2).toLowerCase() + hx(subId, 8) + '0202' + s3(2) + s3(3);
      const wrongOut = '02' + PROCESSOR.slice(2).toLowerCase() + hx(subId, 8) + '0303' + wires.map(s3).join('');
      await expect(proc.tapeout.staticCall('0x' + wrongIn, 3, 2, { value: fee })).to.be.reverted;
      await expect(proc.tapeout.staticCall('0x' + wrongOut, 3, 2, { value: fee })).to.be.reverted;
      const res = await resolverFor([subId]);
      expect(() => sim.decode('0x' + wrongIn, 3, 2, res)).to.throw();
      expect(() => sim.decode('0x' + wrongOut, 3, 2, res)).to.throw();
      void bad1;
    });

    it('two REFs and latches around them: state bits sit in record order, outputs follow the REF in order', async function () {
      // parent nIn 4 (sigs 2..5)
      // 6 latch(d=9), 7-8 REF(sub, wires 5,3,2), 9 NAND(7,8), 10 latch(d=7), 11-12 REF(sub, wires 6,10,4), 13 NAND(12,9), 14 NAND(13,11)
      const nl =
        '0x' + latchR(9) + sim.encodeRef(PROCESSOR, subId, 3, 2, [5, 3, 2]) + nandR(7, 8) + latchR(7) +
        sim.encodeRef(PROCESSOR, subId, 3, 2, [6, 10, 4]) + nandR(12, 9) + nandR(13, 11);
      const id = await tapeReal(nl, 4, 2, 12);
      const dec = await compare(id, nl, 4, 2, 500, 33, await resolverFor([subId]));
      expect(dec.nState).to.equal(4);
    });

    it('a REF with no inputs (the shape of the live chips) and nested REF both match', async function () {
      const rec = sim.encodeRef(PROCESSOR, sub2Id, 0, 1, []);
      const nl = '0x' + rec;
      const id = await tapeReal(nl, 0, 1);
      await compare(id, nl, 0, 1, 20, 41, await resolverFor([sub2Id]));
      // a chip that reads a REF of a REF
      const nl2 = '0x' + sim.encodeRef(PROCESSOR, id, 0, 1, []) + nandR(2, 2);
      const id2 = await tapeReal(nl2, 0, 1);
      await compare(id2, nl2, 0, 1, 20, 42, await resolverFor([sub2Id, id]));
    });

    it('a REF to an address that is not a registered processor is refused', async function () {
      const nl = '02' + signer.address.slice(2).toLowerCase() + hx(1, 8) + '0101' + s3(2);
      await expect(proc.tapeout.staticCall('0x' + nl, 1, 1, { value: fee })).to.be.reverted;
    });
  });

  it('Tranche on the fork pays the Halves story through the real processor', async function () {
    const [, payer, payee, c1, c2, c3, other, , , feeRecipient] = await ethers.getSigners();
    const chipOwner = signer;
    const eip = await import('../../lib/eip712.js');
    const compiled = await H.compileChip('hackathon-halves');
    const chip = await tapeReal(compiled.netlistHex, compiled.nIn, compiled.nOut);

    const usdt = await (await ethers.getContractFactory('MockUSDT')).deploy();
    const usdt0 = await (await ethers.getContractFactory('MockUSDT0')).deploy();
    const feeToken = await (await ethers.getContractFactory('MockFeeToken')).deploy();
    const tranche = await (await ethers.getContractFactory('Tranche')).deploy(
      FACTORY,
      [await usdt.getAddress(), await usdt0.getAddress(), await feeToken.getAddress()],
      feeRecipient.address,
      H.FEE_BPS,
      H.ROYALTY_BPS,
    );
    await usdt.mint(payer.address, H.USDT(1000));
    await usdt.connect(payer).approve(await tranche.getAddress(), ethers.MaxUint256);

    const { time } = H;
    const now = await time.latest();
    const params = {
      payee: payee.address,
      token: await usdt.getAddress(),
      processor: PROCESSOR,
      circuitId: chip,
      amounts: [H.USDT(500), H.USDT(500), 0n, 0n],
      confirmers: [c1.address, c2.address, c3.address],
      threshold: 2,
      dueAt: now + 30 * 86400,
      quietWindow: 7 * 86400,
      expiry: now + 90 * 86400,
    };
    const rc = await (await tranche.connect(payer).createDeal(params)).wait();
    const ev = rc.logs.map((l) => { try { return tranche.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === 'DealCreated');
    const id = ev.args.id;
    expect((await tranche.getDeal(id)).netlistHash).to.equal(ethers.keccak256(await proc.netlist(chip)));

    const before = await usdt.balanceOf(chipOwner.address);
    await tranche.connect(payee).accept(id, await tranche.termsHashOf(id));
    const first = H.split(H.USDT(500));
    expect(await usdt.balanceOf(payee.address)).to.equal(first.toPayee); // half pays the moment the payee accepts
    expect((await tranche.getDeal(id)).state).to.equal(2n); // still active

    const chainId = (await ethers.provider.getNetwork()).chainId;
    const addr = await tranche.getAddress();
    const sig = async (s) => eip.signConfirm(s, { chainId, tranche: addr, dealId: id, part: 1, termsHash: await tranche.termsHashOf(id) });
    await tranche.connect(other).confirm(id, 1, c1.address, await sig(c1));
    expect(await usdt.balanceOf(payee.address)).to.equal(first.toPayee);
    await tranche.connect(other).confirm(id, 1, c2.address, await sig(c2));
    expect(await usdt.balanceOf(payee.address)).to.equal(first.toPayee * 2n);
    expect((await tranche.getDeal(id)).state).to.equal(3n); // closed
    // fee recipient and the chip owner (royalty) were paid on the real processor's ownerOf
    expect(await usdt.balanceOf(feeRecipient.address)).to.equal(first.fee * 2n);
    expect((await usdt.balanceOf(chipOwner.address)) - before).to.equal(first.royalty * 2n);
  });
});
