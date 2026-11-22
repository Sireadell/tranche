// Rule language compiler: .chip text to a TapeOut netlist (NAND and LATCH records).
// Same code runs in Node and the browser. Same text always gives the same bytes.
import { INPUT_PINS, OUTPUT_PINS, N_IN, N_OUT, toHex } from './pins.js';
import { BLOCKS } from './blocks.js';
import { encodeRef } from './sim.js';

export const LIMITS = { latches: 8, gates: 1200, lines: 200 };

export class CompileError extends Error {
  constructor(line, message) {
    super(line ? `Line ${line}: ${message}` : message);
    this.name = 'CompileError';
    this.line = line || 0;
    this.plain = message;
  }
}

const KEYWORDS = new Set(['chip', 'latch', 'out', 'block', 'ref']);
const PIN_SET = new Set(INPUT_PINS);
const OUT_SET = new Set(OUTPUT_PINS);

// ---------- tokens ----------

function tokenize(text, line) {
  const toks = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++;
    } else if (ch === '#') {
      break;
    } else if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < text.length && /[A-Za-z0-9_]/.test(text[j])) j++;
      toks.push({ k: 'name', v: text.slice(i, j) });
      i = j;
    } else if (ch === '0' && (text[i + 1] === 'x' || text[i + 1] === 'X')) {
      let j = i + 2;
      while (j < text.length && /[0-9a-fA-F]/.test(text[j])) j++;
      toks.push({ k: 'hex', v: text.slice(i, j) });
      i = j;
    } else if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < text.length && /[0-9]/.test(text[j])) j++;
      toks.push({ k: 'num', v: text.slice(i, j) });
      i = j;
    } else if ('=|^&!(),.'.includes(ch)) {
      toks.push({ k: 'sym', v: ch });
      i++;
    } else {
      throw new CompileError(line, `Unexpected character "${ch}"`);
    }
  }
  return toks;
}

// ---------- parser ----------

class Parser {
  constructor(toks, line) {
    this.toks = toks;
    this.i = 0;
    this.line = line;
  }
  peek() {
    return this.toks[this.i];
  }
  next() {
    return this.toks[this.i++];
  }
  isSym(v) {
    const t = this.peek();
    return t && t.k === 'sym' && t.v === v;
  }
  expectSym(v, what) {
    if (!this.isSym(v)) throw new CompileError(this.line, `Expected ${what || '"' + v + '"'}`);
    this.i++;
  }
  expectName(what) {
    const t = this.peek();
    if (!t || t.k !== 'name') throw new CompileError(this.line, `Expected ${what}`);
    this.i++;
    return t.v;
  }
  atEnd() {
    return this.i >= this.toks.length;
  }
  expr() {
    let l = this.xor();
    while (this.isSym('|')) {
      this.i++;
      l = { t: 'or', l, r: this.xor() };
    }
    return l;
  }
  xor() {
    let l = this.and();
    while (this.isSym('^')) {
      this.i++;
      l = { t: 'xor', l, r: this.and() };
    }
    return l;
  }
  and() {
    let l = this.unary();
    while (this.isSym('&')) {
      this.i++;
      l = { t: 'and', l, r: this.unary() };
    }
    return l;
  }
  unary() {
    if (this.isSym('!')) {
      this.i++;
      return { t: 'not', e: this.unary() };
    }
    return this.atom();
  }
  atom() {
    const t = this.peek();
    if (!t) throw new CompileError(this.line, 'The rule ends too early, something is missing');
    if (t.k === 'num') {
      this.i++;
      if (t.v !== '0' && t.v !== '1') throw new CompileError(this.line, `The only numbers allowed are 0 and 1, found ${t.v}`);
      return { t: 'num', v: Number(t.v) };
    }
    if (t.k === 'hex') throw new CompileError(this.line, `The only numbers allowed are 0 and 1, found ${t.v}`);
    if (t.k === 'name') {
      this.i++;
      if (KEYWORDS.has(t.v)) throw new CompileError(this.line, `"${t.v}" is a reserved word and cannot be used in a rule`);
      if (this.isSym('(')) {
        this.i++;
        const args = [];
        if (!this.isSym(')')) {
          args.push(this.expr());
          while (this.isSym(',')) {
            this.i++;
            args.push(this.expr());
          }
        }
        this.expectSym(')', '")" to close the block call');
        let idx = 0;
        if (this.isSym('.')) {
          this.i++;
          const nt = this.peek();
          if (!nt || nt.k !== 'num') throw new CompileError(this.line, 'Expected an output number after the dot, for example Maj(a, b, c).1');
          this.i++;
          idx = Number(nt.v);
          return { t: 'call', n: t.v, args, idx, picked: true, line: this.line };
        }
        return { t: 'call', n: t.v, args, idx, picked: false, line: this.line };
      }
      return { t: 'name', n: t.v, line: this.line };
    }
    if (t.v === '(') {
      this.i++;
      const e = this.expr();
      this.expectSym(')', '")" to close the bracket');
      return e;
    }
    throw new CompileError(this.line, `Unexpected "${t.v}"`);
  }
  finish() {
    if (!this.atEnd()) {
      const t = this.peek();
      throw new CompileError(this.line, `Unexpected "${t.v}" after the end of the rule`);
    }
  }
}

/**
 * Parse text into {name, lines:[{kind, line, ...}]}. kind is latch, out or block.
 */
export function parse(source) {
  const rows = String(source).replace(/\r\n?/g, '\n').split('\n');
  if (rows.length > LIMITS.lines) {
    throw new CompileError(LIMITS.lines + 1, `A chip file can have at most ${LIMITS.lines} lines`);
  }
  let name = null;
  const items = [];
  for (let n = 0; n < rows.length; n++) {
    const line = n + 1;
    const toks = tokenize(rows[n], line);
    if (toks.length === 0) continue;
    const ps = new Parser(toks, line);
    const head = ps.peek();
    if (name === null) {
      if (!(head.k === 'name' && head.v === 'chip')) {
        throw new CompileError(line, 'The first line must be "chip" followed by a name, for example: chip MyDeal');
      }
      ps.i++;
      name = ps.expectName('a name after "chip"');
      ps.finish();
      continue;
    }
    if (head.k !== 'name') throw new CompileError(line, `A line must start with latch, out, ref or block, found "${head.v}"`);
    if (head.v === 'chip') throw new CompileError(line, 'There can be only one "chip" line, at the top');
    ps.i++;
    if (head.v === 'latch') {
      const nm = ps.expectName('a latch name');
      if (KEYWORDS.has(nm)) throw new CompileError(line, `"${nm}" is a reserved word`);
      ps.expectSym('=', '"=" after the latch name');
      const e = ps.expr();
      ps.finish();
      items.push({ kind: 'latch', line, name: nm, expr: e });
    } else if (head.v === 'out') {
      const nm = ps.expectName('an output name');
      if (!OUT_SET.has(nm)) {
        throw new CompileError(line, `"${nm}" is not an output. The outputs are ${OUTPUT_PINS.join(', ')}`);
      }
      ps.expectSym('=', '"=" after the output name');
      const e = ps.expr();
      ps.finish();
      items.push({ kind: 'out', line, name: nm, expr: e });
    } else if (head.v === 'ref') {
      const nm = ps.expectName('a name for the chip you are using');
      if (KEYWORDS.has(nm)) throw new CompileError(line, `"${nm}" is a reserved word`);
      ps.expectSym('=', '"=" after the name');
      const readNum = (what, hexOk) => {
        const t = ps.peek();
        if (!t || !(t.k === 'num' || (hexOk && t.k === 'hex'))) throw new CompileError(line, `Expected ${what}`);
        ps.i++;
        return t.v;
      };
      const addr = readNum('the processor address (0x and 40 hex digits)', true);
      if (!/^0[xX][0-9a-fA-F]{40}$/.test(addr)) throw new CompileError(line, 'The processor address must be 0x followed by 40 hex digits');
      const idv = readNum('the circuit id', false);
      const nIn = Number(readNum('how many inputs that chip has', false));
      const nOut = Number(readNum('how many outputs that chip has', false));
      ps.finish();
      if (!Number.isInteger(nIn) || nIn > 255 || nOut < 1 || nOut > 255) {
        throw new CompileError(line, 'A chip you use needs 0 to 255 inputs and 1 to 255 outputs');
      }
      items.push({ kind: 'ref', line, name: nm, processor: addr.toLowerCase(), id: BigInt(idv), nIn, nOut });
    } else if (head.v === 'block') {
      const nm = ps.expectName('a block name');
      if (KEYWORDS.has(nm)) throw new CompileError(line, `"${nm}" is a reserved word`);
      ps.expectSym('(', '"(" after the block name');
      const params = [];
      if (!ps.isSym(')')) {
        params.push(ps.expectName('a parameter name'));
        while (ps.isSym(',')) {
          ps.i++;
          params.push(ps.expectName('a parameter name'));
        }
      }
      ps.expectSym(')', '")" after the parameters');
      ps.expectSym('=', '"=" after the block header');
      const e = ps.expr();
      ps.finish();
      items.push({ kind: 'block', line, name: nm, params, expr: e });
    } else {
      throw new CompileError(line, `A line must start with latch, out, ref or block, found "${head.v}"`);
    }
  }
  if (name === null) throw new CompileError(1, 'The file is empty. Start with "chip" and a name');
  return { name, items };
}

// ---------- circuit graph with sharing and constant folding ----------

const ZERO = 0;
const ONE = 1;

class Graph {
  constructor(nLatch) {
    this.nLatch = nLatch;
    this.firstNand = 2 + N_IN + nLatch;
    this.gates = []; // nodes with id firstNand + index: {t:'nand', a, b} or {t:'refout', inst, j}
    this.index = new Map();
    this.insts = []; // uses of a ref chip: {ref, args, first (node id of output 0)}
    this.instIndex = new Map();
  }
  isNand(id) {
    return this.isGate(id) && this.gate(id).t === 'nand';
  }
  /** One use of a ref chip with these wires. Returns the node id of output j. */
  refOut(ref, args, j) {
    const key = ref.name + ':' + args.join(',');
    let inst = this.instIndex.get(key);
    if (inst === undefined) {
      inst = this.insts.length;
      const first = this.firstNand + this.gates.length;
      this.insts.push({ ref, args, first });
      this.instIndex.set(key, inst);
      for (let k = 0; k < ref.nOut; k++) this.gates.push({ t: 'refout', inst, j: k });
    }
    return this.insts[inst].first + j;
  }
  isGate(id) {
    return id >= this.firstNand;
  }
  gate(id) {
    return this.gates[id - this.firstNand];
  }
  nand(a, b) {
    if (a === ZERO || b === ZERO) return ONE;
    if (a === ONE && b === ONE) return ZERO;
    if (a === ONE) return this.not(b);
    if (b === ONE) return this.not(a);
    if (a === b) return this.not(a);
    return this.cons(Math.min(a, b), Math.max(a, b));
  }
  cons(a, b) {
    const key = a + ',' + b;
    let id = this.index.get(key);
    if (id === undefined) {
      id = this.firstNand + this.gates.length;
      this.gates.push({ t: 'nand', a, b });
      this.index.set(key, id);
    }
    return id;
  }
  not(x) {
    if (x === ZERO) return ONE;
    if (x === ONE) return ZERO;
    if (this.isNand(x)) {
      const g = this.gate(x);
      if (g.a === g.b) return g.a; // double NOT
    }
    return this.cons(x, x);
  }
  and(a, b) {
    if (a === ZERO || b === ZERO) return ZERO;
    if (a === ONE) return b;
    if (b === ONE) return a;
    if (a === b) return a;
    const n = this.nand(a, b);
    return this.not(n);
  }
  or(a, b) {
    if (a === ONE || b === ONE) return ONE;
    if (a === ZERO) return b;
    if (b === ZERO) return a;
    if (a === b) return a;
    return this.nand(this.not(a), this.not(b));
  }
  xor(a, b) {
    if (a === ZERO) return b;
    if (b === ZERO) return a;
    if (a === ONE) return this.not(b);
    if (b === ONE) return this.not(a);
    if (a === b) return ZERO;
    const n = this.nand(a, b);
    return this.nand(this.nand(a, n), this.nand(b, n));
  }
  depth(id, memo) {
    if (!this.isGate(id)) return 0;
    if (memo.has(id)) return memo.get(id);
    const g = this.gate(id);
    let d;
    if (g.t === 'refout') {
      const args = this.insts[g.inst].args;
      d = 1 + args.reduce((m, a) => Math.max(m, this.depth(a, memo)), 0);
    } else d = 1 + Math.max(this.depth(g.a, memo), this.depth(g.b, memo));
    memo.set(id, d);
    return d;
  }
}

// ---------- compile ----------

/**
 * Compile rule text. Returns
 * {netlistHex, nIn, nOut, nNand, nLatch, signals, name, latchNames}.
 * Throws CompileError with a plain message and a line number.
 */
export function compile(source) {
  const { name, items } = parse(source);

  // Collect declarations.
  const latches = [];
  const latchIndex = new Map();
  const outItem = new Map();
  const blocks = new Map();
  const refs = new Map();
  for (const [bn, b] of Object.entries(BLOCKS)) {
    blocks.set(bn, { params: b.params, expr: parseBlockBody(b.body), line: 0, library: true });
  }
  const userBlocks = new Set();
  for (const it of items) {
    if (it.kind === 'latch') {
      if (PIN_SET.has(it.name) || OUT_SET.has(it.name)) {
        throw new CompileError(it.line, `"${it.name}" is already the name of a pin, pick another latch name`);
      }
      if (latchIndex.has(it.name)) throw new CompileError(it.line, `The latch "${it.name}" is written twice`);
      latchIndex.set(it.name, latches.length);
      latches.push(it);
    } else if (it.kind === 'ref') {
      if (refs.has(it.name)) throw new CompileError(it.line, `The chip "${it.name}" is written twice`);
      if (PIN_SET.has(it.name) || OUT_SET.has(it.name)) {
        throw new CompileError(it.line, `"${it.name}" is already the name of a pin, pick another name`);
      }
      refs.set(it.name, it);
    } else if (it.kind === 'out') {
      if (outItem.has(it.name)) throw new CompileError(it.line, `The output "${it.name}" is written twice`);
      outItem.set(it.name, it);
    } else {
      if (userBlocks.has(it.name)) throw new CompileError(it.line, `The block "${it.name}" is written twice`);
      if (PIN_SET.has(it.name) || OUT_SET.has(it.name)) {
        throw new CompileError(it.line, `"${it.name}" is already the name of a pin, pick another block name`);
      }
      userBlocks.add(it.name);
      blocks.set(it.name, { params: it.params, expr: it.expr, line: it.line });
    }
  }
  for (const it of items) {
    if (it.kind === 'block') {
      const seen = new Set();
      for (const p of it.params) {
        if (seen.has(p)) throw new CompileError(it.line, `The parameter "${p}" is listed twice`);
        seen.add(p);
      }
    }
  }
  if (latches.length > LIMITS.latches) {
    throw new CompileError(latches[LIMITS.latches].line, `A chip can have at most ${LIMITS.latches} latches (memory cells), this has ${latches.length}`);
  }
  for (const [nm] of latchIndex) {
    if (blocks.has(nm) || refs.has(nm)) throw new CompileError(latches[latchIndex.get(nm)].line, `"${nm}" is already used as a block or chip name`);
  }
  for (const [rn, r] of refs) {
    if (userBlocks.has(rn)) throw new CompileError(r.line, `"${rn}" is used both as a block and as a chip`);
  }

  // Static check of every name and block call, in line order.
  const checkExpr = (e, params, line) => {
    switch (e.t) {
      case 'num':
        return;
      case 'name':
        if (params.has(e.n) || PIN_SET.has(e.n) || OUT_SET.has(e.n) || latchIndex.has(e.n)) return;
        if (blocks.has(e.n) || refs.has(e.n)) throw new CompileError(e.line, `"${e.n}" is a block or chip, write it with brackets like ${e.n}(...)`);
        throw new CompileError(e.line, `Unknown name "${e.n}"`);
      case 'call': {
        const r = refs.get(e.n);
        if (r) {
          if (r.nIn !== e.args.length) throw new CompileError(e.line, `The chip ${e.n} takes ${r.nIn} value(s), got ${e.args.length}`);
          if (e.idx >= r.nOut) throw new CompileError(e.line, `The chip ${e.n} has ${r.nOut} output(s), numbered from 0, so .${e.idx} does not exist`);
          if (r.nOut > 1 && !e.picked) throw new CompileError(e.line, `The chip ${e.n} has ${r.nOut} outputs, pick one, for example ${e.n}(...).0`);
          e.args.forEach((a) => checkExpr(a, params, line));
          return;
        }
        if (e.picked) throw new CompileError(e.line, `"${e.n}" is a block, only chips you use with ref have numbered outputs`);
        const b = blocks.get(e.n);
        if (!b) throw new CompileError(e.line, `Unknown block "${e.n}"`);
        if (b.params.length !== e.args.length) {
          throw new CompileError(e.line, `The block ${e.n} takes ${b.params.length} value(s), got ${e.args.length}`);
        }
        e.args.forEach((a) => checkExpr(a, params, line));
        return;
      }
      case 'not':
        return checkExpr(e.e, params, line);
      default:
        checkExpr(e.l, params, line);
        checkExpr(e.r, params, line);
    }
  };
  for (const it of items) {
    if (it.kind === 'ref') continue;
    checkExpr(it.expr, it.kind === 'block' ? new Set(it.params) : new Set(), it.line);
  }
  // Block recursion check.
  const blockCalls = (e, acc) => {
    if (e.t === 'call') {
      acc.add(e.n);
      e.args.forEach((a) => blockCalls(a, acc));
    } else if (e.t === 'not') blockCalls(e.e, acc);
    else if (e.l) {
      blockCalls(e.l, acc);
      blockCalls(e.r, acc);
    }
    return acc;
  };
  for (const [bn, b] of blocks) {
    const seen = new Set();
    const stack = [...blockCalls(b.expr, new Set())];
    while (stack.length) {
      const c = stack.pop();
      if (c === bn) throw new CompileError(b.line, `The block "${bn}" calls itself, directly or through another block`);
      if (seen.has(c)) continue;
      seen.add(c);
      if (blocks.has(c)) stack.push(...blockCalls(blocks.get(c).expr, new Set()));
    }
  }

  // Build the graph.
  const g = new Graph(latches.length);
  const pinId = (n) => 2 + INPUT_PINS.indexOf(n);
  const outNode = new Map();
  const visiting = new Set();

  const ev = (e, env) => {
    switch (e.t) {
      case 'num':
        return e.v ? ONE : ZERO;
      case 'name': {
        if (env && env.has(e.n)) return env.get(e.n);
        if (PIN_SET.has(e.n)) return pinId(e.n);
        if (latchIndex.has(e.n)) return 2 + N_IN + latchIndex.get(e.n);
        return resolveOut(e.n, e.line);
      }
      case 'call': {
        const r = refs.get(e.n);
        if (r) return g.refOut(r, e.args.map((a) => ev(a, env)), e.idx);
        const b = blocks.get(e.n);
        const args = e.args.map((a) => ev(a, env));
        const inner = new Map();
        b.params.forEach((p, i) => inner.set(p, args[i]));
        return ev(b.expr, inner);
      }
      case 'not':
        return g.not(ev(e.e, env));
      case 'and':
        return g.and(ev(e.l, env), ev(e.r, env));
      case 'or':
        return g.or(ev(e.l, env), ev(e.r, env));
      case 'xor':
        return g.xor(ev(e.l, env), ev(e.r, env));
      default:
        throw new Error('bad node');
    }
  };
  function resolveOut(nm, useLine) {
    if (outNode.has(nm)) return outNode.get(nm);
    const it = outItem.get(nm);
    if (!it) {
      outNode.set(nm, ZERO); // an output that is never written is 0
      return ZERO;
    }
    if (visiting.has(nm)) {
      throw new CompileError(useLine || it.line, `Loop without a latch: "${nm}" depends on itself. Put a latch in the loop`);
    }
    visiting.add(nm);
    const v = ev(it.expr, null);
    visiting.delete(nm);
    outNode.set(nm, v);
    return v;
  }
  for (const nm of OUTPUT_PINS) resolveOut(nm, 0);
  const latchD = latches.map((l) => ev(l.expr, null));

  // Output record inputs.
  const records = OUTPUT_PINS.map((nm) => {
    const root = outNode.get(nm);
    if (root === ZERO) return { a: ONE, b: ONE };
    if (root === ONE) return { a: ZERO, b: ZERO };
    if (g.isNand(root)) {
      const gt = g.gate(root);
      return { a: gt.a, b: gt.b };
    }
    const n = g.not(root); // bare pin or latch: two gates
    return { a: n, b: n };
  });

  // Reachable inner gates, first visit order.
  const order = new Map();
  let counter = 0;
  const visit = (id) => {
    if (!g.isGate(id) || order.has(id)) return;
    const gt = g.gate(id);
    if (gt.t === 'refout') {
      // a chip you use is emitted as one unit, keyed by its first output node
      const inst = g.insts[gt.inst];
      if (order.has(inst.first)) return;
      order.set(inst.first, counter++);
      inst.args.forEach(visit);
      return;
    }
    order.set(id, counter++);
    visit(gt.a);
    visit(gt.b);
  };
  latchD.forEach(visit);
  records.forEach((r) => {
    visit(r.a);
    visit(r.b);
  });
  const memo = new Map();
  const inner = [...order.keys()].sort((x, y) => g.depth(x, memo) - g.depth(y, memo) || order.get(x) - order.get(y));

  const unitIsRef = (id) => g.gate(id).t === 'refout';
  const nRefRecords = inner.filter(unitIsRef).length;
  const nNand = inner.length - nRefRecords + N_OUT;
  if (nNand > LIMITS.gates) {
    throw new CompileError(0, `The chip needs ${nNand} gates, the limit is ${LIMITS.gates}. A bigger chip costs more gas to run than Tranche allows for one beat (about 2,400 gas per gate on X Layer, and the cap is 3,000,000), so it could never be used for a deal`);
  }

  // Signal numbers.
  const sigOf = new Map();
  for (let i = 0; i < 2 + N_IN + latches.length; i++) sigOf.set(i, i);
  const base = 2 + N_IN + latches.length;
  let next = base;
  inner.forEach((id) => {
    if (unitIsRef(id)) {
      const inst = g.insts[g.gate(id).inst];
      for (let k = 0; k < inst.ref.nOut; k++) sigOf.set(inst.first + k, next + k);
      next += inst.ref.nOut;
    } else sigOf.set(id, next++);
  });
  const outSig0 = next;

  const s3 = (n) => n.toString(16).padStart(6, '0');
  let hex = '';
  latchD.forEach((d) => {
    hex += '01' + s3(sigOf.get(d));
  });
  inner.forEach((id) => {
    const gt = g.gate(id);
    if (gt.t === 'refout') {
      const inst = g.insts[gt.inst];
      hex += encodeRef(inst.ref.processor, inst.ref.id, inst.ref.nIn, inst.ref.nOut, inst.args.map((a) => sigOf.get(a)));
    } else hex += '00' + s3(sigOf.get(gt.a)) + s3(sigOf.get(gt.b));
  });
  records.forEach((r) => {
    hex += '00' + s3(sigOf.get(r.a)) + s3(sigOf.get(r.b));
  });

  const signals = {};
  INPUT_PINS.forEach((n, i) => (signals[n] = 2 + i));
  latches.forEach((l, i) => (signals[l.name] = 2 + N_IN + i));
  OUTPUT_PINS.forEach((n, i) => (signals[n] = outSig0 + i));

  return {
    name,
    netlistHex: '0x' + hex,
    nIn: N_IN,
    nOut: N_OUT,
    nNand,
    nLatch: latches.length,
    refs: [...refs.values()].map((r) => ({ name: r.name, processor: r.processor, id: r.id, nIn: r.nIn, nOut: r.nOut })),
    signals,
    latchNames: latches.map((l) => l.name),
  };
}

function parseBlockBody(text) {
  const ps = new Parser(tokenize(text, 0), 0);
  const e = ps.expr();
  ps.finish();
  return e;
}

/** Same as compile but never throws: {ok:true, ...result} or {ok:false, line, error}. */
export function tryCompile(source) {
  try {
    return { ok: true, ...compile(source) };
  } catch (e) {
    if (e instanceof CompileError) return { ok: false, line: e.line, error: e.message };
    throw e;
  }
}

export { toHex };
