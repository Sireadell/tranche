// Rules that use a finished circuit as a block: compile, layout and behaviour (no network needed).
const { expect } = require('chai');

const ADDR = '0xCE56B1f17B7C270A0D5e0E8a097Ae5ab71D85BD5';
const nandR = (a, b) => '00' + a.toString(16).padStart(6, '0') + b.toString(16).padStart(6, '0');

describe('ref blocks: compile', () => {
  let C, S, P;
  before(async () => {
    C = await import('../lib/compiler.js');
    S = await import('../lib/sim.js');
    P = await import('../lib/pins.js');
  });
  // majority of 3 as a stand-in for a finished chip
  const majNetlist = '0x' + nandR(2, 3) + nandR(3, 4) + nandR(2, 4) + nandR(5, 6) + nandR(8, 8) + nandR(9, 7);
  const resolver = (proc, id) => (BigInt(id) === 5n ? { netlist: majNetlist, nIn: 3, nOut: 1 } : null);
  const text = (body) => `chip R\nref Maj = ${ADDR} 5 3 1\n${body}`;

  it('writes one REF record with the exact layout the real processor reads', () => {
    const r = C.compile(text('out pay0 = Maj(ok0, ok1, ok2)\n'));
    const rec = S.encodeRef(ADDR, 5, 3, 1, [3, 4, 5]); // ok0..ok2 are signals 3 to 5
    expect(r.netlistHex).to.contain(rec);
    expect(r.refs).to.deep.equal([{ name: 'Maj', processor: ADDR.toLowerCase(), id: 5n, nIn: 3, nOut: 1 }]);
    expect(r.nNand).to.equal(5 + 1); // 5 output gates and one NOT for the bare chip output; the REF record is not a NAND
  });

  it('behaves like the majority chip, through lib/sim.js with a resolver', () => {
    const r = C.compile(text('out pay0 = Maj(ok0, ok1, ok2)\nout pay1 = !Maj(ok0, ok1, ok2) & accepted\n'));
    const dec = S.decode(r.netlistHex, r.nIn, r.nOut, resolver);
    for (let v = 0; v < 1024; v++) {
      const bits = Array.from({ length: 10 }, (_, i) => (v >> i) & 1);
      const out = S.step(dec, 10, 5, new Uint8Array(0), P.packBits(bits, 10));
      const o = P.unpackOutputs(out.outputs);
      const maj = (bits[1] + bits[2] + bits[3]) >= 2 ? 1 : 0;
      expect(o.pay0, 'v=' + v).to.equal(maj);
      expect(o.pay1).to.equal(!maj && bits[0] ? 1 : 0);
    }
  });

  it('same wires share one record, different wires get another', () => {
    const one = C.compile(text('out pay0 = Maj(ok0, ok1, ok2)\nout pay1 = Maj(ok0, ok1, ok2) & due\n'));
    expect((one.netlistHex.match(/02ce56b1/gi) || []).length).to.equal(1);
    const two = C.compile(text('out pay0 = Maj(ok0, ok1, ok2)\nout pay1 = Maj(ok1, ok2, ok3)\n'));
    expect((two.netlistHex.match(/02ce56b1/gi) || []).length).to.equal(2);
  });

  it('same text gives the same bytes', () => {
    const a = C.compile(text('out pay0 = Maj(ok0, ok1, ok2)\n'));
    const b = C.compile(text('out pay0 = Maj(ok0, ok1, ok2)\n'));
    expect(a.netlistHex).to.equal(b.netlistHex);
  });

  it('a chip with several outputs needs a pick, and picks must exist', () => {
    const t = (body) => `chip R\nref Two = ${ADDR} 9 2 2\n${body}`;
    expect(C.tryCompile(t('out pay0 = Two(ok0, ok1)\n')).error).to.contain('pick one');
    expect(C.tryCompile(t('out pay0 = Two(ok0, ok1).2\n')).error).to.contain('does not exist');
    expect(C.tryCompile(t('out pay0 = Two(ok0, ok1).1\n')).ok).to.equal(true);
  });

  it('plain words for the usual mistakes', () => {
    expect(C.tryCompile(text('out pay0 = Maj(ok0, ok1)\n')).error).to.contain('takes 3 value(s), got 2');
    expect(C.tryCompile(text('out pay0 = Maj\n')).error).to.contain('write it with brackets');
    expect(C.tryCompile(`chip R\nref M = 0x1234 5 3 1\n`).error).to.contain('40 hex digits');
    expect(C.tryCompile(`chip R\nref M = ${ADDR} 5 3 0\n`).error).to.contain('1 to 255 outputs');
    expect(C.tryCompile(`chip R\nref M = ${ADDR} 5 3 1\nref M = ${ADDR} 6 3 1\n`).error).to.contain('written twice');
    expect(C.tryCompile(`chip R\nref ok0 = ${ADDR} 5 3 1\n`).error).to.contain('name of a pin');
    expect(C.tryCompile(`chip R\nref SilenceIsYes = ${ADDR} 5 2 1\nblock SilenceIsYes(a, b) = a & b\n`).ok).to.equal(false);
    expect(C.tryCompile('chip R\nout pay0 = SilenceIsYes(ok0, objected).0\n').error).to.contain('numbered outputs');
    expect(C.tryCompile('chip R\nout pay0 = 2\n').error).to.contain('only numbers allowed are 0 and 1');
  });

  it('a chip used inside a latch, and in chains, compiles in dependency order', () => {
    const r = C.compile(`chip R\nref Maj = ${ADDR} 5 3 1\nlatch m = Maj(ok0, ok1, ok2)\nout pay0 = Maj(m, Maj(ok1, ok2, ok3), accepted)\n`);
    const dec = S.decode(r.netlistHex, r.nIn, r.nOut, resolver);
    expect(dec.nState).to.equal(1);
  });
});
