// Tapes a compiled chip out on a processor, using the right call for that kind of processor.
// mock: the local practice processor, tapeout(bytes,uint8,uint8), no fee.
// real: TapeOut's processor on X Layer, tapeout(bytes,uint32,uint32) payable. It first needs
//       transistors (NAND and LATCH tokens) minted for the chip, and pays the tape-out fee.
// ethers is passed in so the same code runs in the browser and in Node tests.

const MOCK_ABI = [
  'function nextId() view returns (uint256)',
  'function tapeout(bytes,uint8,uint8) payable returns (uint256)',
];
const REAL_ABI = [
  'function transistors() view returns (address)',
  'function TAPEOUT_FEE() view returns (uint256)',
  'function tapeout(bytes,uint32,uint32) payable returns (uint256)',
];
const TRANSISTOR_ABI = [
  'function mint(uint256,uint256) payable',
  'function mintPrice() view returns (uint256)',
  'function protocolFee() view returns (uint256)',
];

/** Spare transistors minted beyond the exact count, as the fork tests do. */
export const EXTRA_TRANSISTORS = 6;

/**
 * compiled: result of compile() with netlistHex, nIn, nOut, nNand, nLatch.
 * Returns {id (string), kind}. onStep(text) is called with plain-words progress.
 */
export async function tapeOut({ ethers, processor, signer, compiled, kind = 'mock', onStep = () => {} }) {
  const nl = compiled.netlistHex;
  if (kind === 'real') {
    const proc = new ethers.Contract(processor, REAL_ABI, signer);
    const trans = new ethers.Contract(await proc.transistors(), TRANSISTOR_ABI, signer);
    const price = await trans.mintPrice();
    const pf = await trans.protocolFee();
    const fee = await proc.TAPEOUT_FEE();
    const a = BigInt(compiled.nNand + EXTRA_TRANSISTORS);
    const b = BigInt(compiled.nLatch + EXTRA_TRANSISTORS);
    onStep('Buying the gates and memory cells the chip is made from...');
    await (await trans.mint(0, a, { value: price * a + pf })).wait();
    await (await trans.mint(1, b, { value: price * b + pf })).wait();
    onStep('Taping the rule out as a chip...');
    const id = await proc.tapeout.staticCall(nl, compiled.nIn, compiled.nOut, { value: fee });
    await (await proc.tapeout(nl, compiled.nIn, compiled.nOut, { value: fee })).wait();
    return { id: id.toString(), kind };
  }
  const proc = new ethers.Contract(processor, MOCK_ABI, signer);
  onStep('Taping the rule out as a chip...');
  const next = await proc.nextId();
  await (await proc.tapeout(nl, compiled.nIn, compiled.nOut)).wait();
  return { id: next.toString(), kind };
}
