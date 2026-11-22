// EIP-712 messages confirmers sign for Tranche. Free to sign, anyone can submit.
// Must match the constants in Tranche.sol: name "Tranche", version "1".
export const DOMAIN_NAME = 'Tranche';
export const DOMAIN_VERSION = '1';

export const CONFIRM_TYPES = {
  Confirm: [
    { name: 'dealId', type: 'uint256' },
    { name: 'part', type: 'uint8' },
    { name: 'termsHash', type: 'bytes32' },
  ],
};

export const OBJECT_TYPES = {
  Object: [
    { name: 'dealId', type: 'uint256' },
    { name: 'termsHash', type: 'bytes32' },
  ],
};

export function domain(chainId, tranche) {
  return { name: DOMAIN_NAME, version: DOMAIN_VERSION, chainId, verifyingContract: tranche };
}

export function confirmMessage(dealId, part, termsHash) {
  return { dealId, part, termsHash };
}

export function objectMessage(dealId, termsHash) {
  return { dealId, termsHash };
}

/** Typed data a wallet signs (ethers v6 signTypedData arguments). */
export function confirmTyped({ chainId, tranche, dealId, part, termsHash }) {
  return { domain: domain(chainId, tranche), types: CONFIRM_TYPES, value: confirmMessage(dealId, part, termsHash) };
}

export function objectTyped({ chainId, tranche, dealId, termsHash }) {
  return { domain: domain(chainId, tranche), types: OBJECT_TYPES, value: objectMessage(dealId, termsHash) };
}

/** Sign with any ethers signer. */
export async function signConfirm(signer, args) {
  const { domain: d, types, value } = confirmTyped(args);
  return signer.signTypedData(d, types, value);
}

export async function signObject(signer, args) {
  const { domain: d, types, value } = objectTyped(args);
  return signer.signTypedData(d, types, value);
}
