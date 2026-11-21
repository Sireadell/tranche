require('@nomicfoundation/hardhat-toolbox');

const config = {
  solidity: { version: '0.8.24', settings: { evmVersion: 'paris', optimizer: { enabled: true, runs: 200 } } },
  mocha: { timeout: 600000 },
};

// FORK=1 runs against a private local copy of X Layer. Nothing on it is real.
if (process.env.FORK) {
  config.networks = {
    hardhat: {
      chainId: 196,
      forking: { url: 'https://rpc.xlayer.tech' },
      chains: { 196: { hardforkHistory: { shanghai: 0 } } },
    },
  };
}

module.exports = config;
