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
  it('a local rehearsal needs only TRANCHE_SEND', () => {
    expect(d.guard({ chainId: 196n, rpc: 'http://127.0.0.1:8545', env: { TRANCHE_SEND: 'yes' } }).sendAllowed).to.equal(true);
    expect(d.guard({ chainId: 196n, rpc: 'http://127.0.0.1:8545', env: {} }).sendAllowed).to.equal(false);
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
