// Chip Check and chain reading for rules that use another chip (REF).
const { expect } = require('chai');

const ADDR = '0xCE56B1f17B7C270A0D5e0E8a097Ae5ab71D85BD5';
const nandR = (a, b) => '00' + a.toString(16).padStart(6, '0') + b.toString(16).padStart(6, '0');
const MAJ = nandR(2, 3) + nandR(3, 4) + nandR(2, 4) + nandR(5, 6) + nandR(8, 8) + nandR(9, 7);
const word = (n) => BigInt(n).toString(16).padStart(64, '0');

const RULE = `chip R
ref Maj = ${ADDR} 5 3 1
latch paid0 = paid0 | pay0
out pay0 = accepted
out pay1 = paid0 & Maj(ok1, live, quiet)
out refund = expired & !pay1`;

function fakeChain(calls, fail) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.method);
    if (fail) throw new Error('offline');
    const data = body.params[0].data;
    let result;
    if (data.startsWith('0x084d60f1')) result = '0x' + word(3) + word(1) + word(0) + word(6);
    else if (data.startsWith('0x3fc4be56')) result = '0x' + word(32) + word(MAJ.length / 2) + MAJ.padEnd(Math.ceil(MAJ.length / 64) * 64, '0');
    else result = '0x' + '0'.repeat(24) + '22'.repeat(20);
    return { ok: true, json: async () => ({ result }) };
  };
}

describe('Chip Check with REF', () => {
  let C, K, N;
  before(async () => {
    C = await import('../lib/compiler.js');
    K = await import('../lib/check.js');
    N = await import('../lib/chain.js');
  });
  const known = { [ADDR.toLowerCase() + ':5']: { netlist: '0x' + MAJ, nIn: 3, nOut: 1 } };

  it('checks a rule that uses a chip supplied by the caller', async () => {
    const c = C.compile(RULE);
    const { resolver, dec } = await N.resolveRefs(c.netlistHex, c.nIn, c.nOut, { known, offline: true });
    expect(dec.records.some((r) => r.t === 'ref')).to.equal(true);
    const rep = K.checkChipSafe(c.netlistHex, { resolver });
    expect(rep.unresolved).to.equal(undefined);
    expect(rep.proved).to.equal(true);
    expect(rep.guarantees.G1.answer).to.equal('yes');
    expect(rep.guarantees.G4.answer).to.equal('yes');
    expect(rep.guarantees.G5.answer).to.equal('no');
  });

  it('gives the same answers as the same rule with the majority written out', async () => {
    const c = C.compile(RULE);
    const { resolver } = await N.resolveRefs(c.netlistHex, c.nIn, c.nOut, { known, offline: true });
    const withRef = K.checkChip(c.netlistHex, { resolver });
    const inline = K.checkChip(C.compile(`chip I
latch paid0 = paid0 | pay0
block Maj(a, b, c) = (a & b) | (b & c) | (a & c)
out pay0 = accepted
out pay1 = paid0 & Maj(ok1, live, quiet)
out refund = expired & !pay1`).netlistHex);
    for (const k of Object.keys(inline.guarantees)) expect(withRef.guarantees[k].answer, k).to.equal(inline.guarantees[k].answer);
  });

  it('reads the chip it uses from X Layer when it is not supplied (read only)', async () => {
    const c = C.compile(RULE);
    const calls = [];
    const r = await N.resolveRefs(c.netlistHex, c.nIn, c.nOut, { refs: c.refs, fetch: fakeChain(calls) });
    expect(r.loaded).to.have.length(1);
    expect(new Set(calls)).to.deep.equal(new Set(['eth_call']));
    expect(K.checkChipSafe(c.netlistHex, { resolver: r.resolver }).proved).to.equal(true);
  });

  it('says plainly, and proves nothing, when the chip cannot be read', async () => {
    const c = C.compile(RULE);
    let err;
    try { await N.resolveRefs(c.netlistHex, c.nIn, c.nOut, { refs: c.refs, fetch: fakeChain([], true) }); } catch (e) { err = e; }
    expect(err).to.be.an.instanceOf(N.ChainError);
    expect(err.message).to.contain('Could not read the chip "Maj"');
    let err2;
    try { await N.resolveRefs(c.netlistHex, c.nIn, c.nOut, { refs: c.refs, offline: true }); } catch (e) { err2 = e; }
    expect(err2.message).to.contain('was not supplied');
    const rep = K.checkChipSafe(c.netlistHex);
    expect(rep.unresolved).to.equal(true);
    expect(rep.proved).to.equal(false);
    expect(rep.guarantees).to.equal(null);
  });
});
