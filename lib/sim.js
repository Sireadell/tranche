// Evaluator for TAP-02 netlists, byte-identical to the processor step().
// Records: NAND = 0x00 a b (3-byte big-endian signal numbers), LATCH = 0x01 d,
// REF = 0x02, processor(20), circuitId(8, big-endian), nIn(1), nOut(1), then nIn 3-byte signals.
// Proved against the real X Layer processor on a fork (test/fork). A REF adds nOut(sub) signals and
// carries the sub-circuit own state bits, placed in the parent state in record order.
import { toBytes, byteLen } from './pins.js';

const MAX_DEPTH = 8;

const sig3 = (b, at) => (b[at] << 16) | (b[at + 1] << 8) | b[at + 2];

function hexAddr(b, at) {
  let s = '0x';
  for (let i = 0; i < 20; i++) s += b[at + i].toString(16).padStart(2, '0');
  return s;
}

function bigId(b, at) {
  let v = 0n;
  for (let i = 0; i < 8; i++) v = (v << 8n) | BigInt(b[at + i]);
  return v;
}

/**
 * Decode and check a netlist. resolver(processor, id) returns {netlist, nIn, nOut} and is
 * only needed when the netlist has REF records. Returns
 * {records, nIn, nOut, nSignals, nState, nNand, nLatch}.
 */
export function decode(netlist, nIn, nOut, resolver, depth = 0) {
  if (depth > MAX_DEPTH) throw new Error('REF nesting is too deep');
  const b = toBytes(netlist);
  const records = [];
  let p = 0;
  let sig = 2 + nIn;
  let nState = 0;
  let nNand = 0;
  let nLatch = 0;
  while (p < b.length) {
    const tag = b[p];
    if (tag === 0) {
      if (p + 7 > b.length) throw new Error('Netlist ends in the middle of a NAND record');
      const a = sig3(b, p + 1);
      const c = sig3(b, p + 4);
      if (a >= sig || c >= sig) throw new Error('A NAND gate reads a wire that does not exist yet');
      records.push({ t: 'nand', a, b: c, sig });
      p += 7;
      sig += 1;
      nNand++;
    } else if (tag === 1) {
      if (p + 4 > b.length) throw new Error('Netlist ends in the middle of a LATCH record');
      records.push({ t: 'latch', d: sig3(b, p + 1), sig, stateBit: nState });
      p += 4;
      sig += 1;
      nState += 1;
      nLatch++;
    } else if (tag === 2) {
      if (p + 31 > b.length) throw new Error('Netlist ends in the middle of a REF record');
      if (!resolver) throw new Error('This chip uses another chip (REF) and no resolver was given');
      const processor = hexAddr(b, p + 1);
      const id = bigId(b, p + 21);
      const declIn = b[p + 29];
      const declOut = b[p + 30];
      const sub = resolver(processor, id);
      if (!sub) throw new Error('Could not load the chip a REF record points at');
      const subDec = decode(sub.netlist, sub.nIn, sub.nOut, resolver, depth + 1);
      if (declIn !== sub.nIn || declOut !== sub.nOut) throw new Error('A REF record states the wrong pin counts for the chip it points at');
      const need = 31 + 3 * sub.nIn;
      if (p + need > b.length) throw new Error('Netlist ends in the middle of a REF record');
      const ins = [];
      for (let i = 0; i < sub.nIn; i++) {
        const s = sig3(b, p + 31 + 3 * i);
        if (s >= sig) throw new Error('A REF reads a wire that does not exist yet');
        ins.push(s);
      }
      records.push({ t: 'ref', ins, sub: subDec, subOut: sub.nOut, sig, stateBit: nState });
      p += need;
      sig += sub.nOut;
      nState += subDec.nState;
    } else {
      throw new Error('Unknown record type ' + tag);
    }
  }
  if (sig - 2 - nIn < nOut) throw new Error('The chip has fewer gates than output pins');
  for (const r of records) {
    if (r.t === 'latch' && r.d >= sig) throw new Error('A LATCH reads a wire that does not exist');
  }
  return { records, nIn, nOut, nSignals: sig, nState, nNand, nLatch };
}

// Runs a decoded circuit. inBits and stBits are arrays of 0/1.
function run(dec, inBits, stBits) {
  const v = new Uint8Array(dec.nSignals);
  v[1] = 1;
  for (let i = 0; i < dec.nIn; i++) v[2 + i] = inBits[i];
  const next = new Array(dec.nState).fill(0);
  for (const r of dec.records) {
    if (r.t === 'nand') v[r.sig] = (v[r.a] & v[r.b]) ^ 1;
    else if (r.t === 'latch') v[r.sig] = stBits[r.stateBit];
    else {
      const sub = r.sub;
      const subIn = r.ins.map((s) => v[s]);
      const subSt = stBits.slice(r.stateBit, r.stateBit + sub.nState);
      const res = run(sub, subIn, subSt);
      for (let k = 0; k < r.subOut; k++) v[r.sig + k] = res.out[k];
      for (let k = 0; k < sub.nState; k++) next[r.stateBit + k] = res.next[k];
    }
  }
  for (const r of dec.records) if (r.t === 'latch') next[r.stateBit] = v[r.d];
  const out = [];
  for (let k = 0; k < dec.nOut; k++) out.push(v[dec.nSignals - dec.nOut + k]);
  return { out, next, signals: v };
}

function bitsOf(bytes, n) {
  const a = new Array(n);
  for (let i = 0; i < n; i++) a[i] = (bytes[i >> 3] >> (i & 7)) & 1;
  return a;
}

function bytesOf(bits) {
  const o = new Uint8Array(byteLen(bits.length));
  for (let i = 0; i < bits.length; i++) if (bits[i]) o[i >> 3] |= 1 << (i & 7);
  return o;
}

/**
 * One beat. Returns {state, outputs} as Uint8Array, same order and packing as the processor.
 * Throws when lengths are wrong, as the processor does. The first argument may be a
 * netlist (hex or bytes) or an already decoded circuit.
 */
export function step(netlist, nIn, nOut, stateBytes, inputBytes, resolver) {
  const dec = netlist && netlist.records ? netlist : decode(netlist, nIn, nOut, resolver);
  const sb = toBytes(stateBytes);
  const ib = toBytes(inputBytes);
  if (ib.length !== byteLen(dec.nIn)) throw new Error('Input length is wrong');
  if (sb.length !== byteLen(dec.nState)) throw new Error('State length is wrong');
  const res = run(dec, bitsOf(ib, dec.nIn), bitsOf(sb, dec.nState));
  return { state: bytesOf(res.next), outputs: bytesOf(res.out) };
}

/** Same as step but also returns every signal value, for drawing and replay. */
export function stepDetailed(dec, stateBytes, inputBytes) {
  const res = run(dec, bitsOf(toBytes(inputBytes), dec.nIn), bitsOf(toBytes(stateBytes), dec.nState));
  return { state: bytesOf(res.next), outputs: bytesOf(res.out), signals: res.signals };
}

export function zeroState(dec) {
  return new Uint8Array(byteLen(dec.nState));
}

/**
 * Bytes of one REF record, as the real processor reads them (proved on a fork):
 * 0x02, processor address (20), circuit id (8 bytes, big-endian), nIn (1), nOut (1),
 * then one 3-byte signal number per sub-circuit input. Returns a hex string without 0x.
 */
export function encodeRef(processor, id, nIn, nOut, wires) {
  if (wires.length !== nIn) throw new Error('A REF needs one wire per input pin of the chip it uses');
  if (nIn > 255 || nOut > 255) throw new Error('A REF can carry at most 255 pins each way');
  const hx = (n, w) => BigInt(n).toString(16).padStart(w * 2, '0');
  const addr = String(processor).toLowerCase().replace(/^0x/, '');
  if (addr.length !== 40) throw new Error('The processor address must be 20 bytes');
  return '02' + addr + hx(id, 8) + hx(nIn, 1) + hx(nOut, 1) + wires.map((w) => hx(w, 3)).join('');
}
