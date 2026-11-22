// npm run demo: starts a local test chain, deploys Tranche on it, and serves the pages.
// Everything is local and fake. Press Ctrl+C to stop.
const { spawn, spawnSync } = require('child_process');
const net = require('net');
const path = require('path');

const root = path.join(__dirname, '..');

function waitForPort(port, tries = 60) {
  return new Promise((resolve, reject) => {
    const attempt = (n) => {
      const s = net.connect(port, '127.0.0.1');
      s.on('connect', () => { s.destroy(); resolve(); });
      s.on('error', () => {
        s.destroy();
        if (n <= 0) reject(new Error('The local chain did not start'));
        else setTimeout(() => attempt(n - 1), 500);
      });
    };
    attempt(tries);
  });
}

async function main() {
  console.log('Starting the local test chain...');
  const node = spawn('npx', ['hardhat', 'node'], { cwd: root, shell: true, stdio: 'ignore' });
  const stop = () => {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(node.pid), '/T', '/F'], { stdio: 'ignore' });
    else node.kill();
  };
  process.on('SIGINT', () => { stop(); process.exit(0); });
  process.on('exit', stop);
  await waitForPort(8545);
  const d = spawnSync('npx', ['hardhat', 'run', '--network', 'localhost', 'scripts/local-deploy.js'], { cwd: root, shell: true, stdio: 'inherit' });
  if (d.status !== 0) {
    stop();
    process.exit(1);
  }
  const { server } = require('../serve.js');
  const port = Number(process.env.PORT || 8080);
  server.listen(port, () => console.log('Open http://localhost:' + port + '/make.html'));
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
