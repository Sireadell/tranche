const { expect } = require('chai');
const { ethers } = require('hardhat');
const H = require('./helpers');
const { USDT, split, time } = H;
const { nand, latch, hex } = require('./helpers/netlist');

const DAY = 86400;

describe('Tranche core', () => {
  let env, halves, freelance, grant;
  beforeEach(async () => {
    env = await H.deployAll();
    halves = (await H.tape(env.processor, 'hackathon-halves', env.chipOwner)).id;
    freelance = (await H.tape(env.processor, 'freelance-draft-signoff', env.chipOwner)).id;
    grant = (await H.tape(env.processor, 'grant-milestones', env.chipOwner)).id;
  });

  const bal = (t, a) => t.balanceOf(a.address || a);
  const th = (id) => env.tranche.termsHashOf(id);
  async function newHalves(over = {}) {
    const p = await H.dealParams(env, halves, over);
    const id = await H.createDeal(env, p);
    return { id, p };
  }

  describe('createDeal (anyone, becomes the payer)', () => {
    it('stores the deal, pulls the total and gives a terms hash', async () => {
      const before = await bal(env.usdt, env.payer);
      const { id, p } = await newHalves();
      expect(id).to.equal(1n);
      expect(before - (await bal(env.usdt, env.payer))).to.equal(USDT(1000));
      expect(await bal(env.usdt, await env.tranche.getAddress())).to.equal(USDT(1000));
      const d = await env.tranche.getDeal(id);
      expect(d.payer).to.equal(env.payer.address);
      expect(d.payee).to.equal(p.payee);
      expect(d.state).to.equal(1n); // Funded
      expect(d.nState).to.equal(2n);
      expect(d.netlistHash).to.equal(ethers.keccak256(await env.processor.netlist(halves)));
      expect(await th(id)).to.not.equal(ethers.ZeroHash);
      // two different deals never share a terms hash
      const second = await H.createDeal(env, p);
      expect(await th(second)).to.not.equal(await th(id));
    });
    it('works with a token that returns bool and with a token that returns nothing', async () => {
      const p = await H.dealParams(env, halves, { token: await env.usdt0.getAddress() });
      await H.createDeal(env, p);
      expect(await bal(env.usdt0, await env.tranche.getAddress())).to.equal(USDT(1000));
    });
    it('refuses bad payee, token, processor and chip shape', async () => {
      const t = env.tranche.connect(env.payer);
      const base = await H.dealParams(env, halves);
      await expect(t.createDeal({ ...base, payee: ethers.ZeroAddress })).to.be.revertedWith('payee is zero');
      await expect(t.createDeal({ ...base, payee: env.payer.address })).to.be.revertedWith('payee is payer');
      await expect(t.createDeal({ ...base, token: env.other.address })).to.be.revertedWith('token not allowed');
      const stranger = await (await ethers.getContractFactory('MockProcessor')).deploy();
      await expect(t.createDeal({ ...base, processor: await stranger.getAddress() })).to.be.revertedWith('not a TapeOut processor');
      // wrong pin counts
      const small = await H.tape(env.processor, 'chip X\nout pay0 = 1\n', env.chipOwner);
      const tiny = hex([nand(2, 3)]);
      await env.processor.tapeout(tiny, 2, 1);
      await expect(t.createDeal({ ...base, circuitId: await env.processor.nextId() - 1n })).to.be.revertedWith('chip needs 10 inputs and 5 outputs');
      expect(small.id).to.be.gt(0n);
      // too much memory: 65 latches
      const rec = [];
      for (let i = 0; i < 65; i++) rec.push(latch(0));
      for (let i = 0; i < 5; i++) rec.push(nand(2, 3));
      await env.processor.tapeout(hex(rec), 10, 5);
      await expect(t.createDeal({ ...base, circuitId: (await env.processor.nextId()) - 1n })).to.be.revertedWith('chip memory too large');
      // a circuit that does not exist
      await expect(t.createDeal({ ...base, circuitId: 999 })).to.be.reverted;
    });
    it('refuses bad amounts, confirmers, thresholds and dates', async () => {
      const t = env.tranche.connect(env.payer);
      const base = await H.dealParams(env, halves);
      await expect(t.createDeal({ ...base, amounts: [0n, 0n, 0n, 0n] })).to.be.revertedWith('nothing to pay');
      await expect(t.createDeal({ ...base, amounts: [10n ** 15n + 1n, 0n, 0n, 0n] })).to.be.revertedWith('amount too large');
      const nine = Array.from({ length: 9 }, (_, i) => ethers.Wallet.createRandom().address);
      await expect(t.createDeal({ ...base, confirmers: nine, threshold: 2 })).to.be.revertedWith('too many confirmers');
      await expect(t.createDeal({ ...base, confirmers: [env.c1.address, env.c1.address], threshold: 1 })).to.be.revertedWith('duplicate confirmer');
      await expect(t.createDeal({ ...base, confirmers: [ethers.ZeroAddress], threshold: 1 })).to.be.revertedWith('confirmer is zero');
      await expect(t.createDeal({ ...base, threshold: 0 })).to.be.revertedWith('bad threshold');
      await expect(t.createDeal({ ...base, threshold: 4 })).to.be.revertedWith('bad threshold');
      await expect(t.createDeal({ ...base, confirmers: [], threshold: 1 })).to.be.revertedWith('threshold needs confirmers');
      const now = await time.latest();
      await expect(t.createDeal({ ...base, expiry: now })).to.be.revertedWith('expiry in the past');
      await expect(t.createDeal({ ...base, expiry: now + 5 * 365 * DAY + 100 })).to.be.revertedWith('expiry too far');
      await expect(t.createDeal({ ...base, dueAt: base.expiry + 1 })).to.be.revertedWith('due after expiry');
      await expect(t.createDeal({ ...base, quietWindow: 365 * DAY + 1 })).to.be.revertedWith('quiet window too long');
      // the largest allowed amount and no confirmers are fine
      await env.usdt.mint(env.payer.address, 10n ** 15n);
      await t.createDeal({ ...base, amounts: [10n ** 15n, 0n, 0n, 0n], confirmers: [], threshold: 0 });
    });
    it('refuses a chip that does not run on a dry run', async () => {
      const f = (await H.tape(env.flaky, 'hackathon-halves', env.chipOwner)).id;
      await env.flaky.setBroken(true);
      const base = await H.dealParams(env, f, { processor: await env.flaky.getAddress() });
      await expect(env.tranche.connect(env.payer).createDeal(base)).to.be.revertedWith('chip does not run');
      await env.flaky.setBroken(false);
      await env.flaky.setShortAnswer(true);
      await expect(env.tranche.connect(env.payer).createDeal(base)).to.be.revertedWith('chip does not run');
    });
    it('refuses a deposit that arrives short (token with a transfer fee)', async () => {
      const base = await H.dealParams(env, halves, { token: await env.feeToken.getAddress() });
      await expect(env.tranche.connect(env.payer).createDeal(base)).to.be.revertedWith('deposit mismatch');
    });
    it('anyone can be a payer', async () => {
      const p = await H.dealParams(env, halves);
      await env.usdt.mint(env.other.address, USDT(1000));
      await env.usdt.connect(env.other).approve(await env.tranche.getAddress(), ethers.MaxUint256);
      const id = await H.createDeal(env, { ...p, payee: env.payer.address }, env.other);
      expect((await env.tranche.getDeal(id)).payer).to.equal(env.other.address);
    });
  });

  describe('cancel (payer, Funded only)', () => {
    it('returns everything with no fee and closes', async () => {
      const { id } = await newHalves();
      const before = await bal(env.usdt, env.payer);
      await expect(env.tranche.connect(env.payer).cancel(id)).to.emit(env.tranche, 'Cancelled').withArgs(id, USDT(1000));
      expect((await bal(env.usdt, env.payer)) - before).to.equal(USDT(1000));
      expect(await bal(env.usdt, await env.tranche.getAddress())).to.equal(0n);
      expect((await env.tranche.getDeal(id)).state).to.equal(3n);
      await expect(env.tranche.connect(env.payer).cancel(id)).to.be.revertedWith('not funded');
    });
    it('refused for anyone else and after accept', async () => {
      const { id } = await newHalves();
      await expect(env.tranche.connect(env.payee).cancel(id)).to.be.revertedWith('only payer');
      await expect(env.tranche.connect(env.other).cancel(id)).to.be.revertedWith('only payer');
      await env.tranche.connect(env.payee).accept(id, await th(id));
      await expect(env.tranche.connect(env.payer).cancel(id)).to.be.revertedWith('not funded');
      await expect(env.tranche.connect(env.payer).cancel(77)).to.be.revertedWith('not funded');
    });
  });

  describe('accept (payee, Funded only, hash must match)', () => {
    it('goes Active and pays part 0 straight away (halves), fee and royalty exact', async () => {
      const { id } = await newHalves();
      const s = split(USDT(500));
      expect(s).to.deep.equal({ fee: 1_500_000n, royalty: 500_000n, toPayee: 498_000_000n });
      await expect(env.tranche.connect(env.payee).accept(id, await th(id)))
        .to.emit(env.tranche, 'Accepted').withArgs(id)
        .and.to.emit(env.tranche, 'PartPaid').withArgs(id, 0, s.toPayee, s.fee, s.royalty);
      expect(await bal(env.usdt, env.payee)).to.equal(s.toPayee);
      expect(await bal(env.usdt, env.feeRecipient)).to.equal(s.fee);
      expect(await bal(env.usdt, env.chipOwner)).to.equal(s.royalty); // royalty goes to the chip owner
      const d = await env.tranche.getDeal(id);
      expect(d.state).to.equal(2n);
      expect(d.paidMask).to.equal(1n);
      expect(await bal(env.usdt, await env.tranche.getAddress())).to.equal(USDT(500));
    });
    it('refused for the wrong caller, wrong hash, wrong state and an expired deal', async () => {
      const { id } = await newHalves();
      const h = await th(id);
      await expect(env.tranche.connect(env.payer).accept(id, h)).to.be.revertedWith('only payee');
      await expect(env.tranche.connect(env.other).accept(id, h)).to.be.revertedWith('only payee');
      await expect(env.tranche.connect(env.payee).accept(id, ethers.id('other terms'))).to.be.revertedWith('terms differ');
      await env.tranche.connect(env.payee).accept(id, h);
      await expect(env.tranche.connect(env.payee).accept(id, h)).to.be.revertedWith('not funded');
      const second = (await newHalves()).id;
      await time.increase(91 * DAY);
      await expect(env.tranche.connect(env.payee).accept(second, await th(second))).to.be.revertedWith('deal expired');
    });
  });

  describe('declareDone, poke, views (halves story)', () => {
    let id;
    beforeEach(async () => {
      id = (await newHalves()).id;
      await env.tranche.connect(env.payee).accept(id, await th(id));
    });
    it('declareDone: payee only, active only, once', async () => {
      await expect(env.tranche.connect(env.other).declareDone(id, env.usdt.target)).to.be.revertedWith('only payee');
      await expect(env.tranche.connect(env.payer).declareDone(id, env.usdt.target)).to.be.revertedWith('only payee');
      await expect(env.tranche.connect(env.payee).declareDone(id, env.usdt.target)).to.emit(env.tranche, 'DoneDeclared').withArgs(id, env.usdt.target);
      await expect(env.tranche.connect(env.payee).declareDone(id, env.usdt.target)).to.be.revertedWith('already declared');
      const fresh = (await newHalves()).id;
      await expect(env.tranche.connect(env.payee).declareDone(fresh, env.usdt.target)).to.be.revertedWith('not active');
    });
    it('poke: anyone, active only; does nothing when nothing changed', async () => {
      await expect(env.tranche.connect(env.other).poke(id)).to.not.emit(env.tranche, 'PartPaid');
      const fresh = (await newHalves()).id;
      await expect(env.tranche.connect(env.other).poke(fresh)).to.be.revertedWith('not active');
      await expect(env.tranche.connect(env.other).poke(999)).to.be.revertedWith('not active');
    });
    it('Halves: confirmations pay the second half, deal closes', async () => {
      await env.tranche.h_ok(id, 1);
      const s = split(USDT(500));
      expect(await bal(env.usdt, env.payee)).to.equal(s.toPayee * 2n);
      expect((await env.tranche.getDeal(id)).state).to.equal(3n);
      expect(await bal(env.usdt, await env.tranche.getAddress())).to.equal(0n);
      await expect(env.tranche.poke(id)).to.be.revertedWith('not active');
    });
    it('Ghosted: silence plus live code pays after the quiet window', async () => {
      await env.tranche.connect(env.payee).declareDone(id, await env.usdt.getAddress());
      await time.increase(6 * DAY);
      await env.tranche.poke(id);
      expect((await env.tranche.getDeal(id)).paidMask).to.equal(1n);
      await time.increase(2 * DAY);
      await env.tranche.connect(env.other).poke(id);
      expect((await env.tranche.getDeal(id)).state).to.equal(3n);
      expect(await bal(env.usdt, env.payee)).to.equal(split(USDT(500)).toPayee * 2n);
    });
    it('no code at the target means no silence payment', async () => {
      await env.tranche.connect(env.payee).declareDone(id, env.other.address);
      await time.increase(8 * DAY);
      await env.tranche.poke(id);
      expect((await env.tranche.getDeal(id)).paidMask).to.equal(1n);
      const inputs = await env.tranche.inputsNow(id);
      const v = parseInt(inputs.slice(2, 4), 16) | (parseInt(inputs.slice(4, 6), 16) << 8);
      expect((v >> 5) & 1).to.equal(0); // live
      expect((v >> 7) & 1).to.equal(1); // quiet
    });
    it('Expired: an objection blocks silence, end date refunds the payer with no fee', async () => {
      await env.tranche.connect(env.payee).declareDone(id, await env.usdt.getAddress());
      await env.tranche.h_object(id);
      await time.increase(8 * DAY);
      await env.tranche.poke(id);
      expect((await env.tranche.getDeal(id)).paidMask).to.equal(1n);
      const before = await bal(env.usdt, env.payer);
      await time.increase(90 * DAY);
      await expect(env.tranche.poke(id)).to.emit(env.tranche, 'Refunded').withArgs(id, USDT(500));
      expect((await bal(env.usdt, env.payer)) - before).to.equal(USDT(500));
      expect((await env.tranche.getDeal(id)).state).to.equal(3n);
      expect(await bal(env.usdt, await env.tranche.getAddress())).to.equal(0n);
    });
    it('views: inputsNow and previewBeat show what the next beat sees', async () => {
      expect(await env.tranche.inputsNow(id)).to.equal('0x0100'); // accepted only
      const [ok, outs, ns] = await env.tranche.previewBeat(id);
      expect(ok).to.equal(true);
      expect(outs).to.equal('0x01'); // pay0 would fire again but is already paid
      expect(ns.length).to.equal(4);
      expect(await th(id)).to.equal((await env.tranche.getDeal(id)).termsHash);
    });
  });

  describe('fee math to the unit on 6-decimal amounts', () => {
    it('odd amounts floor the fee and royalty, payee gets the rest', async () => {
      const amounts = [333_333n, 7_777_777n, 1n, 999_999n];
      const f = (await H.tape(env.processor, `chip Four
out pay0 = accepted
out pay1 = accepted
out pay2 = accepted
out pay3 = accepted
`, env.chipOwner)).id;
      const p = await H.dealParams(env, f, { amounts, confirmers: [], threshold: 0 });
      const id = await H.createDeal(env, p);
      await env.tranche.connect(env.payee).accept(id, await th(id));
      let toPayee = 0n, fee = 0n, roy = 0n;
      for (const a of amounts) {
        const s = split(a);
        toPayee += s.toPayee; fee += s.fee; roy += s.royalty;
      }
      expect(await bal(env.usdt, env.payee)).to.equal(toPayee);
      expect(await bal(env.usdt, env.feeRecipient)).to.equal(fee);
      expect(await bal(env.usdt, env.chipOwner)).to.equal(roy);
      const total = amounts.reduce((a, b) => a + b, 0n);
      expect(toPayee + fee + roy).to.equal(total);
      expect(split(1n)).to.deep.equal({ fee: 0n, royalty: 0n, toPayee: 1n });
      expect((await env.tranche.getDeal(id)).state).to.equal(3n);
    });
    it('a part with amount 0 is skipped and does not block closing', async () => {
      const p = await H.dealParams(env, halves, { amounts: [USDT(100), 0n, 0n, 0n] });
      const id = await H.createDeal(env, p);
      await env.tranche.connect(env.payee).accept(id, await th(id));
      expect((await env.tranche.getDeal(id)).state).to.equal(3n);
      expect(await bal(env.usdt, env.payee)).to.equal(split(USDT(100)).toPayee);
    });
    it('zero fee and royalty rates pay the full amount', async () => {
      const e2 = await H.deployAll({ feeBps: 0n, royaltyBps: 0n });
      const h = (await H.tape(e2.processor, 'hackathon-halves', e2.chipOwner)).id;
      const p = await H.dealParams(e2, h);
      const id = await H.createDeal(e2, p);
      await e2.tranche.connect(e2.payee).accept(id, await e2.tranche.termsHashOf(id));
      expect(await e2.usdt.balanceOf(e2.payee.address)).to.equal(USDT(500));
    });
    it('constructor rejects fees above the hard caps', async () => {
      const F = await ethers.getContractFactory('Tranche');
      const a = [await env.usdt.getAddress()];
      const f = await env.factory.getAddress();
      await expect(F.deploy(f, a, env.feeRecipient.address, 101, 0)).to.be.revertedWith('fee too high');
      await expect(F.deploy(f, a, env.feeRecipient.address, 0, 51)).to.be.revertedWith('royalty too high');
      await F.deploy(f, a, env.feeRecipient.address, 100, 50);
    });
  });

  describe('royalty fallback', () => {
    it('goes to the fee recipient when ownerOf reverts or gives zero', async () => {
      for (const mode of [1, 2]) {
        const e = await H.deployAll();
        const f = (await H.tape(e.flaky, 'hackathon-halves', e.chipOwner)).id;
        await e.flaky.setOwnerMode(mode);
        const p = await H.dealParams(e, f, { processor: await e.flaky.getAddress() });
        const id = await H.createDeal(e, p);
        await e.tranche.connect(e.payee).accept(id, await e.tranche.termsHashOf(id));
        const s = split(USDT(500));
        expect(await e.usdt.balanceOf(e.feeRecipient.address)).to.equal(s.fee + s.royalty);
        expect(await e.usdt.balanceOf(e.chipOwner.address)).to.equal(0n);
      }
    });
  });

  describe('credit (send fails, for example a blocked payee)', () => {
    it('becomes credit and is claimable by withdrawCredit', async () => {
      const { id } = await newHalves();
      await env.usdt.setBlocked(env.payee.address, true);
      const s = split(USDT(500));
      await expect(env.tranche.connect(env.payee).accept(id, await th(id)))
        .to.emit(env.tranche, 'Credited').withArgs(env.payee.address, await env.usdt.getAddress(), s.toPayee);
      expect(await bal(env.usdt, env.payee)).to.equal(0n);
      expect(await env.tranche.credit(env.payee.address, await env.usdt.getAddress())).to.equal(s.toPayee);
      await expect(env.tranche.connect(env.payee).withdrawCredit(await env.usdt.getAddress())).to.be.reverted; // still blocked
      expect(await env.tranche.credit(env.payee.address, await env.usdt.getAddress())).to.equal(s.toPayee);
      await env.usdt.setBlocked(env.payee.address, false);
      await env.tranche.connect(env.payee).withdrawCredit(await env.usdt.getAddress());
      expect(await bal(env.usdt, env.payee)).to.equal(s.toPayee);
      await expect(env.tranche.connect(env.payee).withdrawCredit(await env.usdt.getAddress())).to.be.revertedWith('no credit');
      await expect(env.tranche.connect(env.other).withdrawCredit(await env.usdt.getAddress())).to.be.revertedWith('no credit');
    });
    it('a blocked payer still closes the deal, refund becomes credit', async () => {
      const { id } = await newHalves();
      await env.tranche.connect(env.payee).accept(id, await th(id));
      await env.tranche.connect(env.payee).declareDone(id, env.other.address);
      await env.usdt.setBlocked(env.payer.address, true);
      await time.increase(91 * DAY);
      await env.tranche.poke(id);
      expect((await env.tranche.getDeal(id)).state).to.equal(3n);
      expect(await env.tranche.credit(env.payer.address, await env.usdt.getAddress())).to.equal(USDT(500));
    });
  });

  describe('chip failure and rescue', () => {
    let f, id, fe;
    beforeEach(async () => {
      fe = await H.deployAll();
      env = fe;
      f = (await H.tape(fe.flaky, 'hackathon-halves', fe.chipOwner)).id;
      const p = await H.dealParams(fe, f, { processor: await fe.flaky.getAddress() });
      id = await H.createDeal(fe, p);
      await fe.tranche.connect(fe.payee).accept(id, await fe.tranche.termsHashOf(id));
    });
    it('a failing chip emits ChipFailed, changes nothing and does not revert', async () => {
      await fe.flaky.setBroken(true);
      const before = await fe.tranche.getDeal(id);
      await expect(fe.tranche.h_ok(id, 1)).to.emit(fe.tranche, 'ChipFailed').withArgs(id);
      const after = await fe.tranche.getDeal(id);
      expect(after.chipState).to.equal(before.chipState);
      expect(after.paidMask).to.equal(before.paidMask);
      expect(after.okMask).to.equal(2n); // the confirmation still recorded
      expect(after.state).to.equal(2n);
      await fe.flaky.setBroken(false);
      await fe.tranche.poke(id); // recovers and pays part 1 from the recorded confirmation
      expect((await fe.tranche.getDeal(id)).state).to.equal(3n);
    });
    it('a wrong-length answer counts as a failure', async () => {
      await fe.flaky.setShortAnswer(true);
      await expect(fe.tranche.poke(id)).to.emit(fe.tranche, 'ChipFailed');
    });
    it('rescue is refused while the chip works, and before expiry plus 180 days', async () => {
      await time.increase(91 * DAY);
      await expect(fe.tranche.rescue(id)).to.be.revertedWith('too early');
      await time.increase(181 * DAY);
      await expect(fe.tranche.rescue(id)).to.be.revertedWith('chip still works');
    });
    it('rescue returns the unpaid money to the payer once the chip really fails', async () => {
      await fe.flaky.setBroken(true);
      await time.increase(91 * DAY);
      await expect(fe.tranche.connect(fe.other).rescue(id)).to.be.revertedWith('too early');
      await time.increase(178 * DAY); // expiry + 180 days is at 270 days
      await expect(fe.tranche.rescue(id)).to.be.revertedWith('too early');
      await time.increase(2 * DAY);
      const before = await fe.usdt.balanceOf(fe.payer.address);
      await expect(fe.tranche.connect(fe.other).rescue(id)).to.emit(fe.tranche, 'Rescued').withArgs(id, USDT(500));
      expect((await fe.usdt.balanceOf(fe.payer.address)) - before).to.equal(USDT(500));
      expect((await fe.tranche.getDeal(id)).state).to.equal(3n);
      await expect(fe.tranche.rescue(id)).to.be.revertedWith('not active');
    });
    it('rescue is refused on a Funded deal', async () => {
      const p = await H.dealParams(fe, f, { processor: await fe.flaky.getAddress() });
      const id2 = await H.createDeal(fe, p);
      await expect(fe.tranche.rescue(id2)).to.be.revertedWith('not active');
    });
  });

  describe('templates through the escrow', () => {
    it('freelancer: draft ok pays part 0, sign-off pays part 1, refund is only for unpaid', async () => {
      const p = await H.dealParams(env, freelance, { amounts: [USDT(200), USDT(800), 0n, 0n] });
      const id = await H.createDeal(env, p);
      await env.tranche.connect(env.payee).accept(id, await th(id));
      expect(await bal(env.usdt, env.payee)).to.equal(0n); // needs ok0 first
      await env.tranche.h_ok(id, 0);
      expect(await bal(env.usdt, env.payee)).to.equal(split(USDT(200)).toPayee);
      await env.tranche.connect(env.payee).declareDone(id, ethers.ZeroAddress);
      await time.increase(8 * DAY);
      await env.tranche.poke(id); // silence is yes
      expect((await env.tranche.getDeal(id)).state).to.equal(3n);
      expect(await bal(env.usdt, env.payee)).to.equal(split(USDT(200)).toPayee + split(USDT(800)).toPayee);
    });
    it('grant: three parts in order, last not before the due date', async () => {
      const p = await H.dealParams(env, grant, { amounts: [USDT(100), USDT(200), USDT(300), 0n] });
      const id = await H.createDeal(env, p);
      await env.tranche.connect(env.payee).accept(id, await th(id));
      await env.tranche.h_ok(id, 2); // ok2 before part 1: nothing pays
      expect((await env.tranche.getDeal(id)).paidMask).to.equal(0n);
      await env.tranche.h_ok(id, 1); // still needs paid0
      expect((await env.tranche.getDeal(id)).paidMask).to.equal(0n);
      await env.tranche.h_ok(id, 0); // pays 0, then 1 in the same call, then 2 waits for due
      expect((await env.tranche.getDeal(id)).paidMask).to.equal(3n);
      await time.increase(31 * DAY);
      await env.tranche.poke(id);
      expect((await env.tranche.getDeal(id)).state).to.equal(3n);
      const sum = [100, 200, 300].reduce((a, v) => a + split(USDT(v)).toPayee, 0n);
      expect(await bal(env.usdt, env.payee)).to.equal(sum);
    });
    it('beats before accept do nothing: poke and declareDone are refused on a Funded deal', async () => {
      const { id } = await newHalves();
      await expect(env.tranche.poke(id)).to.be.revertedWith('not active');
      await expect(env.tranche.h_ok(id, 1)).to.be.revertedWith('not active');
    });
  });

  describe('beat loop', () => {
    it('stops after 4 beats in one call', async () => {
      // A chip whose memory keeps changing: toggles every beat, so it never settles.
      const f = (await H.tape(env.processor, `chip Toggle
latch t = !t
out pay0 = 0
`, env.chipOwner)).id;
      const p = await H.dealParams(env, f, { confirmers: [], threshold: 0 });
      const id = await H.createDeal(env, p);
      const rc = await (await env.tranche.connect(env.payee).accept(id, await th(id))).wait();
      const beats = rc.logs.filter((l) => { try { return env.tranche.interface.parseLog(l).name === 'Beat'; } catch { return false; } });
      expect(beats.length).to.equal(4);
    });
  });
});
