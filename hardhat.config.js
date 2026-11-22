require('@nomicfoundation/hardhat-toolbox');

const config = {
  solidity: { version: '0.8.24', settings: { evmVersion: 'paris', optimizer: { enabled: true, runs: 200 } } },
  // Keep the local block limit under the 16,777,216 per-transaction cap, so estimateGas works like a wallet would on a real chain.
  networks: { hardhat: { blockGasLimit: 16_777_216 } },
  mocha: { timeout: 600000 },
};

// FORK=1 runs against a private local copy of X Layer. Nothing on it is real.
if (process.env.FORK) {
  config.networks = {
    hardhat: {
      chainId: 196,
      blockGasLimit: 16_777_216,
      forking: { url: 'https://rpc.xlayer.tech' },
      chains: { 196: { hardforkHistory: { shanghai: 0 } } },
    },
  };
}

module.exports = config;
