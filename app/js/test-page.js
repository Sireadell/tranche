// Test a chip: runs the escrow rules against a chip on this computer. No wallet, no keys.
import { el, clear } from './dom.js';
import { TEMPLATES, PIN_WORDS, loadTemplate } from './catalog.js';
import { renderReport } from './report.js';
import { tryCompile, LIMITS } from '/lib/compiler.js';
import { INPUT_PINS, OUTPUT_PINS } from '/lib/pins.js';
import { makeEngine, makeModel, checkChipSafe, FACTS, FBIT, describeStep } from '/lib/check.js';
import { loadWithRefs, resolveRefs } from '/lib/chain.js';
import { showWiring } from './wiring.js';
import { step as simStep, zeroState } from '/lib/sim.js';

const FEE_BPS = 30n;
const ROYALTY_BPS = 10n;
const $ = (id) => document.getElementById(id);

const S = {
  chip: null, // {label, netlistHex, dec}
  model: null,
  amounts: [0, 0, 0, 0],
  accepted: false,
  declared: false,
  votes: [new Set(), new Set(), new Set(), new Set()],
  time: 0, // due, quiet, expired bits
  confPart: 0,
  st: null,
  facts: 0,
  paid: [], // {k, toPayee, fee, royalty}
  refunded: 0n,
  log: [],
  lastBeats: null,
};

// ---------- money ----------

const toUnits = (dollars) => BigInt(Math.round(Number(dollars) * 100)) * 10000n;
function fmt(u) {
  const whole = u / 1000000n;
  let frac = (u % 1000000n).toString().padStart(6, '0').replace(/0+$/, '');
  while (frac.length < 2) frac += '0';
  return whole.toString() + '.' + frac;
}
const partAmount = (k) => toUnits(S.amounts[k] || 0);

// ---------- the rule ----------

let compileTimer = 0;
let checkTimer = 0;
let reportToken = 0;
let refsToken = 0;

async function pickTemplate(id) {
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) return;
  $('rule').value = (await loadTemplate(t)).trim() + '\n';
  $('rule').readOnly = false;
  S.defaultAmounts = t.amounts;
  onRuleChange(true);
}

function onRuleChange(now) {
  clearTimeout(compileTimer);
  compileTimer = setTimeout(applyRule, now ? 0 : 250);
}

function applyRule() {
  const text = $('rule').value;
  const res = tryCompile(text);
  const errBox = $('rule-error');
  if (!res.ok) {
    errBox.hidden = false;
    errBox.textContent = res.error || 'Something is wrong with this rule.';
    $('rule-status').textContent = 'The rule does not compile yet.';
    S.chip = null;
    S.model = null;
    clear($('report')).append(el('p', { class: 'hint' }, 'Fix the rule above to see the report.'));
    renderAll();
    return;
  }
  errBox.hidden = true;
  const mine = ++refsToken;
  $('rule-status').textContent = `Compiles to ${res.nNand} gates and ${res.nLatch} memory cells (limit ${LIMITS.latches} memory cells).`;
  const names = {};
  (res.latchNames || []).forEach((n) => (names[res.signals[n]] = n));
  S.names = names;
  const chip = { label: res.name || 'Your rule', netlistHex: res.netlistHex };
  if (!res.refs || !res.refs.length) {
    setChip(chip);
    return;
  }
  // The rule uses finished chips: read them from X Layer (read only) before running anything.
  $('rule-status').textContent = `Reading the ${res.refs.length} chip${res.refs.length === 1 ? '' : 's'} your rule uses from X Layer (read only)...`;
  S.chip = null;
  S.model = null;
  renderAll();
  resolveRefs(res.netlistHex, res.nIn, res.nOut, { refs: res.refs })
    .then((r) => {
      if (mine !== refsToken) return;
      $('rule-status').textContent = `Compiles to ${res.nNand} gates and ${res.nLatch} memory cells, and uses ${res.refs.length} other chip${res.refs.length === 1 ? '' : 's'} read from X Layer.`;
      setChip(chip, r.resolver);
    })
    .catch((e) => {
      if (mine !== refsToken) return;
      errBox.hidden = false;
      errBox.textContent = e.message || 'Could not read the chips this rule uses.';
      $('rule-status').textContent = 'The rule compiles, but it cannot be run until those chips are read.';
      clear($('report')).append(el('p', { class: 'hint' }, 'Not checked. A chip this rule uses could not be read, so nothing is claimed about it.'));
      clear($('wiring')).append(el('p', { class: 'hint' }, 'No picture until the chips are read.'));
    });
}

function setChip(chip, resolver) {
  S.chip = chip;
  const engine = makeEngine(chip.netlistHex, 10, 5, resolver);
  S.engine = engine;
  S.resolver = resolver;
  const used = makeModel(chip.netlistHex, { engine }).parts;
  S.usedParts = used;
  S.confPart = used.includes(1) ? 1 : used[0];
  S.amounts = [0, 0, 0, 0];
  used.forEach((k, i) => (S.amounts[k] = (S.defaultAmounts && S.defaultAmounts[i]) || 500));
  buildAmounts();
  resetRun();
  showWiring($('wiring'), engine.dec, S.names);
  runReport();
}

function buildAmounts() {
  const host = clear($('amounts'));
  for (const k of S.usedParts) {
    const id = 'amt' + k;
    host.append(
      el('div', { style: 'flex:1 1 120px' },
        el('label', { for: id }, 'Part ' + k),
        el('input', {
          type: 'number', id, min: '0', step: '1', value: String(S.amounts[k]), inputmode: 'numeric',
          oninput: (e) => {
            S.amounts[k] = Math.max(0, Number(e.target.value) || 0);
            resetRun();
          },
        }),
      ),
    );
  }
}

function runReport() {
  clearTimeout(checkTimer);
  const mine = ++reportToken;
  const host = clear($('report'));
  host.append(el('p', { class: 'hint' }, 'Running the check...'));
  checkTimer = setTimeout(() => {
    if (mine !== reportToken || !S.chip) return;
    try {
      const rep = checkChipSafe(S.chip.netlistHex, { resolver: S.resolver });
      renderReport($('report'), rep, replay);
    } catch (e) {
      clear($('report')).append(el('p', { class: 'err' }, 'Chip Check could not run: ' + e.message));
    }
  }, 20);
}

// ---------- running a deal ----------

function modelForAmounts() {
  const parts = S.usedParts.filter((k) => S.amounts[k] > 0);
  return makeModel(S.chip.netlistHex, { engine: S.engine, parts });
}

function resetRun() {
  if (!S.chip) return;
  S.model = modelForAmounts();
  S.st = S.model.initial();
  S.accepted = false;
  S.declared = false;
  S.votes = [new Set(), new Set(), new Set(), new Set()];
  S.time = 0;
  S.facts = 0;
  S.paid = [];
  S.refunded = 0n;
  S.log = [];
  S.lastBeats = null;
  renderAll();
}

const threshold = () => Number($('threshold').value);
const okMask = () => S.votes.reduce((m, v, k) => (v.size >= threshold() ? m | (1 << k) : m), 0);
const curFacts = () => okMask() | S.time;
const isLive = () => ($('live').checked ? 1 : 0);

function doCall(label, f, live, obj) {
  const m = S.model;
  const r = m.call(S.st, f, live, obj);
  S.st = r.state;
  S.facts = f;
  const lines = [];
  for (let k = 0; k < 4; k++) {
    if (!((r.paidNow >> k) & 1)) continue;
    const amt = partAmount(k);
    const fee = (amt * FEE_BPS) / 10000n;
    const royalty = (amt * ROYALTY_BPS) / 10000n;
    const toPayee = amt - fee - royalty;
    S.paid.push({ k, toPayee, fee, royalty });
    lines.push(`Part ${k} pays: ${fmt(toPayee)} to the payee, ${fmt(fee)} fee, ${fmt(royalty)} to the chip maker.`);
  }
  if (r.refunded) {
    let left = 0n;
    for (const k of m.parts) if (!((r.state.paid >> k) & 1)) left += partAmount(k);
    S.refunded = left;
    lines.push(left > 0n ? `Refund: ${fmt(left)} goes back to the payer, no fee.` : 'Refund fires, but nothing was left to return.');
  }
  if (r.state.closed && !r.refunded && r.paidNow) lines.push('Every part is paid. The deal is closed.');
  if (!lines.length) lines.push('No money moved.');
  S.lastBeats = r.beats;
  S.log.push({ label, lines, beats: r.beats.length });
  renderAll();
}

function accept() {
  S.accepted = true;
  doCall(isLive() ? 'The payee accepts (code is live)' : 'The payee accepts', curFacts(), isLive(), 0);
}

const act = (label, mutate, obj = 0) => () => {
  mutate();
  doCall(label, curFacts(), isLive(), obj);
};

function renderButtons() {
  const host = clear($('buttons'));
  const hint = $('button-hint');
  if (!S.model) {
    hint.textContent = '';
    return;
  }
  const closed = S.st.closed;
  const on = S.accepted && !closed;
  const mk = (label, enabled, fn, cls = '') => el('button', { class: 'btn small ' + cls, type: 'button', disabled: !enabled, onclick: fn }, label);
  host.append(mk('Payee accepts', !S.accepted && !closed, accept, 'primary'));
  const sel = el('select', { id: 'conf-part', 'aria-label': 'Part the judges confirm', style: 'width:auto;min-height:44px', onchange: (e) => { S.confPart = Number(e.target.value); renderButtons(); } },
    S.usedParts.map((k) => el('option', { value: k, selected: k === S.confPart }, 'Part ' + k)));
  host.append(sel);
  for (let j = 1; j <= 3; j++) {
    const done = S.votes[S.confPart].has(j);
    host.append(mk(`Judge ${j} confirms${done ? ' (signed)' : ''}`, on && !done, act(`Judge ${j} confirms part ${S.confPart}`, () => S.votes[S.confPart].add(j))));
  }
  host.append(
    mk('Payee declares done', on && !S.declared, act('The payee declares done', () => (S.declared = true))),
    mk('Quiet window passes', on && S.declared && !(S.time & FBIT.quiet), act('The quiet window passes', () => (S.time |= FBIT.quiet))),
    mk('Due date passes', on && !(S.time & FBIT.due), act('The due date passes', () => (S.time |= FBIT.due))),
    mk('A judge objects', on, act('A judge objects', () => {}, 1)),
    mk('End date passes', on && !(S.time & FBIT.expired), act('The end date passes', () => (S.time |= FBIT.expired | FBIT.due))),
    mk('Check now', on, act('Someone presses check now', () => {})),
    mk('Start over', true, () => resetRun()),
  );
  hint.textContent = !S.accepted
    ? 'Nothing runs until the payee accepts.'
    : closed ? 'The deal is closed. Press Start over to try another path.'
    : S.declared ? '' : 'Quiet window needs the payee to declare done first.';
}

function pinList(bits, names, cls) {
  return el('div', { class: 'pins' }, names.map((n, i) => el('span', { class: 'pin ' + cls + (((bits >> i) & 1) ? ' on' : ''), title: PIN_WORDS[n] || n }, n)));
}

function renderBeat() {
  const host = clear($('beat'));
  if (!S.lastBeats || !S.lastBeats.length) {
    host.append(el('p', { class: 'hint' }, 'Nothing has run yet.'));
    return;
  }
  S.lastBeats.forEach((b, i) => {
    host.append(
      el('p', { class: 'hint', style: 'margin:8px 0 0' }, `Beat ${i + 1} of ${S.lastBeats.length}. Lit pins are on.`),
      pinList(b.input, INPUT_PINS, 'in'),
      pinList(b.output, OUTPUT_PINS, 'out'),
    );
  });
}

function renderMoney() {
  const parts = clear($('parts'));
  const tot = clear($('totals'));
  if (!S.model) return;
  let held = 0n;
  let toPayee = 0n;
  let fees = 0n;
  let royalty = 0n;
  for (const p of S.paid) {
    toPayee += p.toPayee;
    fees += p.fee;
    royalty += p.royalty;
  }
  const deposit = S.model.parts.reduce((a, k) => a + partAmount(k), 0n);
  held = deposit - toPayee - fees - royalty - S.refunded;
  for (const k of S.usedParts) {
    const paid = S.paid.find((p) => p.k === k);
    let status = S.accepted ? 'Waiting' : 'Held in escrow';
    if (S.amounts[k] <= 0) status = 'Skipped (0)';
    else if (paid) status = `Paid: ${fmt(paid.toPayee)} to the payee`;
    else if (S.st && S.st.closed && S.refunded > 0n) status = 'Refunded to the payer';
    parts.append(el('tr', null, el('td', null, 'Part ' + k), el('td', { class: 'num money' }, fmt(partAmount(k))), el('td', null, status)));
  }
  const row = (a, b) => tot.append(el('tr', null, el('td', null, a), el('td', { class: 'num money' }, b)));
  row('Put in by the payer', fmt(deposit));
  row('Still held in escrow', fmt(held));
  row('Paid to the payee', fmt(toPayee));
  row('Fee to Tranche (0.30%)', fmt(fees));
  row('Royalty to the chip maker (0.10%)', fmt(royalty));
  row('Refunded to the payer', fmt(S.refunded));
}

function renderLog() {
  const host = clear($('log'));
  if (!S.log.length) host.append(el('li', { class: 'hint' }, 'Press "Payee accepts" to start.'));
  S.log.forEach((e) => host.append(el('li', null, el('div', { class: 'when' }, e.label), e.lines.map((l) => el('div', null, l)))));
}

function renderState() {
  const box = $('deal-state');
  if (!S.model) {
    box.textContent = 'Fix the rule to run a deal.';
    return;
  }
  box.textContent = S.st.closed ? 'Deal closed.' : S.accepted ? 'Deal is active. The chip decides each beat.' : 'Money is in the escrow. Waiting for the payee.';
}

function renderAll() {
  const main = $('run-main');
  if (!S.model) {
    main.hidden = true;
    $('run-generic').hidden = !S.generic;
    return;
  }
  main.hidden = false;
  $('run-generic').hidden = true;
  renderState();
  renderButtons();
  renderBeat();
  renderMoney();
  renderLog();
}

// ---------- replay ----------

const encodeSteps = (steps) => steps.map((s) => `${s.facts.reduce((a, n) => a | FBIT[n], 0)}.${s.live ? 1 : 0}.${s.object ? 1 : 0}`).join('_');
function decodeSteps(str) {
  return str.split('_').map((p) => {
    const [f, l, o] = p.split('.').map(Number);
    return { facts: FACTS.filter((n) => f & FBIT[n]), live: !!l, object: !!o };
  });
}

function replay(steps, code) {
  if (!S.model) return;
  resetRun();
  let prevF = 0;
  let prevLive = 0;
  steps.forEach((s, i) => {
    const f = s.facts.reduce((a, n) => a | FBIT[n], 0);
    for (let k = 0; k < 4; k++) {
      if (f & (1 << k)) for (let j = 1; j <= 3; j++) if (S.votes[k].size < threshold()) S.votes[k].add(j);
    }
    S.time = f & (FBIT.due | FBIT.quiet | FBIT.expired);
    if (f & FBIT.quiet) S.declared = true;
    S.accepted = true;
    $('live').checked = !!s.live;
    const label = s.label || describeStep(prevF, prevLive, { f, live: s.live ? 1 : 0, object: s.object ? 1 : 0 }, i);
    doCall(label, f, s.live ? 1 : 0, s.object ? 1 : 0);
    prevF = f;
    prevLive = s.live ? 1 : 0;
  });
  try {
    history.replaceState(null, '', '#replay=' + encodeSteps(steps));
  } catch (e) {
    /* a link is a convenience only */
  }
  $('run-panel').scrollIntoView({ block: 'start' });
}

// ---------- real chips from X Layer ----------

const EXAMPLE = { proc: '0xf044d395c91e77459e6b2155015e14f0dd9b349f', id: '102' };

async function loadLive() {
  const status = $('live-status');
  status.className = 'hint';
  status.textContent = 'Reading from X Layer...';
  S.generic = null;
  try {
    const { chip, dec, resolver } = await loadWithRefs($('live-proc').value, $('live-id').value);
    const base = `Chip ${chip.id}: ${chip.nIn} inputs, ${chip.nOut} outputs, ${chip.nState} memory bits, ${chip.gateCount} gates. Maker: ${chip.owner || 'unknown'}.`;
    if (chip.nIn === 10 && chip.nOut === 5) {
      status.textContent = base + ' It has the Tranche pin map, so the full test and check below use it.';
      $('rule').value = '# Loaded from X Layer. The wiring is read-only, so there is no rule text.\n';
      $('rule').readOnly = true;
      $('rule-status').textContent = `Live chip ${chip.id}: ${dec.nNand} gates, ${dec.nLatch} memory cells.`;
      $('rule-error').hidden = true;
      S.defaultAmounts = null;
      S.names = {};
      setChip({ label: 'Live chip ' + chip.id, netlistHex: chip.netlist }, resolver);
    } else {
      status.textContent = base + ' It does not use the Tranche pin map (10 inputs, 5 outputs), so Chip Check does not apply. You can still run it beat by beat below.';
      showGeneric(chip, dec);
    }
  } catch (e) {
    status.className = 'err';
    if (e.needRef || /REF/.test(e.message || '')) {
      status.textContent = (e.chip ? `Chip ${e.chip.id} was read (${e.chip.nIn} inputs, ${e.chip.nOut} outputs, ${e.chip.gateCount} gates). ` : '') + 'It uses another chip inside it, in a wiring format this page cannot read yet, so it cannot be run here.';
    } else {
      status.textContent = e.message || 'Could not load that chip.';
    }
  }
}

function showGeneric(chip, dec) {
  S.chip = null;
  S.model = null;
  S.generic = { chip, dec, state: zeroState(dec), inputs: new Array(chip.nIn).fill(0) };
  clear($('report')).append(el('p', { class: 'hint' }, 'Chip Check needs a chip with the Tranche pin map (10 inputs, 5 outputs). This chip has a different shape.'));
  const host = clear($('run-generic'));
  host.hidden = false;
  $('run-main').hidden = true;
  host.append(el('h3', null, `Run chip ${chip.id} one beat at a time`));
  const out = el('div', { id: 'gen-out', 'aria-live': 'polite' });
  const boxes = el('div', { class: 'row' }, S.generic.inputs.map((_, i) =>
    el('label', { style: 'display:flex;align-items:center;gap:8px;margin:0;min-height:44px' },
      el('input', { type: 'checkbox', style: 'width:auto;min-height:0', onchange: (e) => (S.generic.inputs[i] = e.target.checked ? 1 : 0) }), 'Input ' + i)));
  const run = () => {
    const g = S.generic;
    const ib = new Uint8Array(Math.ceil(chip.nIn / 8));
    g.inputs.forEach((b, i) => { if (b) ib[i >> 3] |= 1 << (i & 7); });
    const r = simStep(g.dec, chip.nIn, chip.nOut, g.state, ib);
    g.state = r.state;
    const bits = (b, n) => Array.from({ length: n }, (_, i) => (b[i >> 3] >> (i & 7)) & 1).join('');
    clear(out).append(el('p', null, `Outputs (pin 0 first): ${bits(r.outputs, chip.nOut)}. Memory now: ${bits(r.state, g.dec.nState) || 'none'}.`));
  };
  host.append(
    chip.nIn ? boxes : el('p', { class: 'hint' }, 'This chip has no inputs.'),
    el('p', { class: 'row' },
      el('button', { class: 'btn', type: 'button', onclick: run }, 'Run one beat'),
      el('button', { class: 'btn', type: 'button', onclick: () => { S.generic.state = zeroState(dec); clear(out).append(el('p', null, 'Memory cleared.')); } }, 'Clear memory')),
    out,
  );
}

// ---------- start ----------

async function init() {
  const sel = $('template');
  TEMPLATES.forEach((t) => sel.append(el('option', { value: t.id }, t.title)));
  sel.append(el('option', { value: 'own' }, 'Type my own'));
  sel.addEventListener('change', () => {
    if (sel.value === 'own') {
      $('rule').readOnly = false;
      S.defaultAmounts = null;
      if (!/^\s*chip /m.test($('rule').value) || $('rule').readOnly) $('rule').value = 'chip MyRule\nlatch paid0 = paid0 | pay0\nout pay0 = accepted\nout pay1 = paid0 & ok1\nout refund = expired & !pay1\n';
      onRuleChange(true);
    } else pickTemplate(sel.value);
  });
  $('rule').addEventListener('input', () => {
    sel.value = 'own';
    S.defaultAmounts = null;
    onRuleChange(false);
  });
  $('threshold').addEventListener('change', resetRun);
  $('live').addEventListener('change', () => {});
  $('live-load').addEventListener('click', loadLive);
  $('live-example').addEventListener('click', () => {
    $('live-proc').value = EXAMPLE.proc;
    $('live-id').value = EXAMPLE.id;
  });
  const want = new URLSearchParams(location.search).get('template');
  const first = TEMPLATES.find((t) => t.id === want) || TEMPLATES[0];
  sel.value = first.id;
  await pickTemplate(first.id);
  const m = location.hash.match(/^#replay=([0-9._]+)$/);
  if (m) {
    // wait for the check to be drawn, then play the saved timeline
    setTimeout(() => replay(decodeSteps(m[1])), 60);
  }
}

init().catch((e) => {
  $('rule-status').textContent = 'The page could not start: ' + e.message;
});
