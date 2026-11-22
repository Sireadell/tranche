const { expect } = require('chai');
const { ethers } = require('hardhat');
const H = require('./helpers');
const { USDT, split, time } = H;

const DAY = 86400;

describe('Attack tests', () => {
  let env, eip, chainId, trancheAddr, halves, grant;
  before(async () => {
    eip = await import('../lib/eip712.js');
  });
  beforeEach(async () => {
    env = await H.deployAll({ contract: 'Tranche' });
    halves = (await H.tape(env.processor, 'hackathon-halves', env.chipOwner)).id;
    grant = (await H.tape(env.processor, 'grant-milestones', env.chipOwner)).id;
    chainId = (await ethers.provider.getNetwork()).chainId;
    trancheAddr = await env.tranche.getAddress();
  });

  const th = (i) => env.tranche.termsHashOf(i);
  const bal = (t, a) => t.balanceOf(a.address || a);
  const sigC = async (signer, id, part) =>
    eip.signConfirm(signer, { chainId, tranche: trancheAddr, dealId: id, part, termsHash: await th(id) });
  const sigO = async (signer, id) =>
    eip.signObject(signer, { chainId, tranche: trancheAddr, dealId: id, termsHash: await th(id) });
  async function newActive(chip = halves, over = {}, proc = env.processor) {
    const p = await H.dealParams(env, chip, { processor: await proc.getAddress(), ...over });
    const id = await H.createDeal(env, p);
    await env.tranche.connect(env.payee).accept(id, await th(id));
    return id;
  }

  describe('a hostile processor cannot freeze or steal money', () => {
    let hp, hid;
    beforeEach(async () => {
      hp = await (await ethers.getContractFactory('HostileProcessor')).deploy();
      await env.factory.setCPU(await hp.getAddress(), true);
      hid = (await H.tape(hp, 'hackathon-halves', env.chipOwner)).id;
    });
    for (const [mode, name] of [[1, 'burns all gas'], [2, 'answers with 200 KB'], [3, 'answers with bad offsets'], [4, 'returns oversize state'], [5, 'reverts with a 50 KB message']]) {
      it('step that ' + name + ': beat reports ChipFailed, nothing moves, confirmations still record', async () => {
        const id = await newActive(hid, {}, hp);
        const before = await env.tranche.getDeal(id);
        await hp.setStepMode(mode);
        await expect(env.tranche.connect(env.other).poke(id, { gasLimit: 6_000_000 })).to.emit(env.tranche, 'ChipFailed').withArgs(id);
        const sig = await sigC(env.c1, id, 1);
        await expect(env.tranche.confirm(id, 1, env.c1.address, sig, { gasLimit: 6_000_000 })).to.emit(env.tranche, 'ChipFailed');
        const after = await env.tranche.getDeal(id);
        expect(after.paidMask).to.equal(before.paidMask);
        expect(after.chipState).to.equal(before.chipState);
        expect(after.state).to.equal(2n);
        expect(after.okMask).to.equal(0n); // 1 of 2 confirmers only
        // the chip heals: everything recorded counts, money moves once
        await hp.setStepMode(0);
        await env.tranche.confirm(id, 1, env.c2.address, await sigC(env.c2, id, 1));
        expect((await env.tranche.getDeal(id)).state).to.equal(3n);
        expect(await bal(env.usdt, trancheAddr)).to.equal(0n);
      });
      it('step that ' + name + ': after expiry plus 180 days anyone can send the unpaid money back', async () => {
        const id = await newActive(hid, {}, hp);
        await hp.setStepMode(mode);
        await time.increase(271 * DAY);
        const before = await bal(env.usdt, env.payer);
        await env.tranche.connect(env.other).rescue(id, { gasLimit: 6_000_000 });
        expect((await bal(env.usdt, env.payer)) - before).to.equal(USDT(500));
        expect(await bal(env.usdt, trancheAddr)).to.equal(0n);
      });
    }

    for (const [mode, name] of [[1, 'burns all gas'], [2, 'answers with 300 KB'], [3, 'answers with a value above 160 bits']]) {
      it('ownerOf that ' + name + ': payee is still paid, royalty falls back to the fee recipient', async () => {
        const id = await H.createDeal(env, await H.dealParams(env, hid, { processor: await hp.getAddress() }));
        await hp.setOwnerAttack(mode);
        await env.tranche.connect(env.payee).accept(id, await th(id), { gasLimit: 6_000_000 });
        const s = split(USDT(500));
        expect(await bal(env.usdt, env.payee)).to.equal(s.toPayee);
        expect(await bal(env.usdt, env.feeRecipient)).to.equal(s.fee + s.royalty);
        expect(await bal(env.usdt, env.chipOwner)).to.equal(0n);
      });
    }
  });

  describe('re-entry from a token callback', () => {
    let hook, tr, actor, fr;
    beforeEach(async () => {
      hook = await (await ethers.getContractFactory('HookToken')).deploy();
      fr = env.feeRecipient;
      tr = await (await ethers.getContractFactory('Tranche')).deploy(
        await env.factory.getAddress(), [await hook.getAddress()], fr.address, 30, 10);
      actor = await (await ethers.getContractFactory('ReentrantActor')).deploy();
      await hook.mint(env.payer.address, USDT(10000));
      await hook.mint(await actor.getAddress(), USDT(10000));
      await hook.connect(env.payer).approve(await tr.getAddress(), ethers.MaxUint256);
    });
    const params = async (over = {}) => ({ ...(await H.dealParams(env, halves, { token: await hook.getAddress() })), ...over });

    it('a payee that tries every function when paid gets nothing extra', async () => {
      const a = await actor.getAddress();
      await tr.connect(env.payer).createDeal(await params({ payee: a }));
      await actor.setup(await tr.getAddress(), 1, await hook.getAddress());
      await actor.arm(true);
      await actor.callAccept(1, await tr.termsHashOf(1));
      expect(await actor.attempts()).to.be.gt(0n);
      expect(await actor.successes()).to.equal(0n);
      const s = split(USDT(500));
      expect(await hook.balanceOf(a)).to.equal(USDT(10000) + s.toPayee);
      expect(await hook.balanceOf(await tr.getAddress())).to.equal(USDT(500));
      expect((await tr.getDeal(1)).paidMask).to.equal(1n);
    });

    it('a payer contract that tries every function when refunded gets exactly its money back', async () => {
      const a = await actor.getAddress();
      await actor.approveToken(await hook.getAddress(), await tr.getAddress());
      const p = await params();
      const data = tr.interface.encodeFunctionData('createDeal', [p]);
      await actor.forward(await tr.getAddress(), data);
      await actor.setup(await tr.getAddress(), 1, await hook.getAddress());
      expect(await hook.balanceOf(a)).to.equal(USDT(9000));
      await actor.arm(true);
      await actor.callCancel(1);
      expect(await actor.attempts()).to.be.gt(0n);
      expect(await actor.successes()).to.equal(0n);
      expect(await hook.balanceOf(a)).to.equal(USDT(10000));
      expect(await hook.balanceOf(await tr.getAddress())).to.equal(0n);
      expect((await tr.getDeal(1)).state).to.equal(3n);
    });

    it('re-entry during a refund after expiry also fails', async () => {
      const a = await actor.getAddress();
      await actor.approveToken(await hook.getAddress(), await tr.getAddress());
      await actor.forward(await tr.getAddress(), tr.interface.encodeFunctionData('createDeal', [await params()]));
      await actor.setup(await tr.getAddress(), 1, await hook.getAddress());
      await tr.connect(env.payee).accept(1, await tr.termsHashOf(1));
      await actor.arm(true);
      await time.increase(91 * DAY);
      await tr.connect(env.other).poke(1);
      expect(await actor.successes()).to.equal(0n);
      expect(await hook.balanceOf(a)).to.equal(USDT(10000) - USDT(1000) + USDT(500)); // 1000 in, unpaid 500 back
      expect(await hook.balanceOf(await tr.getAddress())).to.equal(0n);
    });
  });

  describe('signatures', () => {
    let id;
    beforeEach(async () => {
      id = await newActive();
    });
    it('a flipped-s copy of a valid signature is refused', async () => {
      const sig = ethers.Signature.from(await sigC(env.c1, id, 1));
      const n = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');
      const highS = n - BigInt(sig.s);
      const flipped = ethers.concat([sig.r, ethers.toBeHex(highS, 32), ethers.toBeHex(sig.v === 27 ? 28 : 27, 1)]);
      await expect(env.tranche.confirm(id, 1, env.c1.address, flipped)).to.be.revertedWith('bad signature');
    });
    it('a short, long or empty signature is refused', async () => {
      await expect(env.tranche.confirm(id, 1, env.c1.address, '0x')).to.be.revertedWith('bad signature');
      await expect(env.tranche.confirm(id, 1, env.c1.address, '0x' + '11'.repeat(64))).to.be.revertedWith('bad signature');
      await expect(env.tranche.confirm(id, 1, env.c1.address, '0x' + '11'.repeat(66))).to.be.revertedWith('bad signature');
    });
    it('a confirmer of one deal cannot act on a deal that does not name them', async () => {
      const p = await H.dealParams(env, halves, { confirmers: [env.c3.address], threshold: 1 });
      const id2 = await H.createDeal(env, p);
      await env.tranche.connect(env.payee).accept(id2, await th(id2));
      await expect(env.tranche.confirm(id2, 1, env.c1.address, await sigC(env.c1, id2, 1))).to.be.revertedWith('not a confirmer');
      await expect(env.tranche.object(id2, env.c1.address, await sigO(env.c1, id2))).to.be.revertedWith('not a confirmer');
    });
    it('a contract wallet that reverts, or says yes to everything, hurts nobody else', async () => {
      const bad = await (await ethers.getContractFactory('BadWallet1271')).deploy(0);
      const yes = await (await ethers.getContractFactory('BadWallet1271')).deploy(2);
      const burn = await (await ethers.getContractFactory('BadWallet1271')).deploy(1);
      const addrs = [await bad.getAddress(), await yes.getAddress(), await burn.getAddress(), env.c1.address];
      const id2 = await H.createDeal(env, await H.dealParams(env, halves, { confirmers: addrs, threshold: 2 }));
      await env.tranche.connect(env.payee).accept(id2, await th(id2));
      await expect(env.tranche.confirm(id2, 1, addrs[0], '0x1234')).to.be.revertedWith('bad signature');
      await expect(env.tranche.confirm(id2, 1, addrs[2], '0x1234', { gasLimit: 1_000_000 })).to.be.reverted;
      // the always-yes wallet counts once, then needs a second distinct confirmer
      await env.tranche.confirm(id2, 1, addrs[1], '0x00');
      await expect(env.tranche.confirm(id2, 1, addrs[1], '0x00')).to.be.revertedWith('already confirmed');
      expect((await env.tranche.getDeal(id2)).state).to.equal(2n);
      await env.tranche.confirm(id2, 1, env.c1.address, await sigC(env.c1, id2, 1));
      expect((await env.tranche.getDeal(id2)).state).to.equal(3n);
    });
    it('a confirmation landing after the end date refunds once; later calls are refused', async () => {
      await time.increase(91 * DAY);
      const before = await bal(env.usdt, env.payer);
      await env.tranche.confirm(id, 1, env.c1.address, await sigC(env.c1, id, 1)); // 1 of 2: not enough to pay
      expect((await env.tranche.getDeal(id)).state).to.equal(3n);
      expect((await bal(env.usdt, env.payer)) - before).to.equal(USDT(500));
      await expect(env.tranche.confirm(id, 1, env.c2.address, await sigC(env.c2, id, 1))).to.be.revertedWith('not active');
      expect(await bal(env.usdt, trancheAddr)).to.equal(0n);
    });
    it('a confirmation that completes the count right at the end date pays the part, not the refund', async () => {
      await env.tranche.confirm(id, 1, env.c1.address, await sigC(env.c1, id, 1));
      await time.increase(91 * DAY - 5);
      const before = await bal(env.usdt, env.payer);
      await env.tranche.confirm(id, 1, env.c2.address, await sigC(env.c2, id, 1));
      expect((await bal(env.usdt, env.payer)) - before).to.equal(0n);
      expect(await bal(env.usdt, env.payee)).to.equal(split(USDT(500)).toPayee * 2n);
    });
  });

  describe('terms cannot be swapped', () => {
    it('accept needs the exact hash of that deal, not another deal, not zero', async () => {
      const p = await H.dealParams(env, halves);
      const a = await H.createDeal(env, p);
      const b = await H.createDeal(env, { ...p, amounts: [USDT(1), USDT(1), 0n, 0n] });
      await expect(env.tranche.connect(env.payee).accept(a, await th(b))).to.be.revertedWith('terms differ');
      await expect(env.tranche.connect(env.payee).accept(a, ethers.ZeroHash)).to.be.revertedWith('terms differ');
      await expect(env.tranche.connect(env.other).accept(a, await th(a))).to.be.revertedWith('only payee');
      await expect(env.tranche.connect(env.payer).accept(a, await th(a))).to.be.revertedWith('only payee');
      await env.tranche.connect(env.payee).accept(a, await th(a));
      await expect(env.tranche.connect(env.payee).accept(a, await th(a))).to.be.revertedWith('not funded');
    });
    it('changing any single field gives a different hash', async () => {
      const termsLib = await import('../lib/terms.js');
      const d = await env.tranche.getDeal(await H.createDeal(env, await H.dealParams(env, halves)));
      const base = {
        chainId, tranche: trancheAddr, dealId: 1n, payer: d.payer, payee: d.payee, token: d.token,
        processor: d.processor, circuitId: d.circuitId, netlistHash: d.netlistHash,
        amounts: [...d.amounts], confirmers: [...d.confirmers], threshold: d.threshold,
        dueAt: d.dueAt, quietWindow: d.quietWindow, expiry: d.expiry,
      };
      const h0 = termsLib.termsHash(base);
      expect(h0).to.equal(await th(1));
      const changes = {
        chainId: 1n, tranche: env.other.address, dealId: 2n, payer: env.other.address, payee: env.other.address,
        token: env.other.address, processor: env.other.address, circuitId: base.circuitId + 1n,
        netlistHash: ethers.id('z'), amounts: [base.amounts[0] + 1n, base.amounts[1], 0n, 0n],
        confirmers: [env.c1.address, env.c2.address], threshold: 1n, dueAt: base.dueAt + 1n,
        quietWindow: base.quietWindow + 1n, expiry: base.expiry + 1n,
      };
      for (const [k, v] of Object.entries(changes)) {
        expect(termsLib.termsHash({ ...base, [k]: v }), k).to.not.equal(h0);
      }
      // order of confirmers matters
      expect(termsLib.termsHash({ ...base, confirmers: [...base.confirmers].reverse() })).to.not.equal(h0);
    });
  });

  describe('money stays exact', () => {
    it('largest amounts at the highest allowed rates pay out to the unit, contract ends at zero', async () => {
      const e = await H.deployAll({ contract: 'Tranche', feeBps: 100, royaltyBps: 50 });
      await e.usdt.mint(e.payer.address, 10n ** 16n);
      const big = 10n ** 15n;
      const chip = (await H.tape(e.processor, 'grant-milestones', e.chipOwner)).id;
      const p = await H.dealParams(e, chip, { amounts: [big, big, big, 0n], threshold: 1 });
      const id = await H.createDeal(e, p);
      await e.tranche.connect(e.payee).accept(id, await e.tranche.termsHashOf(id));
      const ta = await e.tranche.getAddress();
      const cs = async (k) => eip.signConfirm([e.c1][0], { chainId, tranche: ta, dealId: id, part: k, termsHash: await e.tranche.termsHashOf(id) });
      for (const k of [0, 1, 2]) await e.tranche.confirm(id, k, e.c1.address, await cs(k));
      await time.increase(31 * DAY);
      await e.tranche.poke(id);
      const s = split(big, 100n, 50n);
      expect(await e.usdt.balanceOf(e.payee.address)).to.equal(s.toPayee * 3n);
      expect(await e.usdt.balanceOf(e.feeRecipient.address)).to.equal(s.fee * 3n);
      expect(await e.usdt.balanceOf(e.chipOwner.address)).to.equal(s.royalty * 3n);
      expect(await e.usdt.balanceOf(ta)).to.equal(0n);
    });
    it('a blocked fee recipient or chip owner cannot stop the payee being paid', async () => {
      await env.usdt.setBlocked(env.feeRecipient.address, true);
      await env.usdt.setBlocked(env.chipOwner.address, true);
      const id = await newActive();
      const s = split(USDT(500));
      expect(await bal(env.usdt, env.payee)).to.equal(s.toPayee);
      const t = await env.usdt.getAddress();
      expect(await env.tranche.credit(env.feeRecipient.address, t)).to.equal(s.fee);
      expect(await env.tranche.credit(env.chipOwner.address, t)).to.equal(s.royalty);
      expect((await env.tranche.getDeal(id)).paidMask).to.equal(1n);
    });
    it('tokens sent straight to the contract are not anyone credit and cannot be withdrawn', async () => {
      await env.usdt.mint(env.other.address, USDT(50));
      await env.usdt.connect(env.other).transfer(trancheAddr, USDT(50));
      await expect(env.tranche.connect(env.other).withdrawCredit(await env.usdt.getAddress())).to.be.revertedWith('no credit');
      const id = await newActive();
      await time.increase(91 * DAY);
      await env.tranche.poke(id);
      // the 50 donated stay put, the deal's own money all left
      expect(await bal(env.usdt, trancheAddr)).to.equal(USDT(50));
    });
    it('a payee cannot be paid twice by poking, declaring or confirming repeatedly', async () => {
      const id = await newActive();
      for (let i = 0; i < 5; i++) await env.tranche.connect(env.other).poke(id);
      await env.tranche.connect(env.payee).declareDone(id, await env.usdt.getAddress());
      for (let i = 0; i < 3; i++) await env.tranche.poke(id);
      expect(await bal(env.usdt, env.payee)).to.equal(split(USDT(500)).toPayee);
      expect(await bal(env.usdt, trancheAddr)).to.equal(USDT(500));
    });
  });

  describe('random sequences never lose or invent money', () => {
    // After every step: tokens held = unpaid part amounts of open deals + all credit owed.
    function rng(seed) {
      let s = seed >>> 0;
      return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
    }
    for (const seed of [11, 22, 33, 44, 55]) {
      it('seed ' + seed, async () => {
        const r = rng(seed);
        const pick = (a) => a[Math.floor(r() * a.length)];
        const ids = [];
        const chips = [halves, grant];
        const token = await env.usdt.getAddress();
        for (let i = 0; i < 3; i++) {
          const chip = pick(chips);
          const parts = chip === grant ? [USDT(100), USDT(200), USDT(300), 0n] : [USDT(500), USDT(500), 0n, 0n];
          ids.push(await H.createDeal(env, await H.dealParams(env, chip, { amounts: parts, threshold: 1 + Math.floor(r() * 3) })));
        }
        const holders = [env.payer, env.payee, env.feeRecipient, env.chipOwner, env.other, env.c1];
        const check = async (label) => {
          let owed = 0n;
          for (const id of ids) {
            const d = await env.tranche.getDeal(id);
            if (d.state === 1n || d.state === 2n) {
              d.amounts.forEach((a, k) => { if (((d.paidMask >> BigInt(k)) & 1n) === 0n) owed += a; });
            }
          }
          for (const h of holders) owed += await env.tranche.credit(h.address, token);
          expect(await bal(env.usdt, trancheAddr), label).to.equal(owed);
        };
        const signers = [env.c1, env.c2, env.c3];
        for (let step = 0; step < 25; step++) {
          const id = pick(ids);
          const act = pick(['accept', 'poke', 'done', 'confirm', 'object', 'cancel', 'time', 'block', 'unblock', 'credit']);
          try {
            if (act === 'accept') await env.tranche.connect(env.payee).accept(id, await th(id));
            else if (act === 'poke') await env.tranche.poke(id);
            else if (act === 'done') await env.tranche.connect(env.payee).declareDone(id, pick([token, env.other.address]));
            else if (act === 'confirm') { const s = pick(signers); const part = Math.floor(r() * 4); await env.tranche.confirm(id, part, s.address, await sigC(s, id, part)); }
            else if (act === 'object') { const s = pick(signers); await env.tranche.object(id, s.address, await sigO(s, id)); }
            else if (act === 'cancel') await env.tranche.connect(env.payer).cancel(id);
            else if (act === 'time') await time.increase(Math.floor(r() * 60 * DAY));
            else if (act === 'block') await env.usdt.setBlocked(pick(holders).address, true);
            else if (act === 'unblock') await env.usdt.setBlocked(pick(holders).address, false);
            else if (act === 'credit') await env.tranche.connect(pick(holders)).withdrawCredit(token);
          } catch (e) {
            // refused calls are fine; they must not move money
          }
          await check(`seed ${seed} step ${step} ${act}`);
        }
      });
    }
  });
});
