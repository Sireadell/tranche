// Escrow edge cases: refunds, low gas, objections, credit and royalty receivers.
const { expect } = require('chai');
const { ethers } = require('hardhat');
const H = require('./helpers');
const { USDT, split, time } = H;

const DAY = 86400;

describe('Escrow edge cases', () => {
  let env, eip, chainId, ta, halves, freelance, grant;
  before(async () => {
    eip = await import('../lib/eip712.js');
  });
  beforeEach(async () => {
    env = await H.deployAll({ contract: 'Tranche' });
    halves = (await H.tape(env.processor, 'hackathon-halves', env.chipOwner)).id;
    freelance = (await H.tape(env.processor, 'freelance-draft-signoff', env.chipOwner)).id;
    grant = (await H.tape(env.processor, 'grant-milestones', env.chipOwner)).id;
    chainId = (await ethers.provider.getNetwork()).chainId;
    ta = await env.tranche.getAddress();
  });
  const th = (i) => env.tranche.termsHashOf(i);
  const bal = (t, a) => t.balanceOf(a.address || a);
  const sigC = async (signer, id, part) =>
    eip.signConfirm(signer, { chainId, tranche: ta, dealId: id, part, termsHash: await th(id) });
  const sigO = async (signer, id) => eip.signObject(signer, { chainId, tranche: ta, dealId: id, termsHash: await th(id) });
  async function open(chip, over = {}, proc = env.processor) {
    const id = await H.createDeal(env, await H.dealParams(env, chip, { processor: await proc.getAddress(), ...over }));
    await env.tranche.connect(env.payee).accept(id, await th(id));
    return id;
  }
  const confirmBoth = async (id, part) => {
    await env.tranche.confirm(id, part, env.c1.address, await sigC(env.c1, id, part));
    await env.tranche.confirm(id, part, env.c2.address, await sigC(env.c2, id, part));
  };

  describe('Unpaid parts always come back after the end date', () => {
    it('Freelancer: part 0 paid, nobody signs off, end date refunds part 1 with no fee', async () => {
      const id = await open(freelance, { amounts: [USDT(200), USDT(800), 0n, 0n] });
      await confirmBoth(id, 0);
      expect((await env.tranche.getDeal(id)).paidMask).to.equal(1n);
      await time.increase(91 * DAY);
      const before = await bal(env.usdt, env.payer);
      await env.tranche.connect(env.other).poke(id);
      expect((await env.tranche.getDeal(id)).state).to.equal(3n);
      expect((await bal(env.usdt, env.payer)) - before).to.equal(USDT(800));
      expect(await bal(env.usdt, ta)).to.equal(0n);
    });
    it('Freelancer: an objection after part 0 still ends in a refund', async () => {
      const id = await open(freelance, { amounts: [USDT(200), USDT(800), 0n, 0n] });
      await confirmBoth(id, 0);
      await env.tranche.connect(env.payee).declareDone(id, ethers.ZeroAddress);
      await env.tranche.object(id, env.c3.address, await sigO(env.c3, id));
      await time.increase(91 * DAY);
      await env.tranche.poke(id);
      expect((await env.tranche.getDeal(id)).state).to.equal(3n);
      expect(await bal(env.usdt, ta)).to.equal(0n);
    });
    it('Grant: part 0 paid, reviewers go quiet, the other 500 comes back', async () => {
      const id = await open(grant, { amounts: [USDT(100), USDT(200), USDT(300), 0n] });
      await confirmBoth(id, 0);
      expect((await env.tranche.getDeal(id)).paidMask).to.equal(1n);
      await time.increase(91 * DAY);
      const before = await bal(env.usdt, env.payer);
      await env.tranche.poke(id);
      expect((await env.tranche.getDeal(id)).state).to.equal(3n);
      expect((await bal(env.usdt, env.payer)) - before).to.equal(USDT(500));
      expect(await bal(env.usdt, ta)).to.equal(0n);
    });
    it('Grant: parts 0 and 1 paid, part 2 not confirmed, the last 300 comes back', async () => {
      const id = await open(grant, { amounts: [USDT(100), USDT(200), USDT(300), 0n] });
      await confirmBoth(id, 1);
      await confirmBoth(id, 0);
      expect((await env.tranche.getDeal(id)).paidMask).to.equal(3n);
      await time.increase(91 * DAY);
      const before = await bal(env.usdt, env.payer);
      await env.tranche.poke(id);
      expect((await bal(env.usdt, env.payer)) - before).to.equal(USDT(300));
      expect(await bal(env.usdt, ta)).to.equal(0n);
    });
    it('Grant: nothing paid at all, the whole amount comes back', async () => {
      const id = await open(grant, { amounts: [USDT(100), USDT(200), USDT(300), 0n] });
      await time.increase(91 * DAY);
      const before = await bal(env.usdt, env.payer);
      await env.tranche.poke(id);
      expect((await bal(env.usdt, env.payer)) - before).to.equal(USDT(600));
    });
    it('Halves: part 0 paid, nothing else, the other half comes back', async () => {
      const id = await open(halves);
      await time.increase(91 * DAY);
      const before = await bal(env.usdt, env.payer);
      await env.tranche.poke(id);
      expect((await bal(env.usdt, env.payer)) - before).to.equal(USDT(500));
      expect(await bal(env.usdt, ta)).to.equal(0n);
    });
  });

  describe('Nobody can starve the chip call', () => {
    let hp, hid;
    beforeEach(async () => {
      hp = await (await ethers.getContractFactory('HostileProcessor')).deploy();
      await env.factory.setCPU(await hp.getAddress(), true);
      hid = (await H.tape(hp, 'hackathon-halves', env.chipOwner)).id;
    });
    it('an objection sent with too little gas is refused, with enough gas it sets the latch', async () => {
      const id = await open(hid, {}, hp);
      await env.tranche.connect(env.payee).declareDone(id, await env.usdt.getAddress());
      await hp.setStepMode(6); // honest chip that costs about 2M gas
      const so = await sigO(env.c1, id);
      await expect(env.tranche.object(id, env.c1.address, so, { gasLimit: 2_500_000 })).to.be.revertedWith('need more gas');
      expect(await env.tranche.objectedBy(id, env.c1.address)).to.equal(false); // nothing recorded
      await env.tranche.object(id, env.c1.address, so, { gasLimit: 8_000_000 });
      const d = await env.tranche.getDeal(id);
      expect(d.chipState).to.equal('0x03'); // paid0 and objected both set
      await time.increase(8 * DAY);
      await env.tranche.poke(id, { gasLimit: 8_000_000 });
      expect((await env.tranche.getDeal(id)).paidMask).to.equal(1n); // silence did not pay
    });
    it('poke, confirm, create and rescue all refuse low gas instead of failing quietly', async () => {
      const id = await open(hid, {}, hp);
      await hp.setStepMode(6);
      await expect(env.tranche.poke(id, { gasLimit: 2_500_000 })).to.be.revertedWith('need more gas');
      await expect(env.tranche.confirm(id, 1, env.c1.address, await sigC(env.c1, id, 1), { gasLimit: 2_500_000 })).to.be.revertedWith('need more gas');
      await expect(env.tranche.connect(env.payer).createDeal(await H.dealParams(env, hid, { processor: await hp.getAddress() }), { gasLimit: 2_500_000 })).to.be.revertedWith('need more gas');
      await time.increase(271 * DAY);
      await expect(env.tranche.rescue(id, { gasLimit: 2_500_000 })).to.be.revertedWith('need more gas');
      // the chip works, so even with plenty of gas rescue is refused
      await expect(env.tranche.rescue(id, { gasLimit: 8_000_000 })).to.be.revertedWith('chip still works');
    });
  });

  describe('An objection is kept until the chip has seen it', () => {
    it('objection while the chip is down reaches the chip once it works again', async () => {
      const fid = (await H.tape(env.flaky, 'hackathon-halves', env.chipOwner)).id;
      const id = await open(fid, {}, env.flaky);
      await env.tranche.connect(env.payee).declareDone(id, await env.usdt.getAddress());
      await env.flaky.setBroken(true);
      await expect(env.tranche.object(id, env.c1.address, await sigO(env.c1, id))).to.emit(env.tranche, 'ChipFailed');
      expect((await env.tranche.getDeal(id)).objectPending).to.equal(true);
      // the same confirmer cannot object again, so the pulse must be kept
      await expect(env.tranche.object(id, env.c1.address, await sigO(env.c1, id))).to.be.revertedWith('already objected');
      await env.flaky.setBroken(false);
      await env.tranche.poke(id);
      const d = await env.tranche.getDeal(id);
      expect(d.objectPending).to.equal(false);
      expect(d.chipState).to.equal('0x03');
      await time.increase(8 * DAY);
      await env.tranche.poke(id);
      expect((await env.tranche.getDeal(id)).paidMask).to.equal(1n);
    });
  });

  describe('Credit claims leave an event', () => {
    it('withdrawCredit emits CreditWithdrawn', async () => {
      await env.usdt.setBlocked(env.payee.address, true);
      const id = await H.createDeal(env, await H.dealParams(env, halves));
      await env.tranche.connect(env.payee).accept(id, await th(id));
      await env.usdt.setBlocked(env.payee.address, false);
      const t = await env.usdt.getAddress();
      const owed = await env.tranche.credit(env.payee.address, t);
      expect(owed).to.be.gt(0n);
      await expect(env.tranche.connect(env.payee).withdrawCredit(t))
        .to.emit(env.tranche, 'CreditWithdrawn').withArgs(env.payee.address, t, owed);
    });
  });

  describe('The escrow can never be a payee or a royalty receiver', () => {
    it('payee cannot be the escrow', async () => {
      const p = await H.dealParams(env, halves, { payee: ta });
      await expect(env.tranche.connect(env.payer).createDeal(p)).to.be.revertedWith('payee is escrow');
    });
    it('a chip owned by the escrow sends its royalty to the fee recipient', async () => {
      const hp = await (await ethers.getContractFactory('HostileProcessor')).deploy();
      await env.factory.setCPU(await hp.getAddress(), true);
      const hid = (await H.tape(hp, 'hackathon-halves', env.chipOwner)).id;
      const id = await H.createDeal(env, await H.dealParams(env, hid, { processor: await hp.getAddress() }));
      await hp.setOwnerAttack(4); // ownerOf answers with whoever asks, the escrow
      await env.tranche.connect(env.payee).accept(id, await th(id));
      const s = split(USDT(500));
      expect(await bal(env.usdt, env.feeRecipient)).to.equal(s.fee + s.royalty);
      expect(await bal(env.usdt, ta)).to.equal(USDT(500)); // only the unpaid half is left inside
    });
  });

  describe('Payouts cannot be pushed into credit by low gas', () => {
    it('a low-gas poke reverts and creates no credit', async () => {
      const id = await open(halves);
      await env.tranche.connect(env.payee).declareDone(id, await env.usdt.getAddress());
      await time.increase(8 * DAY);
      await expect(env.tranche.poke(id, { gasLimit: 400_000 })).to.be.reverted;
      expect(await env.tranche.credit(env.payee.address, await env.usdt.getAddress())).to.equal(0n);
      await env.tranche.poke(id);
      expect(await bal(env.usdt, env.payee)).to.equal(split(USDT(500)).toPayee * 2n);
    });
  });
});
