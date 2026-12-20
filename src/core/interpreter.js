// Step-by-step interpreter. run() is a generator: it yields an event before every statement
// so the UI can highlight shapes, pause on breakpoints, single-step and ask for input.
import {
  FlowError, parseExpression, parseTarget, parseCaseValues, isValidIdentifier, splitNames, BUILTINS, walkExpression,
} from './expr.js';
import { findFunction, isIncomplete, walkStatements } from './model.js';

const INT_MIN = -2147483648;
const INT_MAX = 2147483647;

const val = (t, v) => ({ t, v });
// Thrown by a Return shape and caught where the function is invoked, so it unwinds any nesting of loops and branches.
class ReturnSignal {
  constructor(value, stmt) {
    this.value = value;
    this.stmt = stmt;
  }
}

const CONTROL_KINDS = new Set(['if', 'case', 'while', 'do', 'for', 'breakpoint']);
const isNum = x => x.t === 'Integer' || x.t === 'Real';
const isText = x => x.t === 'String' || x.t === 'Char';

export function formatReal(v) {
  if (!Number.isFinite(v)) return String(v);
  if (Number.isInteger(v) && Math.abs(v) < 1e15) return String(v);
  return String(parseFloat(v.toPrecision(15)));
}

export function formatValue(x) {
  if (!x) return '?';
  if (x.e !== undefined) return x.e;
  if (x.rec) return `{${Object.entries(x.v).map(([k, f]) => `${k}: ${f ? formatValue(f) : '?'}`).join(', ')}}`;
  switch (x.t) {
    case 'Integer': return String(x.v);
    case 'Real': return formatReal(x.v);
    case 'Boolean': return x.v ? 'true' : 'false';
    default: return x.v;
  }
}

function makeInt(v) {
  if (!Number.isFinite(v) || v < INT_MIN || v > INT_MAX) throw new FlowError('errOverflow');
  return val('Integer', v);
}

function makeReal(v) {
  if (!Number.isFinite(v)) throw new FlowError('errOverflow');
  return val('Real', v);
}

// Converts text typed by the user (or read from a file) into a value of the given type.
export function parseInputValue(text, type) {
  const s = String(text).trim();
  switch (type) {
    case 'Integer':
      if (!/^[+-]?\d+$/.test(s)) throw new FlowError('errIllegalValue', { value: text, type });
      return makeInt(parseInt(s, 10));
    case 'Real':
      if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) throw new FlowError('errIllegalValue', { value: text, type });
      return makeReal(parseFloat(s));
    case 'Boolean': {
      const l = s.toLowerCase();
      if (['true', 'vero', 'yes', 'si', 'sì'].includes(l)) return val('Boolean', true);
      if (['false', 'falso', 'no'].includes(l)) return val('Boolean', false);
      throw new FlowError('errIllegalValue', { value: text, type });
    }
    case 'Char': {
      if ([...String(text)].length !== 1) throw new FlowError('errIllegalValue', { value: text, type });
      return val('Char', String(text));
    }
    default:
      return val('String', String(text));
  }
}

// Returns the value converted to `type`, or null if the assignment is not allowed.
function coerce(x, type) {
  if (x.t === type) return x;
  if (type === 'Real' && x.t === 'Integer') return val('Real', x.v);
  if (type === 'String' && x.t === 'Char') return val('String', x.v);
  return null;
}

/* ---------- static checks run before execution ---------- */

const BUILTIN_TYPE_NAMES = new Set(['integer', 'real', 'string', 'boolean', 'char']);

// Checks the user-defined types: unique valid names, distinct enum values, known and non-recursive field types.
function validateTypes(program) {
  const types = program.types || [];
  const names = new Set();
  const enumValues = new Set();
  for (const d of types) {
    const key = d.name.toLowerCase();
    if (!isValidIdentifier(d.name) || BUILTIN_TYPE_NAMES.has(key) || names.has(key)) throw new FlowError('errDuplicateDefinition', { name: d.name });
    names.add(key);
  }
  for (const d of types) {
    if (d.kind === 'enum') {
      if (!d.values.length) throw new FlowError('errTypeEmpty', { name: d.name });
      for (const v of d.values) {
        if (!isValidIdentifier(v) || enumValues.has(v.toLowerCase())) throw new FlowError('errDuplicateDefinition', { name: v });
        enumValues.add(v.toLowerCase());
      }
    } else {
      if (!d.fields.length) throw new FlowError('errTypeEmpty', { name: d.name });
      const seen = new Set();
      for (const f of d.fields) {
        if (!isValidIdentifier(f.name) || seen.has(f.name.toLowerCase())) throw new FlowError('errDuplicateDefinition', { name: f.name });
        seen.add(f.name.toLowerCase());
        if (!BUILTIN_TYPE_NAMES.has(f.type.toLowerCase()) && !names.has(f.type.toLowerCase())) throw new FlowError('errTypeUndefined', { name: f.type });
      }
    }
  }
  // A record cannot contain itself, directly or through other records.
  const byName = new Map(types.map(d => [d.name.toLowerCase(), d]));
  const visiting = new Set();
  const visit = d => {
    if (d.kind !== 'record') return;
    if (visiting.has(d.name.toLowerCase())) throw new FlowError('errTypeRecursive', { name: d.name });
    visiting.add(d.name.toLowerCase());
    for (const f of d.fields) { const inner = byName.get(f.type.toLowerCase()); if (inner) visit(inner); }
    visiting.delete(d.name.toLowerCase());
  };
  types.forEach(visit);
}

export function validateProgram(program) {
  validateTypes(program);
  const seen = new Set();
  if (!findFunction(program, 'Main')) throw new FlowError('errFunctionUndefined', { name: 'Main' });
  for (const f of program.functions) {
    const lower = f.name.toLowerCase();
    if (seen.has(lower) || BUILTINS[lower]) throw new FlowError('errDuplicateDefinition', { name: f.name });
    seen.add(lower);
    let returns = false;
    for (const s of walkStatements(f.body)) {
      if (s.kind === 'comment') continue;
      if (isIncomplete(s)) throw new FlowError('errIncomplete', {}, s.id);
      if (s.kind === 'return') {
        returns = true;
        const hasValue = s.expression.trim() !== '';
        if (f.type === 'None' && hasValue) throw new FlowError('errReturnValueInProcedure', { name: f.name }, s.id);
        if (f.type !== 'None' && !hasValue) throw new FlowError('errReturnNeedsValue', { name: f.name }, s.id);
      }
      try {
        for (const text of expressionsOf(s)) {
          const ast = parseExpression(text);
          for (const n of walkExpression(ast)) {
            if (n.k === 'call' && !BUILTINS[n.name.toLowerCase()] && !findFunction(program, n.name)) {
              throw new FlowError('errFunctionUndefined', { name: n.name });
            }
          }
        }
        if (s.kind === 'constant') {
          if (!isValidIdentifier(s.name.trim())) throw new FlowError('errIdentifierInvalid', { name: s.name });
          let v = parseExpression(s.value);
          if (v.k === 'un' && v.op === '-') v = v.e;
          if (v.k !== 'lit') throw new FlowError('errConstantLiteral');
        }
        if (s.kind === 'declare') {
          for (const name of splitNames(s.names)) {
            if (!isValidIdentifier(name)) throw new FlowError('errIdentifierInvalid', { name });
          }
        }
        if (s.kind === 'call' && parseExpression(s.expression).k !== 'call') {
          throw new FlowError('errFunctionUndefined', { name: s.expression });
        }
      } catch (e) {
        if (e instanceof FlowError && e.stmtId == null) e.stmtId = s.id;
        throw e;
      }
    }
    // A function with a result needs a way to produce it: a Return shape or a return variable.
    if (f.type !== 'None' && !f.variable && !returns) throw new FlowError('errNoReturn', { name: f.name });
  }
}

function expressionsOf(s) {
  switch (s.kind) {
    case 'declare': return s.array ? [s.lower, s.upper, ...(s.lower2.trim() ? [s.lower2, s.upper2] : [])] : [];
    case 'assign': return [s.variable, s.expression];
    case 'input': case 'read': case 'getrecord': case 'putrecord': return [s.variable];
    case 'for': return [s.variable, s.start, s.end, s.step || '1'];
    case 'breakpoint': return s.always ? [] : [s.expression];
    case 'return': return s.expression.trim() ? [s.expression] : [];
    case 'close': case 'comment': return [];
    case 'constant': return [s.value];
    case 'case': return [s.expression, ...s.branches.flatMap(b => parseCaseValues(b.values).flatMap(v => (v.to === null ? [v.from] : [v.from, v.to])))];
    default: return [s.expression];
  }
}

/* ---------- runtime ---------- */

export class Interpreter {
  /*
   host = {
     output(text, newline),
     files: { read(name) -> string (throws if missing), write(name, text) },
   }
  */
  constructor(program, host, { maxStack = 200 } = {}) {
    this.program = program;
    this.host = host;
    this.maxStack = maxStack;
    this.frames = [];
    this.file = null;
    this.astCache = new Map();
    // User-defined types by lower-case name, and enum members by lower-case name.
    this.types = new Map((program.types || []).map(d => [d.name.toLowerCase(), d]));
    this.enumMembers = new Map();
    for (const d of program.types || []) {
      if (d.kind === 'enum') d.values.forEach((v, i) => this.enumMembers.set(v.toLowerCase(), { type: d.name, index: i, name: v }));
    }
  }

  ast(text) {
    let a = this.astCache.get(text);
    if (!a) {
      a = parseExpression(text);
      this.astCache.set(text, a);
    }
    return a;
  }

  get currentFrame() {
    return this.frames[this.frames.length - 1];
  }

  isKnownType(type) {
    return BUILTIN_TYPE_NAMES.has(String(type).toLowerCase()) || this.types.has(String(type).toLowerCase());
  }

  // Value a freshly declared record variable starts with: every field uninitialised (nested records created).
  newRecord(typeName) {
    const def = this.types.get(typeName.toLowerCase());
    const v = {};
    for (const f of def.fields) v[f.name] = this.types.get(f.type.toLowerCase())?.kind === 'record' ? this.newRecord(f.type) : null;
    return { t: def.name, v, rec: true };
  }

  cloneValue(x) {
    if (!x?.rec) return x;
    const v = {};
    for (const [k, f] of Object.entries(x.v)) v[k] = this.cloneValue(f);
    return { t: x.t, v, rec: true };
  }

  isRecordType(type) { return this.types.get(String(type).toLowerCase())?.kind === 'record'; }

  isEnumType(type) { return this.types.get(String(type).toLowerCase())?.kind === 'enum'; }

  // Type of an assignment target (a variable, array element or record field).
  *targetType(target) {
    if (target.k === 'field') {
      const base = yield* this.ev(target.e);
      if (!base.rec) throw new FlowError('errNotRecord');
      const def = this.types.get(base.t.toLowerCase());
      const f = def.fields.find(x => x.name.toLowerCase() === target.name.toLowerCase());
      if (!f) throw new FlowError('errFieldUndefined', { name: target.name, type: base.t });
      return f.type;
    }
    return this.lookup(target.name).type;
  }

  parseInput(text, type) {
    if (this.isEnumType(type)) {
      const m = this.enumMembers.get(String(text).trim().toLowerCase());
      if (!m || m.type.toLowerCase() !== type.toLowerCase()) throw new FlowError('errIllegalValue', { value: text, type });
      return { t: m.type, v: m.index, e: m.name };
    }
    return parseInputValue(text, type);
  }

  *run() {
    validateProgram(this.program);
    const main = findFunction(this.program, 'Main');
    try {
      yield* this.invoke(main, []);
    } finally {
      this.closeFile();
    }
  }

  closeFile() {
    if (this.file && (this.file.mode === 'write' || this.file.mode === 'random')) {
      this.host.files.write(this.file.name, this.file.lines.map(l => l + '\n').join(''));
    }
    this.file = null;
  }

  *invoke(func, args) {
    if (this.frames.length >= this.maxStack) throw new FlowError('errStackOverflow');
    const frame = { func, vars: new Map(), order: [], declaredBy: new Map() };
    func.params.forEach((p, i) => {
      const rec = p.array || p.byref ? args[i] : { name: p.name, type: p.type, array: false, value: args[i], param: true };
      frame.vars.set(p.name.toLowerCase(), rec);
      frame.order.push({ label: p.name, rec, param: true });
    });
    this.frames.push(frame);
    try {
      yield { type: 'terminal', func, which: 'start' };
      let result = null;
      let returned = null;
      try {
        yield* this.block(func.body);
      } catch (e) {
        if (!(e instanceof ReturnSignal)) throw e;
        returned = e;
      }
      if (returned) {
        // An explicit Return wins over the "return variable" of the function.
        if (func.type === 'None') {
          if (returned.value) throw new FlowError('errReturnValueInProcedure', { name: func.name }, returned.stmt.id);
        } else {
          if (!returned.value) throw new FlowError('errReturnNeedsValue', { name: func.name }, returned.stmt.id);
          result = coerce(returned.value, func.type);
          if (!result) throw new FlowError('errAssignTypeMismatch', { name: func.name }, returned.stmt.id);
        }
      } else if (func.type !== 'None') {
        if (!func.variable) throw new FlowError('errNoReturn', { name: func.name });
        const rec = frame.vars.get(func.variable.toLowerCase());
        if (!rec) throw new FlowError('errMissingReturnVariable', { name: func.name });
        if (rec.value == null) throw new FlowError('errVariableUninitialized', { name: rec.name });
        result = coerce(rec.value, func.type);
        if (!result) throw new FlowError('errAssignTypeMismatch', { name: func.name });
      }
      yield { type: 'terminal', func, which: 'end' };
      return result;
    } finally {
      this.frames.pop();
    }
  }

  *block(list) {
    for (const s of list) {
      if (s.kind === 'comment') continue;
      yield { type: 'statement', stmt: s, func: this.currentFrame.func };
      try {
        yield* this.exec(s);
        // Trace tables record a row once a simple statement has taken effect;
        // decisions (If and loops) report their own rows through 'decision' events.
        if (!CONTROL_KINDS.has(s.kind)) yield { type: 'after', stmt: s, func: this.currentFrame.func };
      } catch (e) {
        if (e instanceof FlowError && e.stmtId == null) {
          e.stmtId = s.id;
          e.funcName = this.currentFrame.func.name;
        }
        throw e;
      }
    }
  }

  lookup(name) {
    const rec = this.currentFrame.vars.get(name.toLowerCase());
    if (!rec) throw new FlowError('errVariableUndeclared', { name });
    return rec;
  }

  *condition(text) {
    const c = yield* this.ev(this.ast(text));
    if (c.t !== 'Boolean') throw new FlowError('errBooleanMismatch');
    return c.v;
  }

  // Evaluates the condition of an If/While/Do and reports the outcome.
  *decide(s) {
    const value = yield* this.condition(s.expression);
    yield { type: 'decision', stmt: s, func: this.currentFrame.func, value };
    return value;
  }

  *exec(s) {
    const frame = this.currentFrame;
    switch (s.kind) {
      case 'declare': {
        let size = 0;
        let dims = null;
        if (s.array) {
          dims = [];
          const bounds = [[s.lower, s.upper]];
          if (s.lower2.trim()) bounds.push([s.lower2, s.upper2]);
          size = 1;
          for (const [lo, hi] of bounds) {
            const a = yield* this.ev(this.ast(lo));
            const b = yield* this.ev(this.ast(hi));
            if (a.t !== 'Integer' || b.t !== 'Integer') throw new FlowError('errSubscriptTypeMismatch');
            if (b.v < a.v) throw new FlowError('errIllegalValue', { value: `${a.v}:${b.v}`, type: 'Integer' });
            dims.push({ lo: a.v, n: b.v - a.v + 1 });
            size *= b.v - a.v + 1;
          }
        }
        if (!this.isKnownType(s.type)) throw new FlowError('errTypeUndefined', { name: s.type });
        for (const name of splitNames(s.names)) {
          if (!isValidIdentifier(name)) throw new FlowError('errIdentifierInvalid', { name });
          const key = name.toLowerCase();
          const existing = frame.vars.get(key);
          // Re-running the same Declare (e.g. inside a loop) re-creates the variable.
          if (existing && frame.declaredBy.get(key) !== s.id) throw new FlowError('errDuplicateDefinition', { name });
          const rec = s.array
            ? { name, type: s.type, array: true, dims, items: this.isRecordType(s.type) ? Array.from({ length: size }, () => this.newRecord(s.type)) : new Array(size).fill(null) }
            : { name, type: s.type, array: false, value: this.isRecordType(s.type) ? this.newRecord(s.type) : null };
          if (existing) {
            const entry = frame.order.find(o => o.rec === existing);
            entry.rec = rec;
          } else {
            frame.order.push({ label: name, rec });
          }
          frame.vars.set(key, rec);
          frame.declaredBy.set(key, s.id);
        }
        return;
      }
      case 'constant': {
        const name = s.name.trim();
        const key = name.toLowerCase();
        const existing = frame.vars.get(key);
        if (existing && frame.declaredBy.get(key) !== s.id) throw new FlowError('errDuplicateDefinition', { name });
        const v = yield* this.ev(this.ast(s.value));
        const rec = { name, type: v.t, array: false, value: v, constant: true };
        if (existing) frame.order.find(o => o.rec === existing).rec = rec;
        else frame.order.push({ label: name, rec });
        frame.vars.set(key, rec);
        frame.declaredBy.set(key, s.id);
        return;
      }
      case 'case': {
        const sel = yield* this.ev(this.ast(s.expression));
        const selNode = { k: 'value', v: sel };
        let chosen = null, label = 'OTHERWISE';
        search:
        for (const b of s.branches) {
          for (const item of parseCaseValues(b.values)) {
            const from = this.ast(item.from);
            const hit = item.to === null
              ? (yield* this.binary({ op: '==', l: selNode, r: from })).v
              : (yield* this.binary({ op: '>=', l: selNode, r: from })).v
                && (yield* this.binary({ op: '<=', l: selNode, r: this.ast(item.to) })).v;
            if (hit) { chosen = b.body; label = b.values; break search; }
          }
        }
        yield { type: 'decision', stmt: s, func: frame.func, value: label };
        yield* this.block(chosen || s.otherwise);
        return;
      }
      case 'return': {
        const value = s.expression.trim() ? yield* this.ev(this.ast(s.expression)) : null;
        // Like other simple shapes, a Return gives the trace table a row.
        yield { type: 'after', stmt: s, func: frame.func };
        throw new ReturnSignal(value, s);
      }
      case 'assign': {
        const target = this.ast(s.variable);
        if (target.k !== 'var' && target.k !== 'field') throw new FlowError('errIdentifierInvalid', { name: s.variable });
        if (target.k === 'var' && !target.index) {
          // Whole-array assignment: both sides must be arrays of the same type and shape.
          const dst = this.lookup(target.name);
          const src = this.ast(s.expression);
          if (dst.array && src.k === 'var' && !src.index) {
            const from = this.lookup(src.name);
            const same = from.array && from.type === dst.type && from.dims.length === dst.dims.length
              && from.dims.every((d, i) => d.n === dst.dims[i].n);
            if (!same) throw new FlowError('errAssignTypeMismatch', { name: dst.name });
            if (dst.constant) throw new FlowError('errAssignConstant', { name: dst.name });
            dst.items = from.items.slice();
            return;
          }
        }
        const value = yield* this.ev(this.ast(s.expression));
        yield* this.store(target, value);
        return;
      }
      case 'input': {
        const target = parseTarget(s.variable);
        const type = yield* this.targetType(target);
        const text = yield { type: 'input', name: s.variable, varType: type };
        yield* this.store(target, this.parseInput(text ?? '', type));
        return;
      }
      case 'output': {
        const v = yield* this.ev(this.ast(s.expression));
        this.host.output(formatValue(v), s.newline);
        return;
      }
      case 'if': {
        const c = yield* this.decide(s);
        yield* this.block(c ? s.then : s.else);
        return;
      }
      case 'while':
        while (yield* this.decide(s)) {
          yield* this.block(s.body);
          yield { type: 'statement', stmt: s, func: frame.func };
        }
        return;
      case 'do':
        for (;;) {
          yield* this.block(s.body);
          yield { type: 'statement', stmt: s, func: frame.func };
          if (!(yield* this.decide(s))) break;
        }
        return;
      case 'for': {
        const target = this.ast(s.variable);
        if (target.k !== 'var' || target.index) throw new FlowError('errIdentifierInvalid', { name: s.variable });
        const rec = this.lookup(target.name);
        if (rec.array) throw new FlowError('errMissingSubscript', { name: rec.name });
        if (rec.constant) throw new FlowError('errAssignConstant', { name: rec.name });
        const start = yield* this.ev(this.ast(s.start));
        const end = yield* this.ev(this.ast(s.end));
        const step = yield* this.ev(this.ast(s.step || '1'));
        for (const x of [start, end, step]) if (!isNum(x)) throw new FlowError('errMathMismatch');
        if (step.v === 0) throw new FlowError('errStepIsZero');
        if (step.v < 0) throw new FlowError('errStepIsNegative');
        const real = rec.type === 'Real';
        if (!real && rec.type !== 'Integer') throw new FlowError('errAssignTypeMismatch', { name: rec.name });
        if (!real && [start, end, step].some(x => x.t === 'Real')) throw new FlowError('errAssignTypeMismatch', { name: rec.name });
        const inc = s.direction !== 'dec';
        let i = start.v;
        let first = true;
        for (;;) {
          if (!first) yield { type: 'statement', stmt: s, func: frame.func };
          first = false;
          const go = inc ? i <= end.v : i >= end.v;
          // The variable keeps its last in-range value once the loop ends.
          if (go) rec.value = real ? makeReal(i) : makeInt(i);
          yield { type: 'decision', stmt: s, func: frame.func, value: go };
          if (!go) break;
          yield* this.block(s.body);
          // The body may have changed the loop variable, as in the original language.
          i = (rec.value ? rec.value.v : i) + (inc ? step.v : -step.v);
        }
        return;
      }
      case 'call': {
        const ast = this.ast(s.expression);
        if (ast.k !== 'call') throw new FlowError('errFunctionUndefined', { name: s.expression });
        yield* this.callFunction(ast, false);
        return;
      }
      case 'breakpoint': {
        if (s.always || (yield* this.condition(s.expression))) yield { type: 'breakpoint', stmt: s };
        return;
      }
      case 'open': {
        if (this.file) throw new FlowError('errFileAlreadyOpen');
        const name = yield* this.ev(this.ast(s.expression));
        if (name.t !== 'String' || !name.v.trim()) throw new FlowError('errIllegalValue', { value: formatValue(name), type: 'String' });
        if (s.mode === 'random') {
          // A random file holds one record per line (JSON); the record number is the line number.
          let lines = [];
          try {
            const old = this.host.files.read(name.v).replace(/\r\n?/g, '\n').split('\n');
            if (old.length && old[old.length - 1] === '') old.pop();
            lines = old;
          } catch { /* a missing file is created when closed */ }
          try {
            this.host.files.write(name.v, lines.map(l => l + '\n').join(''));
          } catch {
            throw new FlowError('errCannotAccessFile', { name: name.v });
          }
          this.file = { name: name.v, mode: 'random', lines, pos: 0 };
        } else if (s.mode === 'read') {
          let text;
          try {
            text = this.host.files.read(name.v);
          } catch {
            throw new FlowError('errFileNotFound', { name: name.v });
          }
          const lines = text.replace(/\r\n?/g, '\n').split('\n');
          if (lines.length && lines[lines.length - 1] === '') lines.pop();
          this.file = { name: name.v, mode: 'read', lines, pos: 0 };
        } else {
          // Append keeps the existing lines; write starts from an empty file.
          let lines = [];
          if (s.mode === 'append') {
            try {
              const old = this.host.files.read(name.v).replace(/\r\n?/g, '\n').split('\n');
              if (old.length && old[old.length - 1] === '') old.pop();
              lines = old;
            } catch { /* a missing file is simply created */ }
          }
          try {
            this.host.files.write(name.v, lines.map(l => l + '\n').join(''));
          } catch {
            throw new FlowError('errCannotAccessFile', { name: name.v });
          }
          this.file = { name: name.v, mode: 'write', lines };
        }
        return;
      }
      case 'close':
        if (!this.file) throw new FlowError('errFileNotOpen');
        this.closeFile();
        return;
      case 'read': {
        if (!this.file) throw new FlowError('errFileNotOpen');
        if (this.file.mode !== 'read') throw new FlowError('errInvalidFileMode');
        if (this.file.pos >= this.file.lines.length) throw new FlowError('errReadPastEnd');
        const target = parseTarget(s.variable);
        const type = yield* this.targetType(target);
        const line = this.file.lines[this.file.pos++];
        yield* this.store(target, this.parseInput(line, type));
        return;
      }
      case 'seek': {
        if (!this.file) throw new FlowError('errFileNotOpen');
        if (this.file.mode !== 'random') throw new FlowError('errInvalidFileMode');
        const a = yield* this.ev(this.ast(s.expression));
        if (a.t !== 'Integer') throw new FlowError('errSubscriptTypeMismatch');
        if (a.v < 0) throw new FlowError('errIllegalValue', { value: a.v, type: 'Integer' });
        this.file.pos = a.v;
        return;
      }
      case 'getrecord': {
        if (!this.file) throw new FlowError('errFileNotOpen');
        if (this.file.mode !== 'random') throw new FlowError('errInvalidFileMode');
        const raw = this.file.lines[this.file.pos];
        if (!raw) throw new FlowError('errReadPastEnd');
        yield* this.store(parseTarget(s.variable), JSON.parse(raw));
        return;
      }
      case 'putrecord': {
        if (!this.file) throw new FlowError('errFileNotOpen');
        if (this.file.mode !== 'random') throw new FlowError('errInvalidFileMode');
        const v = yield* this.ev(this.ast(s.variable));
        while (this.file.lines.length < this.file.pos) this.file.lines.push('');
        this.file.lines[this.file.pos] = JSON.stringify(v);
        return;
      }
      case 'write': {
        if (!this.file) throw new FlowError('errFileNotOpen');
        if (this.file.mode !== 'write') throw new FlowError('errInvalidFileMode');
        const v = yield* this.ev(this.ast(s.expression));
        this.file.lines.push(formatValue(v));
        return;
      }
      default:
        return;
    }
  }

  *store(target, value) {
    if (target.k === 'field') {
      const base = yield* this.ev(target.e);
      if (!base.rec) throw new FlowError('errNotRecord');
      const def = this.types.get(base.t.toLowerCase());
      const f = def.fields.find(x => x.name.toLowerCase() === target.name.toLowerCase());
      if (!f) throw new FlowError('errFieldUndefined', { name: target.name, type: base.t });
      const ok = coerce(value, f.type);
      if (!ok) throw new FlowError('errAssignTypeMismatch', { name: `${target.name}` });
      base.v[f.name] = this.cloneValue(ok);
      return;
    }
    const rec = this.lookup(target.name);
    if (rec.constant) throw new FlowError('errAssignConstant', { name: rec.name });
    const converted = this.cloneValue(coerce(value, rec.type));
    if (!converted) throw new FlowError('errAssignTypeMismatch', { name: rec.name });
    if (target.index) {
      if (!rec.array) throw new FlowError('errNotArray', { name: rec.name });
      const i = yield* this.subscript(target, rec);
      rec.items[i] = converted;
    } else {
      if (rec.array) throw new FlowError('errMissingSubscript', { name: rec.name });
      rec.value = converted;
    }
  }

  // Flat position of node (a var with one or two indices) inside the array rec.
  *subscript(node, rec) {
    const given = node.index2 ? 2 : 1;
    if (given !== rec.dims.length) throw new FlowError(given < rec.dims.length ? 'errMissingSubscript' : 'errNotArray', { name: rec.name });
    let pos = 0;
    for (let d = 0; d < given; d++) {
      const i = yield* this.ev(d === 0 ? node.index : node.index2);
      if (i.t !== 'Integer') throw new FlowError('errSubscriptTypeMismatch');
      const k = i.v - rec.dims[d].lo;
      if (k < 0 || k >= rec.dims[d].n) throw new FlowError('errBadSubscript', { index: i.v, name: rec.name });
      pos = pos * rec.dims[d].n + k;
    }
    return pos;
  }

  *ev(node) {
    switch (node.k) {
      case 'lit': return val(node.type, node.value);
      case 'paren': return yield* this.ev(node.e);
      case 'field': {
        const base = yield* this.ev(node.e);
        if (!base.rec) throw new FlowError('errNotRecord');
        const def = this.types.get(base.t.toLowerCase());
        const f = def.fields.find(x => x.name.toLowerCase() === node.name.toLowerCase());
        if (!f) throw new FlowError('errFieldUndefined', { name: node.name, type: base.t });
        const x = base.v[f.name];
        if (!x) throw new FlowError('errVariableUninitialized', { name: node.name });
        return x;
      }
      case 'var': {
        if (!node.index && !this.currentFrame.vars.has(node.name.toLowerCase())) {
          const m = this.enumMembers.get(node.name.toLowerCase());
          if (m) return { t: m.type, v: m.index, e: m.name };
        }
        const rec = this.lookup(node.name);
        if (node.index) {
          if (!rec.array) throw new FlowError('errNotArray', { name: rec.name });
          const i = yield* this.subscript(node, rec);
          const x = rec.items[i];
          if (!x) throw new FlowError('errVariableUninitialized', { name: `${rec.name}[${i}]` });
          return x;
        }
        if (rec.array) throw new FlowError('errMissingSubscript', { name: rec.name });
        if (!rec.value) throw new FlowError('errVariableUninitialized', { name: rec.name });
        return rec.value;
      }
      case 'un': {
        const x = yield* this.ev(node.e);
        if (node.op === '-') {
          if (!isNum(x)) throw new FlowError('errNegateTypeMismatch');
          return x.t === 'Integer' ? makeInt(-x.v) : makeReal(-x.v);
        }
        if (x.t !== 'Boolean') throw new FlowError('errNotTypeMismatch');
        return val('Boolean', !x.v);
      }
      case 'bin': return yield* this.binary(node);
      case 'value': return node.v;
      case 'call': {
        const r = yield* this.callFunction(node, true);
        return r;
      }
      default:
        throw new FlowError('errSyntaxUnexpected', { token: node.k });
    }
  }

  *binary(node) {
    const { op } = node;
    if (op === '&&' || op === '||') {
      const l = yield* this.ev(node.l);
      if (l.t !== 'Boolean') throw new FlowError('errBooleanMismatch');
      if (op === '&&' && !l.v) return l;
      if (op === '||' && l.v) return l;
      const r = yield* this.ev(node.r);
      if (r.t !== 'Boolean') throw new FlowError('errBooleanMismatch');
      return r;
    }
    const l = yield* this.ev(node.l);
    const r = yield* this.ev(node.r);
    switch (op) {
      case '&': return val('String', formatValue(l) + formatValue(r));
      case '+':
        if (isText(l) || isText(r)) {
          if (l.t === 'Boolean' || r.t === 'Boolean') throw new FlowError('errMathMismatch');
          return val('String', formatValue(l) + formatValue(r));
        }
      // falls through
      case '-': case '*': case '/': case '%': case '^': case 'div': {
        if (!isNum(l) || !isNum(r)) throw new FlowError('errMathMismatch');
        const ints = l.t === 'Integer' && r.t === 'Integer';
        switch (op) {
          case '+': return ints ? makeInt(l.v + r.v) : makeReal(l.v + r.v);
          case '-': return ints ? makeInt(l.v - r.v) : makeReal(l.v - r.v);
          case '*': return ints ? makeInt(l.v * r.v) : makeReal(l.v * r.v);
          case '/':
            if (r.v === 0) throw new FlowError('errDivideByZero');
            return makeReal(l.v / r.v);
          case 'div':
            if (r.v === 0) throw new FlowError('errDivideByZero');
            return makeInt(Math.trunc(l.v / r.v));
          case '%':
            if (r.v === 0) throw new FlowError('errModulusByZero');
            return ints ? makeInt(l.v % r.v) : makeReal(l.v % r.v);
          case '^': {
            const p = Math.pow(l.v, r.v);
            if (Number.isNaN(p)) throw new FlowError('errIllegalValue', { value: `${formatValue(l)}^${formatValue(r)}`, type: 'Real' });
            return ints && r.v >= 0 ? makeInt(p) : makeReal(p);
          }
        }
        break;
      }
      case '==': case '!=': {
        const same = (isNum(l) && isNum(r)) || l.t === r.t || (isText(l) && isText(r));
        if (!same) throw new FlowError('errEqualityTypeMismatch');
        const eq = l.v === r.v;
        return val('Boolean', op === '==' ? eq : !eq);
      }
      default: {
        const ok = (isNum(l) && isNum(r)) || (isText(l) && isText(r)) || (l.t === r.t && this.isEnumType(l.t));
        if (!ok) throw new FlowError('errCompareMismatch');
        const a = l.v, b = r.v;
        const res = op === '<' ? a < b : op === '<=' ? a <= b : op === '>' ? a > b : a >= b;
        return val('Boolean', res);
      }
    }
    throw new FlowError('errSyntaxUnexpected', { token: op });
  }

  *callFunction(node, needValue) {
    const lower = node.name.toLowerCase();
    if (BUILTINS[lower]) return yield* this.builtin(lower, node);
    const func = findFunction(this.program, node.name);
    if (!func) throw new FlowError('errFunctionUndefined', { name: node.name });
    if (node.args.length !== func.params.length) {
      throw new FlowError('errArgumentCountMismatch', { name: func.name, expected: func.params.length, got: node.args.length });
    }
    const args = [];
    for (let i = 0; i < func.params.length; i++) {
      const p = func.params[i];
      const a = node.args[i];
      if (p.array) {
        // Arrays are passed by reference.
        if (a.k !== 'var' || a.index) throw new FlowError('errArgumentTypeMismatch', { name: func.name, index: i + 1 });
        const rec = this.lookup(a.name);
        if (!rec.array || rec.type !== p.type || rec.dims.length !== (p.dims === 2 ? 2 : 1)) throw new FlowError('errArgumentTypeMismatch', { name: func.name, index: i + 1 });
        args.push(rec);
      } else if (p.byref) {
        // By reference: the callee works on the caller's variable (or array element).
        if (a.k !== 'var') throw new FlowError('errArgumentTypeMismatch', { name: func.name, index: i + 1 });
        const rec = this.lookup(a.name);
        if (rec.constant) throw new FlowError('errAssignConstant', { name: rec.name });
        let target = rec;
        if (a.index) {
          if (!rec.array) throw new FlowError('errNotArray', { name: rec.name });
          const pos = yield* this.subscript(a, rec);
          target = {
            name: p.name, type: rec.type, array: false, param: true,
            get value() { return rec.items[pos]; },
            set value(v) { rec.items[pos] = v; },
          };
        } else if (rec.array) {
          throw new FlowError('errMissingSubscript', { name: rec.name });
        }
        if (target.type !== p.type) throw new FlowError('errArgumentTypeMismatch', { name: func.name, index: i + 1 });
        args.push(target);
      } else {
        const v = this.cloneValue(coerce(yield* this.ev(a), p.type));
        if (!v) throw new FlowError('errArgumentTypeMismatch', { name: func.name, index: i + 1 });
        args.push(v);
      }
    }
    const result = yield* this.invoke(func, args);
    if (needValue && !result) throw new FlowError('errFunctionReturnsNoValue', { name: func.name });
    return result;
  }

  *builtin(lower, node) {
    const def = BUILTINS[lower];
    if (node.args.length !== def.args.length) {
      throw new FlowError('errArgumentCountMismatch', { name: def.name, expected: def.args.length, got: node.args.length });
    }
    if (lower === 'size') {
      const a = node.args[0];
      if (a.k !== 'var' || a.index) throw new FlowError('errNotArray', { name: def.name });
      const rec = this.lookup(a.name);
      if (!rec.array) throw new FlowError('errNotArray', { name: rec.name });
      return makeInt(rec.items.length);
    }
    if (lower === 'eof') {
      if (!this.file) throw new FlowError('errFileNotOpen');
      if (this.file.mode !== 'read') throw new FlowError('errInvalidFileMode');
      return val('Boolean', this.file.pos >= this.file.lines.length);
    }
    const args = [];
    for (let i = 0; i < node.args.length; i++) {
      const v = yield* this.ev(node.args[i]);
      const want = def.args[i];
      const ok = want === 'Any' || (want === 'Number' ? isNum(v) : want === 'String' ? isText(v) : v.t === want);
      if (!ok) throw new FlowError('errArgumentTypeMismatch', { name: def.name, index: i + 1 });
      args.push(v);
    }
    const [a, b] = args;
    const illegal = () => new FlowError('errIllegalValue', { value: formatValue(a), type: a.t });
    switch (lower) {
      case 'abs': return a.t === 'Integer' ? makeInt(Math.abs(a.v)) : makeReal(Math.abs(a.v));
      case 'arccos': if (a.v < -1 || a.v > 1) throw illegal(); return makeReal(Math.acos(a.v));
      case 'arcsin': if (a.v < -1 || a.v > 1) throw illegal(); return makeReal(Math.asin(a.v));
      case 'arctan': return makeReal(Math.atan(a.v));
      case 'char':
        if (b.v < 0 || b.v >= a.v.length) throw new FlowError('errBadSubscript', { index: b.v, name: def.name });
        return val('String', a.v[b.v]);
      case 'cos': return makeReal(Math.cos(a.v));
      case 'int': return makeInt(Math.trunc(a.v));
      case 'lcase': return val(a.t, a.v.toLowerCase());
      case 'ucase': return val(a.t, a.v.toUpperCase());
      case 'left':
        if (b.v < 0 || b.v > a.v.length) throw new FlowError('errIllegalValue', { value: formatValue(b), type: 'Integer' });
        return val('String', a.v.slice(0, b.v));
      case 'right':
        if (b.v < 0 || b.v > a.v.length) throw new FlowError('errIllegalValue', { value: formatValue(b), type: 'Integer' });
        return val('String', a.v.slice(a.v.length - b.v));
      case 'mid': {
        const c = args[2];
        if (b.v < 1 || c.v < 0 || b.v - 1 + c.v > a.v.length) throw new FlowError('errIllegalValue', { value: `${b.v}, ${c.v}`, type: 'Integer' });
        return val('String', a.v.substr(b.v - 1, c.v));
      }
      case 'rand': if (a.v <= 0) throw illegal(); return makeReal(Math.random() * a.v);
      case 'len': return makeInt(a.v.length);
      case 'log': if (a.v <= 0) throw illegal(); return makeReal(Math.log(a.v));
      case 'log10': if (a.v <= 0) throw illegal(); return makeReal(Math.log10(a.v));
      case 'random': if (a.v <= 0) throw illegal(); return makeInt(Math.floor(Math.random() * a.v));
      case 'sgn': return makeInt(Math.sign(a.v));
      case 'sin': return makeReal(Math.sin(a.v));
      case 'sqrt': if (a.v < 0) throw illegal(); return makeReal(Math.sqrt(a.v));
      case 'tan': return makeReal(Math.tan(a.v));
      case 'tochar': if (a.v < 0 || a.v > 0x10ffff) throw illegal(); return val('String', String.fromCodePoint(a.v));
      case 'tocode': if (!a.v.length) throw illegal(); return makeInt(a.v.codePointAt(0));
      case 'tofixed': if (b.v < 0 || b.v > 100) throw illegal(); return val('String', a.v.toFixed(b.v));
      case 'tointeger':
        if (a.t === 'String') return parseInputValue(a.v, 'Integer');
        if (a.t === 'Boolean') throw new FlowError('errArgumentTypeMismatch', { name: def.name, index: 1 });
        return makeInt(Math.trunc(a.v));
      case 'toreal':
        if (a.t === 'String') return parseInputValue(a.v, 'Real');
        if (a.t === 'Boolean') throw new FlowError('errArgumentTypeMismatch', { name: def.name, index: 1 });
        return makeReal(a.v);
      case 'tostring': return val('String', formatValue(a));
    }
    throw new FlowError('errFunctionUndefined', { name: def.name });
  }

  /*
   Values for the trace table. items: [{ func, kind: 'var' | 'expr', text }].
   Each item is read in the most recent activation of its function; results are
   { state: 'ok', text } | { state: 'uninit' } | { state: 'absent' } | { state: 'error' }.
   Traced expressions never call program functions (checked when they are chosen),
   so evaluating them cannot yield or change the program's state.
  */
  traceValues(items) {
    return items.map(item => {
      const frame = [...this.frames].reverse().find(f => f.func.name.toLowerCase() === item.func.toLowerCase());
      if (!frame) return { state: 'absent' };
      if (item.kind === 'var') {
        const rec = frame.vars.get(item.text.toLowerCase());
        if (!rec) return { state: 'absent' };
        if (rec.array) return { state: 'ok', text: `[${rec.items.map(x => (x ? formatValue(x) : '?')).join(', ')}]` };
        return rec.value ? { state: 'ok', text: formatValue(rec.value) } : { state: 'uninit' };
      }
      this.frames.push(frame);
      try {
        const g = this.ev(this.ast(item.text));
        let r = g.next();
        while (!r.done) r = g.next();
        return { state: 'ok', text: formatValue(r.value) };
      } catch (e) {
        if (e instanceof FlowError && e.code === 'errVariableUninitialized') return { state: 'uninit' };
        if (e instanceof FlowError && e.code === 'errVariableUndeclared') return { state: 'absent' };
        return { state: 'error' };
      } finally {
        this.frames.pop();
      }
    });
  }

  // Snapshot of the call stack for the Variables window.
  watch() {
    return this.frames.map(f => ({
      func: f.func.name,
      vars: f.order.map(({ label, rec, param }) => ({
        name: label,
        type: rec.type,
        param: !!param,
        array: rec.array,
        value: rec.array ? null : formatValueOrNull(rec.value),
        items: rec.array ? rec.items.map(formatValueOrNull) : null,
      })),
    }));
  }
}

const formatValueOrNull = v => (v ? formatValue(v) : null);
