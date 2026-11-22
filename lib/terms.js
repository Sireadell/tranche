// Terms hash for a Tranche deal. Must match Tranche._termsHash exactly.
// Imports 'ethers' by bare name: Node resolves it from node_modules, the app maps it
// with an import map to app/vendor/ethers.min.js.
import { AbiCoder, keccak256, getAddress } from 'ethers';

export const TERMS_TYPE =
  'tuple(uint256 chainId,address tranche,uint256 dealId,address payer,address payee,address token,' +
  'address processor,uint256 circuitId,bytes32 netlistHash,uint256[4] amounts,address[] confirmers,' +
  'uint8 threshold,uint64 dueAt,uint64 quietWindow,uint64 expiry)';

/**
 * Hash of the deal terms.
 * t: { chainId, tranche, dealId, payer, payee, token, processor, circuitId, netlistHash,
 *      amounts[4], confirmers[], threshold, dueAt, quietWindow, expiry }
 */
export function termsHash(t) {
  if (!t || !Array.isArray(t.amounts) || t.amounts.length !== 4) throw new Error('terms need exactly 4 amounts');
  const confirmers = (t.confirmers || []).map(getAddress);
  const encoded = AbiCoder.defaultAbiCoder().encode(
    [TERMS_TYPE],
    [[
      t.chainId, getAddress(t.tranche), t.dealId, getAddress(t.payer), getAddress(t.payee),
      getAddress(t.token), getAddress(t.processor), t.circuitId, t.netlistHash,
      t.amounts, confirmers, t.threshold, t.dueAt, t.quietWindow, t.expiry,
    ]],
  );
  return keccak256(encoded);
}

/** Build the terms object from a creation call plus facts the chain gave back. */
export function termsFrom({ chainId, tranche, dealId, payer, params, netlistHash }) {
  return {
    chainId, tranche, dealId, payer, payee: params.payee, token: params.token,
    processor: params.processor, circuitId: params.circuitId, netlistHash,
    amounts: params.amounts, confirmers: params.confirmers, threshold: params.threshold,
    dueAt: params.dueAt, quietWindow: params.quietWindow, expiry: params.expiry,
  };
}
