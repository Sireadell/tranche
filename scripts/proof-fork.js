// Same Halves story on a private copy of X Layer's real TapeOut processor.
// Runs the fork check written for that (scripts/fork-check.js) and says plainly if it cannot start.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const target = path.join(__dirname, 'fork-check.js');
if (!fs.existsSync(target)) {
  console.log('The fork check (scripts/fork-check.js) is not in this folder yet, so there is nothing to run.');
  process.exit(1);
}
console.log('Starting a private copy of X Layer. It only reads from the public network; nothing is sent.');
const r = spawnSync('npx', ['hardhat', 'run', target], {
  shell: true,
  stdio: 'inherit',
  env: { ...process.env, FORK: '1' },
  cwd: path.join(__dirname, '..'),
});
if (r.status !== 0) {
  console.log('\nThe fork run did not finish. If the message above mentions the network, the public X Layer read service may be slow or busy. Try again in a minute.');
}
process.exit(r.status === null ? 1 : r.status);
