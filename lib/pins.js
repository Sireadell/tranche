// Pin names and bit helpers. Shared by Node and the browser. Pins are LSB-first:
// bit 0 of byte 0 is pin 0, bit 1 is pin 1, and so on.

export const INPUT_PINS = ['accepted', 'ok0', 'ok1', 'ok2', 'ok3', 'live', 'due', 'quiet', 'object', 'expired'];
export const OUTPUT_PINS = ['pay0', 'pay1', 'pay2', 'pay3', 'refund'];
export const N_IN = INPUT_PINS.length;
export const N_OUT = OUTPUT_PINS.length;

export const inputIndex = Object.fromEntries(INPUT_PINS.map((n, i) => [n, i]));
export const outputIndex = Object.fromEntries(OUTPUT_PINS.map((n, i) => [n, i]));

export const byteLen = (nBits) => Math.ceil(nBits / 8);

/** Pack an array of 0/1 (or booleans) into LSB-first bytes. */
export function packBits(bits, nBits = bits.length) {
  const out = new Uint8Array(byteLen(nBits));
  for (let i = 0; i < nBits; i++) if (bits[i]) out[i >> 3] |= 1 << (i & 7);
  return out;
}

/** Unpack LSB-first bytes into an array of n 0/1 values. */
export function unpackBits(bytes, n) {
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = (bytes[i >> 3] >> (i & 7)) & 1;
  return out;
}

/** Pack a named object of input pins, for example {accepted: 1, ok1: true}. Missing pins are 0. */
export function packInputs(named) {
  return packBits(INPUT_PINS.map((n) => (named[n] ? 1 : 0)), N_IN);
}

/** Read output bytes into a named object. */
export function unpackOutputs(bytes) {
  const bits = unpackBits(bytes, N_OUT);
  return Object.fromEntries(OUTPUT_PINS.map((n, i) => [n, bits[i]]));
}

export function toBytes(x) {
  if (x instanceof Uint8Array) return x;
  if (typeof x === 'string') {
    const h = x.startsWith('0x') ? x.slice(2) : x;
    if (h.length % 2 || /[^0-9a-fA-F]/.test(h)) throw new Error('Not a hex string');
    const out = new Uint8Array(h.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
    return out;
  }
  throw new Error('Expected bytes or a hex string');
}

export function toHex(bytes) {
  let s = '0x';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}
