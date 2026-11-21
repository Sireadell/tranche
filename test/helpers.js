// Shared test setup: deploys the doubles and Tranche, compiles a template and tapes it out.
const fs = require('fs');
const path = require('path');
const { ethers } = require('hardhat');
const { time } = require('@nomicfoundation/hardhat-network-helpers');

const USDT = (n) => BigInt(n) * 1_000_000n; // 6 decimals
const FEE_BPS = 30n;
const ROYALTY_BPS = 10n;

const template = (name) => fs.readFileSync(path.join(__dirname, '..', 'lib', 'templates', name + '.chip'), 'utf8');

let compilerMod;
async function compileChip(textOrTemplate) {
  compilerMod = compilerMod || (await import('../lib/compiler.js'));
  const text = textOrTemplate.includes('\n') ? textOrTemplate : template(textOrTemplate);
  return compilerMod.compile(text);
}

/** Compile a template (or rule text) and tape it out on a processor. Returns the circuit id. */
async function tape(processor, textOrTemplate, signer) {
  const r = await compileChip(textOrTemplate);
  const p = signer ? processor.connect(signer) : processor;
  const next = await processor.nextId();
  await (await p.tapeout(r.netlistHex, r.nIn, r.nOut)).wait();
  return { id: next, compiled: r };
}

async function deployAll(opts = {}) {
  const signers = await ethers.getSigners();
  const [deployer, payer, payee, c1, c2, c3, other, chipOwner, , feeRecipient] = signers;
  const processor = await (await ethers.getContractFactory('MockProcessor')).deploy();
  const flaky = await (await ethers.getContractFactory('FlakyProcessor')).deploy();
  const factory = await (await ethers.getContractFactory('MockFactory')).deploy();
  await factory.setCPU(await processor.getAddress(), true);
  await factory.setCPU(await flaky.getAddress(), true);
  const usdt = await (await ethers.getContractFactory('MockUSDT')).deploy();
  const usdt0 = await (await ethers.getContractFactory('MockUSDT0')).deploy();
  const feeToken = await (await ethers.getContractFactory('MockFeeToken')).deploy();
  const tokens = [usdt, usdt0, feeToken];
  const Tranche = await ethers.getContractFactory(opts.contract || 'TrancheHarness');
  const tranche = await Tranche.deploy(
    await factory.getAddress(),
    await Promise.all(tokens.map((t) => t.getAddress())),
    feeRecipient.address,
    opts.feeBps === undefined ? FEE_BPS : opts.feeBps,
    opts.royaltyBps === undefined ? ROYALTY_BPS : opts.royaltyBps,
  );
  for (const t of tokens) {
    await t.mint(payer.address, USDT(1_000_000));
    await t.connect(payer).approve(await tranche.getAddress(), ethers.MaxUint256);
  }
  return {
    signers, deployer, payer, payee, c1, c2, c3, other, chipOwner, feeRecipient,
    processor, flaky, factory, usdt, usdt0, feeToken, tranche,
  };
}

/** Default deal parameters: two halves, three confirmers, two needed. */
async function dealParams(env, chip, over = {}) {
  const now = await time.latest();
  return {
    payee: env.payee.address,
    token: await env.usdt.getAddress(),
    processor: await env.processor.getAddress(),
    circuitId: chip,
    amounts: [USDT(500), USDT(500), 0n, 0n],
    confirmers: [env.c1.address, env.c2.address, env.c3.address],
    threshold: 2,
    dueAt: now + 30 * 86400,
    quietWindow: 7 * 86400,
    expiry: now + 90 * 86400,
    ...over,
  };
}

async function createDeal(env, params, signer) {
  const t = env.tranche.connect(signer || env.payer);
  const tx = await t.createDeal(params);
  const rc = await tx.wait();
  const ev = rc.logs.map((l) => { try { return env.tranche.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === 'DealCreated');
  return ev.args.id;
}

/** Expected split of one part. */
function split(amount, feeBps = FEE_BPS, royaltyBps = ROYALTY_BPS) {
  const fee = (amount * feeBps) / 10000n;
  const royalty = (amount * royaltyBps) / 10000n;
  return { fee, royalty, toPayee: amount - fee - royalty };
}

module.exports = { USDT, FEE_BPS, ROYALTY_BPS, template, compileChip, tape, deployAll, dealParams, createDeal, split, time };
