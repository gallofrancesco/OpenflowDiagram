// Shared machinery for the source-code generators (C, C++, Java, Python).
// Every emitted line carries the id of the shape that produced it, so the
// code viewer can highlight the lines of the selected or executing shape.
import { parseExpression, parseCaseValues, typeOf, splitNames, PRECEDENCE, UNARY_PRECEDENCE } from '../expr.js';
import { walkStatements, isIncomplete } from '../model.js';

export const startKey = f => `start-${f.id}`;
export const endKey = f => `end-${f.id}`;

// Type name table that maps a user-defined type to its own name.
export const typeMap = map => new Proxy(map, { get: (t, k) => (typeof k === 'string' && !(k in t) ? k : t[k]) });

export class Generator {
  constructor(program, { reserved = [], indentUnit = '    ', messages = {} } = {}) {
    this.program = program;
    this.skipsRandomFiles = true; // the pseudocode generator turns this off
    this.reserved = new Set(reserved.map(r => r.toLowerCase()));
    this.indentUnit = indentUnit;
    this.messages = messages;
    this.lines = [];
    this.needs = new Set();
    this.funcs = new Map();
    this.typeDefs = new Map((program.types || []).map(d => [d.name.toLowerCase(), d]));
    this.enumOf = new Map();
    for (const d of program.types || []) if (d.kind === 'enum') d.values.forEach((v, i) => this.enumOf.set(v.toLowerCase(), { type: d.name, name: v, index: i }));
    for (const f of program.functions) {
      this.funcs.set(f.name.toLowerCase(), { ...f, target: this.safeName(f.name) });
    }
  }

  msg(key, fallback) {
    return this.messages[key] || fallback;
  }

  safeName(name) {
    let n = name;
    while (this.reserved.has(n.toLowerCase())) n += '_';
    return n;
  }

  // Variables visible in a function: its parameters plus every Declare in its body.
  enterFunction(func) {
    this.currentFunc = func;
    const vars = new Map();
    for (const p of func.params) {
      vars.set(p.name.toLowerCase(), { name: p.name, type: p.type, array: p.array, dims: p.dims === 2 ? 2 : 1, byref: !!p.byref && !p.array, param: true, target: this.safeName(p.name) });
    }
    for (const s of walkStatements(func.body)) {
      if (s.kind === 'constant') {
        const key = s.name.trim().toLowerCase();
        const ast = this.parse(s.value);
        if (key && !vars.has(key)) vars.set(key, { name: s.name.trim(), type: ast ? typeOf(ast, { lookup: () => null, func: () => null }) : 'String', array: false, constant: true, target: this.safeName(s.name.trim()) });
        continue;
      }
      if (s.kind !== 'declare') continue;
      for (const name of splitNames(s.names)) {
        const key = name.toLowerCase();
        if (!vars.has(key)) vars.set(key, { name, type: s.type, array: s.array, dims: s.lower2?.trim() ? 2 : 1, target: this.safeName(name) });
      }
    }
    this.func = func;
    this.vars = vars;
    this.scope = {
      lookup: n => vars.get(n.toLowerCase()) || null,
      func: n => this.funcs.get(n.toLowerCase()) || null,
      enumType: n => this.enumOf.get(n.toLowerCase())?.type,
      fieldType: (t, n) => this.typeDefs.get(String(t).toLowerCase())?.fields?.find(f => f.name.toLowerCase() === n.toLowerCase())?.type,
    };
  }

  isRecord(type) { return this.typeDefs.get(String(type).toLowerCase())?.kind === 'record'; }

  isEnum(type) { return this.typeDefs.get(String(type).toLowerCase())?.kind === 'enum'; }

  enumRef(m) {
    return m.name;
  }

  // A by-reference parameter used as a value; C needs (*x), the other languages use the plain name.
  refName(name) {
    return this.varName(name);
  }

  varName(name) {
    return this.scope.lookup(name)?.target || this.safeName(name);
  }

  funcName(name) {
    return this.funcs.get(name.toLowerCase())?.target || this.safeName(name);
  }

  type(node) {
    return typeOf(node, this.scope);
  }

  emit(text, id, depth) {
    this.lines.push({ text: depth > 0 ? this.indentUnit.repeat(depth) + text : text, id });
  }

  // A Case becomes an if / else-if chain (the selector is evaluated once per test, so it should be side-effect free).
  // Nested links carry elseIf so generators can write "else if" / "elif" instead of nesting.
  caseToIf(s) {
    const simple = x => (/^[A-Za-z0-9_."']+(\[[^\]]*\])?$/.test(x) ? x : `(${x})`);
    const sel = simple(s.expression.trim());
    const cond = values => parseCaseValues(values).map(v => (v.to === null
      ? `${sel} == ${simple(v.from)}`
      : `(${sel} >= ${simple(v.from)} and ${sel} <= ${simple(v.to)})`)).join(' or ');
    let tail = s.otherwise;
    let node = null;
    for (let i = s.branches.length - 1; i >= 0; i--) {
      node = { kind: 'if', id: s.id, expression: cond(s.branches[i].values), then: s.branches[i].body, else: tail, elseIf: true };
      tail = [node];
    }
    return node;
  }

  // Number of elements of an array dimension whose last index is `upper` (arrays are allocated 0..upper,
  // so an index is used as written and the slots below the lower bound stay unused).
  arrayLen(upper) {
    const n = this.parse(upper);
    if (n && n.k === 'lit' && n.type === 'Integer') return String(n.value + 1);
    return `${this.ex(upper)} + 1`;
  }

  // For "a = b" where both are whole arrays: { dst, src, dims }, otherwise null.
  arrayCopy(s) {
    const d = this.parse(s.variable), e = this.parse(s.expression);
    if (!d || !e || d.k !== 'var' || e.k !== 'var' || d.index || e.index) return null;
    const dv = this.scope.lookup(d.name);
    if (!dv?.array || !this.scope.lookup(e.name)?.array) return null;
    return { dst: this.varName(d.name), src: this.varName(e.name), dims: dv.dims || 1, type: dv.type };
  }

  // Parses user text; on failure returns null so generation can continue.
  parse(text) {
    try {
      return parseExpression(text);
    } catch {
      return null;
    }
  }

  // Renders an expression string, falling back to the raw text when it does not parse.
  ex(text) {
    const ast = this.parse(text);
    return ast ? this.expr(ast) : text;
  }

  // Wraps a rendered child in parentheses when the target language needs them.
  wrap(child, rendered, parentPrec, rightSide) {
    if (child.k !== 'bin') return rendered;
    const p = this.precOf(child);
    if (p < parentPrec || (rightSide && p === parentPrec)) return `(${rendered})`;
    return rendered;
  }

  precOf(node) {
    return PRECEDENCE[node.op] ?? UNARY_PRECEDENCE;
  }

  binaryParts(node, prec = this.precOf(node)) {
    return [this.wrap(node.l, this.expr(node.l), prec, false), this.wrap(node.r, this.expr(node.r), prec, true)];
  }

  unaryOperand(node) {
    const e = node.e;
    const rendered = this.expr(e);
    return e.k === 'bin' ? `(${rendered})` : rendered;
  }

  expr(node) {
    switch (node.k) {
      case 'lit': return this.literal(node);
      case 'paren': return `(${this.expr(node.e)})`;
      case 'field': return `${this.expr(node.e)}.${node.name}`;
      case 'var': if (!node.index && !this.scope.lookup(node.name) && this.enumOf.has(node.name.toLowerCase())) return this.enumRef(this.enumOf.get(node.name.toLowerCase()));
        return !node.index && this.scope.lookup(node.name)?.byref ? this.refName(node.name) : node.index ? `${this.varName(node.name)}[${this.expr(node.index)}]${node.index2 ? `[${this.expr(node.index2)}]` : ''}` : this.varName(node.name);
      case 'un': return this.unary(node);
      case 'bin': return this.binary(node);
      case 'call': return this.call(node);
      default: return '';
    }
  }

  block(list, depth) {
    for (const s of list) {
      // Random-access files have no portable equivalent in the target languages: leave a visible note.
      if (this.skipsRandomFiles && (['seek', 'getrecord', 'putrecord'].includes(s.kind) || (s.kind === 'open' && s.mode === 'random'))) {
        this.comment(`${this.msg('randomFileUnsupported', 'Random-access files are not supported in this language')}: ${s.kind}`, s.id, depth);
        continue;
      }
      if (isIncomplete(s) && s.kind !== 'comment') {
        this.comment(`${this.msg('incomplete', 'Incomplete shape')}: ${s.kind}`, s.id, depth);
        continue;
      }
      this.statement(s, depth);
    }
  }

  generate() {
    this.lines = [];
    this.needs = new Set();
    this.program_();
    const prelude = this.prelude();
    return [...prelude.map(text => ({ text, id: null })), ...this.lines];
  }
}

export function quote(s, { single = false } = {}) {
  const q = single ? "'" : '"';
  let out = q;
  for (const ch of s) {
    if (ch === '\\') out += '\\\\';
    else if (ch === q) out += '\\' + q;
    else if (ch === '\n') out += '\\n';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\r') out += '\\r';
    else out += ch;
  }
  return out + q;
}
