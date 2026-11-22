// Runs the fork test file against a private local copy of X Layer. Nothing on it is real.
const { spawnSync } = require('child_process');
const bin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const r = spawnSync(bin, ['hardhat', 'test', 'test/fork/equivalence.fork.js'], {
  stdio: 'inherit', env: { ...process.env, FORK: '1' }, shell: process.platform === 'win32',
});
process.exit(r.status === null ? 1 : r.status);
