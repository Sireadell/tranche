// Read-only X Layer access, same code in Node and the browser. It can only read: the only
// calls it will send are eth_call, eth_getCode, eth_chainId and eth_getLogs, so it can never
// move money, never needs a key, and never needs a wallet.
import { toBytes, toHex } from './pins.js';
import { decode } from './sim.js';

export const XLAYER_RPC = 'https://rpc.xlayer.tech';
export const XLAYER_CHAIN_ID = 196;

const READ_ONLY = new Set(['eth_call', 'eth_getCode', 'eth_chainId', 'eth_getLogs']);

// Function selectors of the TapeOut processor reads.
const SEL = { circuitInfo: '0x084d60f1', netlist: '0x3fc4be56', ownerOf: '0x6352211e' };

export class ChainError extends Error {}

/** One JSON-RPC call. Refuses anything that is not a read. */
export async function rpc(method, params = [], opts = {}) {
  if (!READ_ONLY.has(method)) throw new ChainError('Only read calls are allowed here, not ' + method);
  const url = opts.url || XLAYER_RPC;
  const f = opts.fetch || globalThis.fetch;
  if (!f) throw new ChainError('No way to reach the network from here');
  let res;
  try {
    res = await f(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  } catch (e) {
    throw new ChainError('Could not reach X Layer. Check your connection and try again.');
  }
  if (!res.ok) throw new ChainError('X Layer answered with an error (' + res.status + ')');
  const j = await res.json();
  if (j.error) throw new ChainError(j.error.message || 'X Layer refused the read');
  return j.result;
}

const word = (n) => BigInt(n).toString(16).padStart(64, '0');

export function checkAddress(a) {
  if (typeof a !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(a.trim())) throw new ChainError('That is not an address. It should start with 0x and have 40 more characters.');
  return a.trim();
}

export function checkId(id) {
  const s = String(id).trim();
  if (!/^[0-9]+$/.test(s)) throw new ChainError('The chip number should be a whole number, for example 4.');
  return BigInt(s);
}

async function call(to, data, opts) {
  return rpc('eth_call', [{ to, data }, 'latest'], opts);
}

function hexToBig(h, at) {
  return BigInt('0x' + h.slice(2 + at * 64, 2 + (at + 1) * 64));
}

/** Reads one chip from a processor: {processor, id, netlist, nIn, nOut, nState, gateCount, owner}. */
export async function loadCircuit(processor, id, opts = {}) {
  const proc = checkAddress(processor);
  const cid = checkId(id);
  let info;
  try {
    info = await call(proc, SEL.circuitInfo + word(cid), opts);
  } catch (e) {
    if (e instanceof ChainError && /revert|execution/i.test(e.message)) throw new ChainError('No chip with that number on that processor.');
    throw e;
  }
  if (!info || info.length < 2 + 64 * 4) throw new ChainError('No chip with that number on that processor.');
  const nIn = Number(hexToBig(info, 0));
  const nOut = Number(hexToBig(info, 1));
  const nState = Number(hexToBig(info, 2));
  const gateCount = Number(hexToBig(info, 3));
  const nl = await call(proc, SEL.netlist + word(cid), opts);
  if (!nl || nl.length < 2 + 64 * 2) throw new ChainError('Could not read the chip wiring.');
  const off = Number(hexToBig(nl, 0)) / 32;
  const len = Number(hexToBig(nl, off));
  const start = 2 + (off + 1) * 64;
  const netlist = '0x' + nl.slice(start, start + len * 2);
  if (netlist.length !== 2 + len * 2) throw new ChainError('The chip wiring came back cut short.');
  let owner = null;
  try {
    const o = await call(proc, SEL.ownerOf + word(cid), opts);
    if (o && o.length >= 66) owner = '0x' + o.slice(-40);
  } catch (e) {
    owner = null;
  }
  return { processor: proc.toLowerCase(), id: cid.toString(), netlist, nIn, nOut, nState, gateCount, owner };
}

/**
 * Loads a chip and every chip it points at (REF records), then decodes it. Returns
 * {chip, dec, resolver, subs}. Reads only.
 */
export async function loadWithRefs(processor, id, opts = {}) {
  const chip = await loadCircuit(processor, id, opts);
  const cache = new Map();
  const keyOf = (p, i) => p.toLowerCase() + ':' + BigInt(i).toString();
  const resolver = (p, i) => {
    const c = cache.get(keyOf(p, i));
    if (!c) {
      const e = new Error('need');
      e.needRef = { processor: p, id: BigInt(i).toString() };
      throw e;
    }
    return { netlist: c.netlist, nIn: c.nIn, nOut: c.nOut };
  };
  for (let round = 0; round < 40; round++) {
    try {
      const dec = decode(chip.netlist, chip.nIn, chip.nOut, resolver);
      return { chip, dec, resolver, subs: [...cache.values()] };
    } catch (e) {
      if (!e.needRef) {
        e.chip = chip;
        throw e;
      }
      const sub = await loadCircuit(e.needRef.processor, e.needRef.id, opts);
      cache.set(keyOf(sub.processor, sub.id), sub);
    }
  }
  throw new ChainError('This chip uses too many other chips to load.');
}

export { toBytes, toHex };

const refKey = (p, i) => String(p).toLowerCase() + ':' + BigInt(i).toString();

/**
 * Decodes a rule's netlist that uses other chips (REF records). Each chip it uses is taken
 * from opts.known (an object keyed "0xprocessor:id" holding {netlist, nIn, nOut}) when
 * present, otherwise read from X Layer. A chip that cannot be read gives a ChainError in
 * plain words. opts.refs (from the compiler result) is used only to name the chip in errors.
 * Returns {dec, resolver, loaded}.
 */
export async function resolveRefs(netlist, nIn, nOut, opts = {}) {
  const cache = new Map();
  for (const [k, v] of Object.entries(opts.known || {})) cache.set(k.toLowerCase(), v);
  const resolver = (p, i) => {
    const c = cache.get(refKey(p, i));
    if (!c) {
      const e = new Error('need');
      e.needRef = { processor: p, id: BigInt(i).toString() };
      throw e;
    }
    return { netlist: c.netlist, nIn: c.nIn, nOut: c.nOut };
  };
  const loaded = [];
  for (let round = 0; round < 40; round++) {
    try {
      const dec = decode(netlist, nIn, nOut, resolver);
      return { dec, resolver, loaded };
    } catch (e) {
      if (!e.needRef) {
        if (e.message && /pin counts/.test(e.message)) throw new ChainError('A chip your rule uses does not have the number of inputs and outputs the ref line says.');
        throw e;
      }
      const { processor, id } = e.needRef;
      const named = (opts.refs || []).find((r) => String(r.processor).toLowerCase() === processor.toLowerCase() && String(r.id) === id);
      const label = named ? `"${named.name}" (chip ${id})` : `chip ${id} on ${processor}`;
      if (opts.offline) throw new ChainError(`The chip ${label} your rule uses was not supplied, and this copy cannot read X Layer.`);
      let sub;
      try {
        sub = await loadCircuit(processor, id, opts);
      } catch (err) {
        throw new ChainError(`Could not read the chip ${label} your rule uses from X Layer. ${err.message || ''}`.trim());
      }
      cache.set(refKey(processor, id), sub);
      loaded.push(sub);
    }
  }
  throw new ChainError('This rule uses too many other chips to load.');
}
