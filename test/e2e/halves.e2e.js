// End to end in a real browser: Halves, Ghosted and Expired, clicked through the pages on a
// private local chain. Run: npm run test:e2e   Nothing real is touched.
const { spawn, spawnSync } = require('child_process');
const net = require('net');
const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '..', '..');
const PORT = Number(process.env.E2E_PORT || 8099);
const BASE = 'http://localhost:' + PORT;

function loadPlaywright() {
  const tries = [() => require('playwright-core'), () => require('playwright')];
  try {
    const g = spawnSync('npm', ['root', '-g'], { shell: true, encoding: 'utf8' }).stdout.trim();
    tries.push(() => require(path.join(g, '@playwright', 'mcp', 'node_modules', 'playwright-core')));
  } catch (e) { /* ignore */ }
  for (const t of tries) {
    try { return t(); } catch (e) { /* next */ }
  }
  throw new Error('playwright-core was not found. Install it with: npm install --no-save playwright-core');
}

// Uses the browser Playwright installed if it matches, otherwise the newest Chromium found in the Playwright cache.
function findBrowser() {
  if (process.env.E2E_BROWSER) return { executablePath: process.env.E2E_BROWSER };
  const cache = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  try {
    const dirs = fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const d of dirs) {
      const exe = path.join(cache, d, 'chrome-win64', 'chrome.exe');
      if (fs.existsSync(exe)) return { executablePath: exe };
    }
  } catch (e) { /* fall through */ }
  return {};
}

const portOpen = (port) => new Promise((res) => {
  const s = net.connect(port, '127.0.0.1');
  s.on('connect', () => { s.destroy(); res(true); });
  s.on('error', () => { s.destroy(); res(false); });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log('  ok   ' + name);
  else { failures++; console.log('  FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

async function main() {
  let node = null;
  if (!(await portOpen(8545))) {
    node = spawn('npx', ['hardhat', 'node'], { cwd: root, shell: true, stdio: 'ignore' });
    for (let i = 0; i < 60 && !(await portOpen(8545)); i++) await sleep(500);
  }
  const dep = spawnSync('npx', ['hardhat', 'run', '--network', 'localhost', 'scripts/local-deploy.js'], { cwd: root, shell: true, encoding: 'utf8' });
  if (dep.status !== 0) throw new Error('local deploy failed: ' + dep.stdout + dep.stderr);
  const { server } = require('../../serve.js');
  await new Promise((r) => server.listen(PORT, r));

  const { chromium } = loadPlaywright();
  const browser = await chromium.launch(findBrowser());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));

  const as = async (role) => { await page.selectOption('#actor', role); await sleep(300); };
  const text = (sel) => page.locator(sel).innerText();
  const waitText = async (sel, re, ms = 20000) => {
    try {
      await page.waitForFunction(([s, r]) => new RegExp(r).test(document.querySelector(s).innerText), [sel, re.source], { timeout: ms });
    } catch (e) {
      const msg = await page.evaluate(() => { const m = document.getElementById('action-msg'); return m ? m.innerText : ''; });
      const body = (await text(sel)).split(String.fromCharCode(10)).join(' / ').slice(0, 300);
      throw new Error(`waiting for ${re} in ${sel} failed. Page said: ${msg || '(nothing)'} | ${body}`);
    }
  };
  const click = async (name) => { await page.getByRole('button', { name, exact: false }).first().click(); };

  async function makeDeal() {
    await page.goto(BASE + '/make.html');
    await page.waitForFunction(() => !document.getElementById('create').disabled, null, { timeout: 20000 });
    await page.click('#create');
    await page.waitForSelector('#result a', { timeout: 30000 });
    const href = await page.getAttribute('#result a', 'href');
    return href.split('id=')[1];
  }
  async function openDeal(id, role) {
    await page.goto(`${BASE}/deal.html?id=${id}`);
    await page.waitForSelector('#actor');
    await as(role);
  }
  async function sign(id, role, option, part) {
    await page.goto(`${BASE}/confirm.html?id=${id}`);
    await page.waitForSelector('#actor');
    await as(role);
    await page.selectOption('#what', option);
    await page.click('#sign');
    await page.waitForFunction(() => !document.getElementById('submit-signed').disabled, null, { timeout: 15000 });
    check(`${role} signature shown (${option})`, (await page.inputValue('#sig-out')).includes('0x'));
    await page.click('#submit-signed');
    try {
      await waitText('#sign-msg', /Sent\./);
    } catch (e) {
      throw new Error('submit did not finish: ' + (await text('#sign-msg')));
    }
  }

  console.log('Story 1: Halves');
  let id = await makeDeal();
  check('deal made', /^\d+$/.test(id));
  await openDeal(id, 'payee');
  await click('Accept the terms');
  await waitText('#timeline', /Part 0 paid: 498\.00 to the payee, 1\.50 fee, 0\.50 to the chip maker/);
  check('accept pays part 0', true);
  await sign(id, 'judge1', 'part1');
  await openDeal(id, 'payee');
  check('one judge is not enough', !/Part 1 paid/.test(await text('#timeline')));
  await sign(id, 'judge2', 'part1');
  await openDeal(id, 'payee');
  await waitText('#timeline', /Part 1 paid: 498\.00/);
  await waitText('#state-line', /Closed/);
  check('two judges pay part 1 and the deal closes', true);

  console.log('Story 2: Ghosted');
  id = await makeDeal();
  await openDeal(id, 'payee');
  await click('Accept the terms');
  await waitText('#timeline', /Part 0 paid/);
  await sleep(1000);
  await page.check('#name-live');
  await click('Declare done');
  await waitText('#timeline', /declared done/);
  await click('Check now');
  await sleep(500);
  check('part 1 does not pay before the quiet window', !/Part 1 paid/.test(await text('#timeline')));
  await page.locator('summary', { hasText: 'Local demo clock' }).click();
  await click('Skip past the quiet window');
  await sleep(500);
  await click('Check now');
  await waitText('#timeline', /Part 1 paid: 498\.00/);
  check('silence plus live code pays part 1', true);

  console.log('Story 3: Expired');
  id = await makeDeal();
  await openDeal(id, 'payee');
  await click('Accept the terms');
  await waitText('#timeline', /Part 0 paid/);
  await sign(id, 'judge1', 'object');
  await openDeal(id, 'other');
  await page.locator('summary', { hasText: 'Local demo clock' }).click();
  await click('Skip past the end date');
  await sleep(500);
  await click('Check now');
  await waitText('#timeline', /Refund: 500\.00 went back to the payer, no fee/);
  await waitText('#state-line', /Closed/);
  check('objection then end date refunds the payer', true);

  check('no console errors in the browser', errors.length === 0, errors.join(' | '));
  await browser.close();
  server.close();
  if (node) spawnSync('taskkill', ['/pid', String(node.pid), '/T', '/F'], { stdio: 'ignore' });
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll e2e checks passed');
  process.exit(failures ? 1 : 0);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
