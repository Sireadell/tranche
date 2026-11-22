// Tranche client: build and check terms, hash, sign, send, read. Works with ethers v6 in Node and the browser.
// A signer is only needed to send or sign. A provider is enough to read.
import { Contract, getAddress, ZeroAddress, ZeroHash } from 'ethers';
import { TRANCHE_ABI } from './abi.js';
import { termsHash, termsFrom } from '../lib/terms.js';
import { signConfirm, signObject, confirmTyped, objectTyped } from '../lib/eip712.js';
import { INPUT_PINS, OUTPUT_PINS, unpackBits, toBytes } from '../lib/pins.js';

export const STATES = ['None', 'Funded', 'Active', 'Closed'];
export const LIMITS = {
  maxAmount: 10n ** 15n,
  maxConfirmers: 8,
  maxTermSeconds: 5n * 365n * 86400n,
  maxQuietSeconds: 365n * 86400n,
};
/** Calls that run the chip need this much gas free. Wallets that estimate gas get it right; this is the fallback. */
export const DEFAULT_GAS_LIMIT = 3_500_000n;

const big = (x) => (typeof x === 'bigint' ? x : BigInt(x));

/**
 * Check deal parameters against the same rules the contract enforces, before any money moves.
 * Returns a list of plain-words problems. Empty list means the terms look fine.
 */
export function validateParams(p, { now = BigInt(Math.floor(Date.now() / 1000)), payer, allowedTokens } = {}) {
  const errs = [];
  const isAddr = (a) => {
    try { getAddress(a); return true; } catch { return false; }
  };
  if (!isAddr(p.payee) || p.payee === ZeroAddress) errs.push('payee is not a valid address');
  else if (payer && getAddress(p.payee) === getAddress(payer)) errs.push('payee cannot be the payer');
  if (!isAddr(p.token)) errs.push('token is not a valid address');
  else if (allowedTokens && !allowedTokens.map(getAddress).includes(getAddress(p.token))) errs.push('token is not on the allowed list');
  if (!isAddr(p.processor)) errs.push('processor is not a valid address');
  if (!Array.isArray(p.amounts) || p.amounts.length !== 4) {
    errs.push('amounts must list exactly 4 parts (use 0 for an unused part)');
  } else {
    let total = 0n;
    for (const a of p.amounts) {
      const v = big(a);
      if (v < 0n) errs.push('an amount is negative');
      if (v > LIMITS.maxAmount) errs.push('an amount is above the limit of 1e15 units');
      total += v;
    }
    if (total === 0n) errs.push('there is nothing to pay');
  }
  const conf = p.confirmers || [];
  if (conf.length > LIMITS.maxConfirmers) errs.push('at most 8 confirmers');
  const seen = new Set();
  for (const c of conf) {
    if (!isAddr(c) || c === ZeroAddress) { errs.push('a confirmer is not a valid address'); continue; }
    const k = getAddress(c);
    if (seen.has(k)) errs.push('the same confirmer is listed twice');
    seen.add(k);
  }
  const th = Number(p.threshold);
  if (conf.length === 0 && th !== 0) errs.push('threshold must be 0 when there are no confirmers');
  if (conf.length > 0 && !(th >= 1 && th <= conf.length)) errs.push('threshold must be between 1 and the number of confirmers');
  const expiry = big(p.expiry), dueAt = big(p.dueAt), quiet = big(p.quietWindow);
  if (expiry <= now) errs.push('the end date is already past');
  if (expiry > now + LIMITS.maxTermSeconds) errs.push('the end date is more than 5 years away');
  if (dueAt > expiry) errs.push('the due date is after the end date');
  if (quiet > LIMITS.maxQuietSeconds) errs.push('the quiet window is longer than a year');
  return errs;
}

/** Turn a compiled chip and plain options into the exact object createDeal takes. */
export function buildDeal({ payee, token, processor, circuitId, amounts, confirmers = [], threshold, dueAt, quietWindow, expiry }) {
  const four = [...amounts, 0, 0, 0, 0].slice(0, 4).map(big);
  return {
    payee: getAddress(payee),
    token: getAddress(token),
    processor: getAddress(processor),
    circuitId: big(circuitId),
    amounts: four,
    confirmers: confirmers.map(getAddress),
    threshold: confirmers.length === 0 ? 0 : threshold === undefined ? Math.floor(confirmers.length / 2) + 1 : Number(threshold), // default: a majority
    dueAt: big(dueAt),
    quietWindow: big(quietWindow),
    expiry: big(expiry),
  };
}

const plainEvent = (log) => ({
  name: log.fragment.name,
  args: Object.fromEntries(log.fragment.inputs.map((f, i) => [f.name, log.args[i]])),
  block: log.blockNumber,
  index: log.index,
  tx: log.transactionHash,
});

/**
 * client = createClient({ tranche: '0x...', runner: signerOrProvider })
 * Every send adds a gas limit of at least 3.5M by default, because calls that run the chip refuse to start with less free gas.
 */
export function createClient({ tranche, runner, gasLimit = DEFAULT_GAS_LIMIT }) {
  const address = getAddress(tranche);
  const contract = new Contract(address, TRANCHE_ABI, runner);
  const provider = runner.provider || runner;
  const send = async (name, args) => (await contract[name](...args, { gasLimit })).wait(); // returns the receipt once mined

  async function chainId() {
    return (await provider.getNetwork()).chainId;
  }

  function plainDeal(d) {
    return {
      payer: d.payer, payee: d.payee, token: d.token, processor: d.processor, circuitId: d.circuitId,
      netlistHash: d.netlistHash, termsHash: d.termsHash, amounts: [...d.amounts], confirmers: [...d.confirmers],
      chipState: d.chipState, target: d.target, dueAt: d.dueAt, quietWindow: d.quietWindow, expiry: d.expiry,
      doneAt: d.doneAt, nState: Number(d.nState), threshold: Number(d.threshold), paidMask: Number(d.paidMask),
      okMask: Number(d.okMask), state: STATES[Number(d.state)], objections: Number(d.objections), objectPending: d.objectPending,
    };
  }

  async function getDeal(id) {
    const d = await contract.getDeal(id);
    if (Number(d.state) === 0) throw new Error('No deal with id ' + id);
    return plainDeal(d);
  }

  /** The terms hash worked out here from the stored terms, never taken from the contract's word. */
  async function localTermsHash(id) {
    const d = await getDeal(id);
    return termsHash(termsFrom({
      chainId: await chainId(), tranche: address, dealId: big(id), payer: d.payer, netlistHash: d.netlistHash,
      params: { ...d, circuitId: d.circuitId },
    }));
  }

  /** True when the terms the chain shows hash to the value the chain committed to. */
  async function verifyTerms(id) {
    return (await localTermsHash(id)) === (await contract.termsHashOf(id));
  }

  async function createDeal(params) {
    const rc = await send('createDeal', [params]);
    const ev = rc.logs.map((l) => { try { return contract.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === 'DealCreated');
    if (!ev) throw new Error('Deal was sent but no DealCreated event was found');
    return { id: ev.args.id, termsHash: ev.args.termsHash, tx: rc.hash };
  }

  /** Accept only if the hash worked out here matches what the chain stored. */
  async function accept(id, { expectedHash } = {}) {
    const h = await localTermsHash(id);
    if (h !== (await contract.termsHashOf(id))) throw new Error('The stored terms do not match their hash. Do not accept.');
    if (expectedHash && expectedHash !== h) throw new Error('The terms are not the ones you expected. Do not accept.');
    return send('accept', [id, h]);
  }

  async function signConfirmation(id, part) {
    if (!runner.signTypedData) throw new Error('A signer is needed to sign');
    return signConfirm(runner, { chainId: await chainId(), tranche: address, dealId: big(id), part, termsHash: await localTermsHash(id) });
  }

  async function signObjection(id) {
    if (!runner.signTypedData) throw new Error('A signer is needed to sign');
    return signObject(runner, { chainId: await chainId(), tranche: address, dealId: big(id), termsHash: await localTermsHash(id) });
  }

  async function inputsNow(id) {
    const bytes = await contract.inputsNow(id);
    const bits = unpackBits(toBytes(bytes), INPUT_PINS.length);
    return Object.fromEntries(INPUT_PINS.map((n, i) => [n, bits[i]]));
  }

  async function previewBeat(id) {
    const r = await contract.previewBeat(id);
    if (!r.ok) return { ok: false };
    const bits = unpackBits(toBytes(r.outputs), OUTPUT_PINS.length);
    return { ok: true, outputs: Object.fromEntries(OUTPUT_PINS.map((n, i) => [n, bits[i]])), newState: r.newState };
  }

  /** Everything that happened to one deal, oldest first. */
  async function events(id) {
    const names = ['DealCreated', 'Accepted', 'Cancelled', 'DoneDeclared', 'Confirmed', 'Objected', 'Beat', 'ChipFailed', 'PartPaid', 'Refunded', 'Closed', 'Rescued'];
    const out = [];
    for (const n of names) {
      const filter = contract.filters[n](id);
      for (const l of await contract.queryFilter(filter)) out.push(plainEvent(l));
    }
    return out.sort((a, b) => a.block - b.block || a.index - b.index);
  }

  return {
    address, contract, chainId, getDeal, localTermsHash, verifyTerms, createDeal, accept,
    declareDone: (id, target = ZeroAddress) => send('declareDone', [id, target]),
    poke: (id) => send('poke', [id]),
    cancel: (id) => send('cancel', [id]),
    rescue: (id) => send('rescue', [id]),
    withdrawCredit: (token) => send('withdrawCredit', [token]),
    confirm: (id, part, signer, sig) => send('confirm', [id, part, signer, sig]),
    object: (id, signer, sig) => send('object', [id, signer, sig]),
    signConfirmation, signObjection, inputsNow, previewBeat, events,
    credit: (who, token) => contract.credit(who, token),
    typedConfirmation: async (id, part) => confirmTyped({ chainId: await chainId(), tranche: address, dealId: big(id), part, termsHash: await localTermsHash(id) }),
    typedObjection: async (id) => objectTyped({ chainId: await chainId(), tranche: address, dealId: big(id), termsHash: await localTermsHash(id) }),
  };
}

export { ZeroHash };
