const { expect } = require('chai');
const { ethers } = require('hardhat');
const H = require('./helpers');
const { USDT, split, time } = H;

const DAY = 86400;

describe('Confirmations and objections', () => {
  let env, halves, grant, id, chainId, eip, termsLib, trancheAddr;
  before(async () => {
    eip = await import('../lib/eip712.js');
    termsLib = await import('../lib/terms.js');
  });
  beforeEach(async () => {
    env = await H.deployAll({ contract: 'Tranche' });
    halves = (await H.tape(env.processor, 'hackathon-halves', env.chipOwner)).id;
    grant = (await H.tape(env.processor, 'grant-milestones', env.chipOwner)).id;
    chainId = (await ethers.provider.getNetwork()).chainId;
    trancheAddr = await env.tranche.getAddress();
    const p = await H.dealParams(env, halves);
    id = await H.createDeal(env, p);
    await env.tranche.connect(env.payee).accept(id, await env.tranche.termsHashOf(id));
  });

  const th = (i) => env.tranche.termsHashOf(i);
  async function sigConfirm(signer, i, part, over = {}) {
    return eip.signConfirm(signer, { chainId, tranche: trancheAddr, dealId: i, part, termsHash: await th(i), ...over });
  }
  async function sigObject(signer, i, over = {}) {
    return eip.signObject(signer, { chainId, tranche: trancheAddr, dealId: i, termsHash: await th(i), ...over });
  }
  const bal = (t, a) => t.balanceOf(a.address || a);

  it('lib/terms.js reproduces the on-chain terms hash', async () => {
    const d = await env.tranche.getDeal(id);
    const t = termsLib.termsHash({
      chainId, tranche: trancheAddr, dealId: id, payer: d.payer, payee: d.payee, token: d.token,
      processor: d.processor, circuitId: d.circuitId, netlistHash: d.netlistHash,
      amounts: [...d.amounts], confirmers: [...d.confirmers], threshold: d.threshold,
      dueAt: d.dueAt, quietWindow: d.quietWindow, expiry: d.expiry,
    });
    expect(t).to.equal(await th(id));
  });

  it('lib digest equals the contract digest', async () => {
    const { domain, types, value } = eip.confirmTyped({ chainId, tranche: trancheAddr, dealId: id, part: 1, termsHash: await th(id) });
    expect(ethers.TypedDataEncoder.hash(domain, types, value)).to.equal(await env.tranche.confirmDigest(id, 1));
    const o = eip.objectTyped({ chainId, tranche: trancheAddr, dealId: id, termsHash: await th(id) });
    expect(ethers.TypedDataEncoder.hash(o.domain, o.types, o.value)).to.equal(await env.tranche.objectDigest(id));
  });

  it('two of three confirmers pay part 1, submitted by a stranger', async () => {
    const s1 = await sigConfirm(env.c1, id, 1);
    await expect(env.tranche.connect(env.other).confirm(id, 1, env.c1.address, s1))
      .to.emit(env.tranche, 'Confirmed').withArgs(id, 1, env.c1.address);
    expect((await env.tranche.getDeal(id)).state).to.equal(2n); // still active after 1 of 2
    await env.tranche.connect(env.other).confirm(id, 1, env.c2.address, await sigConfirm(env.c2, id, 1));
    expect((await env.tranche.getDeal(id)).state).to.equal(3n);
    expect(await bal(env.usdt, env.payee)).to.equal(split(USDT(500)).toPayee * 2n);
  });

  it('each confirmer counts once per part', async () => {
    const s1 = await sigConfirm(env.c1, id, 1);
    await env.tranche.confirm(id, 1, env.c1.address, s1);
    await expect(env.tranche.confirm(id, 1, env.c1.address, s1)).to.be.revertedWith('already confirmed');
    expect(await env.tranche.confirmCount(id, 1)).to.equal(1n);
  });

  it('refuses a stranger signature, wrong signer, wrong part, wrong deal, wrong terms', async () => {
    const t = env.tranche.connect(env.other);
    await expect(t.confirm(id, 1, env.c1.address, await sigConfirm(env.other, id, 1))).to.be.revertedWith('bad signature');
    await expect(t.confirm(id, 1, env.other.address, await sigConfirm(env.other, id, 1))).to.be.revertedWith('not a confirmer');
    await expect(t.confirm(id, 1, env.c1.address, await sigConfirm(env.c1, id, 2))).to.be.revertedWith('bad signature');
    await expect(t.confirm(id, 1, env.c1.address, await sigConfirm(env.c1, id, 1, { termsHash: ethers.id('x') }))).to.be.revertedWith('bad signature');
    await expect(t.confirm(id, 1, env.c1.address, await sigConfirm(env.c1, id, 1, { dealId: 2n }))).to.be.revertedWith('bad signature');
    await expect(t.confirm(id, 1, env.c1.address, await sigConfirm(env.c1, id, 1, { chainId: 1n }))).to.be.revertedWith('bad signature');
    await expect(t.confirm(id, 1, env.c1.address, await sigConfirm(env.c1, id, 1, { tranche: env.other.address }))).to.be.revertedWith('bad signature');
    await expect(t.confirm(id, 4, env.c1.address, '0x')).to.be.revertedWith('bad part');
    await expect(t.confirm(id, 1, env.c1.address, '0x1234')).to.be.revertedWith('bad signature');
  });

  it('a confirm signature cannot be used as an objection and the reverse', async () => {
    await expect(env.tranche.object(id, env.c1.address, await sigConfirm(env.c1, id, 1))).to.be.revertedWith('bad signature');
    await expect(env.tranche.confirm(id, 1, env.c1.address, await sigObject(env.c1, id))).to.be.revertedWith('bad signature');
  });

  it('a signature for one deal does not work on another deal with the same people', async () => {
    const id2 = await H.createDeal(env, await H.dealParams(env, halves));
    await env.tranche.connect(env.payee).accept(id2, await th(id2));
    const sOther = await sigConfirm(env.c1, id2, 1);
    await expect(env.tranche.confirm(id, 1, env.c1.address, sOther)).to.be.revertedWith('bad signature');
    await env.tranche.confirm(id2, 1, env.c1.address, sOther);
  });

  it('confirm and object need an active deal', async () => {
    const id2 = await H.createDeal(env, await H.dealParams(env, halves));
    await expect(env.tranche.confirm(id2, 1, env.c1.address, await sigConfirm(env.c1, id2, 1))).to.be.revertedWith('not active');
    await expect(env.tranche.object(id2, env.c1.address, await sigObject(env.c1, id2))).to.be.revertedWith('not active');
    await env.tranche.connect(env.payer).cancel(id2);
    await expect(env.tranche.confirm(id2, 1, env.c1.address, '0x')).to.be.revertedWith('not active');
  });

  it('an objection stops the silence path; the end date refunds the payer', async () => {
    await env.tranche.connect(env.payee).declareDone(id, await env.usdt.getAddress());
    const so = await sigObject(env.c3, id);
    await expect(env.tranche.connect(env.other).object(id, env.c3.address, so))
      .to.emit(env.tranche, 'Objected').withArgs(id, env.c3.address);
    await expect(env.tranche.object(id, env.c3.address, so)).to.be.revertedWith('already objected');
    await time.increase(8 * DAY);
    await env.tranche.poke(id);
    expect((await env.tranche.getDeal(id)).paidMask).to.equal(1n);
    await time.increase(90 * DAY);
    const before = await bal(env.usdt, env.payer);
    await env.tranche.poke(id);
    expect((await bal(env.usdt, env.payer)) - before).to.equal(USDT(500));
  });

  it('an objection after the quiet window has passed still blocks the silence payment', async () => {
    await env.tranche.connect(env.payee).declareDone(id, await env.usdt.getAddress());
    await time.increase(8 * DAY);
    await env.tranche.object(id, env.c1.address, await sigObject(env.c1, id));
    expect((await env.tranche.getDeal(id)).paidMask).to.equal(1n);
    await env.tranche.poke(id);
    expect((await env.tranche.getDeal(id)).paidMask).to.equal(1n);
  });

  it('confirmers can still pay after an objection (it only blocks silence)', async () => {
    await env.tranche.object(id, env.c3.address, await sigObject(env.c3, id));
    await env.tranche.confirm(id, 1, env.c1.address, await sigConfirm(env.c1, id, 1));
    await env.tranche.confirm(id, 1, env.c2.address, await sigConfirm(env.c2, id, 1));
    expect((await env.tranche.getDeal(id)).state).to.equal(3n);
  });

  it('works with an EIP-1271 contract wallet confirmer', async () => {
    const wallet = await (await ethers.getContractFactory('MockWallet1271')).deploy(env.c1.address);
    const w = await wallet.getAddress();
    const p = await H.dealParams(env, halves, { confirmers: [w], threshold: 1 });
    const id2 = await H.createDeal(env, p);
    await env.tranche.connect(env.payee).accept(id2, await th(id2));
    const sig = await sigConfirm(env.c1, id2, 1);
    await expect(env.tranche.confirm(id2, 1, w, await sigConfirm(env.c2, id2, 1))).to.be.revertedWith('bad signature');
    await env.tranche.confirm(id2, 1, w, sig);
    expect((await env.tranche.getDeal(id2)).state).to.equal(3n);
  });

  it('grant: parts pay in order, the last waits for the due date', async () => {
    const p = await H.dealParams(env, grant, { amounts: [USDT(100), USDT(100), USDT(100), 0n], threshold: 1 });
    const g = await H.createDeal(env, p);
    await env.tranche.connect(env.payee).accept(g, await th(g));
    await env.tranche.confirm(g, 2, env.c1.address, await sigConfirm(env.c1, g, 2));
    await env.tranche.confirm(g, 1, env.c1.address, await sigConfirm(env.c1, g, 1));
    expect((await env.tranche.getDeal(g)).paidMask).to.equal(0n);
    await env.tranche.confirm(g, 0, env.c1.address, await sigConfirm(env.c1, g, 0));
    expect((await env.tranche.getDeal(g)).paidMask).to.equal(3n);
    await time.increase(31 * DAY);
    await env.tranche.poke(g);
    expect((await env.tranche.getDeal(g)).state).to.equal(3n);
  });
});
