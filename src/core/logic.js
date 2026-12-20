// Boolean logic: expression parser, truth tables, Quine–McCluskey simplification, Karnaugh maps and a gate-level circuit model.
import { t } from './i18n.js';

export class LogicError extends Error {}

/* ---------- parsing ---------- */

const WORDS = { and: 'and', or: 'or', not: 'not', nand: 'nand', nor: 'nor', xor: 'xor', xnor: 'xnor', true: 'one', false: 'zero' };

function tokenize(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < text.length && /[A-Za-z0-9_]/.test(text[j])) j++;
      const word = text.slice(i, j);
      const kind = WORDS[word.toLowerCase()];
      tokens.push(kind ? { k: kind, text: word } : { k: 'id', text: word });
      i = j;
      continue;
    }
    if (c === '0' || c === '1') { tokens.push({ k: c === '1' ? 'one' : 'zero', text: c }); i++; continue; }
    const two = text.slice(i, i + 2);
    if (two === '&&') { tokens.push({ k: 'and', text: two }); i += 2; continue; }
    if (two === '||') { tokens.push({ k: 'or', text: two }); i += 2; continue; }
    const sym = { '&': 'and', '·': 'and', '*': 'and', '∧': 'and', '|': 'or', '+': 'or', '∨': 'or', '!': 'not', '~': 'not', '¬': 'not', '^': 'xor', '⊕': 'xor', '(': 'lp', ')': 'rp', "'": 'prime', '=': 'eq' }[c];
    if (!sym) throw new LogicError(t('logicErrChar', { text: c }));
    tokens.push({ k: sym, text: c });
    i++;
  }
  return tokens;
}

/*
 Precedence, loosest first: OR/NOR, XOR/XNOR, AND/NAND, NOT (prefix, or a trailing ').
 AST: {k:'var',n} {k:'const',v} {k:'not',a} {k:'bin',op,a,b}
*/
export function parseLogic(text) {
  const tokens = tokenize(text);
  if (!tokens.length) throw new LogicError(t('logicErrEmpty'));
  let pos = 0;
  const peek = () => tokens[pos];
  const level = (ops, next) => () => {
    let left = next();
    while (peek() && ops.includes(peek().k)) {
      const op = tokens[pos++].k;
      left = { k: 'bin', op, a: left, b: next() };
    }
    return left;
  };
  function unary() {
    if (peek()?.k === 'not') { pos++; return { k: 'not', a: unary() }; }
    let node = primary();
    while (peek()?.k === 'prime') { pos++; node = { k: 'not', a: node }; }
    return node;
  }
  function primary() {
    const tk = tokens[pos++];
    if (!tk) throw new LogicError(t('logicErrEnd'));
    if (tk.k === 'id') return { k: 'var', n: tk.text };
    if (tk.k === 'one' || tk.k === 'zero') return { k: 'const', v: tk.k === 'one' };
    if (tk.k === 'lp') {
      const e = orLevel();
      if (tokens[pos]?.k !== 'rp') throw new LogicError(t('logicErrParen'));
      pos++;
      return e;
    }
    throw new LogicError(t('logicErrUnexpected', { text: tk.text }));
  }
  const andLevel = level(['and', 'nand'], unary);
  const xorLevel = level(['xor', 'xnor'], andLevel);
  const orLevel = level(['or', 'nor'], xorLevel);
  const ast = orLevel();
  if (pos < tokens.length) throw new LogicError(t('logicErrUnexpected', { text: tokens[pos].text }));
  return ast;
}

// Splits a multi-line text into outputs: "Q = A and B" or just "A and B" (named F1, F2, ...).
export function parseOutputs(text) {
  const lines = text.split(/[\n;]+/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) throw new LogicError(t('logicErrEmpty'));
  let unnamed = 0;
  return lines.map(line => {
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/);
    const ast = parseLogic(m ? m[2] : line);
    return { name: m ? m[1] : lines.length === 1 ? 'F' : `F${++unnamed}`, ast };
  });
}

export function variablesOf(asts) {
  const set = new Set();
  const walk = n => {
    if (n.k === 'var') set.add(n.n);
    else if (n.k === 'not') walk(n.a);
    else if (n.k === 'bin') { walk(n.a); walk(n.b); }
  };
  for (const a of [].concat(asts)) walk(a);
  return [...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }) || (a < b ? -1 : 1));
}

const GATE_FN = {
  and: (a, b) => a && b, or: (a, b) => a || b, xor: (a, b) => a !== b,
  nand: (a, b) => !(a && b), nor: (a, b) => !(a || b), xnor: (a, b) => a === b,
};

export function evalLogic(n, env) {
  switch (n.k) {
    case 'const': return n.v;
    case 'var': return !!env[n.n];
    case 'not': return !evalLogic(n.a, env);
    default: return GATE_FN[n.op](evalLogic(n.a, env), evalLogic(n.b, env));
  }
}

const PREC = { or: 1, nor: 1, xor: 2, xnor: 2, and: 3, nand: 3 };
const WORD = { and: 'AND', or: 'OR', xor: 'XOR', nand: 'NAND', nor: 'NOR', xnor: 'XNOR' };
const SYMBOL = { and: '·', or: ' + ', xor: ' ⊕ ', nand: ' NAND ', nor: ' NOR ', xnor: ' XNOR ' };

// style 'words' → A AND NOT B; style 'symbols' → A·B' (Boolean algebra).
export function formatLogic(n, style = 'words', parent = 0) {
  if (n.k === 'const') return n.v ? '1' : '0';
  if (n.k === 'var') return n.n;
  if (n.k === 'not') {
    if (style === 'symbols') {
      const inner = formatLogic(n.a, style, 9);
      return n.a.k === 'var' || n.a.k === 'const' ? `${inner}'` : `(${formatLogic(n.a, style, 0)})'`;
    }
    return `NOT ${formatLogic(n.a, style, 4)}`;
  }
  const own = PREC[n.op];
  const sep = style === 'symbols' ? SYMBOL[n.op] : ` ${WORD[n.op]} `;
  const s = `${formatLogic(n.a, style, own)}${sep}${formatLogic(n.b, style, own + 0.5)}`;
  return own < parent ? `(${s})` : s;
}

/* ---------- truth tables ---------- */

export const MAX_VARS = 8;

// rows[i] = {inputs:[bool], outputs:[bool]}; row i has variable 0 as the most significant bit.
export function truthTable(outputs, vars = variablesOf(outputs.map(o => o.ast))) {
  if (vars.length > MAX_VARS) throw new LogicError(t('logicErrTooMany', { n: MAX_VARS }));
  const rows = [];
  for (let i = 0; i < 2 ** vars.length; i++) {
    const inputs = vars.map((_, j) => !!((i >> (vars.length - 1 - j)) & 1));
    const env = Object.fromEntries(vars.map((v, j) => [v, inputs[j]]));
    rows.push({ inputs, outputs: outputs.map(o => evalLogic(o.ast, env)) });
  }
  return { vars, names: outputs.map(o => o.name), rows };
}

export function equivalent(a, b) {
  const vars = variablesOf([a, b]);
  if (vars.length > MAX_VARS) throw new LogicError(t('logicErrTooMany', { n: MAX_VARS }));
  const rows = truthTable([{ name: 'a', ast: a }, { name: 'b', ast: b }], vars).rows;
  return rows.every(r => r.outputs[0] === r.outputs[1]);
}

/* ---------- simplification (Quine–McCluskey) ---------- */

const popcount = x => { let c = 0; for (; x; x &= x - 1) c++; return c; };

// An implicant is {value, mask}: bits set in mask are "don't care"; covers lists the minterms it includes.
function primeImplicants(minterms, n) {
  let current = new Map(minterms.map(m => [`${m}:0`, { value: m, mask: 0 }]));
  const primes = [];
  while (current.size) {
    const next = new Map();
    const used = new Set();
    const list = [...current.values()];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        if (a.mask !== b.mask) continue;
        const diff = a.value ^ b.value;
        if (popcount(diff) !== 1) continue;
        const merged = { value: a.value & b.value, mask: a.mask | diff };
        next.set(`${merged.value}:${merged.mask}`, merged);
        used.add(`${a.value}:${a.mask}`);
        used.add(`${b.value}:${b.mask}`);
      }
    }
    for (const [key, imp] of current) if (!used.has(key)) primes.push(imp);
    current = next;
  }
  return primes.map(p => ({ ...p, covers: minterms.filter(m => (m & ~p.mask) === p.value) }));
}

const literals = (imp, n) => n - popcount(imp.mask);

function minimalCover(primes, minterms, n) {
  const chosen = new Set();
  const essential = [];
  const left = new Set(minterms);
  for (const m of minterms) {
    const cover = primes.filter(p => p.covers.includes(m));
    if (cover.length === 1 && !chosen.has(cover[0])) { chosen.add(cover[0]); essential.push(cover[0]); }
  }
  for (const p of chosen) for (const m of p.covers) left.delete(m);
  const rest = primes.filter(p => !chosen.has(p) && p.covers.some(m => left.has(m)));
  let best = null;
  const cost = set => set.length * 100 + set.reduce((s, p) => s + literals(p, n), 0);
  const search = (picked, uncovered) => {
    if (!uncovered.size) {
      if (!best || picked.length < best.length || (picked.length === best.length && cost(picked) < cost(best))) best = [...picked];
      return;
    }
    if (best && picked.length >= best.length) return;
    const target = Math.min(...uncovered);
    for (const p of rest) {
      if (!p.covers.includes(target)) continue;
      const after = new Set([...uncovered].filter(m => !p.covers.includes(m)));
      picked.push(p);
      search(picked, after);
      picked.pop();
    }
  };
  if (rest.length <= 24) search([], left);
  if (!best) { // greedy fallback
    best = [];
    const rem = new Set(left);
    while (rem.size) {
      const p = rest.reduce((a, b) => (b.covers.filter(m => rem.has(m)).length > a.covers.filter(m => rem.has(m)).length ? b : a));
      best.push(p);
      for (const m of p.covers) rem.delete(m);
    }
  }
  return { cover: [...essential, ...best], essential };
}

export function implicantToAst(imp, vars, asSum = false) {
  const n = vars.length;
  const lits = [];
  for (let j = 0; j < n; j++) {
    const bit = 1 << (n - 1 - j);
    if (imp.mask & bit) continue;
    const v = { k: 'var', n: vars[j] };
    const positive = !!(imp.value & bit);
    lits.push(asSum ? (positive ? { k: 'not', a: v } : v) : (positive ? v : { k: 'not', a: v }));
  }
  if (!lits.length) return { k: 'const', v: !asSum };
  return lits.reduce((a, b) => ({ k: 'bin', op: asSum ? 'or' : 'and', a, b }));
}

const join = (terms, op, empty) => (terms.length ? terms.reduce((a, b) => ({ k: 'bin', op, a, b })) : empty);

export const MAX_SIMPLIFY_VARS = 6;

// Minimal sum of products (and product of sums) of column `index` of a truth table.
export function simplify(table, index = 0) {
  const n = table.vars.length;
  if (n > MAX_SIMPLIFY_VARS) throw new LogicError(t('logicErrTooManySimplify', { n: MAX_SIMPLIFY_VARS }));
  const ones = [], zeros = [];
  table.rows.forEach((r, i) => (r.outputs[index] ? ones : zeros).push(i));
  const build = (minterms, asSum) => {
    if (!minterms.length) return { terms: [], primes: [], essential: [], ast: { k: 'const', v: asSum } };
    const primes = primeImplicants(minterms, n);
    const { cover, essential } = minimalCover(primes, minterms, n);
    const asts = cover.map(c => implicantToAst(c, table.vars, asSum));
    return { terms: cover, primes, essential, ast: join(asts, asSum ? 'and' : 'or', { k: 'const', v: !asSum }) };
  };
  const sop = ones.length === table.rows.length ? { terms: [], primes: [], essential: [], ast: { k: 'const', v: true } } : build(ones, false);
  // Product of sums: simplify the zeros, then complement every term (De Morgan).
  const pos = zeros.length === table.rows.length ? { terms: [], primes: [], essential: [], ast: { k: 'const', v: false } } : build(zeros, true);
  return { vars: table.vars, minterms: ones, maxterms: zeros, sop, pos };
}

/* ---------- Karnaugh map ---------- */

const GRAY = { 0: [0], 1: [0, 1], 2: [0, 1, 3, 2] };

// Returns null for fewer than 2 or more than 4 variables.
export function karnaugh(table, index, cover = []) {
  const n = table.vars.length;
  if (n < 2 || n > 4) return null;
  const rowBits = Math.floor(n / 2), colBits = n - rowBits;
  const rowVars = table.vars.slice(0, rowBits), colVars = table.vars.slice(rowBits);
  const rowCodes = GRAY[rowBits], colCodes = GRAY[colBits];
  const cells = rowCodes.map(rc => colCodes.map(cc => {
    const minterm = (rc << colBits) | cc;
    const groups = [];
    cover.forEach((imp, gi) => { if (imp.covers.includes(minterm)) groups.push(gi); });
    return { minterm, value: table.rows[minterm].outputs[index], groups };
  }));
  const label = (code, bits) => code.toString(2).padStart(bits, '0');
  return {
    rowVars, colVars, cells,
    rowLabels: rowCodes.map(c => label(c, rowBits)), colLabels: colCodes.map(c => label(c, colBits)),
  };
}

/* ---------- circuits ---------- */

export const GATE_TYPES = ['and', 'or', 'not', 'nand', 'nor', 'xor', 'xnor'];
export const inputCount = type => (type === 'in' ? 0 : type === 'not' || type === 'out' ? 1 : 2);

/*
 circuit = { nodes: [{id, type: 'in'|'out'|gate, label, x, y, value}], wires: [{from, to, pin}] }
 Wire: output of `from` → input `pin` of `to`.
*/
export function newCircuit() {
  return { nodes: [], wires: [], nextId: 1 };
}

export function addNode(circuit, type, x, y, label) {
  const node = { id: circuit.nextId++, type, x, y, label: label || '', value: false };
  if (type === 'in' && !label) node.label = nextLabel(circuit, 'in');
  if (type === 'out' && !label) node.label = nextLabel(circuit, 'out');
  circuit.nodes.push(node);
  return node;
}

function nextLabel(circuit, type) {
  const used = new Set(circuit.nodes.filter(n => n.type === type).map(n => n.label));
  if (type === 'out') {
    if (!used.has('Q')) return 'Q';
    for (let i = 1; ; i++) if (!used.has(`Q${i}`)) return `Q${i}`;
  }
  for (let c = 65; c < 91; c++) if (!used.has(String.fromCharCode(c))) return String.fromCharCode(c);
  return `X${used.size}`;
}

export function connect(circuit, from, to, pin) {
  if (from === to) return false;
  circuit.wires = circuit.wires.filter(w => !(w.to === to && w.pin === pin));
  circuit.wires.push({ from, to, pin });
  return true;
}

export function removeNode(circuit, id) {
  circuit.nodes = circuit.nodes.filter(n => n.id !== id);
  circuit.wires = circuit.wires.filter(w => w.from !== id && w.to !== id);
}

const nodeById = (circuit, id) => circuit.nodes.find(n => n.id === id);

// Evaluates every node (null = unconnected input or part of a loop). Returns {values: Map(id → bool|null), loop: bool}.
export function simulate(circuit, inputOverride) {
  const values = new Map();
  const state = new Map();
  let loop = false;
  const val = id => {
    if (values.has(id)) return values.get(id);
    if (state.get(id) === 1) { loop = true; return null; }
    state.set(id, 1);
    const node = nodeById(circuit, id);
    let v;
    if (!node) v = null;
    else if (node.type === 'in') v = inputOverride ? !!inputOverride[node.label] : !!node.value;
    else {
      const ins = [];
      for (let p = 0; p < inputCount(node.type); p++) {
        const w = circuit.wires.find(x => x.to === id && x.pin === p);
        ins.push(w ? val(w.from) : null);
      }
      if (ins.some(x => x === null)) v = null;
      else if (node.type === 'out') v = ins[0];
      else if (node.type === 'not') v = !ins[0];
      else v = GATE_FN[node.type](ins[0], ins[1]);
    }
    state.set(id, 2);
    values.set(id, v);
    return v;
  };
  for (const n of circuit.nodes) val(n.id);
  return { values, loop };
}

// Expression computed by an output node, or null when something upstream is unconnected / looped.
export function circuitExpression(circuit, outId) {
  const seen = new Set();
  const build = id => {
    const node = nodeById(circuit, id);
    if (!node || seen.has(id)) return null;
    if (node.type === 'in') return { k: 'var', n: node.label };
    const ins = [];
    seen.add(id);
    for (let p = 0; p < inputCount(node.type); p++) {
      const w = circuit.wires.find(x => x.to === id && x.pin === p);
      const sub = w ? build(w.from) : null;
      if (!sub) { seen.delete(id); return null; }
      ins.push(sub);
    }
    seen.delete(id);
    if (node.type === 'out') return ins[0];
    if (node.type === 'not') return { k: 'not', a: ins[0] };
    return { k: 'bin', op: node.type, a: ins[0], b: ins[1] };
  };
  return build(outId);
}

export function circuitOutputs(circuit) {
  return circuit.nodes.filter(n => n.type === 'out').map(n => ({ name: n.label, ast: circuitExpression(circuit, n.id), id: n.id }));
}

export const GATE_WIDTH = 70;
export const GATE_HEIGHT = 44;

// Builds a circuit from expressions: shared sub-expressions become one gate with fan-out.
export function circuitFromOutputs(outputs) {
  const c = newCircuit();
  const vars = variablesOf(outputs.map(o => o.ast));
  const inNodes = new Map();
  vars.forEach((v, i) => inNodes.set(v, addNode(c, 'in', 30, 40 + i * 70, v)));
  const memo = new Map();
  const depthOf = new Map();
  const build = n => {
    if (n.k === 'var') return { node: inNodes.get(n.n), depth: 0 };
    const key = formatLogic(n, 'symbols');
    if (memo.has(key)) return memo.get(key);
    let res;
    if (n.k === 'const') {
      // A constant is an input switch pinned to its value.
      const node = addNode(c, 'in', 30, 40 + (vars.length + memo.size) * 70, n.v ? '1' : '0');
      node.value = n.v;
      res = { node, depth: 0 };
    } else if (n.k === 'not') {
      const a = build(n.a);
      const node = addNode(c, 'not', 0, 0);
      connect(c, a.node.id, node.id, 0);
      res = { node, depth: a.depth + 1, kids: [a.node] };
    } else {
      const a = build(n.a), b = build(n.b);
      const node = addNode(c, n.op, 0, 0);
      connect(c, a.node.id, node.id, 0);
      connect(c, b.node.id, node.id, 1);
      res = { node, depth: Math.max(a.depth, b.depth) + 1, kids: [a.node, b.node] };
    }
    memo.set(key, res);
    depthOf.set(res.node.id, res.depth);
    return res;
  };
  const results = outputs.map(o => ({ o, r: build(o.ast) }));
  const maxDepth = Math.max(0, ...depthOf.values());
  const colX = d => 30 + d * 130;
  // Vertical placement: average of the sources' y, then spread out columns that collide.
  const gates = c.nodes.filter(n => n.type !== 'in');
  const byDepth = new Map();
  for (const g of gates) {
    const d = depthOf.get(g.id);
    g.x = colX(d);
    if (!byDepth.has(d)) byDepth.set(d, []);
    byDepth.get(d).push(g);
  }
  for (let d = 1; d <= maxDepth; d++) {
    const col = (byDepth.get(d) || []);
    for (const g of col) {
      const ws = c.wires.filter(w => w.to === g.id).map(w => nodeById(c, w.from));
      g.y = ws.reduce((s, n) => s + n.y, 0) / ws.length;
    }
    col.sort((a, b) => a.y - b.y);
    for (let i = 1; i < col.length; i++) if (col[i].y < col[i - 1].y + 60) col[i].y = col[i - 1].y + 60;
  }
  results.forEach(({ o, r }, i) => {
    const out = addNode(c, 'out', colX(maxDepth + 1) - 10, 0, o.name);
    out.y = outputPin(r.node).y - 20;
    connect(c, r.node.id, out.id, 0);
  });
  const outs = c.nodes.filter(n => n.type === 'out');
  outs.sort((a, b) => a.y - b.y);
  for (let i = 1; i < outs.length; i++) if (outs[i].y < outs[i - 1].y + 60) outs[i].y = outs[i - 1].y + 60;
  return c;
}

// Pin positions in circuit coordinates (node.x, node.y = top-left corner of the body).
export function nodeSize(node) {
  if (node.type === 'in') return { w: 76, h: 32 };
  if (node.type === 'out') return { w: 40, h: 40 };
  return { w: GATE_WIDTH, h: GATE_HEIGHT };
}

export function inputPin(node, pin) {
  const { h } = nodeSize(node);
  const n = inputCount(node.type);
  return { x: node.x, y: node.y + (n === 1 ? h / 2 : pin === 0 ? h * 0.27 : h * 0.73) };
}

export function outputPin(node) {
  const { w, h } = nodeSize(node);
  return { x: node.x + w, y: node.y + h / 2 };
}
