const { expect } = require('chai');
const d = require('../scripts/deploy-xlayer.js');

describe('Launch script guard', () => {
  const rpcMain = 'https://rpc.xlayer.tech';
  it('never sends on a real network without the launch flag', () => {
    for (const chainId of [196n, 1952n]) {
      const g = d.guard({ chainId, rpc: rpcMain, env: { TRANCHE_SEND: 'yes' } });
      expect(g.sendAllowed).to.equal(false);
      expect(g.reason).to.contain('yes-owner');
    }
  });
  it('a wrong flag value does not count', () => {
    expect(d.guard({ chainId: 196n, rpc: rpcMain, env: { TRANCHE_SEND: 'yes', TRANCHE_LAUNCH: 'yes' } }).sendAllowed).to.equal(false);
  });
  it('does not send without TRANCHE_SEND even with the launch flag', () => {
    expect(d.guard({ chainId: 196n, rpc: rpcMain, env: { TRANCHE_LAUNCH: 'yes-owner' } }).sendAllowed).to.equal(false);
  });
  it('sends only with both flags on a real network', () => {
    expect(d.guard({ chainId: 1952n, rpc: rpcMain, env: { TRANCHE_LAUNCH: 'yes-owner', TRANCHE_SEND: 'yes' } }).sendAllowed).to.equal(true);
  });
  it('a rehearsal is a Hardhat or Anvil node on this computer, and needs only TRANCHE_SEND', () => {
    const hh = 'HardhatNetwork/2.22.0/@nomicfoundation/edr/0.5.0';
    expect(d.guard({ chainId: 196n, rpc: 'http://127.0.0.1:8545', env: { TRANCHE_SEND: 'yes' }, clientVersion: hh }).sendAllowed).to.equal(true);
    expect(d.guard({ chainId: 31337n, rpc: 'http://localhost:8545', env: { TRANCHE_SEND: 'yes' }, clientVersion: 'anvil/1.0' }).sendAllowed).to.equal(true);
    expect(d.guard({ chainId: 196n, rpc: 'http://127.0.0.1:8545', env: {}, clientVersion: hh }).sendAllowed).to.equal(false);
  });
  it('localhost on chain 196 is NOT a rehearsal unless the node says it is a test node (tunnel to a real node)', () => {
    const real = 'reth/v2.3.0-f60420a/x86_64-unknown-linux-gnu/xlayer/v0.0.7';
    const g = d.guard({ chainId: 196n, rpc: 'http://127.0.0.1:8545', env: { TRANCHE_SEND: 'yes' }, clientVersion: real });
    expect(g.sendAllowed).to.equal(false);
    expect(g.reason).to.contain('yes-owner');
    expect(d.guard({ chainId: 196n, rpc: 'http://127.0.0.1:8545', env: { TRANCHE_SEND: 'yes' } }).sendAllowed).to.equal(false);
    expect(d.guard({ chainId: 196n, rpc: 'http://127.0.0.1:8545', env: { TRANCHE_SEND: 'yes', TRANCHE_LAUNCH: 'yes-owner' }, clientVersion: real }).sendAllowed).to.equal(true);
  });
  it('a remote chain that is not X Layer is refused even with every flag', () => {
    for (const chainId of [1n, 56n, 8453n, 31337n]) {
      const g = d.guard({ chainId, rpc: 'https://rpc.example.org', env: { TRANCHE_SEND: 'yes', TRANCHE_LAUNCH: 'yes-owner' }, clientVersion: 'Geth/v1' });
      expect(g.sendAllowed, String(chainId)).to.equal(false);
      expect(g.reason).to.contain('not X Layer');
    }
    // a remote node pretending to be a test node is still not local
    expect(d.guard({ chainId: 1n, rpc: 'https://rpc.example.org', env: { TRANCHE_SEND: 'yes' }, clientVersion: 'HardhatNetwork/2' }).sendAllowed).to.equal(false);
  });
  it('TRANCHE_NETWORK=local refuses a remote node', () => {
    expect(() => d.settingsFrom({ TRANCHE_NETWORK: 'local', TRANCHE_RPC: 'https://eth.llamarpc.com' })).to.throw('on this computer');
    expect(() => d.settingsFrom({ TRANCHE_NETWORK: 'local', TRANCHE_RPC: 'http://127.0.0.1:8545' })).to.not.throw();
  });
  it('a look-alike host is not treated as local', () => {
    expect(d.isLocalUrl('https://127.0.0.1.evil.example')).to.equal(false);
    expect(d.isLocalUrl('http://localhost:8545')).to.equal(true);
  });
  it('defaults are the dry run on testnet, with the caps', () => {
    const s = d.settingsFrom({});
    expect(s.key).to.equal('test');
    expect(s.feeBps).to.equal(30);
    expect(s.royaltyBps).to.equal(10);
    expect(d.settingsFrom({ TRANCHE_NETWORK: 'main' }).factory).to.equal('0x1f09DAeFA827f02CBb40967cc91b259763760761');
    expect(() => d.settingsFrom({ TRANCHE_NETWORK: 'nope' })).to.throw();
  });
  it('the gas figure matches the contract', async () => {
    const { ethers } = require('hardhat');
    const t = await (await ethers.getContractFactory('TrancheHarness')).deploy(ethers.Wallet.createRandom().address, [ethers.Wallet.createRandom().address], ethers.Wallet.createRandom().address, 30, 10);
    expect(await t.STEP_MIN()).to.equal(d.STEP_MIN);
  });
});
