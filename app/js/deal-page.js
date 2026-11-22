import { el, clear } from './dom.js';
import { checkChip } from '/lib/check.js';
import { showWiring } from './wiring.js';
import { decode } from '/lib/sim.js';
import { renderReport } from './report.js';
import { connect, renderActor, signerFor, actorRole, roleOf, fmtUnits, chainNow, skipTime, plainError } from './local.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const ID = params.get('id');
let C = null;
const STATES = { 1: 'Funded: waiting for the payee', 2: 'Active: the chip decides', 3: 'Closed' };

const when = (t) => new Date(Number(t) * 1000).toLocaleString();
const dur = (s) => {
  s = Number(s);
  return s % 86400 === 0 ? `${s / 86400} days` : s % 3600 === 0 ? `${s / 3600} hours` : `${s} seconds`;
};

async function events() {
  const logs = await C.provider.getLogs({ address: C.cfg.tranche, fromBlock: 0, toBlock: 'latest' });
  const out = [];
  for (const l of logs) {
    let p;
    try { p = C.tranche.interface.parseLog(l); } catch (e) { continue; }
    if (!p || !p.args || p.args.id === undefined || p.args.id.toString() !== String(ID)) continue;
    out.push(p);
  }
  return out;
}

function sentence(p) {
  const a = p.args;
  switch (p.name) {
    case 'DealCreated': return `Deal created. ${fmtUnits(a.total)} put in by ${roleOf(C, a.payer)}.`;
    case 'Accepted': return 'The payee accepted the terms.';
    case 'Cancelled': return `The payer cancelled. ${fmtUnits(a.amount)} went back, no fee.`;
    case 'DoneDeclared': return 'The payee declared done.' + (/^0x0+$/.test(a.target) ? '' : ' A live address was named.');
    case 'Confirmed': return `${roleOf(C, a.signer)} confirmed part ${a.part}.`;
    case 'Objected': return `${roleOf(C, a.signer)} objected.`;
    case 'PartPaid': return `Part ${a.part} paid: ${fmtUnits(a.toPayee)} to the payee, ${fmtUnits(a.fee)} fee, ${fmtUnits(a.royalty)} to the chip maker.`;
    case 'Refunded': return `Refund: ${fmtUnits(a.amount)} went back to the payer, no fee.`;
    case 'Closed': return 'The deal is closed.';
    case 'ChipFailed': return 'The chip could not run this time. Nothing changed.';
    case 'Rescued': return `Rescued: ${fmtUnits(a.amount)} went back to the payer.`;
    default: return null;
  }
}

async function load() {
  const d = await C.tranche.getDeal(ID);
  if (d.state === 0n || Number(d.state) === 0) throw new Error('There is no deal with that number on this chain.');
  const state = Number(d.state);
  const evs = await events();
  const me = actorRole();
  const myAddr = C.cfg.accounts[me].toLowerCase();
  const isPayee = myAddr === d.payee.toLowerCase();
  const isPayer = myAddr === d.payer.toLowerCase();

  $('title').textContent = `Deal #${ID}`;
  $('state-line').textContent = STATES[state];
  $('body').hidden = false;
  $('confirm-link').href = `confirm.html?id=${ID}`;

  // terms in words
  const total = d.amounts.reduce((a, b) => a + b, 0n);
  const rows = [
    ['Payer', roleOf(C, d.payer)],
    ['Payee', roleOf(C, d.payee)],
    ['Total in escrow at the start', fmtUnits(total) + ' dollars'],
    ['Confirmers', d.confirmers.length ? `${d.confirmers.map((a) => roleOf(C, a)).join(', ')}. ${d.threshold} of ${d.confirmers.length} must say yes.` : 'None'],
    ['Due date', when(d.dueAt)],
    ['Quiet window', dur(d.quietWindow)],
    ['End date', when(d.expiry) + '. Anything unpaid then goes back to the payer.'],
    ['Chip', `Number ${d.circuitId} on the processor. The rule is frozen.`],
  ];
  const tl = clear($('terms'));
  rows.forEach(([k, v]) => tl.append(el('dt', null, k), el('dd', null, v)));

  // money per part
  const refunded = evs.find((e) => e.name === 'Refunded');
  const paidEv = Object.fromEntries(evs.filter((e) => e.name === 'PartPaid').map((e) => [Number(e.args.part), e.args]));
  const confCount = [0, 0, 0, 0];
  evs.filter((e) => e.name === 'Confirmed').forEach((e) => confCount[Number(e.args.part)]++);
  const pt = clear($('parts'));
  d.amounts.forEach((amt, k) => {
    if (amt === 0n) return;
    let status = state === 1 ? 'Held in escrow' : 'Waiting';
    if (paidEv[k]) status = `Paid: ${fmtUnits(paidEv[k].toPayee)} to the payee`;
    else if (refunded) status = 'Refunded to the payer';
    else if (state === 3) status = 'Returned to the payer';
    pt.append(el('tr', null, el('td', null, 'Part ' + k), el('td', { class: 'num money' }, fmtUnits(amt)), el('td', null, status),
      el('td', null, d.confirmers.length ? `${confCount[k]} of ${d.threshold} needed` : 'Not used')));
  });

  // buttons for this role
  $('role-line').textContent = `You are acting as: ${roleOf(C, C.cfg.accounts[me])}.`;
  const acts = clear($('actions'));
  const run = (label, fn) => async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    $('action-msg').className = 'hint';
    $('action-msg').textContent = 'Working...';
    try {
      await fn();
      $('action-msg').textContent = '';
    } catch (err) {
      $('action-msg').className = 'err';
      $('action-msg').textContent = plainError(err);
    }
    await refresh();
  };
  const btn = (label, enabled, fn, primary) => el('button', { class: 'btn small' + (primary ? ' primary' : ''), type: 'button', disabled: !enabled, onclick: run(label, fn) }, label);
  const sg = () => signerFor(C);
  acts.append(
    btn('Accept the terms', isPayee && state === 1, async () => { await (await C.tranche.connect(await sg()).accept(ID, d.termsHash, { gasLimit: 8000000 })).wait(); }, true),
    el('label', { style: 'display:flex;gap:8px;align-items:center;font-weight:400;margin:0' }, el('input', { type: 'checkbox', id: 'name-live', style: 'width:auto;min-height:0' }), 'Name a live address when declaring done'),
    btn('Declare done', isPayee && state === 2 && Number(d.doneAt) === 0, async () => {
      const target = $('name-live').checked ? C.cfg.tranche : '0x0000000000000000000000000000000000000000';
      await (await C.tranche.connect(await sg()).declareDone(ID, target, { gasLimit: 8000000 })).wait();
    }),
    btn('Check now', state === 2, async () => { await (await C.tranche.connect(await sg()).poke(ID, { gasLimit: 8000000 })).wait(); }),
    btn('Cancel the deal', isPayer && state === 1, async () => { await (await C.tranche.connect(await sg()).cancel(ID)).wait(); }),
  );
  const clk = clear($('clock'));
  const skip = (label, secs) => el('button', { class: 'btn small', type: 'button', onclick: async () => { await skipTime(C, secs); await refresh(); } }, label);
  const now = await chainNow(C);
  clk.append(
    skip('Skip past the quiet window', Number(d.quietWindow) + 10),
    skip('Skip past the due date', Math.max(1, Number(d.dueAt) - now + 10)),
    skip('Skip past the end date', Math.max(1, Number(d.expiry) - now + 10)),
    el('span', { class: 'hint' }, `Chain time now: ${when(now)}`),
  );

  // timeline
  const tlh = clear($('timeline'));
  let beats = 0;
  for (const p of evs) {
    if (p.name === 'Beat') { beats++; continue; }
    const s = sentence(p);
    if (s) tlh.append(el('li', null, s));
  }
  if (beats) tlh.append(el('li', { class: 'hint' }, `The chip ran ${beats} beat${beats === 1 ? '' : 's'} in total.`));

  // guarantees
  if (!load.reported) {
    try {
      const nl = await C.processor.netlist(d.circuitId);
      renderReport($('report'), checkChip(nl), () => {});
      showWiring($('wiring'), decode(nl, 10, 5), {});
      load.reported = true;
    } catch (e) {
      clear($('report')).append(el('p', { class: 'err' }, 'Could not read the chip: ' + e.message));
    }
  }
}

async function refresh() {
  try {
    await load();
  } catch (e) {
    $('chain-error').hidden = false;
    $('chain-error').textContent = e.message;
  }
}

async function init() {
  if (!ID || !/^\d+$/.test(ID)) {
    $('chain-error').hidden = false;
    $('chain-error').textContent = 'No deal number in the link. Make a deal first, then open it from there.';
    return;
  }
  try {
    C = await connect();
  } catch (e) {
    $('chain-error').hidden = false;
    $('chain-error').textContent = e.message;
    return;
  }
  renderActor($('actor-bar'), C, refresh);
  await refresh();
}

init();
