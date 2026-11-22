// Draws a chip as a wiring picture straight from its netlist: pins on the left, gates and
// memory cells in columns, outputs on the right. The picture is built from the same decoded
// bytes the chip runs from, so it cannot disagree with the chip.
import { INPUT_PINS, OUTPUT_PINS } from '/lib/pins.js';

const NS = 'http://www.w3.org/2000/svg';
const W = 92;
const H = 24;
const COL = 150;
const ROW = 36;
const PAD = 14;
export const MAX_DRAW = 140;

function s(tag, attrs, text) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, v);
  if (text != null) n.textContent = text;
  return n;
}

/**
 * dec is a decoded chip (from lib/sim.js decode). opts.names maps a signal number to a
 * readable name (for example from the rule compiler). Returns an SVG element, or null
 * when the chip is too big to draw clearly.
 */
export function drawWiring(dec, opts = {}) {
  const names = opts.names || {};
  if (dec.records.length > MAX_DRAW) return null;
  const nIn = dec.nIn;
  const outBase = dec.nSignals - dec.nOut;
  const outIndex = (sig) => (sig >= outBase ? sig - outBase : -1);

  // which signals are actually read
  const used = new Set();
  for (const r of dec.records) {
    if (r.t === 'nand') { used.add(r.a); used.add(r.b); }
    else if (r.t === 'latch') used.add(r.d);
    else r.ins.forEach((x) => used.add(x));
  }

  // nodes
  const nodes = new Map(); // signal -> node
  const add = (sig, kind, label, level) => {
    const n = { sig, kind, label, level, row: 0, x: 0, y: 0 };
    nodes.set(sig, n);
    return n;
  };
  add(0, 'pin', '0', 0);
  add(1, 'pin', '1', 0);
  for (let i = 0; i < nIn; i++) add(2 + i, 'pin', INPUT_PINS[i] || 'in' + i, 0);
  for (const r of dec.records) {
    if (r.t === 'latch') add(r.sig, 'latch', names[r.sig] ? 'LATCH ' + names[r.sig] : 'LATCH', 1);
    else if (r.t === 'nand') {
      const l = Math.max(nodes.get(r.a).level, nodes.get(r.b).level) + 1;
      add(r.sig, 'nand', 'NAND', l);
    } else {
      const l = Math.max(0, ...r.ins.map((x) => nodes.get(x).level)) + 1;
      for (let k = 0; k < r.subOut; k++) add(r.sig + k, 'ref', 'REF', l);
    }
  }
  // drop pins nobody reads (keep the used ones)
  for (const [sig, n] of [...nodes]) if (n.kind === 'pin' && !used.has(sig)) nodes.delete(sig);

  const maxLevel = Math.max(...[...nodes.values()].map((n) => n.level));
  const cols = Array.from({ length: maxLevel + 1 }, () => []);
  for (const n of [...nodes.values()].sort((a, b) => a.sig - b.sig)) cols[n.level].push(n);

  // order rows by the average height of what feeds each node, a few passes
  const feeds = new Map();
  for (const r of dec.records) {
    if (r.t === 'nand') feeds.set(r.sig, [r.a, r.b]);
    else if (r.t === 'ref') for (let k = 0; k < r.subOut; k++) feeds.set(r.sig + k, r.ins);
  }
  cols.forEach((c) => c.forEach((n, i) => (n.row = i)));
  for (let pass = 0; pass < 3; pass++) {
    for (let li = 1; li < cols.length; li++) {
      const key = (n) => {
        const f = (feeds.get(n.sig) || []).map((x) => nodes.get(x)).filter(Boolean);
        return f.length ? f.reduce((a, b) => a + b.row, 0) / f.length : n.row;
      };
      cols[li].sort((a, b) => key(a) - key(b));
      cols[li].forEach((n, i) => (n.row = i));
    }
  }
  const rows = Math.max(...cols.map((c) => c.length));
  const outW = 110;
  const width = PAD * 2 + (maxLevel + 1) * COL + W + outW;
  const height = PAD * 2 + rows * ROW;
  for (const n of nodes.values()) {
    n.x = PAD + n.level * COL;
    n.y = PAD + n.row * ROW;
  }

  const svg = s('svg', {
    viewBox: `0 0 ${width} ${height}`, width, height, role: 'img',
    'aria-label': `Wiring picture: ${dec.nNand} NAND gates and ${dec.nLatch} memory cells, ${nodes.size} boxes.`,
    class: 'wiring',
  });
  svg.append(s('title', null, 'Wiring picture of the chip'));
  const edges = s('g', { fill: 'none', 'stroke-width': '1.4', class: 'w-edges' });
  const boxes = s('g');
  const edge = (from, to, slot, dashed) => {
    const x1 = from.x + W;
    const y1 = from.y + H / 2;
    const x2 = to.x;
    const y2 = to.y + (slot === 0 ? 7 : slot === 1 ? H - 7 : H / 2);
    const dx = Math.max(24, Math.abs(x2 - x1) / 2);
    const p = s('path', { d: `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}` });
    if (dashed) p.setAttribute('stroke-dasharray', '4 3');
    edges.append(p);
  };
  for (const r of dec.records) {
    const to = nodes.get(r.sig);
    if (r.t === 'nand') {
      edge(nodes.get(r.a), to, 0);
      edge(nodes.get(r.b), to, 1);
    } else if (r.t === 'latch') {
      const src = nodes.get(r.d);
      if (src) {
        // the memory cell stores what its wire says, drawn dashed
        edge(src, to, 2, true);
      }
    } else {
      r.ins.forEach((x) => edge(nodes.get(x), to, 2));
    }
  }
  for (const n of nodes.values()) {
    const g = s('g', { class: 'w-' + n.kind });
    g.append(s('rect', { x: n.x, y: n.y, width: W, height: H, rx: 3 }));
    const label = n.kind === 'pin' ? n.label : n.label.length > 15 ? n.label.slice(0, 15) : n.label;
    g.append(s('text', { x: n.x + W / 2, y: n.y + H / 2 + 4, 'text-anchor': 'middle' }, label));
    const oi = outIndex(n.sig);
    if (oi >= 0) {
      g.append(s('line', { x1: n.x + W, y1: n.y + H / 2, x2: n.x + W + 14, y2: n.y + H / 2, class: 'w-outline' }));
      g.append(s('text', { x: n.x + W + 18, y: n.y + H / 2 + 4, class: 'w-outtext' }, OUTPUT_PINS[oi] || 'out' + oi));
    }
    boxes.append(g);
  }
  svg.append(edges, boxes);
  return svg;
}

/** Puts the picture, or a plain note when it is too big, into host. */
export function showWiring(host, dec, names) {
  while (host.firstChild) host.removeChild(host.firstChild);
  const svg = dec ? drawWiring(dec, { names }) : null;
  if (!svg) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = dec ? `This chip has ${dec.records.length} gates and memory cells, too many to draw clearly.` : 'No chip to draw yet.';
    host.append(p);
    return;
  }
  const wrap = document.createElement('div');
  wrap.className = 'wiring-wrap';
  wrap.tabIndex = 0;
  wrap.setAttribute('role', 'region');
  wrap.setAttribute('aria-label', 'Wiring picture, scrolls sideways');
  wrap.append(svg);
  host.append(wrap);
}
