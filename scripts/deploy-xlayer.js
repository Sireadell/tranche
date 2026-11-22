// Deploys Tranche to X Layer. Safe by default.
//
//   No flags            : read-only. Checks the chain, the TapeOut factory and the tokens, prints a plan, exits.
//   TRANCHE_SEND=yes    : also sends the one deploy transaction (needs the launch flag below on real networks).
//
// Real networks (chain 196 main, chain 1952 test) also need TRANCHE_LAUNCH=yes-owner.
// The mainnet run also needs the test run first (deployments/1952.json must exist).
// If TapeOut has no factory on the testnet, the owner may waive that with TRANCHE_SKIP_TESTNET_FIRST=yes-owner.
// A rehearsal is a Hardhat or Anvil node on this computer (it must say so itself). Any other node, even on
// 127.0.0.1, is treated as real, and any remote chain that is not 196 or 1952 is refused.
//
// Settings come from the environment, read when the script runs. Nothing is stored in any file.
//   TRANCHE_NETWORK         test (default) | main | local
//   TRANCHE_RPC             override the node address (local rehearsal: http://127.0.0.1:8545)
//   TRANCHE_DEPLOYER_KEY    the deploying wallet key. Only needed with TRANCHE_SEND=yes. Never printed.
//   TRANCHE_FEE_RECIPIENT   address that receives the fee (required)
//   TRANCHE_FEE_BPS         default 30 (cap 100)
//   TRANCHE_ROYALTY_BPS     default 10 (cap 50)
//   TRANCHE_FACTORY         TapeOut factory (main has a default; test and local need it)
//   TRANCHE_TOKENS          comma list of allowed 6-decimal dollar tokens (main has defaults)
//   TRANCHE_KNOWN_PROCESSOR a processor the factory must accept (main has a default)
const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');

const NETWORKS = {
  main: {
    name: 'X Layer mainnet',
    chainId: 196n,
    rpc: 'https://rpc.xlayer.tech',
    factory: '0x1f09DAeFA827f02CBb40967cc91b259763760761',
    tokens: ['0x1E4a5963aBFD975d8c9021ce480b42188849D41d', '0x779Ded0c9e1022225f8E0630b35a9b54bE713736'],
    knownProcessor: '0x006B107B889347dEDd52019Fae9daa60fCe47947',
    real: true,
  },
  test: {
    name: 'X Layer testnet',
    chainId: 1952n,
    rpc: 'https://testrpc.xlayer.tech',
    factory: null,
    tokens: null,
    knownProcessor: null,
    real: true,
  },
  local: { name: 'local rehearsal', chainId: null, rpc: 'http://127.0.0.1:8545', factory: null, tokens: null, knownProcessor: null, real: false },
};

const STEP_MIN = 3_000_000n + 3_000_000n / 63n + 20_000n; // must match Tranche.STEP_MIN
const FACTORY_ABI = [
  'function isCPU(address) view returns (bool)',
  'function cpuCount() view returns (uint256)',
  'function isSealed() view returns (bool)',
];
const TOKEN_ABI = ['function decimals() view returns (uint8)', 'function symbol() view returns (string)'];

function isLocalUrl(u) {
  try {
    const h = new URL(u).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
  } catch {
    return false;
  }
}

/**
 * A rehearsal is a node on this computer that says it is a test node (Hardhat or Anvil).
 * A local address alone is not enough: it could be a tunnel to a real X Layer node.
 */
function isRehearsal(rpc, clientVersion) {
  return isLocalUrl(rpc) && /^(HardhatNetwork|anvil)/i.test(String(clientVersion || ''));
}

/** Decide whether this run is allowed to go ahead. Pure, so it can be tested. */
function guard({ chainId, rpc, env, clientVersion }) {
  const rehearsal = isRehearsal(rpc, clientVersion);
  const xlayer = chainId === 196n || chainId === 1952n;
  if (!rehearsal) {
    if (!xlayer) {
      return { sendAllowed: false, rehearsal, reason: 'chain ' + chainId + ' is not X Layer (196) or its testnet (1952), and the node is not a local test node. Refusing' };
    }
    if (env.TRANCHE_LAUNCH !== 'yes-owner') {
      return { sendAllowed: false, rehearsal, reason: 'chain ' + chainId + ' is a real network: set TRANCHE_LAUNCH=yes-owner to allow sending' };
    }
  }
  if (env.TRANCHE_SEND !== 'yes') return { sendAllowed: false, rehearsal, reason: 'dry run (TRANCHE_SEND is not "yes")' };
  return { sendAllowed: true, rehearsal, reason: 'send allowed' };
}

function settingsFrom(env, root) {
  const key = env.TRANCHE_NETWORK || 'test';
  const net = NETWORKS[key];
  if (!net) throw new Error('TRANCHE_NETWORK must be test, main or local');
  const rpcUrl = env.TRANCHE_RPC || net.rpc;
  if (key === 'local' && !isLocalUrl(rpcUrl)) throw new Error('TRANCHE_NETWORK=local only works with a node on this computer (127.0.0.1 or localhost)');
  const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
  const tokens = env.TRANCHE_TOKENS ? env.TRANCHE_TOKENS.split(',').map((s) => s.trim()).filter(Boolean) : net.tokens;
  return {
    key,
    net,
    rpc: env.TRANCHE_RPC || net.rpc,
    factory: env.TRANCHE_FACTORY || net.factory,
    tokens,
    knownProcessor: env.TRANCHE_KNOWN_PROCESSOR || net.knownProcessor,
    feeRecipient: env.TRANCHE_FEE_RECIPIENT,
    feeBps: num(env.TRANCHE_FEE_BPS, 30),
    royaltyBps: num(env.TRANCHE_ROYALTY_BPS, 10),
    root: root || path.join(__dirname, '..'),
  };
}

function loadArtifact(root) {
  const f = path.join(root, 'artifacts', 'contracts', 'Tranche.sol', 'Tranche.json');
  if (!fs.existsSync(f)) throw new Error('Tranche is not compiled yet. Run: npx hardhat compile');
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

/** All the read-only checks. Returns a list of { item, value, ok }. Throws on a failed hard check. */
async function verify(provider, s, log) {
  const rows = [];
  const add = (item, value, ok = true) => {
    rows.push({ item, value: String(value), ok });
    log(`  ${ok ? 'ok  ' : 'FAIL'} ${item}: ${value}`);
    if (!ok) throw new Error('Check failed: ' + item + ' (' + value + ')');
  };
  const net = await provider.getNetwork();
  if (s.net.chainId !== null) add('chain id', net.chainId, net.chainId === s.net.chainId);
  else add('chain id', net.chainId);
  if (!s.factory || !ethers.isAddress(s.factory)) throw new Error('Set TRANCHE_FACTORY to the TapeOut factory address');
  if (!s.tokens || s.tokens.length === 0 || !s.tokens.every(ethers.isAddress)) throw new Error('Set TRANCHE_TOKENS to a comma list of token addresses');
  if (!s.feeRecipient || !ethers.isAddress(s.feeRecipient) || s.feeRecipient === ethers.ZeroAddress) {
    throw new Error('Set TRANCHE_FEE_RECIPIENT to the address that should receive the fee');
  }
  add('fee recipient', s.feeRecipient);
  add('fee (basis points, cap 100)', s.feeBps, Number.isInteger(s.feeBps) && s.feeBps >= 0 && s.feeBps <= 100);
  add('maker royalty (basis points, cap 50)', s.royaltyBps, Number.isInteger(s.royaltyBps) && s.royaltyBps >= 0 && s.royaltyBps <= 50);

  const block = await provider.getBlock('latest');
  add('block gas limit', block.gasLimit, block.gasLimit >= STEP_MIN * 3n);
  add('gas needed free before each beat (STEP_MIN)', STEP_MIN);

  const codeF = await provider.getCode(s.factory);
  add('factory has code', s.factory, codeF !== '0x');
  const factory = new ethers.Contract(s.factory, FACTORY_ABI, provider);
  try {
    add('factory cpuCount', await factory.cpuCount());
    add('factory is not sealed', await factory.isSealed(), (await factory.isSealed()) === false);
  } catch {
    if (s.net.real) throw new Error('The factory did not answer cpuCount or isSealed. Wrong address?');
    log('  (local factory has no cpuCount; fine for a rehearsal)');
  }
  if (s.knownProcessor) add('factory accepts known processor', s.knownProcessor, await factory.isCPU(s.knownProcessor));
  else if (s.net.real) log('  note: no known processor given (TRANCHE_KNOWN_PROCESSOR); only the factory itself was checked');

  for (const t of s.tokens) {
    const code = await provider.getCode(t);
    add('token has code', t, code !== '0x');
    const tok = new ethers.Contract(t, TOKEN_ABI, provider);
    const dec = await tok.decimals();
    let sym = '?';
    try { sym = await tok.symbol(); } catch { /* some tokens have no symbol */ }
    add('token ' + sym + ' decimals', dec, Number(dec) === 6);
  }
  return rows;
}

async function main(env = process.env, out = console.log) {
  const s = settingsFrom(env);
  const provider = new ethers.JsonRpcProvider(s.rpc);
  out('Tranche deploy: ' + s.net.name + ' via ' + s.rpc);
  const netw = await provider.getNetwork();
  let clientVersion = '';
  try { clientVersion = await provider.send('web3_clientVersion', []); } catch { /* unknown node: treated as real */ }
  const g = guard({ chainId: netw.chainId, rpc: s.rpc, env, clientVersion });
  out('Guard: ' + g.reason);

  if (g.sendAllowed && s.key === 'main' && !g.rehearsal && env.TRANCHE_SKIP_TESTNET_FIRST !== 'yes-owner') {
    const rec = path.join(s.root, 'deployments', '1952.json');
    if (!fs.existsSync(rec)) {
      out('Mainnet needs a finished testnet deploy first (deployments/1952.json is missing). Stopping.');
      return { sent: false, reason: 'testnet first' };
    }
  }

  out('Checks:');
  await verify(provider, s, out);

  const art = loadArtifact(s.root);
  const args = [s.factory, s.tokens, s.feeRecipient, s.feeBps, s.royaltyBps];
  const factoryC = new ethers.ContractFactory(art.abi, art.bytecode);
  const deployTx = await factoryC.getDeployTransaction(...args);

  const fee = await provider.getFeeData();
  const price = fee.gasPrice || 0n;
  let gas = null;
  const dryFrom = env.TRANCHE_DEPLOYER_KEY ? new ethers.Wallet(env.TRANCHE_DEPLOYER_KEY).address : undefined;
  try {
    gas = await provider.estimateGas({ ...deployTx, from: dryFrom });
  } catch (e) {
    out('  (could not estimate deploy gas: ' + (e.shortMessage || e.message) + ')');
  }
  out('Plan:');
  out('  contract bytes: ' + (art.deployedBytecode.length - 2) / 2);
  out('  fee recipient ' + s.feeRecipient + ', fee ' + s.feeBps + ' bps, maker royalty ' + s.royaltyBps + ' bps');
  out('  factory ' + s.factory);
  out('  tokens ' + s.tokens.join(', '));
  if (gas !== null) out('  deploy gas about ' + gas + ', cost about ' + ethers.formatEther(gas * price) + ' OKB at the current price');

  if (!g.sendAllowed) {
    out('Nothing was sent. ' + g.reason + '.');
    return { sent: false, reason: g.reason, gas };
  }

  // Sending path
  let signer;
  if (g.rehearsal && !env.TRANCHE_DEPLOYER_KEY) signer = await provider.getSigner(0);
  else {
    if (!env.TRANCHE_DEPLOYER_KEY) throw new Error('Set TRANCHE_DEPLOYER_KEY (read from the environment, never stored) to send');
    signer = new ethers.Wallet(env.TRANCHE_DEPLOYER_KEY, provider);
  }
  const from = await signer.getAddress();
  const balance = await provider.getBalance(from);
  out('Deployer ' + from + ' holds ' + ethers.formatEther(balance) + ' OKB');
  if (gas !== null && balance < gas * price * 2n) throw new Error('Deployer balance is below twice the estimated cost. Fund it first.');
  const sent = await signer.sendTransaction({ ...deployTx, gasLimit: gas ? (gas * 12n) / 10n : undefined });
  out('Sent ' + sent.hash + ', waiting');
  const rc = await sent.wait();
  const address = rc.contractAddress;

  // Read it back from the chain
  const code = await provider.getCode(address);
  if (code !== art.deployedBytecode) {
    // constructor sets immutables, so compare length and not bytes
    if (code.length !== art.deployedBytecode.length) throw new Error('Deployed code length differs from the build');
  }
  const t = new ethers.Contract(address, art.abi, provider);
  const checks = [
    ['factory', (await t.tapeoutFactory()).toLowerCase() === s.factory.toLowerCase()],
    ['fee recipient', (await t.feeRecipient()).toLowerCase() === s.feeRecipient.toLowerCase()],
    ['fee bps', Number(await t.feeBps()) === s.feeBps],
    ['royalty bps', Number(await t.royaltyBps()) === s.royaltyBps],
  ];
  for (const tk of s.tokens) checks.push(['token allowed ' + tk, await t.tokenAllowed(tk)]);
  for (const [n, ok] of checks) {
    out('  ' + (ok ? 'ok  ' : 'FAIL') + ' read back ' + n);
    if (!ok) throw new Error('Read-back failed: ' + n);
  }
  const dir = path.join(s.root, 'deployments');
  fs.mkdirSync(dir, { recursive: true });
  const rec = { chainId: Number(netw.chainId), tranche: address, factory: s.factory, tokens: s.tokens, feeRecipient: s.feeRecipient, feeBps: s.feeBps, royaltyBps: s.royaltyBps, tx: sent.hash, block: rc.blockNumber };
  fs.writeFileSync(path.join(dir, netw.chainId + '.json'), JSON.stringify(rec, null, 2));
  out('Deployed Tranche at ' + address + '. Saved deployments/' + netw.chainId + '.json');
  return { sent: true, address, record: rec };
}

module.exports = { guard, isRehearsal, settingsFrom, verify, main, isLocalUrl, STEP_MIN, NETWORKS };

if (require.main === module) {
  main().catch((e) => {
    console.error('Stopped: ' + (e.message || e));
    process.exitCode = 1;
  });
}
