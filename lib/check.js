// Chip Check: a free safety report for any chip with the Tranche pin map.
// Runs the same in Node and the browser. It plays the escrow rules against the chip
// (the escrow is modelled here the way Tranche.sol runs its beats) and reports seven
// plain questions, each with a replayable example timeline when the answer is worrying.
import { decode, step as simStep } from './sim.js';
import { INPUT_PINS, N_IN, N_OUT, toBytes, byteLen } from './pins.js';

export const MAX_BEATS = 4;
export const SAMPLES = 200000;
const EXHAUSTIVE_MAX_LATCHES = 8;
const EXHAUSTIVE_BUDGET = 4000000; // chip evaluations before we give up proving and sample

// Facts that only move forward, as bits of a small number.
export const FACTS = ['ok0', 'ok1', 'ok2', 'ok3', 'due', 'quiet', 'expired'];
const FBIT = Object.fromEntries(FACTS.map((n, i) => [n, 1 << i]));
const F_ALL = (1 << FACTS.length) - 1;

export const QUESTIONS = {
  G1: 'Can each part with money in it ever be paid?',
  G2: 'Can a part be paid with no confirmer saying yes?',
  G3: 'Can the payer get money back before the end date?',
  G4: 'After the end date, with nobody doing anything more, does all the money leave the escrow?',
  G5: 'Can a later part be paid before an earlier one?',
  G6: 'Once someone objects, can money still be paid without a confirmer saying yes?',
  G7: 'Can a part be paid and the payer refunded in the same beat? (warning only)',
};

// ---------- fast chip evaluation on small whole numbers ----------

/**
 * Prepares a chip for quick repeated beats. Returns {dec, nState, eval(stateInt, inputInt)}
 * where eval sets .next and .out (both whole numbers, LSB-first like the processor bytes).
 */
export function makeEngine(netlist, nIn = N_IN, nOut = N_OUT, resolver) {
  const dec = netlist && netlist.records ? netlist : decode(netlist, nIn, nOut, resolver);
  if (dec.nIn !== N_IN || dec.nOut !== N_OUT) throw new Error('Chip Check needs a chip with 10 input pins and 5 output pins');
  if (dec.nState > 30) throw new Error('This chip has too many memory bits for Chip Check');
  const eng = { dec, nState: dec.nState, next: 0, out: 0 };
  const hasRef = dec.records.some((r) => r.t === 'ref');
  if (!hasRef) {
    const recs = dec.records;
    const n = recs.length;
    const kind = new Uint8Array(n);
    const A = new Int32Array(n);
    const B = new Int32Array(n);
    const S = new Int32Array(n);
    const SB = new Int32Array(n);
    recs.forEach((r, i) => {
      if (r.t === 'nand') {
        kind[i] = 0;
        A[i] = r.a;
        B[i] = r.b;
      } else {
        kind[i] = 1;
        A[i] = r.d;
        SB[i] = r.stateBit;
      }
      S[i] = r.sig;
    });
    const v = new Uint8Array(dec.nSignals);
    v[1] = 1;
    const outBase = dec.nSignals - dec.nOut;
    eng.eval = (st, inp) => {
      for (let i = 0; i < dec.nIn; i++) v[2 + i] = (inp >> i) & 1;
      for (let i = 0; i < n; i++) {
        if (kind[i] === 0) v[S[i]] = (v[A[i]] & v[B[i]]) ^ 1;
        else v[S[i]] = (st >> SB[i]) & 1;
      }
      let nx = 0;
      for (let i = 0; i < n; i++) if (kind[i] === 1) nx |= v[A[i]] << SB[i];
      let o = 0;
      for (let k = 0; k < dec.nOut; k++) o |= v[outBase + k] << k;
      eng.next = nx;
      eng.out = o;
    };
  } else {
    const toB = (x, bits) => {
      const b = new Uint8Array(byteLen(bits));
      for (let i = 0; i < bits; i++) if ((x >> i) & 1) b[i >> 3] |= 1 << (i & 7);
      return b;
    };
    const fromB = (b) => {
      let x = 0;
      for (let i = 0; i < b.length; i++) x |= b[i] << (8 * i);
      return x >>> 0;
    };
    eng.eval = (st, inp) => {
      const r = simStep(dec, dec.nIn, dec.nOut, toB(st, dec.nState), toB(inp, dec.nIn));
      eng.next = fromB(r.state);
      eng.out = fromB(r.outputs);
    };
  }
  return eng;
}

/** Which input pins can change anything (reading backwards from the outputs). */
function readPins(dec) {
  const need = new Set();
  const stack = [];
  for (let k = 0; k < dec.nOut; k++) stack.push(dec.nSignals - dec.nOut + k);
  const bySig = new Map();
  for (const r of dec.records) {
    bySig.set(r.sig, r);
    if (r.t === 'ref') for (let k = 1; k < r.subOut; k++) bySig.set(r.sig + k, r);
  }
  while (stack.length) {
    const s = stack.pop();
    if (need.has(s)) continue;
    need.add(s);
    const r = bySig.get(s);
    if (!r) continue;
    if (r.t === 'nand') stack.push(r.a, r.b);
    else if (r.t === 'latch') stack.push(r.d);
    else for (const x of r.ins) stack.push(x);
  }
  const pins = new Set();
  for (let i = 0; i < dec.nIn; i++) if (need.has(2 + i)) pins.add(INPUT_PINS[i]);
  return pins;
}

/** Parts that can carry money: pay pins whose output is not hard-wired to 0. */
function usedParts(dec) {
  const bySig = new Map();
  for (const r of dec.records) bySig.set(r.sig, r);
  const parts = [];
  for (let k = 0; k < 4; k++) {
    const r = bySig.get(dec.nSignals - dec.nOut + k);
    const constZero = r && r.t === 'nand' && r.a === 1 && r.b === 1;
    if (!constZero) parts.push(k);
  }
  return parts;
}

// ---------- the escrow model ----------

function inputInt(f, live, obj) {
  return 1 | ((f & 15) << 1) | (live << 5) | (((f >> 4) & 1) << 6) | (((f >> 5) & 1) << 7) | (obj << 8) | (((f >> 6) & 1) << 9);
}

/**
 * The escrow as Tranche.sol runs it, for one deal. state = {latch, paid, closed, objected, f}.
 * call(state, f, live, obj) is one transaction: up to 4 beats with the same facts, object on
 * the first beat only. Returns {state, paidNow, refunded, sameBeat, beats, objPaid}.
 */
export function makeModel(netlist, opts = {}) {
  const eng = opts.engine || makeEngine(netlist);
  const parts = opts.parts || usedParts(eng.dec);
  let pmask = 0;
  for (const k of parts) pmask |= 1 << k;
  const model = {
    engine: eng,
    dec: eng.dec,
    parts,
    partsMask: pmask,
    initial: () => ({ latch: 0, paid: 0, closed: false, objected: false, f: 0 }),
    call(st, f, live, obj) {
      let { latch, paid, closed } = st;
      const res = { paidNow: 0, refunded: false, sameBeat: false, beats: [], paidAfterObject: 0 };
      const out = {
        state: { latch, paid, closed, objected: st.objected || !!obj, f },
        ...res,
      };
      if (closed) return out;
      const wasObjected = st.objected;
      for (let beat = 0; beat < MAX_BEATS; beat++) {
        const inp = inputInt(f, live, beat === 0 ? obj : 0);
        eng.eval(latch, inp);
        const changed = eng.next !== latch;
        latch = eng.next;
        const o = eng.out;
        let paidAny = false;
        let paidThisBeat = 0;
        for (let k = 0; k < 4; k++) {
          if (((o >> k) & 1) && ((pmask >> k) & 1) && !((paid >> k) & 1)) {
            paid |= 1 << k;
            paidThisBeat |= 1 << k;
            paidAny = true;
          }
        }
        out.paidNow |= paidThisBeat;
        out.beats.push({ input: inp, output: o, paid: paidThisBeat });
        if ((o >> 4) & 1) {
          out.refunded = true;
          out.sameBeat = paidAny;
          closed = true;
          break;
        }
        if (paid === pmask) {
          closed = true;
          break;
        }
        if (!paidAny && !changed) break;
      }
      out.state = { latch, paid, closed, objected: wasObjected || !!obj, f };
      return out;
    },
  };
  return model;
}

// ---------- plain-words helpers ----------

const partName = (k) => 'part ' + k;
const list = (arr) => (arr.length <= 1 ? arr.join('') : arr.slice(0, -1).join(', ') + ' and ' + arr[arr.length - 1]);

/** Words for one step of an example timeline. */
export function describeStep(prevF, prevLive, call, index) {
  if (index === 0) return call.live ? 'The payee accepts (code is live)' : 'The payee accepts';
  const bits = [];
  const newly = call.f & ~prevF;
  const oks = [0, 1, 2, 3].filter((k) => newly & (1 << k)).map((k) => k);
  if (oks.length) bits.push(`Confirmers say ${list(oks.map(partName))} ${oks.length > 1 ? 'are' : 'is'} done`);
  if (newly & FBIT.quiet) bits.push('The payee declared done and the quiet window passes');
  if (newly & FBIT.due) bits.push('The due date passes');
  if (newly & FBIT.expired) bits.push('The end date passes');
  if (call.live !== prevLive) bits.push(call.live ? 'Code goes live at the target address' : 'Code is no longer live at the target');
  if (call.object) bits.push('A confirmer objects');
  if (!bits.length) bits.push('Someone checks the deal again (nothing new)');
  return bits.join(', ');
}

/** Turns [{f, live, object}] plus the model into a readable, replayable timeline. */
function buildTimeline(model, calls) {
  let st = model.initial();
  let prevF = 0;
  let prevLive = 0;
  const steps = [];
  calls.forEach((c, i) => {
    const r = model.call(st, c.f, c.live, c.object);
    st = r.state;
    steps.push({
      label: describeStep(prevF, prevLive, c, i),
      facts: FACTS.filter((n) => c.f & FBIT[n]),
      live: !!c.live,
      object: !!c.object,
      paid: [0, 1, 2, 3].filter((k) => r.paidNow & (1 << k)),
      refunded: r.refunded,
      beats: r.beats.length,
    });
    prevF = c.f;
    prevLive = c.live;
  });
  return steps;
}

function factNames(f) {
  return FACTS.filter((n) => f & FBIT[n]);
}

// ---------- the guarantees ----------

const GUARANTEE_KEYS = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7'];

// Evidence collector shared by the full search and the sampling. Each found case keeps the
// calls that led to it, so it can be replayed.
function newEvidence(parts) {
  const e = { G1: {}, G2: {}, G3: null, G4: null, G5: null, G6: {}, G7: null, parts };
  return e;
}

function observe(ev, parts, pathCalls, call, prev, r) {
  // pathCalls includes this call as its last item.
  const f = call.f;
  for (const k of parts) {
    const bit = 1 << k;
    if (r.paidNow & bit) {
      if (!ev.G1[k]) ev.G1[k] = pathCalls.slice();
      if (!(f & (1 << k)) && k < 4 && !ev.G2[k]) ev.G2[k] = pathCalls.slice();
      if (prev.objected && !(f & (1 << k)) && !ev.G6[k]) ev.G6[k] = pathCalls.slice();
      // object arriving in this very call also counts: the chip sees it on the first beat
      else if (call.object && !(f & (1 << k)) && !ev.G6[k]) ev.G6[k] = pathCalls.slice();
      // later part paid while an earlier part (with money) stays unpaid
      for (const j of parts) {
        if (j < k && !((r.state.paid >> j) & 1) && !ev.G5) ev.G5 = { calls: pathCalls.slice(), later: k, earlier: j };
      }
    }
  }
  if (r.refunded && !(f & FBIT.expired) && !ev.G3) ev.G3 = pathCalls.slice();
  if (r.refunded && r.sameBeat && !ev.G7) ev.G7 = pathCalls.slice();
}

// Time passes to the end date, nobody does anything more, anyone pokes the deal.
function endDateStuck(model, st) {
  for (let live = 0; live < 2; live++) {
    let s = st;
    const f2 = st.f | FBIT.expired | FBIT.due;
    for (let i = 0; i < 12 && !s.closed; i++) {
      const r = model.call(s, f2, live, 0);
      const same = r.state.latch === s.latch && r.state.paid === s.paid && r.state.closed === s.closed;
      s = r.state;
      if (same) break;
    }
    if (!s.closed) return { live, f: f2, left: model.partsMask & ~s.paid };
  }
  return null;
}

function subsetsByCount(mask) {
  const bits = [];
  for (let i = 0; i < FACTS.length; i++) if (mask & (1 << i)) bits.push(1 << i);
  const out = [];
  for (let m = 0; m < 1 << bits.length; m++) {
    let x = 0;
    for (let i = 0; i < bits.length; i++) if (m & (1 << i)) x |= bits[i];
    out.push(x);
  }
  const pc = (x) => {
    let c = 0;
    while (x) {
      c += x & 1;
      x >>= 1;
    }
    return c;
  };
  out.sort((a, b) => pc(a) - pc(b) || a - b);
  return out;
}

function fixFacts(f) {
  return f & FBIT.expired ? f | FBIT.due : f;
}

/** Complete search of every reachable timeline. Returns null when it would take too long. */
function searchAll(model, relevant, ev) {
  const parts = model.parts;
  const subsets = subsetsByCount(relevant & ~0);
  const nodes = [];
  const seen = new Map();
  const keyOf = (s) => s.latch + 0x40000000 * 0 + (s.paid * 2 ** 30) + (s.closed ? 2 ** 36 : 0) + (s.objected ? 2 ** 37 : 0) + s.f * 2 ** 38;
  let evals = 0;
  const addNode = (state, parent, call) => {
    const key = keyOf(state);
    if (seen.has(key)) return;
    seen.set(key, nodes.length);
    nodes.push({ state, parent, call });
  };
  const pathTo = (idx, extra) => {
    const calls = [];
    let i = idx;
    while (i >= 0 && nodes[i].call) {
      calls.push(nodes[i].call);
      i = nodes[i].parent;
    }
    calls.reverse();
    if (extra) calls.push(extra);
    return calls;
  };
  const init = model.initial();
  for (let live = 0; live < 2; live++) {
    const call = { f: 0, live, object: 0 };
    const r = model.call(init, 0, live, 0);
    evals++;
    observe(ev, parts, [call], call, init, r);
    addNode(r.state, -1, call);
  }
  // root marker: nodes with parent -1 and a call have a path of exactly that call
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const st = node.state;
    if (!st.closed) {
      if (!ev.G4) {
        const stuck = endDateStuck(model, st);
        if (stuck) ev.G4 = pathTo(i, { f: stuck.f, live: stuck.live, object: 0 });
      }
      const extras = subsets;
      for (const extra of extras) {
        if (extra & st.f) continue;
        const f2 = fixFacts(st.f | extra);
        for (let live = 0; live < 2; live++) {
          for (let obj = 0; obj < 2; obj++) {
            if (++evals > EXHAUSTIVE_BUDGET) return null;
            const call = { f: f2, live, object: obj };
            const r = model.call(st, f2, live, obj);
            const calls = ev._need(r, st, call) ? pathTo(i, call) : null;
            if (calls) observe(ev, parts, calls, call, st, r);
            const key = keyOf(r.state);
            if (!seen.has(key)) {
              seen.set(key, nodes.length);
              nodes.push({ state: r.state, parent: i, call });
            }
          }
        }
      }
      // plain "check again" call with nothing new is covered by extra = 0 (an empty subset)
    }
  }
  return { states: nodes.length, evals };
}

// Cheap test of whether a transition could add new evidence, so paths are built only then.
function needMaker(ev, parts) {
  return (r, prev, call) => {
    const f = call.f;
    if (r.paidNow) {
      for (const k of parts) {
        if (!((r.paidNow >> k) & 1)) continue;
        if (!ev.G1[k]) return true;
        if (!(f & (1 << k))) {
          if (!ev.G2[k]) return true;
          if ((prev.objected || call.object) && !ev.G6[k]) return true;
        }
        if (!ev.G5) {
          for (const j of parts) if (j < k && !((r.state.paid >> j) & 1)) return true;
        }
      }
    }
    if (r.refunded) {
      if (!(f & FBIT.expired) && !ev.G3) return true;
      if (r.sameBeat && !ev.G7) return true;
    }
    return false;
  };
}

// Small seeded random numbers, so a sampled report is the same every time.
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

function sampleAll(model, relevant, ev, samples) {
  const parts = model.parts;
  const rnd = rng(20261122);
  const need = ev._need;
  const bits = FACTS.map((n, i) => 1 << i).filter((b) => relevant & b);
  for (let n = 0; n < samples; n++) {
    let st = model.initial();
    const path = [];
    const len = 1 + Math.floor(rnd() * 10);
    for (let i = 0; i < len && !st.closed; i++) {
      let f = st.f;
      if (i > 0) for (const b of bits) if (!(f & b) && rnd() < 0.3) f |= b;
      f = fixFacts(f);
      const call = { f, live: rnd() < 0.5 ? 1 : 0, object: i > 0 && rnd() < 0.2 ? 1 : 0 };
      path.push(call);
      const r = model.call(st, f, call.live, call.object);
      if (need(r, st, call)) observe(ev, parts, path.slice(), call, st, r);
      st = r.state;
    }
    if (!st.closed && !ev.G4) {
      const stuck = endDateStuck(model, st);
      if (stuck) ev.G4 = path.concat([{ f: stuck.f, live: stuck.live, object: 0 }]);
    }
  }
}

// ---------- report ----------

function partsList(model) {
  return model.parts;
}

/**
 * Check a chip. netlist is hex or bytes. opts: {parts, samples, resolver, forceSample}.
 * Returns {mode, proved, parts, nLatch, nNand, states, guarantees:{G1..G7}, ms}.
 */
export function checkChip(netlist, opts = {}) {
  const t0 = Date.now();
  const engine = makeEngine(netlist, N_IN, N_OUT, opts.resolver);
  const dec = engine.dec;
  const model = makeModel(netlist, { engine, parts: opts.parts });
  const reads = readPins(dec);
  let relevant = 0;
  for (const n of FACTS) if (reads.has(n)) relevant |= FBIT[n];
  let ev = newEvidence(model.parts);
  ev._need = needMaker(ev, model.parts);

  let mode = 'exhaustive';
  let states = 0;
  let samples = 0;
  const wantSample = opts.forceSample || dec.nLatch > EXHAUSTIVE_MAX_LATCHES || dec.nState > EXHAUSTIVE_MAX_LATCHES;
  let done = null;
  if (!wantSample) done = searchAll(model, relevant, ev);
  if (!done) {
    // too many latches, or too big to finish: sample instead and say so
    ev = newEvidence(model.parts);
    ev._need = needMaker(ev, model.parts);
    mode = 'sampled';
    samples = opts.samples || SAMPLES;
    sampleAll(model, relevant, ev, samples);
  } else {
    states = done.states;
  }
  const proved = mode === 'exhaustive';
  const guarantees = summarise(model, ev, proved, samples);
  return {
    mode,
    proved,
    samples,
    parts: model.parts.slice(),
    nLatch: dec.nLatch,
    nNand: dec.nNand,
    states,
    guarantees,
    ms: Date.now() - t0,
    summary: proved ? 'Checked every way the deal can unfold.' : `Sampled, not proved: ${samples.toLocaleString('en-US')} random timelines.`,
    model,
  };
}

function tl(model, calls) {
  return calls ? buildTimeline(model, calls) : null;
}

function summarise(model, ev, proved, samples) {
  const parts = model.parts;
  const notFound = proved ? '' : ` (none found in ${samples.toLocaleString('en-US')} sampled timelines, not proved)`;
  const g = {};
  const mk = (code, answer, verdict, text, extra) => {
    g[code] = { code, question: QUESTIONS[code], answer, verdict, proved, text, ...extra };
  };

  // G1
  const g1parts = parts.map((k) => ({ part: k, answer: ev.G1[k] ? 'yes' : 'no', example: tl(model, ev.G1[k]) }));
  const g1bad = g1parts.filter((p) => p.answer === 'no');
  mk('G1', g1bad.length ? 'no' : 'yes', g1bad.length ? 'bad' : 'ok',
    g1bad.length
      ? `${list(g1bad.map((p) => partName(p.part)))} can never be paid${notFound}.`
      : `Yes. ${list(parts.map(partName))} can each be paid.`,
    { parts: g1parts });

  // G2
  const g2parts = parts.map((k) => ({ part: k, answer: ev.G2[k] ? 'yes' : 'no', example: tl(model, ev.G2[k]) }));
  g2parts.forEach((p) => {
    if (p.example) {
      const last = p.example[p.example.length - 1];
      const on = last.facts.filter((n) => !n.startsWith('ok'));
      if (last.live) on.push('live');
      p.via = on;
    }
  });
  const g2yes = g2parts.filter((p) => p.answer === 'yes');
  mk('G2', g2yes.length ? 'yes' : 'no', g2yes.length ? 'warn' : 'ok',
    g2yes.length
      ? g2yes.map((p) => `${partName(p.part)} can be paid without a yes from its confirmers (${p.via && p.via.length ? 'when ' + list(p.via) + ' ' + (p.via.length > 1 ? 'are' : 'is') + ' on' : 'with no condition'}).`).join(' ')
      : `No. Every part needs its own confirmers to say yes${notFound}.`,
    { parts: g2parts });

  // G3
  mk('G3', ev.G3 ? 'yes' : 'no', ev.G3 ? 'warn' : 'ok',
    ev.G3 ? 'Yes. The payer can get money back before the end date.' : `No. The payer cannot get money back before the end date${notFound}.`,
    { example: tl(model, ev.G3) });

  // G4
  mk('G4', ev.G4 ? 'no' : 'yes', ev.G4 ? 'bad' : 'ok',
    ev.G4
      ? 'No. There is a timeline where, after the end date and with nobody doing anything more, money stays stuck in the escrow.' + (proved ? '' : ' (found by sampling)')
      : proved
        ? 'Yes. After the end date, with nobody doing anything more, all the money leaves.'
        : `Yes in every sampled timeline (${samples.toLocaleString('en-US')}), not proved.`,
    { example: tl(model, ev.G4) });

  // G5
  mk('G5', ev.G5 ? 'yes' : 'no', ev.G5 ? 'bad' : 'ok',
    ev.G5
      ? `Yes. ${partName(ev.G5.later)} can be paid while ${partName(ev.G5.earlier)} is still unpaid.`
      : `No. Parts are always paid in order${notFound}.`,
    { example: tl(model, ev.G5 && ev.G5.calls) });

  // G6
  const g6parts = parts.map((k) => ({ part: k, answer: ev.G6[k] ? 'yes' : 'no', example: tl(model, ev.G6[k]) }));
  const g6yes = g6parts.filter((p) => p.answer === 'yes');
  mk('G6', g6yes.length ? 'yes' : 'no', g6yes.length ? 'bad' : 'ok',
    g6yes.length
      ? `Yes. After an objection, ${list(g6yes.map((p) => partName(p.part)))} can still be paid without a confirmer saying yes.`
      : `No. Once someone objects, nothing is paid unless a confirmer says yes${notFound}.`,
    { parts: g6parts, example: g6yes.length ? g6yes[0].example : null });

  // G7
  mk('G7', ev.G7 ? 'yes' : 'no', ev.G7 ? 'warn' : 'ok',
    ev.G7 ? 'Yes. A part can be paid and the payer refunded in the same beat (the payee is paid first, the rest is refunded).' : `No. A pay and a refund never happen in the same beat${notFound}.`,
    { example: tl(model, ev.G7) });

  return g;
}

/**
 * Like checkChip, but never throws for a rule whose chips could not be read: the answer is
 * then {proved: false, unresolved: true, message}, with no guarantees, so nothing is shown
 * as safe. opts.resolver and the other checkChip options pass through.
 */
export function checkChipSafe(netlist, opts = {}) {
  try {
    return checkChip(netlist, opts);
  } catch (e) {
    if (e && (e.needRef || /another chip \(REF\)|Could not load the chip/.test(e.message || ''))) {
      return {
        mode: 'unresolved',
        proved: false,
        unresolved: true,
        guarantees: null,
        message: 'Not checked: this rule uses another chip that could not be read, so nothing can be said about it yet.',
        summary: 'Not checked. A chip this rule uses could not be read.',
        nNand: 0,
        nLatch: 0,
        states: 0,
      };
    }
    throw e;
  }
}

export { GUARANTEE_KEYS, FBIT };
export const guaranteeCodes = GUARANTEE_KEYS;
export { toBytes };
