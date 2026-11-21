// Tiny netlist builder for tests: records are plain objects, output is a hex string.
const s3 = (n) => n.toString(16).padStart(6, '0');
const nand = (a, b) => ({ t: 'nand', a, b });
const latch = (d) => ({ t: 'latch', d });
const hex = (records) =>
  '0x' + records.map((r) => (r.t === 'nand' ? '00' + s3(r.a) + s3(r.b) : '01' + s3(r.d))).join('');
module.exports = { nand, latch, hex };
