// One-command proof: three stories on a private local chain. Nothing here is real money.
// Run: npm run proof   (it uses hardhat run, so it needs no keys and no network)
const { ethers } = require('hardhat');
const { time } = require('@nomicfoundation/hardhat-network-helpers');
const { USDT, deployAll, dealParams, createDeal, tape, split } = require('../test/helpers');

const DAY = 86400;
const fmt = (u) => {
  const whole = u / 1000000n;
  let frac = (u % 1000000n).toString().padStart(6, '0').replace(/0+$/, '');
  while (frac.length < 2) frac += '0';
  return `${whole}.${frac}`;
};

async function balances(env, ids) {
  const out = {};
  for (const [k, a] of Object.entries(ids)) out[k] = await env.usdt.balanceOf(a);
  return out;
}

async function story(name, fn) {
  const env = await deployAll({ contract: 'Tranche' });
  const eip = await import('../lib/eip712.js');
  const chip = await tape(env.processor, 'hackathon-halves', env.chipOwner);
  const who = {
    payer: env.payer.address,
    payee: env.payee.address,
    tranche: await env.tranche.getAddress(),
    fee: env.feeRecipient.address,
    maker: env.chipOwner.address,
  };
  const before = await balances(env, who);
  const params = await dealParams(env, chip.id);
  const id = await createDeal(env, params);
  const ctx = { env, id, params, eip, chainId: (await ethers.provider.getNetwork()).chainId, steps: [] };
  const note = (s) => ctx.steps.push(s);
  ctx.note = note;
  await fn(ctx);
  const after = await balances(env, who);
  const delta = (k) => after[k] - before[k];
  const deal = await env.tranche.getDeal(id);
  return {
    name,
    gates: `${chip.compiled.nNand} NAND + ${chip.compiled.nLatch} LATCH`,
    steps: ctx.steps,
    payeeGot: delta('payee'),
    fee: delta('fee'),
    royalty: delta('maker'),
    payerNet: delta('payer'),
    left: after.tranche - before.tranche,
    closed: Number(deal.state) === 3,
    beats: ctx.beats || 0,
  };
}

async function countBeats(env, id, fromBlock) {
  const logs = await env.tranche.queryFilter(env.tranche.filters.Beat(id), fromBlock);
  return logs.length;
}

async function confirmBy(ctx, signer, part) {
  const { env, id, eip, chainId } = ctx;
  const d = await env.tranche.getDeal(id);
  const sig = await eip.signConfirm(signer, { chainId, tranche: await env.tranche.getAddress(), dealId: id, part, termsHash: d.termsHash });
  await (await env.tranche.connect(env.other).confirm(id, part, signer.address, sig)).wait();
}

async function objectBy(ctx, signer) {
  const { env, id, eip, chainId } = ctx;
  const d = await env.tranche.getDeal(id);
  const sig = await eip.signObject(signer, { chainId, tranche: await env.tranche.getAddress(), dealId: id, termsHash: d.termsHash });
  await (await env.tranche.connect(env.other).object(id, signer.address, sig)).wait();
}

async function runProof() {
  const start = await ethers.provider.getBlockNumber();
  const results = [];

  results.push(await story('Halves', async (c) => {
    const { env, id } = c;
    await (await env.tranche.connect(env.payee).accept(id, (await env.tranche.getDeal(id)).termsHash)).wait();
    c.note('Payee accepts: part 0 (500) pays at once');
    await confirmBy(c, env.c1, 1);
    c.note('Judge 1 signs part 1 (free signature): 1 of 2, nothing pays');
    await confirmBy(c, env.c2, 1);
    c.note('Judge 2 signs part 1: 2 of 2, part 1 (500) pays');
    c.beats = await countBeats(env, id, start);
  }));

  results.push(await story('Ghosted', async (c) => {
    const { env, id, params } = c;
    await (await env.tranche.connect(env.payee).accept(id, (await env.tranche.getDeal(id)).termsHash)).wait();
    c.note('Payee accepts: part 0 (500) pays at once');
    await (await env.tranche.connect(env.payee).declareDone(id, await env.tranche.getAddress())).wait();
    c.note('Payee says done and names a live address; the judges stay silent');
    await time.increase(Number(params.quietWindow) + 10);
    await (await env.tranche.connect(env.other).poke(id)).wait();
    c.note('Quiet window (7 days) passes, anyone presses check now: code is live and nobody objected, part 1 (500) pays');
    c.beats = await countBeats(env, id, start);
  }));

  results.push(await story('Expired', async (c) => {
    const { env, id, params } = c;
    await (await env.tranche.connect(env.payee).accept(id, (await env.tranche.getDeal(id)).termsHash)).wait();
    c.note('Payee accepts: part 0 (500) pays at once');
    await objectBy(c, env.c1);
    c.note('Judge 1 objects, so silence can no longer pay part 1');
    await time.increase(Number(params.expiry) - (await time.latest()) + 10);
    await (await env.tranche.connect(env.other).poke(id)).wait();
    c.note('End date passes, anyone presses check now: the payer is refunded the unpaid 500, no fee');
    c.beats = await countBeats(env, id, start);
  }));

  return results;
}

// The numbers the tests also assert.
const EXPECTED = (() => {
  const half = split(USDT(500));
  const both = { toPayee: half.toPayee * 2n, fee: half.fee * 2n, royalty: half.royalty * 2n };
  return {
    Halves: { payeeGot: both.toPayee, fee: both.fee, royalty: both.royalty, payerNet: -USDT(1000), left: 0n },
    Ghosted: { payeeGot: both.toPayee, fee: both.fee, royalty: both.royalty, payerNet: -USDT(1000), left: 0n },
    Expired: { payeeGot: half.toPayee, fee: half.fee, royalty: half.royalty, payerNet: -USDT(500), left: 0n },
  };
})();

async function main() {
  const t0 = Date.now();
  const results = await runProof();
  let ok = true;
  for (const r of results) {
    console.log(`\nStory: ${r.name}  (chip: ${r.gates}, beats run: ${r.beats})`);
    r.steps.forEach((s, i) => console.log(`  ${i + 1}. ${s}`));
    console.table([
      { who: 'Payee received', amount: fmt(r.payeeGot) },
      { who: 'Tranche fee (0.30%)', amount: fmt(r.fee) },
      { who: 'Chip maker royalty (0.10%)', amount: fmt(r.royalty) },
      { who: 'Payer net (paid in minus refund)', amount: fmt(r.payerNet) },
      { who: 'Left in escrow', amount: fmt(r.left) },
    ]);
    const e = EXPECTED[r.name];
    const bad = Object.keys(e).filter((k) => r[k] !== e[k]); if (!r.closed) bad.push("closed"); const same = bad.length === 0; if (!same) console.log("  differs on: " + bad.join(", "));
    if (!same) ok = false;
    console.log(same ? '  Matches the expected amounts.' : '  DOES NOT MATCH the expected amounts.');
  }
  console.log(`\nFinished in ${((Date.now() - t0) / 1000).toFixed(1)} seconds on a private local chain. Nothing was real.`);
  if (!ok) process.exitCode = 1;
}

module.exports = { runProof, EXPECTED };

if (!global.__TRANCHE_NO_MAIN__) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
