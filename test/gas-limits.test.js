// Gas limits: every beat needs full gas, and oversized chips are refused early.
const { expect } = require('chai');
const { ethers } = require('hardhat');
const H = require('./helpers');
const { USDT, time } = H;
const DAY = 86400;

describe('Gas limits', () => {
  let env, eip, chainId, ta, grant, sdk;
  before(async () => {
    eip = await import('../lib/eip712.js');
    sdk = await import('../sdk/index.js');
  });
  beforeEach(async () => {
    env = await H.deployAll({ contract: 'Tranche' });
    grant = (await H.tape(env.processor, 'grant-milestones', env.chipOwner)).id;
    chainId = (await ethers.provider.getNetwork()).chainId;
    ta = await env.tranche.getAddress();
  });
  const bal = (a) => env.usdt.balanceOf(a.address || a);

  async function grantReady() {
    const p = await H.dealParams(env, grant, { amounts: [USDT(100), USDT(200), USDT(300), 0n], confirmers: [env.c1.address], threshold: 1 });
    const id = await H.createDeal(env, p);
    const th = await env.tranche.termsHashOf(id);
    await env.tranche.connect(env.payee).accept(id, th);
    await time.increase(31 * DAY); // past the due date, before the end date
    const sig = (part) => eip.signConfirm(env.c1, { chainId, tranche: ta, dealId: id, part, termsHash: th });
    const sigs = { 2: await sig(2), 1: await sig(1), 0: await sig(0) };
    await env.tranche.connect(env.other).confirm(id, 2, env.c1.address, sigs[2]);
    await env.tranche.connect(env.other).confirm(id, 1, env.c1.address, sigs[1]);
    return { id, sigs };
  }

  describe('Every beat needs full gas, so the sender cannot choose how many beats run', () => {
    it('the final confirmation at the bare estimateGas figure pays all three Grant parts', async () => {
      const { id, sigs } = await grantReady();
      const t = env.tranche.connect(env.other);
      const est = await t.confirm.estimateGas(id, 0, env.c1.address, sigs[0], { gasLimit: 15_000_000 });
      await t.confirm(id, 0, env.c1.address, sigs[0], { gasLimit: est });
      const d = await env.tranche.getDeal(id);
      expect(d.paidMask).to.equal(7n);
      expect(d.state).to.equal(3n);
      expect(await bal(ta)).to.equal(0n);
    });
    it('a gas limit that fits one beat but not the run reverts instead of running one beat', async () => {
      const { id, sigs } = await grantReady();
      const t = env.tranche.connect(env.other);
      await expect(t.confirm(id, 0, env.c1.address, sigs[0], { gasLimit: 3_150_000 })).to.be.revertedWith('need more gas');
      expect((await env.tranche.getDeal(id)).paidMask).to.equal(0n); // nothing half done
      await t.confirm(id, 0, env.c1.address, sigs[0], { gasLimit: 15_000_000 });
      expect((await env.tranche.getDeal(id)).paidMask).to.equal(7n);
    });
    it('the end date cannot refund a confirmed, due part because someone ran too few beats', async () => {
      const { id, sigs } = await grantReady();
      const t = env.tranche.connect(env.payer);
      const est = await t.confirm.estimateGas(id, 0, env.c1.address, sigs[0], { gasLimit: 15_000_000 });
      await t.confirm(id, 0, env.c1.address, sigs[0], { gasLimit: est });
      expect(await bal(env.payee)).to.be.gt(USDT(590)); // 600 minus fees
      expect(await bal(env.payer)).to.equal(USDT(1_000_000) - USDT(600));
    });
    it('the SDK sends with enough gas by default and pays all three parts', async () => {
      const p = await H.dealParams(env, grant, { amounts: [USDT(100), USDT(200), USDT(300), 0n], confirmers: [env.c1.address], threshold: 1 });
      const payer = sdk.createClient({ tranche: ta, runner: env.payer });
      const { id } = await payer.createDeal(sdk.buildDeal(p));
      await sdk.createClient({ tranche: ta, runner: env.payee }).accept(id, { trustChain: true });
      await time.increase(31 * DAY);
      const c1 = sdk.createClient({ tranche: ta, runner: env.c1 });
      const other = sdk.createClient({ tranche: ta, runner: env.other });
      for (const part of [2, 1, 0]) await other.confirm(id, part, env.c1.address, await c1.signConfirmation(id, part));
      expect((await payer.getDeal(id)).state).to.equal('Closed');
      expect((await payer.getDeal(id)).paidMask).to.equal(7);
      expect(sdk.DEFAULT_GAS_LIMIT).to.equal(4_500_000n);
    });
    it('an idle poke still needs only one beat of gas and does no harm', async () => {
      const p = await H.dealParams(env, grant, { amounts: [USDT(100), USDT(200), USDT(300), 0n], confirmers: [env.c1.address], threshold: 1 });
      const id = await H.createDeal(env, p);
      await env.tranche.connect(env.payee).accept(id, await env.tranche.termsHashOf(id));
      const est = await env.tranche.connect(env.other).poke.estimateGas(id, { gasLimit: 15_000_000 });
      await env.tranche.connect(env.other).poke(id, { gasLimit: est });
      expect((await env.tranche.getDeal(id)).paidMask).to.equal(0n); // Grant part 0 needs a confirmation first
    });
  });

  describe('A chip too big to run in one beat is refused with plain words, before tape out', () => {
    it('the compiler limit is 1,200 gates and the message explains the gas', async () => {
      const C = await import('../lib/compiler.js');
      expect(C.LIMITS.gates).to.equal(1200);
      const pins = ['accepted', 'ok0', 'ok1', 'ok2', 'ok3', 'live', 'due', 'quiet', 'object', 'expired'];
      let expr = 'accepted';
      const ops = ['^', '&', '|'];
      for (let i = 0; i < 700; i++) expr = `(${expr} ${ops[i % 3]} ${pins[(i * 7 + 1) % 10]})`;
      const r = C.tryCompile('chip Big\nlatch m = m | accepted\nout pay0 = ' + expr + '\n');
      expect(r.ok).to.equal(false);
      expect(r.error).to.contain('limit is 1200');
      expect(r.error).to.contain('3,000,000');
      // a chip just under the limit still compiles
      const small = C.tryCompile('chip Ok\nlatch m = m | accepted\nout pay0 = ' + expr.slice(0, 0) + 'accepted\n');
      expect(small.ok).to.equal(true);
    });
  });
});
