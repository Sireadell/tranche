import { el, clear } from './dom.js';
import { TEMPLATES, loadTemplate } from './catalog.js';
import { compile } from '/lib/compiler.js';
import { checkChip } from '/lib/check.js';
import { renderReport } from './report.js';
import { connect, renderActor, signerFor, ethers, chainNow, plainError, ROLES } from './local.js';

const $ = (id) => document.getElementById(id);
const DAY = 86400;
let C = null;
let compiled = null;
let g4 = false;
let usedParts = [];

async function loadChosen() {
  const t = TEMPLATES.find((x) => x.id === $('template').value);
  $('template-what').textContent = t.what;
  const text = await loadTemplate(t);
  compiled = compile(text);
  const rep = checkChip(compiled.netlistHex);
  usedParts = rep.parts;
  g4 = rep.guarantees.G4.answer === 'yes';
  renderReport($('check-box'), rep, () => {});
  const host = clear($('amounts'));
  rep.parts.forEach((k, i) => {
    host.append(el('div', { style: 'flex:1 1 110px' },
      el('label', { for: 'amt' + k }, 'Part ' + k),
      el('input', { type: 'number', id: 'amt' + k, min: '0', step: '1', value: String(t.amounts[i] || 500) })));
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
    const processor = C.processor.connect(signer);
    const usdt = C.usdt.connect(signer);
    const tranche = C.tranche.connect(signer);

    step('Taping the rule out as a chip...');
    const next = await C.processor.nextId();
    await (await processor.tapeout(compiled.netlistHex, compiled.nIn, compiled.nOut)).wait();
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
    $('result').textContent = plainError(e);
  }
  btn.disabled = !g4;
}

async function init() {
  const sel = $('template');
  TEMPLATES.forEach((t) => sel.append(el('option', { value: t.id }, t.title)));
  sel.addEventListener('change', loadChosen);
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
