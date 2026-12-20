// A small in-memory SQL engine (SELECT with joins, grouping and ordering; CREATE TABLE / INSERT / DROP) that records every stage of a query.
import { t } from './i18n.js';

export class SqlError extends Error {}
const fail = (key, params) => { throw new SqlError(t(key, params)); };

/* ---------- tokenizer ---------- */

const KEYWORDS = new Set(['select', 'distinct', 'from', 'where', 'group', 'by', 'having', 'order', 'asc', 'desc', 'ascending', 'descending', 'limit', 'offset', 'as', 'join', 'inner', 'left', 'right', 'outer', 'cross', 'on',
  'and', 'or', 'not', 'in', 'like', 'between', 'is', 'null', 'true', 'false', 'create', 'table', 'insert', 'into', 'values', 'drop', 'primary', 'key', 'foreign', 'references', 'unique', 'default']);

function tokenize(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '-' && text[i + 1] === '-') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === "'") {
      let j = i + 1, s = '';
      for (;;) {
        if (j >= text.length) fail('sqlErrString');
        if (text[j] === "'") { if (text[j + 1] === "'") { s += "'"; j += 2; continue; } break; }
        s += text[j++];
      }
      tokens.push({ k: 'str', v: s, pos: i });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(text[i + 1] || ''))) {
      let j = i;
      while (j < text.length && /[0-9.]/.test(text[j])) j++;
      tokens.push({ k: 'num', v: Number(text.slice(i, j)), pos: i });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < text.length && /[A-Za-z0-9_]/.test(text[j])) j++;
      const word = text.slice(i, j);
      const low = word.toLowerCase();
      tokens.push(KEYWORDS.has(low) ? { k: 'kw', v: low, text: word, pos: i } : { k: 'id', v: word, pos: i });
      i = j;
      continue;
    }
    if (c === '"' || c === '`') {
      const j = text.indexOf(c, i + 1);
      if (j < 0) fail('sqlErrString');
      tokens.push({ k: 'id', v: text.slice(i + 1, j), pos: i });
      i = j + 1;
      continue;
    }
    const two = text.slice(i, i + 2);
    if (['<=', '>=', '<>', '!=', '||'].includes(two)) { tokens.push({ k: 'op', v: two === '!=' ? '<>' : two, pos: i }); i += 2; continue; }
    if ('=<>+-*/%(),.;'.includes(c)) { tokens.push({ k: 'op', v: c, pos: i }); i++; continue; }
    fail('sqlErrChar', { text: c });
  }
  return tokens;
}

/* ---------- parser ---------- */

class Parser {
  constructor(text) {
    this.text = text;
    this.tokens = tokenize(text);
    this.pos = 0;
  }
  peek(o = 0) { return this.tokens[this.pos + o]; }
  next() { return this.tokens[this.pos++]; }
  isKw(v, o = 0) { const tk = this.peek(o); return tk && tk.k === 'kw' && tk.v === v; }
  isOp(v, o = 0) { const tk = this.peek(o); return tk && tk.k === 'op' && tk.v === v; }
  acceptKw(v) { if (this.isKw(v)) { this.pos++; return true; } return false; }
  acceptOp(v) { if (this.isOp(v)) { this.pos++; return true; } return false; }
  expectKw(v) { if (!this.acceptKw(v)) this.unexpected(v.toUpperCase()); }
  expectOp(v) { if (!this.acceptOp(v)) this.unexpected(v); }
  unexpected(expected) {
    const tk = this.peek();
    if (!tk) fail('sqlErrEnd', { expected });
    fail('sqlErrExpected', { expected, found: tk.text || tk.v });
  }
  atEnd() { return this.pos >= this.tokens.length; }
  // Source text of tokens [from, to) used to caption each stage with its clause.
  slice(from, to) {
    const a = this.tokens[from]?.pos ?? 0;
    const b = this.tokens[to]?.pos ?? this.text.length;
    return this.text.slice(a, b).trim();
  }

  ident() {
    const tk = this.peek();
    // Keywords such as KEY may legitimately be used as column names after a dot.
    if (tk && (tk.k === 'id' || tk.k === 'kw')) { this.pos++; return tk.k === 'id' ? tk.v : tk.text; }
    return this.unexpected('name');
  }

  /* expressions */
  expr() { return this.orExpr(); }
  orExpr() {
    let left = this.andExpr();
    while (this.acceptKw('or')) left = { k: 'bin', op: 'or', a: left, b: this.andExpr() };
    return left;
  }
  andExpr() {
    let left = this.notExpr();
    while (this.acceptKw('and')) left = { k: 'bin', op: 'and', a: left, b: this.notExpr() };
    return left;
  }
  notExpr() {
    if (this.acceptKw('not')) return { k: 'un', op: 'not', a: this.notExpr() };
    return this.comparison();
  }
  comparison() {
    const left = this.concat();
    const tk = this.peek();
    if (tk?.k === 'op' && ['=', '<>', '<', '<=', '>', '>='].includes(tk.v)) {
      this.pos++;
      return { k: 'bin', op: tk.v, a: left, b: this.concat() };
    }
    if (this.acceptKw('is')) {
      const not = this.acceptKw('not');
      this.expectKw('null');
      return { k: 'isnull', a: left, not };
    }
    const not = this.isKw('not') && (this.isKw('in', 1) || this.isKw('like', 1) || this.isKw('between', 1));
    if (not) this.pos++;
    if (this.acceptKw('in')) {
      this.expectOp('(');
      const list = [this.expr()];
      while (this.acceptOp(',')) list.push(this.expr());
      this.expectOp(')');
      return { k: 'in', a: left, list, not };
    }
    if (this.acceptKw('like')) return { k: 'like', a: left, p: this.concat(), not };
    if (this.acceptKw('between')) {
      const lo = this.concat();
      this.expectKw('and');
      return { k: 'between', a: left, lo, hi: this.concat(), not };
    }
    return left;
  }
  concat() {
    let left = this.additive();
    while (this.acceptOp('||')) left = { k: 'bin', op: '||', a: left, b: this.additive() };
    return left;
  }
  additive() {
    let left = this.term();
    for (;;) {
      const tk = this.peek();
      if (tk?.k === 'op' && (tk.v === '+' || tk.v === '-')) { this.pos++; left = { k: 'bin', op: tk.v, a: left, b: this.term() }; } else return left;
    }
  }
  term() {
    let left = this.unary();
    for (;;) {
      const tk = this.peek();
      if (tk?.k === 'op' && (tk.v === '*' || tk.v === '/' || tk.v === '%')) { this.pos++; left = { k: 'bin', op: tk.v, a: left, b: this.unary() }; } else return left;
    }
  }
  unary() {
    if (this.acceptOp('-')) return { k: 'un', op: '-', a: this.unary() };
    if (this.acceptOp('+')) return this.unary();
    return this.primary();
  }
  primary() {
    const tk = this.next();
    if (!tk) fail('sqlErrEnd', { expected: t('sqlExpression') });
    if (tk.k === 'num') return { k: 'lit', v: tk.v };
    if (tk.k === 'str') return { k: 'lit', v: tk.v };
    if (tk.k === 'kw' && tk.v === 'null') return { k: 'lit', v: null };
    if (tk.k === 'kw' && (tk.v === 'true' || tk.v === 'false')) return { k: 'lit', v: tk.v === 'true' };
    if (tk.k === 'op' && tk.v === '(') {
      const e = this.expr();
      this.expectOp(')');
      return e;
    }
    if (tk.k === 'op' && tk.v === '*') return { k: 'star', table: null };
    if (tk.k === 'id') {
      if (this.isOp('(')) {
        this.pos++;
        const name = tk.v.toLowerCase();
        if (this.acceptOp('*')) { this.expectOp(')'); return { k: 'fn', name, args: [], star: true }; }
        const distinct = this.acceptKw('distinct');
        const args = [];
        if (!this.isOp(')')) {
          args.push(this.expr());
          while (this.acceptOp(',')) args.push(this.expr());
        }
        this.expectOp(')');
        return { k: 'fn', name, args, distinct };
      }
      if (this.acceptOp('.')) {
        if (this.acceptOp('*')) return { k: 'star', table: tk.v };
        return { k: 'col', table: tk.v, name: this.ident() };
      }
      return { k: 'col', table: null, name: tk.v };
    }
    this.pos--;
    return this.unexpected(t('sqlExpression'));
  }

  /* statements */
  statement() {
    const tk = this.peek();
    if (!tk) fail('sqlErrEmpty');
    if (this.isKw('select')) return this.select();
    if (this.isKw('create')) return this.createTable();
    if (this.isKw('insert')) return this.insert();
    if (this.isKw('drop')) return this.drop();
    return fail('sqlErrUnsupported', { text: tk.text || tk.v });
  }

  select() {
    const start = this.pos;
    this.expectKw('select');
    const distinct = this.acceptKw('distinct');
    const items = [];
    const itemsStart = this.pos;
    do {
      const from = this.pos;
      const e = this.expr();
      let alias = null;
      if (this.acceptKw('as')) alias = this.ident();
      else if (this.peek()?.k === 'id') alias = this.next().v;
      items.push({ e, alias, text: this.slice(from, this.pos) });
    } while (this.acceptOp(','));
    const clauses = { select: this.slice(start, this.pos) };
    const q = { k: 'select', distinct, items, from: [], joins: [], where: null, group: [], having: null, order: [], limit: null, offset: 0, clauses };
    if (this.isKw('from')) {
      const from = this.pos;
      this.pos++;
      q.from.push(this.tableRef());
      for (;;) {
        if (this.acceptOp(',')) { q.from.push(this.tableRef()); continue; }
        let kind = null;
        if (this.isKw('join')) kind = 'inner';
        else if (this.isKw('inner')) { this.pos++; kind = 'inner'; } else if (this.isKw('left')) { this.pos++; this.acceptKw('outer'); kind = 'left'; } else if (this.isKw('cross')) { this.pos++; kind = 'cross'; } else if (this.isKw('right')) fail('sqlErrUnsupported', { text: 'RIGHT JOIN' });
        if (!kind) break;
        this.expectKw('join');
        const ref = this.tableRef();
        let on = null;
        if (kind !== 'cross') { this.expectKw('on'); on = this.expr(); }
        q.joins.push({ kind, ref, on });
      }
      clauses.from = this.slice(from, this.pos);
    }
    if (this.isKw('where')) { const f = this.pos++; q.where = this.expr(); clauses.where = this.slice(f, this.pos); }
    if (this.isKw('group')) {
      const f = this.pos++;
      this.expectKw('by');
      q.group.push(this.expr());
      while (this.acceptOp(',')) q.group.push(this.expr());
      clauses.group = this.slice(f, this.pos);
    }
    if (this.isKw('having')) { const f = this.pos++; q.having = this.expr(); clauses.having = this.slice(f, this.pos); }
    if (this.isKw('order')) {
      const f = this.pos++;
      this.expectKw('by');
      do {
        const e = this.expr();
        const desc = this.acceptKw('desc') || this.acceptKw('descending');
        if (!desc && !this.acceptKw('asc')) this.acceptKw('ascending');
        q.order.push({ e, desc });
      } while (this.acceptOp(','));
      clauses.order = this.slice(f, this.pos);
    }
    if (this.isKw('limit')) {
      const f = this.pos++;
      q.limit = this.number();
      if (this.acceptKw('offset')) q.offset = this.number();
      clauses.limit = this.slice(f, this.pos);
    }
    return q;
  }
  number() {
    const tk = this.next();
    if (!tk || tk.k !== 'num') { this.pos--; this.unexpected(t('sqlNumber')); }
    return tk.v;
  }
  tableRef() {
    const name = this.ident();
    let alias = null;
    if (this.acceptKw('as')) alias = this.ident();
    else if (this.peek()?.k === 'id') alias = this.next().v;
    return { name, alias: alias || name };
  }

  createTable() {
    this.expectKw('create');
    this.expectKw('table');
    const name = this.ident();
    this.expectOp('(');
    const cols = [];
    do {
      if (this.isKw('primary') || this.isKw('foreign') || this.isKw('unique')) {
        // Table-level constraints are accepted and ignored.
        let depth = 0;
        while (!this.atEnd() && !(depth === 0 && (this.isOp(',') || this.isOp(')')))) {
          if (this.isOp('(')) depth++;
          if (this.isOp(')')) depth--;
          this.pos++;
        }
        continue;
      }
      const colName = this.ident();
      let type = 'TEXT';
      if (this.peek() && (this.peek().k === 'id' || this.peek().k === 'kw') && !this.isOp(',') ) {
        const tk = this.next();
        type = (tk.text || tk.v).toUpperCase();
        if (this.acceptOp('(')) { while (!this.atEnd() && !this.isOp(')')) this.pos++; this.expectOp(')'); }
      }
      // Column constraints (PRIMARY KEY, NOT NULL, ...) are ignored.
      while (!this.atEnd() && !this.isOp(',') && !this.isOp(')')) {
        if (this.isOp('(')) { while (!this.atEnd() && !this.isOp(')')) this.pos++; }
        this.pos++;
      }
      cols.push({ name: colName, type });
    } while (this.acceptOp(','));
    this.expectOp(')');
    return { k: 'create', name, cols };
  }
  insert() {
    this.expectKw('insert');
    this.expectKw('into');
    const name = this.ident();
    let cols = null;
    if (this.acceptOp('(')) {
      cols = [this.ident()];
      while (this.acceptOp(',')) cols.push(this.ident());
      this.expectOp(')');
    }
    this.expectKw('values');
    const rows = [];
    do {
      this.expectOp('(');
      const row = [this.expr()];
      while (this.acceptOp(',')) row.push(this.expr());
      this.expectOp(')');
      rows.push(row);
    } while (this.acceptOp(','));
    return { k: 'insert', name, cols, rows };
  }
  drop() {
    this.expectKw('drop');
    this.expectKw('table');
    return { k: 'drop', name: this.ident() };
  }
}

export function parseSql(text) {
  const p = new Parser(text);
  const stmts = [];
  while (!p.atEnd()) {
    if (p.acceptOp(';')) continue;
    stmts.push(p.statement());
    if (!p.atEnd() && !p.acceptOp(';')) p.unexpected(';');
  }
  if (!stmts.length) fail('sqlErrEmpty');
  return stmts;
}

/* ---------- evaluation ---------- */

const AGGREGATES = new Set(['count', 'sum', 'avg', 'min', 'max']);

const hasAggregate = n => {
  if (!n || typeof n !== 'object') return false;
  if (n.k === 'fn' && AGGREGATES.has(n.name)) return true;
  switch (n.k) {
    case 'bin': return hasAggregate(n.a) || hasAggregate(n.b);
    case 'un': case 'isnull': return hasAggregate(n.a);
    case 'in': return hasAggregate(n.a) || n.list.some(hasAggregate);
    case 'like': return hasAggregate(n.a) || hasAggregate(n.p);
    case 'between': return hasAggregate(n.a) || hasAggregate(n.lo) || hasAggregate(n.hi);
    case 'fn': return n.args.some(hasAggregate);
    default: return false;
  }
};

const truthy = v => v === true || (typeof v === 'number' && v !== 0);

function compare(a, b) {
  if (a === null || b === null) return null;
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'boolean') a = Number(a);
  if (typeof b === 'boolean') b = Number(b);
  if (typeof a !== typeof b) { const na = Number(a), nb = Number(b); if (!Number.isNaN(na) && !Number.isNaN(nb)) return na < nb ? -1 : na > nb ? 1 : 0; return String(a) < String(b) ? -1 : 1; }
  return a < b ? -1 : a > b ? 1 : 0;
}

function likeToRegExp(pattern) {
  const body = [...String(pattern)].map(c => (c === '%' ? '.*' : c === '_' ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('');
  return new RegExp(`^${body}$`, 'is');
}

// ctx = {cols: [{table, name}], row: [...], group: [rows]|null, alias: Map(name → value)|null}
function resolve(ctx, ref) {
  const matches = [];
  ctx.cols.forEach((c, i) => {
    if (c.name.toLowerCase() === ref.name.toLowerCase() && (!ref.table || c.table.toLowerCase() === ref.table.toLowerCase())) matches.push(i);
  });
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) fail('sqlErrAmbiguous', { name: ref.name });
  return -1;
}

function evalExpr(n, ctx) {
  switch (n.k) {
    case 'lit': return n.v;
    case 'col': {
      const i = resolve(ctx, n);
      if (i >= 0) return ctx.row[i];
      if (!n.table && ctx.alias?.has(n.name.toLowerCase())) return ctx.alias.get(n.name.toLowerCase());
      return fail('sqlErrColumn', { name: n.table ? `${n.table}.${n.name}` : n.name });
    }
    case 'star': return fail('sqlErrStar');
    case 'un': {
      const a = evalExpr(n.a, ctx);
      if (n.op === 'not') return a === null ? null : !truthy(a);
      return a === null ? null : -a;
    }
    case 'bin': return evalBinary(n, ctx);
    case 'isnull': { const a = evalExpr(n.a, ctx); return n.not ? a !== null : a === null; }
    case 'in': {
      const a = evalExpr(n.a, ctx);
      if (a === null) return null;
      let found = false, sawNull = false;
      for (const e of n.list) {
        const c = compare(a, evalExpr(e, ctx));
        if (c === null) sawNull = true;
        else if (c === 0) found = true;
      }
      const r = found ? true : sawNull ? null : false;
      return r === null ? null : n.not ? !r : r;
    }
    case 'like': {
      const a = evalExpr(n.a, ctx), p = evalExpr(n.p, ctx);
      if (a === null || p === null) return null;
      const r = likeToRegExp(p).test(String(a));
      return n.not ? !r : r;
    }
    case 'between': {
      const a = evalExpr(n.a, ctx), lo = evalExpr(n.lo, ctx), hi = evalExpr(n.hi, ctx);
      const c1 = compare(a, lo), c2 = compare(a, hi);
      if (c1 === null || c2 === null) return null;
      const r = c1 >= 0 && c2 <= 0;
      return n.not ? !r : r;
    }
    case 'fn': return evalFunction(n, ctx);
    default: return null;
  }
}

function evalBinary(n, ctx) {
  if (n.op === 'and' || n.op === 'or') {
    const a = evalExpr(n.a, ctx), b = evalExpr(n.b, ctx);
    const ta = a === null ? null : truthy(a), tb = b === null ? null : truthy(b);
    if (n.op === 'and') return ta === false || tb === false ? false : ta === null || tb === null ? null : true;
    return ta === true || tb === true ? true : ta === null || tb === null ? null : false;
  }
  const a = evalExpr(n.a, ctx), b = evalExpr(n.b, ctx);
  if (a === null || b === null) return null;
  switch (n.op) {
    case '=': return compare(a, b) === 0;
    case '<>': return compare(a, b) !== 0;
    case '<': return compare(a, b) < 0;
    case '<=': return compare(a, b) <= 0;
    case '>': return compare(a, b) > 0;
    case '>=': return compare(a, b) >= 0;
    case '||': return `${a}${b}`;
    case '+': return a + b;
    case '-': return a - b;
    case '*': return a * b;
    case '/': if (b === 0) fail('sqlErrDivZero'); return a / b;
    case '%': if (b === 0) fail('sqlErrDivZero'); return a % b;
    default: return null;
  }
}

function evalFunction(n, ctx) {
  if (AGGREGATES.has(n.name)) {
    if (!ctx.group) fail('sqlErrAggregate', { name: n.name.toUpperCase() });
    if (n.star) {
      if (n.name !== 'count') fail('sqlErrStarOnly');
      return ctx.group.length;
    }
    if (n.args.length !== 1) fail('sqlErrArgs', { name: n.name.toUpperCase() });
    let vals = ctx.group.map(row => evalExpr(n.args[0], { ...ctx, row, group: null })).filter(v => v !== null);
    if (n.distinct) vals = vals.filter((v, i) => vals.indexOf(v) === i);
    switch (n.name) {
      case 'count': return vals.length;
      case 'sum': return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
      case 'avg': return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
      case 'min': return vals.length ? vals.reduce((a, b) => (compare(b, a) < 0 ? b : a)) : null;
      default: return vals.length ? vals.reduce((a, b) => (compare(b, a) > 0 ? b : a)) : null;
    }
  }
  const args = n.args.map(a => evalExpr(a, ctx));
  const need = k => { if (args.length !== k) fail('sqlErrArgs', { name: n.name.toUpperCase() }); };
  if (args.some(a => a === null)) return null;
  switch (n.name) {
    case 'upper': need(1); return String(args[0]).toUpperCase();
    case 'lower': need(1); return String(args[0]).toLowerCase();
    case 'length': case 'len': need(1); return String(args[0]).length;
    case 'abs': need(1); return Math.abs(args[0]);
    case 'round': return args.length === 2 ? Math.round(args[0] * 10 ** args[1]) / 10 ** args[1] : Math.round(args[0]);
    case 'substr': case 'substring': return String(args[0]).substr(args[1] - 1, args[2] ?? undefined);
    case 'trim': need(1); return String(args[0]).trim();
    case 'year': return Number(String(args[0]).slice(0, 4));
    default: return fail('sqlErrFunction', { name: n.name });
  }
}

/* ---------- database ---------- */

export class Database {
  constructor() { this.tables = new Map(); }
  table(name) {
    const tb = this.tables.get(name.toLowerCase());
    if (!tb) fail('sqlErrTable', { name });
    return tb;
  }
  get list() { return [...this.tables.values()]; }
}

const coerce = (value, type) => {
  if (value === null) return null;
  if (/^(INT|INTEGER|BIGINT|SMALLINT)$/.test(type) && typeof value === 'number') return Math.trunc(value);
  if (/^(TEXT|VARCHAR|CHAR|STRING|DATE)$/.test(type)) return typeof value === 'string' ? value : String(value);
  return value;
};

export function formatValue(v) {
  if (v === null) return 'NULL';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e6) / 1e6);
  return String(v);
}

function itemName(item, index) {
  if (item.alias) return item.alias;
  const e = item.e;
  if (e.k === 'col') return e.name;
  return item.text || `col${index + 1}`;
}

/*
 Runs one SELECT and returns {columns, rows, stages}: each stage describes the intermediate table produced by a clause
 ({key, clause, columns, rows, dropped?, groups?}).
*/
function runSelect(db, q) {
  const stages = [];
  const cap = (rows, n = 200) => rows.slice(0, n);
  const push = stage => stages.push({ ...stage, total: stage.rows.length });

  /* FROM / JOIN */
  let cols = [];
  let rows = [[]];
  if (!q.from.length) {
    cols = [];
    rows = [[]];
  }
  const load = ref => {
    const tb = db.table(ref.name);
    return { cols: tb.cols.map(c => ({ table: ref.alias, name: c.name })), rows: tb.rows };
  };
  q.from.forEach((ref, i) => {
    const part = load(ref);
    if (i === 0) { cols = part.cols; rows = part.rows.map(r => [...r]); } else {
      rows = rows.flatMap(a => part.rows.map(b => [...a, ...b]));
      cols = [...cols, ...part.cols];
    }
  });
  for (const j of q.joins) {
    const part = load(j.ref);
    const allCols = [...cols, ...part.cols];
    const out = [];
    for (const a of rows) {
      let matched = false;
      for (const b of part.rows) {
        const row = [...a, ...b];
        if (j.kind === 'cross' || truthy(evalExpr(j.on, { cols: allCols, row }))) { out.push(row); matched = true; }
      }
      if (!matched && j.kind === 'left') out.push([...a, ...part.cols.map(() => null)]);
    }
    cols = allCols;
    rows = out;
  }
  if (q.from.length) {
    const headers = cols.map(c => c.name);
    push({ key: 'FROM', clause: q.clauses.from, columns: headers, tables: cols.map(c => c.table), rows: cap(rows) });
    stages[stages.length - 1].total = rows.length;
  }

  /* WHERE */
  if (q.where) {
    if (hasAggregate(q.where)) fail('sqlErrAggregateWhere');
    const kept = [], dropped = [];
    for (const row of rows) (truthy(evalExpr(q.where, { cols, row })) ? kept : dropped).push(row);
    stages.push({ key: 'WHERE', clause: q.clauses.where, columns: cols.map(c => c.name), tables: cols.map(c => c.table), rows: cap(kept), dropped: cap(dropped), total: kept.length, droppedTotal: dropped.length });
    rows = kept;
  }

  /* GROUP BY / aggregates */
  const aggregated = q.group.length > 0 || q.items.some(i => hasAggregate(i.e)) || hasAggregate(q.having);
  let units; // each unit → {row (representative), group (rows)|null}
  if (aggregated) {
    const groups = new Map();
    if (q.group.length) {
      for (const row of rows) {
        const key = JSON.stringify(q.group.map(g => evalExpr(g, { cols, row })));
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
      }
    } else groups.set('all', rows);
    units = [...groups.values()].map(g => ({ row: g[0] || cols.map(() => null), group: g }));
    if (q.group.length) {
      stages.push({
        key: 'GROUP BY', clause: q.clauses.group, columns: [...q.group.map((g, i) => itemText(g, q, i)), t('sqlRowsInGroup')],
        rows: cap(units.map(u => [...q.group.map(g => evalExpr(g, { cols, row: u.row })), u.group.length])), total: units.length,
        groupRows: units.length,
      });
    }
    if (q.having) {
      const kept = [], dropped = [];
      for (const u of units) (truthy(evalExpr(q.having, { cols, row: u.row, group: u.group })) ? kept : dropped).push(u);
      const view = us => us.map(u => [...q.group.map(g => evalExpr(g, { cols, row: u.row })), u.group.length]);
      stages.push({
        key: 'HAVING', clause: q.clauses.having, columns: [...q.group.map((g, i) => itemText(g, q, i)), t('sqlRowsInGroup')],
        rows: cap(view(kept)), dropped: cap(view(dropped)), total: kept.length, droppedTotal: dropped.length,
      });
      units = kept;
    }
  } else {
    if (q.having) fail('sqlErrHaving');
    units = rows.map(row => ({ row, group: null }));
  }

  /* SELECT */
  const outCols = [];
  const plan = []; // each entry: {star: [indices]} or {e, name}
  q.items.forEach((item, i) => {
    if (item.e.k === 'star') {
      const idx = cols.map((c, ci) => ci).filter(ci => !item.e.table || cols[ci].table.toLowerCase() === item.e.table.toLowerCase());
      if (!idx.length) fail('sqlErrTable', { name: item.e.table });
      for (const ci of idx) { outCols.push(cols[ci].name); plan.push({ index: ci }); }
    } else {
      outCols.push(itemName(item, i));
      plan.push({ e: item.e });
    }
  });
  let entries = units.map(u => {
    const ctx = { cols, row: u.row, group: u.group };
    const out = plan.map(p => (p.index !== undefined ? u.row[p.index] : evalExpr(p.e, ctx)));
    const alias = new Map();
    outCols.forEach((name, i) => alias.set(name.toLowerCase(), out[i]));
    return { ctx: { ...ctx, alias }, out };
  });
  stages.push({ key: 'SELECT', clause: q.clauses.select, columns: outCols, rows: cap(entries.map(e => e.out)), total: entries.length });

  /* DISTINCT */
  if (q.distinct) {
    const seen = new Set();
    const kept = [], dropped = [];
    for (const e of entries) {
      const key = JSON.stringify(e.out);
      if (seen.has(key)) dropped.push(e); else { seen.add(key); kept.push(e); }
    }
    stages.push({ key: 'DISTINCT', clause: 'DISTINCT', columns: outCols, rows: cap(kept.map(e => e.out)), dropped: cap(dropped.map(e => e.out)), total: kept.length, droppedTotal: dropped.length });
    entries = kept;
  }

  /* ORDER BY */
  if (q.order.length) {
    const keyOf = (entry, o) => {
      if (o.e.k === 'lit' && typeof o.e.v === 'number') {
        if (o.e.v < 1 || o.e.v > outCols.length) fail('sqlErrOrdinal', { n: o.e.v });
        return entry.out[o.e.v - 1];
      }
      return evalExpr(o.e, entry.ctx);
    };
    const decorated = entries.map(e => ({ e, keys: q.order.map(o => keyOf(e, o)) }));
    decorated.sort((x, y) => {
      for (let i = 0; i < q.order.length; i++) {
        const a = x.keys[i], b = y.keys[i];
        // NULL sorts first in ascending order.
        const c = a === null && b === null ? 0 : a === null ? -1 : b === null ? 1 : compare(a, b);
        if (c) return q.order[i].desc ? -c : c;
      }
      return 0;
    });
    entries = decorated.map(d => d.e);
    stages.push({ key: 'ORDER BY', clause: q.clauses.order, columns: outCols, rows: cap(entries.map(e => e.out)), total: entries.length });
  }

  /* LIMIT */
  if (q.limit !== null) {
    const kept = entries.slice(q.offset, q.offset + q.limit);
    const dropped = [...entries.slice(0, q.offset), ...entries.slice(q.offset + q.limit)];
    stages.push({ key: 'LIMIT', clause: q.clauses.limit, columns: outCols, rows: cap(kept.map(e => e.out)), dropped: cap(dropped.map(e => e.out)), total: kept.length, droppedTotal: dropped.length });
    entries = kept;
  }

  return { type: 'select', columns: outCols, rows: entries.map(e => e.out), stages };
}

function itemText(expr, q, i) {
  return expr.k === 'col' ? expr.name : `${t('sqlGroupKey')} ${i + 1}`;
}

// Executes every statement; returns one result per statement.
export function execute(db, text) {
  const results = [];
  for (const stmt of parseSql(text)) {
    if (stmt.k === 'select') results.push(runSelect(db, stmt));
    else if (stmt.k === 'create') {
      if (db.tables.has(stmt.name.toLowerCase())) fail('sqlErrTableExists', { name: stmt.name });
      db.tables.set(stmt.name.toLowerCase(), { name: stmt.name, cols: stmt.cols, rows: [] });
      results.push({ type: 'message', message: t('sqlCreated', { name: stmt.name }) });
    } else if (stmt.k === 'insert') {
      const tb = db.table(stmt.name);
      const order = stmt.cols ? stmt.cols.map(c => {
        const i = tb.cols.findIndex(x => x.name.toLowerCase() === c.toLowerCase());
        if (i < 0) fail('sqlErrColumn', { name: c });
        return i;
      }) : tb.cols.map((_, i) => i);
      for (const values of stmt.rows) {
        if (values.length !== order.length) fail('sqlErrValueCount', { expected: order.length, got: values.length });
        const row = tb.cols.map(() => null);
        values.forEach((v, i) => { row[order[i]] = coerce(evalExpr(v, { cols: [], row: [] }), tb.cols[order[i]].type); });
        tb.rows.push(row);
      }
      results.push({ type: 'message', message: t('sqlInserted', { n: stmt.rows.length, name: tb.name }) });
    } else if (stmt.k === 'drop') {
      db.table(stmt.name);
      db.tables.delete(stmt.name.toLowerCase());
      results.push({ type: 'message', message: t('sqlDropped', { name: stmt.name }) });
    }
  }
  return results;
}

// Splits CSV text into rows of cells: quoted cells may contain separators, doubled quotes and line breaks.
function parseCsv(text, sep) {
  const rows = [];
  let row = [], cell = '', quoted = false, any = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"' && !cell) { quoted = true; any = true; } else if (c === sep) { row.push(cell); cell = ''; any = true; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      if (any || cell) { row.push(cell); rows.push(row); }
      row = []; cell = ''; any = false;
    } else { cell += c; any = true; }
  }
  if (any || cell) { row.push(cell); rows.push(row); }
  return rows;
}

/*
 Creates a table from CSV text. The first line holds the column names; the separator (comma, semicolon or tab) is detected,
 and each column becomes INTEGER, REAL, DATE or TEXT depending on its values.
*/
export function importCsv(db, name, text) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name || '')) fail('sqlErrCsvName');
  if (db.tables.has(name.toLowerCase())) fail('sqlErrTableExists', { name });
  const first = text.split(/\r?\n/).find(l => l.trim()) || '';
  if (!first) fail('sqlErrCsvEmpty');
  const sep = [',', ';', '\t'].map(s => [s, first.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = parseCsv(text, sep);
  const header = rows.shift().map(c => c.trim());
  if (header.some(c => !/^[A-Za-z_][A-Za-z0-9_ ]*$/.test(c))) fail('sqlErrCsvHeader');
  const cols = header.map(c => ({ name: c.replace(/ +/g, '_'), type: 'TEXT' }));
  rows.forEach((r, i) => { if (r.length !== cols.length) fail('sqlErrCsvRow', { n: i + 2, expected: cols.length, got: r.length }); });
  const isNum = v => v.trim() !== '' && !Number.isNaN(Number(v));
  cols.forEach((c, j) => {
    const vals = rows.map(r => r[j].trim()).filter(v => v !== '');
    if (vals.length && vals.every(isNum)) c.type = vals.every(v => /^-?\d+$/.test(v)) ? 'INTEGER' : 'REAL';
    else if (vals.length && vals.every(v => /^\d{4}-\d{2}-\d{2}$/.test(v))) c.type = 'DATE';
  });
  const data = rows.map(r => r.map((v, j) => (v.trim() === '' ? null : cols[j].type === 'TEXT' || cols[j].type === 'DATE' ? v.trim() : Number(v))));
  db.tables.set(name.toLowerCase(), { name, cols, rows: data });
  return { name, columns: cols.length, rows: data.length };
}

export function loadScript(text) {
  const db = new Database();
  execute(db, text);
  return db;
}

/* ---------- sample databases ---------- */

export const SAMPLES = {
  hospital: {
    name: 'Hospital',
    script: `CREATE TABLE Patients (PatientId TEXT PRIMARY KEY, FirstName TEXT, FamilyName TEXT, DateOfBirth DATE, Consultant TEXT, WardNumber INTEGER, BedNumber INTEGER);
INSERT INTO Patients VALUES
 ('PN123456', 'Alice', 'Johnson', '1985-03-12', 'Dr. Smith', 5, 12), ('PN234567', 'Bob', 'Williams', '1972-11-02', 'Dr. Patel', 3, 4),
 ('PN345678', 'Carla', 'Brown', '1999-07-25', 'Dr. Smith', 5, 7), ('PN456789', 'David', 'Jones', '1958-01-30', 'Dr. Lee', 2, 9),
 ('PN567890', 'Emma', 'Davis', '2004-09-14', 'Dr. Patel', 3, 1), ('PN678901', 'Frank', 'Miller', '1991-05-05', 'Dr. Lee', 2, 15),
 ('PN789012', 'Grace', 'Wilson', '1967-12-19', 'Dr. Smith', 4, 6), ('PN890123', 'Henry', 'Moore', '1980-02-28', 'Dr. Patel', 4, 11);`,
    queries: [
      { label: 'All patients', sql: 'SELECT * FROM Patients' },
      { label: 'One consultant', sql: "SELECT FirstName, FamilyName, WardNumber\nFROM Patients\nWHERE Consultant = 'Dr. Smith'" },
      { label: 'AND / OR', sql: "SELECT FirstName, FamilyName\nFROM Patients\nWHERE Consultant = 'Dr. Patel' AND WardNumber = 3 OR BedNumber > 14" },
      { label: 'IN and BETWEEN', sql: 'SELECT FamilyName, WardNumber, BedNumber\nFROM Patients\nWHERE WardNumber IN (2, 4) AND BedNumber BETWEEN 5 AND 12' },
      { label: 'LIKE and NOT', sql: "SELECT FirstName, FamilyName\nFROM Patients\nWHERE FamilyName LIKE 'M%' OR NOT Consultant = 'Dr. Smith'" },
      { label: 'ORDER BY', sql: 'SELECT FamilyName, DateOfBirth\nFROM Patients\nORDER BY DateOfBirth DESCENDING' },
      { label: 'SUM and COUNT', sql: "SELECT SUM(BedNumber), COUNT(*)\nFROM Patients\nWHERE WardNumber = 5" },
    ],
  },
  school: {
    name: 'School',
    script: `CREATE TABLE Students (StudentID INTEGER PRIMARY KEY, FirstName TEXT, LastName TEXT, Class TEXT, Age INTEGER, City TEXT);
INSERT INTO Students VALUES
 (1, 'Anna', 'Rossi', '3A', 15, 'Milano'), (2, 'Luca', 'Bianchi', '3A', 16, 'Torino'), (3, 'Sara', 'Verdi', '3B', 15, 'Milano'),
 (4, 'Marco', 'Neri', '3B', 16, 'Roma'), (5, 'Giulia', 'Gallo', '3A', 15, 'Roma'), (6, 'Paolo', 'Conti', '3C', 17, 'Torino'),
 (7, 'Elena', 'Ferri', '3C', 16, 'Milano'), (8, 'Davide', 'Moro', '3B', 15, 'Napoli');
CREATE TABLE Subjects (SubjectID INTEGER PRIMARY KEY, Title TEXT, Teacher TEXT);
INSERT INTO Subjects VALUES (1, 'Computer Science', 'Bruni'), (2, 'Mathematics', 'Fabbri'), (3, 'English', 'Smith'), (4, 'Physics', 'Fabbri');
CREATE TABLE Grades (StudentID INTEGER, SubjectID INTEGER, Mark REAL);
INSERT INTO Grades VALUES
 (1, 1, 9), (1, 2, 8), (1, 3, 7), (2, 1, 6), (2, 2, 5), (2, 4, 6), (3, 1, 8), (3, 3, 9), (3, 4, 7),
 (4, 1, 5), (4, 2, 6), (5, 1, 10), (5, 2, 9), (5, 3, 8), (6, 2, 4), (6, 3, 6), (7, 1, 7), (7, 4, 8), (8, 3, 5);`,
    queries: [
      { label: 'All students', sql: 'SELECT * FROM Students' },
      { label: 'Filter and sort', sql: "SELECT FirstName, LastName, Age\nFROM Students\nWHERE City = 'Milano' AND Age >= 15\nORDER BY LastName" },
      { label: 'Count per class', sql: 'SELECT Class, COUNT(*) AS Pupils, AVG(Age) AS AverageAge\nFROM Students\nGROUP BY Class\nORDER BY Class' },
      { label: 'Join', sql: 'SELECT s.FirstName, s.LastName, g.Mark\nFROM Students s\nJOIN Grades g ON s.StudentID = g.StudentID\nWHERE g.SubjectID = 1\nORDER BY g.Mark DESC' },
      { label: 'Group, join and HAVING', sql: 'SELECT s.LastName, AVG(g.Mark) AS Average\nFROM Students s\nJOIN Grades g ON s.StudentID = g.StudentID\nGROUP BY s.LastName\nHAVING AVG(g.Mark) >= 7\nORDER BY Average DESC' },
      { label: 'LEFT JOIN', sql: 'SELECT sub.Title, COUNT(g.Mark) AS Marks\nFROM Subjects sub\nLEFT JOIN Grades g ON sub.SubjectID = g.SubjectID\nGROUP BY sub.Title' },
    ],
  },
  shop: {
    name: 'Shop',
    script: `CREATE TABLE Customers (CustomerID INTEGER PRIMARY KEY, Name TEXT, City TEXT);
INSERT INTO Customers VALUES (1, 'Alfa Srl', 'Milano'), (2, 'Beta SpA', 'Roma'), (3, 'Gamma Snc', 'Torino'), (4, 'Delta Srl', 'Milano');
CREATE TABLE Products (ProductID INTEGER PRIMARY KEY, Name TEXT, Category TEXT, Price REAL, Stock INTEGER);
INSERT INTO Products VALUES
 (1, 'Keyboard', 'Accessories', 25.5, 40), (2, 'Mouse', 'Accessories', 12.9, 75), (3, 'Monitor', 'Displays', 189, 12),
 (4, 'Laptop', 'Computers', 799, 6), (5, 'Webcam', 'Accessories', 39.9, 0), (6, 'Tablet', 'Computers', 329, 9);
CREATE TABLE Orders (OrderID INTEGER PRIMARY KEY, CustomerID INTEGER, ProductID INTEGER, Quantity INTEGER, OrderDate DATE);
INSERT INTO Orders VALUES
 (1, 1, 2, 10, '2025-01-12'), (2, 1, 3, 2, '2025-01-15'), (3, 2, 4, 1, '2025-02-03'), (4, 3, 1, 5, '2025-02-10'),
 (5, 4, 6, 2, '2025-03-01'), (6, 2, 2, 20, '2025-03-14'), (7, 1, 4, 1, '2025-03-20'), (8, 4, 1, 3, '2025-04-02');`,
    queries: [
      { label: 'All products', sql: 'SELECT * FROM Products' },
      { label: 'In stock, cheapest first', sql: 'SELECT Name, Price, Stock\nFROM Products\nWHERE Stock > 0\nORDER BY Price' },
      { label: 'Per category', sql: 'SELECT Category, COUNT(*) AS Items, MIN(Price) AS Cheapest, MAX(Price) AS Dearest\nFROM Products\nGROUP BY Category' },
      { label: 'Order totals', sql: 'SELECT o.OrderID, c.Name, p.Name AS Product, o.Quantity * p.Price AS Total\nFROM Orders o\nJOIN Customers c ON o.CustomerID = c.CustomerID\nJOIN Products p ON o.ProductID = p.ProductID\nORDER BY Total DESC\nLIMIT 5' },
      { label: 'Spending per customer', sql: 'SELECT c.Name, SUM(o.Quantity * p.Price) AS Spent\nFROM Customers c\nJOIN Orders o ON c.CustomerID = o.CustomerID\nJOIN Products p ON o.ProductID = p.ProductID\nGROUP BY c.Name\nHAVING SUM(o.Quantity * p.Price) > 500' },
      { label: 'Pattern and range', sql: "SELECT Name, Price\nFROM Products\nWHERE Name LIKE '%o%' AND Price BETWEEN 10 AND 400" },
    ],
  },
};
