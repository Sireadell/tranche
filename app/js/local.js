// Talks to the local test chain (npm run demo). It uses the chain's own unlocked test
// accounts, so there is no wallet and no key anywhere. Nothing here is real money.
import * as ethers from '/vendor/ethers.min.js';
import { el, clear } from './dom.js';

export { ethers };

export const ROLES = [
  ['payer', 'Payer (puts the money in)'],
  ['payee', 'Payee (gets paid)'],
  ['judge1', 'Judge 1'],
  ['judge2', 'Judge 2'],
  ['judge3', 'Judge 3'],
  ['other', 'Anyone else'],
];

let ctx = null;

export async function connect() {
  if (ctx) return ctx;
  let cfg;
  try {
    const r = await fetch('/local.json', { cache: 'no-store' });
    if (!r.ok) throw new Error('missing');
    cfg = await r.json();
  } catch (e) {
    throw new Error('The local test chain is not running. In a terminal, run npm run demo, then reload this page.');
  }
  const provider = new ethers.JsonRpcProvider(cfg.rpc, undefined, { staticNetwork: true, batchMaxCount: 1 });
  try {
    await provider.getBlockNumber();
  } catch (e) {
    throw new Error('The local test chain is not answering. Run npm run demo again, then reload this page.');
  }
  const tranche = new ethers.Contract(cfg.tranche, cfg.abis.tranche, provider);
  const processor = new ethers.Contract(cfg.processor, cfg.abis.processor, provider);
  const usdt = new ethers.Contract(cfg.usdt, cfg.abis.token, provider);
  ctx = { cfg, provider, tranche, processor, usdt };
  return ctx;
}

export function actorRole() {
  try {
    return sessionStorage.getItem('tranche-actor') || 'payer';
  } catch (e) {
    return 'payer';
  }
}

export function setActorRole(r) {
  try {
    sessionStorage.setItem('tranche-actor', r);
  } catch (e) {
    /* convenience only */
  }
}

export const actorAddress = (c, role = actorRole()) => c.cfg.accounts[role];
export const signerFor = (c, role = actorRole()) => c.provider.getSigner(actorAddress(c, role));

export function roleOf(c, address) {
  const hit = Object.entries(c.cfg.accounts).find(([, a]) => a.toLowerCase() === address.toLowerCase());
  const names = Object.fromEntries(ROLES);
  return hit ? (names[hit[0]] || hit[0]).replace(/ \(.*\)/, '') : address.slice(0, 8) + '...';
}

/** The "Acting as" picker. onChange is called after the role changes. */
export function renderActor(host, c, onChange) {
  clear(host);
  const sel = el('select', { id: 'actor', 'aria-label': 'Acting as', style: 'width:auto' },
    ROLES.map(([v, label]) => el('option', { value: v, selected: v === actorRole() }, label)));
  sel.addEventListener('change', () => {
    setActorRole(sel.value);
    onChange && onChange();
  });
  host.append(el('label', { for: 'actor', style: 'display:inline;margin-right:8px' }, 'Acting as'), sel,
    el('span', { class: 'hint', style: 'margin-left:12px' }, 'Local test chain, fake money.'));
}

export const fmtUnits = (u) => {
  u = BigInt(u);
  const whole = u / 1000000n;
  let frac = (u % 1000000n).toString().padStart(6, '0').replace(/0+$/, '');
  while (frac.length < 2) frac += '0';
  return whole.toString() + '.' + frac;
};

export async function chainNow(c) {
  const b = await c.provider.getBlock('latest');
  return Number(b.timestamp);
}

/** Local demo only: move the test chain clock forward. */
export async function skipTime(c, seconds) {
  await c.provider.send('evm_increaseTime', [seconds]);
  await c.provider.send('evm_mine', []);
}

export function plainError(e) {
  const m = (e && (e.reason || (e.info && e.info.error && e.info.error.message) || e.shortMessage || e.message)) || String(e);
  const hit = /reverted with reason string '([^']+)'/.exec(m) || /revert(?:ed)?:? ?(.*)/i.exec(m);
  return 'The chain refused this: ' + (hit ? hit[1] : m).slice(0, 200);
}

export function setBusy(btn, busy) {
  btn.disabled = busy;
}
