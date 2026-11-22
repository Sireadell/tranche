const { expect } = require('chai');
const { ethers } = require('hardhat');
const H = require('./helpers');
const { USDT, time } = H;
const DAY = 86400;

describe('tranche-sdk', () => {
  let sdk, env, chip;
  before(async () => {
    sdk = await import('../sdk/index.js');
  });
  beforeEach(async () => {
    env = await H.deployAll({ contract: 'Tranche' });
    const tp = await H.tape(env.processor, 'hackathon-halves', env.chipOwner);
    chip = tp.id;
    env.compiled = tp.compiled;
  });
  const clientFor = (signer) => sdk.createClient({ tranche: env.tranche.target, runner: signer });
  const params = async (over = {}) => {
    const now = await time.latest();
    return sdk.buildDeal({
      payee: env.payee.address, token: await env.usdt.getAddress(), processor: await env.processor.getAddress(), circuitId: chip,
      amounts: [USDT(500), USDT(500)], confirmers: [env.c1.address, env.c2.address, env.c3.address], threshold: 2,
      dueAt: now + 30 * DAY, quietWindow: 7 * DAY, expiry: now + 90 * DAY, ...over,
    });
  };

  it('the bundled ABI is the compiled contract', async () => {
    const art = require('../artifacts/contracts/Tranche.sol/Tranche.json');
    const want = art.abi.filter((x) => x.type !== 'constructor');
    expect(JSON.stringify(sdk.TRANCHE_ABI)).to.equal(JSON.stringify(want));
  });

  it('buildDeal pads to four parts and defaults to a majority', async () => {
    const p = sdk.buildDeal({
      payee: env.payee.address, token: env.usdt.target, processor: env.processor.target, circuitId: 1,
      amounts: [5], confirmers: [env.c1.address, env.c2.address, env.c3.address], dueAt: 1, quietWindow: 1, expiry: 2,
    });
    expect(p.amounts).to.have.length(4);
    expect(p.threshold).to.equal(2);
  });

  it('validateParams flags the same problems the contract refuses', async () => {
    const p = await params();
    const now = BigInt(p.expiry) - 90n * 86400n;
    expect(sdk.validateParams(p, { now, payer: env.payer.address })).to.deep.equal([]);
    const bad = (over, extra = {}) => sdk.validateParams({ ...p, ...over }, { now, payer: env.payer.address, ...extra });
    expect(bad({ payee: env.payer.address })).to.have.length(1);
    expect(bad({ amounts: [0n, 0n, 0n, 0n] })).to.include('there is nothing to pay');
    expect(bad({ amounts: [10n ** 15n + 1n, 0n, 0n, 0n] })[0]).to.contain('limit');
    expect(bad({ confirmers: [env.c1.address, env.c1.address], threshold: 1 })).to.include('the same confirmer is listed twice');
    expect(bad({ threshold: 4 })[0]).to.contain('threshold');
    expect(bad({ confirmers: [], threshold: 1 })[0]).to.contain('threshold');
    expect(bad({ expiry: now - 5n })[0]).to.contain('past');
    expect(bad({ dueAt: p.expiry + 1n })[0]).to.contain('due date');
    expect(bad({ quietWindow: 400n * 86400n })[0]).to.contain('quiet');
    expect(bad({}, { allowedTokens: [env.other.address] })).to.include('token is not on the allowed list');
  });

  it('a whole deal through the client: create, accept, confirm, read, events', async () => {
    const payer = clientFor(env.payer), payee = clientFor(env.payee), other = clientFor(env.other);
    const p0 = await params();
    const acceptArgs = { expectedTerms: { ...p0, payer: env.payer.address }, expectedNetlist: env.compiled.netlistHex };
    const { id, termsHash } = await payer.createDeal(p0);
    expect(await payer.verifyTerms(id)).to.equal(true);
    expect(await payer.localTermsHash(id)).to.equal(termsHash);
    expect((await payer.getDeal(id)).state).to.equal('Funded');
    await payee.accept(id, acceptArgs);
    let d = await payer.getDeal(id);
    expect(d.state).to.equal('Active');
    expect(d.paidMask).to.equal(1);
    expect((await payer.inputsNow(id)).accepted).to.equal(1);
    expect((await payer.previewBeat(id)).ok).to.equal(true);
    const s1 = await clientFor(env.c1).signConfirmation(id, 1);
    const s2 = await clientFor(env.c2).signConfirmation(id, 1);
    await other.confirm(id, 1, env.c1.address, s1);
    await other.confirm(id, 1, env.c2.address, s2);
    d = await payer.getDeal(id);
    expect(d.state).to.equal('Closed');
    expect(await env.usdt.balanceOf(env.payee.address)).to.be.gt(USDT(990));
    const names = (await payer.events(id)).map((e) => e.name);
    expect(names[0]).to.equal('DealCreated');
    expect(names).to.include.members(['Accepted', 'PartPaid', 'Confirmed', 'Closed']);
    expect(names.filter((n) => n === 'PartPaid')).to.have.length(2);
  });

  it('accept needs your own expected terms and refuses terms that differ', async () => {
    const payer = clientFor(env.payer), payee = clientFor(env.payee);
    const p0 = await params();
    const { id } = await payer.createDeal(p0);
    const mine = { expectedTerms: { ...p0, payer: env.payer.address }, expectedNetlist: env.compiled.netlistHex };
    // nothing said about the terms: refused
    for (const args of [undefined, {}, { expectedTerms: mine.expectedTerms }]) {
      let err;
      try { await payee.accept(id, args); } catch (e) { err = e; }
      expect(err.message).to.contain('Say which terms you expect');
    }
    // any single field different from what the payee agreed: refused
    const changes = { amounts: [USDT(400), USDT(600), 0n, 0n], threshold: 1, quietWindow: p0.quietWindow + 1n, expiry: p0.expiry + 1n, dueAt: p0.dueAt + 1n,
      confirmers: [env.c1.address, env.c2.address, env.other.address], token: await env.usdt0.getAddress(), payee: env.other.address, circuitId: p0.circuitId + 1n };
    for (const [k, v] of Object.entries(changes)) {
      let err;
      try { await payee.accept(id, { ...mine, expectedTerms: { ...mine.expectedTerms, [k]: v } }); } catch (e) { err = e; }
      expect(err && err.message, k).to.contain('not the ones you expected');
    }
    // a different payer, a different chip
    let e1, e2;
    try { await payee.accept(id, { ...mine, expectedTerms: { ...mine.expectedTerms, payer: env.other.address } }); } catch (e) { e1 = e; }
    try { await payee.accept(id, { ...mine, expectedNetlist: '0x' + '00'.repeat(7) }); } catch (e) { e2 = e; }
    expect(e1.message).to.contain('not the ones you expected');
    expect(e2.message).to.contain('not the ones you expected');
    expect((await payer.getDeal(id)).state).to.equal('Funded');
    // the exact terms go through, and so does the explicit trustChain path
    await payee.accept(id, mine);
    expect((await payer.getDeal(id)).state).to.equal('Active');
    const second = (await payer.createDeal(await params())).id;
    await payee.accept(second, { trustChain: true });
    expect((await payer.getDeal(second)).state).to.equal('Active');
  });

  it('createDeal refuses a chip that can leave money stuck, unless allowUnsafe', async () => {
    const stuck = (await H.tape(env.processor, 'chip Stuck\nlatch paid0 = paid0 | pay0\nout pay0 = accepted & ok0\nout pay1 = paid0 & ok1\n', env.chipOwner)).id; // no refund rule: with silent confirmers the money stays in the escrow
    const payer = clientFor(env.payer);
    let err;
    try { await payer.createDeal(await params({ circuitId: stuck })); } catch (e) { err = e; }
    expect(err.message).to.contain('not safe for a deal');
    expect(err.message).to.contain('allowUnsafe');
    expect((await env.tranche.dealCount())).to.equal(0n);
    const ok = await payer.createDeal(await params({ circuitId: stuck }), { allowUnsafe: true });
    expect(ok.id).to.equal(1n);
    // the shipped templates pass the same check
    const safe = await payer.checkBeforeCreate(await params());
    expect(safe.ok).to.equal(true);
  });

  it('objection through the client blocks silence; cancel works; a missing deal is an error', async () => {
    const payer = clientFor(env.payer), payee = clientFor(env.payee);
    const { id } = await payer.createDeal(await params());
    await payee.accept(id, { trustChain: true });
    await payee.declareDone(id, await env.usdt.getAddress());
    const so = await clientFor(env.c3).signObjection(id);
    await clientFor(env.other).object(id, env.c3.address, so);
    await time.increase(8 * DAY);
    await payer.poke(id);
    expect((await payer.getDeal(id)).paidMask).to.equal(1);
    const second = (await payer.createDeal(await params())).id;
    await payer.cancel(second);
    expect((await payer.getDeal(second)).state).to.equal('Closed');
    let err;
    try { await payer.getDeal(99); } catch (e) { err = e; }
    expect(err.message).to.contain('No deal');
  });

  it('compile and check come from the same package', () => {
    const r = sdk.compile('chip A\nout pay0 = accepted\n');
    expect(r.nIn).to.equal(10);
    expect(sdk.checkChip(r.netlist || r.netlistHex)).to.be.an('object');
  });
});
