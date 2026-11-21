const { expect } = require('chai');
const { ethers } = require('hardhat');
const { nand, latch, hex } = require('./helpers/netlist');

describe('MockProcessor', () => {
  let p, f;
  beforeEach(async () => {
    p = await (await ethers.getContractFactory('MockProcessor')).deploy();
    f = await (await ethers.getContractFactory('MockFactory')).deploy();
  });

  it('half adder (5 NAND) gives sum and carry for all 4 inputs', async () => {
    // inputs a=2 b=3; records start at 4
    const nl = hex([nand(2, 3), nand(2, 4), nand(3, 4), nand(5, 6), nand(4, 4)]);
    await p.tapeout(nl, 2, 2);
    const [nIn, nOut, nState, gates] = await p.circuitInfo(1);
    expect([nIn, nOut, nState, gates].map(Number)).to.deep.equal([2, 2, 0, 5]);
    for (let a = 0; a < 2; a++) {
      for (let b = 0; b < 2; b++) {
        const out = await p.eval(1, '0x0' + (a | (b << 1)));
        // carry = NAND(n4,n4) = NOT(NAND(a,b)) = a&b ; sum = a^b
        const v = parseInt(out.slice(2), 16);
        expect(v & 1, `sum ${a}${b}`).to.equal(a ^ b);
        expect((v >> 1) & 1, `carry ${a}${b}`).to.equal(a & b);
      }
    }
  });

  it('toggle latch over 6 beats', async () => {
    // input t = 2; latch q = 3 (d = 7); n4..n6 xor parts; x = 7
    const rec = [latch(7), nand(3, 2), nand(3, 4), nand(2, 4), nand(5, 6)];
    // sigs: 3 latch, 4 n4, 5 n5, 6 n6, 7 x
    await p.tapeout(hex(rec), 1, 1);
    const [, , nState] = await p.circuitInfo(1);
    expect(Number(nState)).to.equal(1);
    let state = '0x00';
    const outs = [];
    for (let i = 0; i < 6; i++) {
      const [ns, o] = await p.step(1, state, '0x01');
      state = ns;
      outs.push(parseInt(o.slice(2), 16));
    }
    expect(outs).to.deep.equal([1, 0, 1, 0, 1, 0]);
    // with t = 0 memory holds
    const [ns0, o0] = await p.step(1, '0x01', '0x00');
    expect(ns0).to.equal('0x01');
    expect(o0).to.equal('0x01');
  });

  it('malformed netlists revert', async () => {
    await expect(p.tapeout('0x00000200', 2, 1)).to.be.revertedWith('mock: truncated NAND');
    await expect(p.tapeout(hex([nand(2, 9)]), 2, 1)).to.be.revertedWith('mock: forward NAND input');
    await expect(p.tapeout(hex([nand(2, 4)]), 2, 1)).to.be.revertedWith('mock: forward NAND input');
    await expect(p.tapeout('0x07000000', 2, 1)).to.be.revertedWith('mock: bad record');
    await expect(p.tapeout(hex([latch(99)]), 2, 1)).to.be.revertedWith('mock: LATCH input out of range');
    await expect(p.tapeout(hex([nand(2, 3)]), 2, 2)).to.be.revertedWith('mock: too few records');
  });

  it('REF reverts with the stated message', async () => {
    await expect(p.tapeout('0x02' + '11'.repeat(52), 2, 1)).to.be.revertedWith('mock: no REF');
  });

  it('state and output lengths are ceil(n/8) bytes', async () => {
    // 10 inputs, 9 latches (all d = signal 0), then 5 output NANDs
    const rec = [];
    for (let i = 0; i < 9; i++) rec.push(latch(0));
    for (let i = 0; i < 5; i++) rec.push(nand(2, 3));
    await p.tapeout(hex(rec), 10, 5);
    const [nIn, nOut, nState] = await p.circuitInfo(1);
    expect([Number(nIn), Number(nOut), Number(nState)]).to.deep.equal([10, 5, 9]);
    const [ns, o] = await p.step(1, '0x0000', '0x0000');
    expect((ns.length - 2) / 2).to.equal(2); // ceil(9/8)
    expect((o.length - 2) / 2).to.equal(1); // ceil(5/8)
    await expect(p.step(1, '0x00', '0x0000')).to.be.revertedWith('mock: state length');
    await expect(p.step(1, '0x0000', '0x00')).to.be.revertedWith('mock: input length');
  });

  it('factory list and tokens behave', async () => {
    await f.setCPU(await p.getAddress(), true);
    expect(await f.isCPU(await p.getAddress())).to.equal(true);
    const [a, b] = await ethers.getSigners();
    const usdt = await (await ethers.getContractFactory('MockUSDT')).deploy();
    const usd0 = await (await ethers.getContractFactory('MockUSDT0')).deploy();
    for (const t of [usdt, usd0]) {
      expect(await t.decimals()).to.equal(6n);
      await t.mint(a.address, 1_000_000n);
      await t.transfer(b.address, 400_000n);
      expect(await t.balanceOf(b.address)).to.equal(400_000n);
      await t.setBlocked(b.address, true);
      await expect(t.transfer(b.address, 1n)).to.be.revertedWith('blocked');
    }
    // USDT style returns no data, USD0 style returns true
    await usdt.setBlocked(b.address, false);
    const d1 = usdt.interface.encodeFunctionData('transfer', [b.address, 0]);
    expect(await ethers.provider.call({ to: await usdt.getAddress(), from: a.address, data: d1 })).to.equal('0x');
    const d2 = usd0.interface.encodeFunctionData('transfer', [a.address, 0]);
    await usd0.setBlocked(b.address, false);
    expect(BigInt(await ethers.provider.call({ to: await usd0.getAddress(), from: a.address, data: d2 }))).to.equal(1n);
  });
});
