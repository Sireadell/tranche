// The Make page's tape-out step, with the right call for each kind of processor.
const { expect } = require('chai');
const { ethers } = require('hardhat');
const { deployAll } = require('./helpers');

const REAL = '0xCE56B1f17B7C270A0D5e0E8a097Ae5ab71D85BD5';

describe('tape out helper', () => {
  let T, C;
  before(async () => {
    T = await import('../app/js/tapeout.js');
    C = await import('../lib/compiler.js');
  });
  const rule = () => C.compile('chip T\nlatch paid0 = paid0 | pay0\nout pay0 = accepted\nout pay1 = paid0 & ok1\nout refund = expired & !pay1\n');

  it('uses the practice processor call (uint8 pin counts) for a mock processor', async () => {
    const env = await deployAll();
    const steps = [];
    const r = await T.tapeOut({ ethers, processor: await env.processor.getAddress(), signer: env.payer, compiled: rule(), kind: 'mock', onStep: (s) => steps.push(s) });
    expect(r.id).to.equal('1');
    expect(await env.processor.ownerOf(1)).to.equal(env.payer.address);
    expect(steps.length).to.equal(1);
  });

  it('uses the real call (uint32 pin counts, transistors, fee) on a copy of X Layer', async function () {
    if (!process.env.FORK) this.skip();
    const [signer] = await ethers.getSigners();
    await ethers.provider.send('hardhat_mine', ['0x1']);
    const c = rule();
    const steps = [];
    const r = await T.tapeOut({ ethers, processor: REAL, signer, compiled: c, kind: 'real', onStep: (s) => steps.push(s) });
    const proc = new ethers.Contract(REAL, ['function circuitInfo(uint256) view returns (uint32,uint32,uint32,uint32)', 'function netlist(uint256) view returns (bytes)'], signer);
    const info = await proc.circuitInfo(r.id);
    expect([Number(info[0]), Number(info[1])]).to.deep.equal([10, 5]);
    expect(await proc.netlist(r.id)).to.equal(c.netlistHex);
    expect(steps.length).to.equal(2);
  });
});
