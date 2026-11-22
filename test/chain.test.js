const { expect } = require('chai');

const word = (n) => BigInt(n).toString(16).padStart(64, '0');
// Netlist of a real chip on X Layer (processor 0xf044...349f, chip 102), 64 bytes, 2 latches and 8 gates.
const NL = '0100000701000009000000020000020000000300000300000004000005000000060000060000000200000500000008000008000000070000070000000a00000a';

function fakeFetch(calls) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.method);
    const data = body.params[0].data;
    let result;
    if (data.startsWith('0x084d60f1')) result = '0x' + word(0) + word(1) + word(2) + word(10);
    else if (data.startsWith('0x3fc4be56')) result = '0x' + word(32) + word(NL.length / 2) + NL.padEnd(Math.ceil(NL.length / 64) * 64, '0');
    else if (data.startsWith('0x6352211e')) result = '0x' + '0'.repeat(24) + '11'.repeat(20);
    return { ok: true, json: async () => ({ result }) };
  };
}

describe('read-only chain access', () => {
  let C, S;
  before(async () => {
    C = await import('../lib/chain.js');
    S = await import('../lib/sim.js');
  });

  it('loads a chip, decodes it, and only sends reads', async () => {
    const calls = [];
    const { chip, dec } = await C.loadWithRefs('0xf044d395c91e77459e6b2155015e14f0dd9b349f', '102', { fetch: fakeFetch(calls) });
    expect(chip).to.include({ nIn: 0, nOut: 1, nState: 2, gateCount: 10 });
    expect(chip.netlist).to.equal('0x' + NL);
    expect(chip.owner).to.equal('0x' + '11'.repeat(20));
    expect(dec.nNand).to.equal(8);
    expect(dec.nLatch).to.equal(2);
    expect(new Set(calls)).to.deep.equal(new Set(['eth_call']));
    // matches the answers the real processor gave for memory 0 to 3
    const want = [['01', '01'], ['02', '00'], ['00', '00'], ['00', '00']];
    want.forEach(([st, out], i) => {
      const r = S.step(dec, 0, 1, Uint8Array.of(i), new Uint8Array(0));
      expect(Buffer.from(r.state).toString('hex')).to.equal(st);
      expect(Buffer.from(r.outputs).toString('hex')).to.equal(out);
    });
  });

  it('refuses anything that is not a read', async () => {
    for (const m of ['eth_sendRawTransaction', 'eth_sendTransaction', 'eth_sign']) {
      let err;
      try { await C.rpc(m, [], { fetch: fakeFetch([]) }); } catch (e) { err = e; }
      expect(err, m).to.be.an.instanceOf(C.ChainError);
    }
  });

  it('gives plain errors for bad input', async () => {
    let e1, e2;
    try { await C.loadCircuit('0x12', '1', { fetch: fakeFetch([]) }); } catch (e) { e1 = e; }
    try { await C.loadCircuit('0xf044d395c91e77459e6b2155015e14f0dd9b349f', 'abc', { fetch: fakeFetch([]) }); } catch (e) { e2 = e; }
    expect(e1.message).to.match(/not an address/);
    expect(e2.message).to.match(/whole number/);
  });
});
