// Read-only check: the real processor's step() on live X Layer chips versus lib/sim.js.
// Only eth_call reads. No transaction is sent. Run: node scripts/fork-check.js
import { ethers } from 'ethers';
import * as sim from '../lib/sim.js';
import { byteLen } from '../lib/pins.js';

const RPC = process.env.XLAYER_RPC || 'https://rpc.xlayer.tech';
const p = new ethers.JsonRpcProvider(RPC, 196, { staticNetwork: true, batchMaxCount: 1 });
const ABI = [
  'function netlist(uint256) view returns (bytes)',
  'function circuitInfo(uint256) view returns (uint32,uint32,uint32,uint32)',
  'function step(uint256,bytes,bytes) view returns (bytes,bytes)',
];
// Three live chips: two with memory, one that is a REF to another chip.
const CHIPS = [
  ['0xf044d395c91e77459e6b2155015e14f0dd9b349f', 101],
  ['0xf044d395c91e77459e6b2155015e14f0dd9b349f', 103],
  ['0x839bdD6fa7A66416A609A735e11DE5411B98574e', 4], // REF to chip 102 above
  ['0xd47C1A47d809438d66fd472cd2A30392ace4e581', 6], // REFs with inputs
];
const VECTORS = Number(process.env.VECTORS || 200);

let seed = 99;
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);

const contract = (a) => new ethers.Contract(a, ABI, p);
const cache = new Map();
async function load(addr, id) {
  const key = addr.toLowerCase() + ':' + id;
  if (!cache.has(key)) {
    const c = contract(addr);
    const info = await c.circuitInfo(id);
    cache.set(key, { netlist: await c.netlist(id), nIn: Number(info[0]), nOut: Number(info[1]), nState: Number(info[2]) });
  }
  return cache.get(key);
}
async function loadTree(addr, id, map) {
  const c = await load(addr, id);
  map.set(addr.toLowerCase() + ':' + BigInt(id), c);
  const b = ethers.getBytes(c.netlist);
  let q = 0;
  while (q < b.length) {
    if (b[q] === 0) q += 7;
    else if (b[q] === 1) q += 4;
    else {
      const sa = ethers.hexlify(b.slice(q + 1, q + 21));
      let sid = 0n;
      for (let i = 0; i < 8; i++) sid = (sid << 8n) | BigInt(b[q + 21 + i]);
      await loadTree(sa, sid, map);
      q += 31 + 3 * b[q + 29];
    }
  }
}

let bad = 0;
for (const [addr, id] of CHIPS) {
  const map = new Map();
  await loadTree(addr, id, map);
  const resolver = (a, i) => map.get(a.toLowerCase() + ':' + BigInt(i));
  const me = map.get(addr.toLowerCase() + ':' + BigInt(id));
  const dec = sim.decode(me.netlist, me.nIn, me.nOut, resolver);
  const c = contract(addr);
  let state = new Uint8Array(byteLen(dec.nState));
  let same = 0;
  for (let i = 0; i < VECTORS; i++) {
    const inputs = new Uint8Array(byteLen(me.nIn)).map(() => Math.floor(rnd() * 256));
    if (me.nIn % 8) inputs[inputs.length - 1] &= (1 << (me.nIn % 8)) - 1;
    if (i % 7 === 6) state = new Uint8Array(byteLen(dec.nState)).map(() => Math.floor(rnd() * 256));
    if (dec.nState % 8 && state.length) state[state.length - 1] &= (1 << (dec.nState % 8)) - 1;
    const real = await c.step(id, ethers.hexlify(state), ethers.hexlify(inputs));
    const mine = sim.step(dec, me.nIn, me.nOut, state, inputs);
    if (real[0] === ethers.hexlify(mine.state) && real[1] === ethers.hexlify(mine.outputs)) same++;
    else bad++;
    state = mine.state;
  }
  const refs = [...map.keys()].length - 1;
  console.log(`${addr} chip ${id}: nIn ${me.nIn}, nOut ${me.nOut}, nState ${dec.nState}, REF targets ${refs}: ${same}/${VECTORS} identical`);
}
console.log(bad === 0 ? 'All identical.' : `${bad} differences.`);
process.exit(bad === 0 ? 0 : 1);
