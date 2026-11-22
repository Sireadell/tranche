import { el, clear } from './dom.js';
import { TEMPLATES, loadTemplate } from './catalog.js';
import { tryCompile } from '/lib/compiler.js';
import { resolveRefs } from '/lib/chain.js';
import { tapeOut } from './tapeout.js';
import { checkChipSafe } from '/lib/check.js';
import { renderReport } from './report.js';
import { connect, renderActor, signerFor, ethers, chainNow, plainError, ROLES } from './local.js';

const $ = (id) => document.getElementById(id);
const DAY = 86400;
let C = null;
let compiled = null;
let g4 = false;
let usedParts = [];

const OWN = 'own';
const OWN_START = ['chip MyRule', 'latch paid0 = paid0 | pay0', 'out pay0 = accepted', 'out pay1 = paid0 & ok1', 'out refund = expired & !pay1', ''].join(String.fromCharCode(10));
let resolver = null;
let loadToken = 0;
let ownTimer = 0;

function showOwnError(msg) {
  $('own-error').hidden = !msg;
  $('own-error').textContent = msg || '';
}

async function loadChosen() {
  const mine = ++loadToken;
  const own = $('template').value === OWN;
  $('own-box').hidden = !own;
  compiled = null;
  resolver = null;
  g4 = false;
  showOwnError('');
  let text;
  let defaults = [];
  if (own) {
    if (!$('own-rule').value.trim()) $('own-rule').value = OWN_START;
    $('template-what').textContent = 'Your own rule.';
    text = $('own-rule').value;
  } else {
    const t = TEMPLATES.find((x) => x.id === $('template').value);
    $('template-what').textContent = t.what;
    text = await loadTemplate(t);
    defaults = t.amounts;
  }
  if (mine !== loadToken) return;
  const res = tryCompile(text);
  if (!res.ok) {
    showOwnError(res.error);
    clear($('check-box')).append(el('p', { class: 'hint' }, 'Fix the rule to see the check.'));
    clear($('amounts'));
    refreshButton();
    return;
  }
  if (res.refs && res.refs.length) {
    clear($('check-box')).append(el('p', { class: 'hint' }, 'Reading the chips your rule uses from X Layer (read only)...'));
    try {
      resolver = (await resolveRefs(res.netlistHex, res.nIn, res.nOut, { refs: res.refs })).resolver;
    } catch (e) {
      if (mine !== loadToken) return;
      showOwnError(e.message);
      clear($('check-box')).append(el('p', { class: 'hint' }, 'Not checked. A chip this rule uses could not be read, so the deal cannot be made yet.'));
      refreshButton();
      return;
    }
    if (mine !== loadToken) return;
  }
  compiled = res;
  const rep = checkChipSafe(compiled.netlistHex, { resolver });
  usedParts = rep.parts || [];
  g4 = !rep.unresolved && rep.guarantees.G4.answer === 'yes';
  renderReport($('check-box'), rep, () => {});
  const host = clear($('amounts'));
  usedParts.forEach((k, i) => {
    host.append(el('div', { style: 'flex:1 1 110px' },
      el('label', { for: 'amt' + k }, 'Part ' + k),
      el('input', { type: 'number', id: 'amt' + k, min: '0', step: '1', value: String(defaults[i] || 500) })));
  });
  refreshButton();
}

function refreshButton() {
  const btn = $('create');
  btn.disabled = !(C && compiled && g4);
  $('create-hint').textContent = !C ? '' : g4 ? '' : 'The button stays off until Chip Check says money cannot get stuck after the end date (G4 yes).';
}

function step(text) {
  $('steps').append(el('li', null, text));
}

async function create() {
  const btn = $('create');
  btn.disabled = true;
  clear($('steps'));
  $('result').textContent = '';
  $('result').className = 'status-line';
  try {
    const signer = await signerFor(C, 'payer');
    const usdt = C.usdt.connect(signer);
    const tranche = C.tranche.connect(signer);

    const made = await tapeOut({ ethers, processor: C.cfg.processor, signer, compiled, kind: C.cfg.processorKind || 'mock', onStep: step });
    const next = made.id;
    step(`Chip number ${next} is made.`);

    const amounts = [0n, 0n, 0n, 0n];
    for (const k of usedParts) amounts[k] = BigInt(Math.round(Number($('amt' + k).value || 0) * 100)) * 10000n;
    const total = amounts.reduce((a, b) => a + b, 0n);
    if (total === 0n) throw new Error('Put some money in at least one part.');

    const judges = [...document.querySelectorAll('#judges input:checked')].map((i) => C.cfg.accounts[i.value]);
    const threshold = judges.length ? Math.min(Number($('threshold').value), judges.length) : 0;
    const now = await chainNow(C);
    const due = now + Number($('due').value) * DAY;
    const expiry = now + Number($('expiry').value) * DAY;

    step('Approving the dollars...');
    await (await usdt.approve(C.cfg.tranche, total)).wait();
    step('Putting the money in the escrow...');
    const tx = await tranche.createDeal({
      payee: C.cfg.accounts[$('payee').value],
      token: C.cfg.usdt,
      processor: C.cfg.processor,
      circuitId: next,
      amounts,
      confirmers: judges,
      threshold,
      dueAt: due,
      quietWindow: Number($('quiet').value) * DAY,
      expiry,
    }, { gasLimit: 8000000 });
    const rc = await tx.wait();
    const ev = rc.logs.map((l) => { try { return tranche.interface.parseLog(l); } catch (e) { return null; } }).find((e) => e && e.name === 'DealCreated');
    const id = ev.args.id.toString();
    clear($('result'));
    $('result').append('Deal ', el('a', { href: `deal.html?id=${id}` }, '#' + id), ' is made. ', el('a', { href: `deal.html?id=${id}` }, 'Open it'), '.');
  } catch (e) {
    $('result').className = 'err';
    $('result').textContent = /no REF/.test(String(e && (e.message || e.reason))) ? 'The local practice processor cannot hold a rule that uses another chip. Test this rule on the Test a chip page instead, or make the deal on the real network.' : plainError(e);
  }
  btn.disabled = !g4;
}

async function init() {
  const sel = $('template');
  TEMPLATES.forEach((t) => sel.append(el('option', { value: t.id }, t.title)));
  sel.append(el('option', { value: OWN }, 'Type my own rule'));
  sel.addEventListener('change', loadChosen);
  $('own-rule').addEventListener('input', () => {
    clearTimeout(ownTimer);
    ownTimer = setTimeout(loadChosen, 300);
  });
  try {
    C = await connect();
  } catch (e) {
    $('chain-error').hidden = false;
    $('chain-error').textContent = e.message;
  }
  if (C) {
    renderActor($('actor-bar'), C, () => {});
    const pay = $('payee');
    ROLES.filter(([v]) => v !== 'payer').forEach(([v, label]) => pay.append(el('option', { value: v, selected: v === 'payee' }, label)));
    const jh = $('judges');
    ['judge1', 'judge2', 'judge3'].forEach((j, i) => jh.append(el('label', { style: 'display:flex;gap:10px;align-items:center;font-weight:400;min-height:44px' },
      el('input', { type: 'checkbox', value: j, checked: true, style: 'width:auto;min-height:0' }), `Judge ${i + 1}`)));
  } else {
    $('actor-bar').append(el('p', { class: 'hint' }, 'You can still look at the rule and its check below.'));
  }
  $('create').addEventListener('click', create);
  await loadChosen();
}

init();
