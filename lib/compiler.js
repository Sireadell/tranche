// Rule language compiler: .chip text to a TapeOut netlist (NAND and LATCH records).
// Same code runs in Node and the browser. Same text always gives the same bytes.
import { INPUT_PINS, OUTPUT_PINS, N_IN, N_OUT, toHex } from './pins.js';
import { BLOCKS } from './blocks.js';

export const LIMITS = { latches: 8, gates: 2000, lines: 200 };

export class CompileError extends Error {
  constructor(line, message) {
    super(line ? `Line ${line}: ${message}` : message);
    this.name = 'CompileError';
    this.line = line || 0;
    this.plain = message;
  }
}

const KEYWORDS = new Set(['chip', 'latch', 'out', 'block']);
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
    } else if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < text.length && /[0-9]/.test(text[j])) j++;
      const v = text.slice(i, j);
      if (v !== '0' && v !== '1') throw new CompileError(line, `The only numbers allowed are 0 and 1, found ${v}`);
      toks.push({ k: 'num', v });
      i = j;
    } else if ('=|^&!(),'.includes(ch)) {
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
      return { t: 'num', v: Number(t.v) };
    }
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
        return { t: 'call', n: t.v, args, line: this.line };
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
    if (head.k !== 'name') throw new CompileError(line, `A line must start with latch, out or block, found "${head.v}"`);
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
      throw new CompileError(line, `A line must start with latch, out or block, found "${head.v}"`);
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
    this.gates = []; // {a, b} for node id firstNand + index
    this.index = new Map();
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
      this.gates.push({ a, b });
      this.index.set(key, id);
    }
    return id;
  }
  not(x) {
    if (x === ZERO) return ONE;
    if (x === ONE) return ZERO;
    if (this.isGate(x)) {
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
    const d = 1 + Math.max(this.depth(g.a, memo), this.depth(g.b, memo));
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
    if (blocks.has(nm)) throw new CompileError(latches[latchIndex.get(nm)].line, `"${nm}" is already used as a block name`);
  }

  // Static check of every name and block call, in line order.
  const checkExpr = (e, params, line) => {
    switch (e.t) {
      case 'num':
        return;
      case 'name':
        if (params.has(e.n) || PIN_SET.has(e.n) || OUT_SET.has(e.n) || latchIndex.has(e.n)) return;
        if (blocks.has(e.n)) throw new CompileError(e.line, `"${e.n}" is a block, write it with brackets like ${e.n}(...)`);
        throw new CompileError(e.line, `Unknown name "${e.n}"`);
      case 'call': {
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
      stack.push(...blockCalls(blocks.get(c).expr, new Set()));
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
    if (g.isGate(root)) {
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
    order.set(id, counter++);
    const gt = g.gate(id);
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

  const nNand = inner.length + N_OUT;
  if (nNand > LIMITS.gates) {
    throw new CompileError(0, `The chip needs ${nNand} gates, the limit is ${LIMITS.gates}`);
  }

  // Signal numbers.
  const sigOf = new Map();
  for (let i = 0; i < 2 + N_IN + latches.length; i++) sigOf.set(i, i);
  const base = 2 + N_IN + latches.length;
  inner.forEach((id, i) => sigOf.set(id, base + i));
  const outSig0 = base + inner.length;

  const s3 = (n) => n.toString(16).padStart(6, '0');
  let hex = '';
  latchD.forEach((d) => {
    hex += '01' + s3(sigOf.get(d));
  });
  inner.forEach((id) => {
    const gt = g.gate(id);
    hex += '00' + s3(sigOf.get(gt.a)) + s3(sigOf.get(gt.b));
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
