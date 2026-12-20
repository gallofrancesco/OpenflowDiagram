// Cambridge-style pseudocode (IGCSE 0478 / A Level 9618) → program model. The inverse of codegen/pseudocode.js.
import { t } from './i18n.js';
import { createProgram, createStatement as S, createFunction, walkStatements } from './model.js';
import { parseExpression, parseCaseValues, parseTarget, isValidIdentifier, splitNames, typeOf, FlowError } from './expr.js';
import { validateProgram } from './interpreter.js';

export class PseudoError extends Error {
  constructor(line, message) {
    super(message);
    this.line = line;
  }
}

const fail = (line, key, params) => { throw new PseudoError(line, t(key, params)); };

const BUILTIN_TYPES = { integer: 'Integer', real: 'Real', string: 'String', boolean: 'Boolean', char: 'Char' };
const UNSUPPORTED = new Set(['class', 'endclass', 'inherits', 'public', 'private', 'define', 'date', 'pointer']);
const UNSUPPORTED_STATEMENTS = new Set(['class', 'endclass', 'inherits', 'public', 'private', 'define']);
const STATEMENT_WORDS = new Set(['declare', 'constant', 'input', 'output', 'if', 'while', 'repeat', 'for', 'case', 'call', 'openfile', 'closefile',
  'readfile', 'writefile', 'seek', 'getrecord', 'putrecord', 'return', 'type', 'procedure', 'function']);

/* ---------- text helpers ---------- */

// Calls visit(i, ch) for every character outside quotes; depth counts open ( and [.
function scan(text, visit) {
  let quote = null, depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (visit(i, c, depth) === true) return i;
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
  }
  return -1;
}

const indexOfTop = (text, token) => scan(text, (i, c, depth) => depth === 0 && text.startsWith(token, i));

function splitTop(text, sep) {
  const parts = [];
  let from = 0;
  scan(text, (i, c, depth) => {
    if (depth === 0 && c === sep) { parts.push(text.slice(from, i)); from = i + 1; }
    return false;
  });
  parts.push(text.slice(from));
  return parts.map(p => p.trim());
}

// True when the opening parenthesis at index 0 closes at the very end of the text.
function wholeParen(text) {
  if (text[0] !== '(' || text[text.length - 1] !== ')') return false;
  let depth = 0, quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i === text.length - 1;
  }
  return false;
}

function stripComment(line) {
  const i = scan(line, (idx, c) => c === '/' && line[idx + 1] === '/');
  return i < 0 ? { code: line, comment: null } : { code: line.slice(0, i), comment: line.slice(i + 2).trim() };
}

const firstWord = text => (/^[A-Za-z_]+/.exec(text) || [''])[0].toLowerCase();

/* ---------- expressions ---------- */

// Pseudocode function names that differ from Openflow's.
function convertExpr(text) {
  let out = '';
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '"' || c === "'") {
      const j = text.indexOf(c, i + 1);
      const end = j < 0 ? text.length : j + 1;
      out += text.slice(i, end);
      i = end;
      continue;
    }
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i));
    if (!m) { out += c; i++; continue; }
    const word = m[0];
    let j = i + word.length;
    let k = j;
    while (text[k] === ' ') k++;
    if (text[k] !== '(') { out += word; i = j; continue; }
    // A call: find the matching parenthesis and convert the arguments first.
    let depth = 0, end = -1, quote = null;
    for (let p = k; p < text.length; p++) {
      const ch = text[p];
      if (quote) { if (ch === quote) quote = null; continue; }
      if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '(') depth++;
      else if (ch === ')' && --depth === 0) { end = p; break; }
    }
    if (end < 0) { out += text.slice(i); break; }
    const inner = text.slice(k + 1, end).trim();
    const args = inner ? splitTop(inner, ',').map(convertExpr) : [];
    const name = word.toLowerCase();
    let call;
    switch (name) {
      case 'length': call = `Len(${args.join(', ')})`; break;
      case 'int': call = `ToInteger(${args.join(', ')})`; break; // also converts text, as INT("17") does
      case 'chr': call = `ToChar(${args.join(', ')})`; break;
      case 'asc': call = `ToCode(${args.join(', ')})`; break;
      case 'eof': call = 'EOF()'; break;
      case 'round': call = args.length === 2 ? `ToReal(ToFixed(${args[0]}, ${args[1]}))` : `ToInteger(ToFixed(${args[0]}, 0))`; break;
      default: call = `${word}(${args.join(', ')})`;
    }
    out += call;
    i = end + 1;
  }
  return out;
}

function expr(line, text) {
  const converted = convertExpr(text.trim());
  if (!converted) fail(line, 'psErrEmptyExpr');
  try {
    parseExpression(converted);
  } catch (e) {
    if (e instanceof FlowError) fail(line, 'psErrExpression', { text: text.trim(), detail: t(e.code, e.params) });
    throw e;
  }
  return converted;
}

function target(line, text) {
  const converted = expr(line, text);
  try {
    parseTarget(converted);
  } catch (e) {
    if (e instanceof FlowError) fail(line, 'psErrTarget', { text: text.trim() });
    throw e;
  }
  return converted;
}

/* ---------- parser ---------- */

class PseudoParser {
  constructor(text, options) {
    this.options = options;
    this.userTypes = []; // TYPE blocks read by the main pass
    this.knownTypes = []; // all TYPE blocks, found by a first pass, so a type may be used before its definition
    this.stmtLine = new Map(); // statement id → source line
    this.lines = [];
    text.split(/\r?\n/).forEach((raw, i) => {
      const { code, comment } = stripComment(raw);
      const trimmed = code.trim();
      if (trimmed) this.lines.push({ n: i + 1, text: trimmed });
      else if (comment !== null) this.lines.push({ n: i + 1, comment });
    });
    this.pos = 0;
  }

  peek() { return this.lines[this.pos]; }

  // A line that is only a comment becomes a Comment shape; consecutive ones are merged.
  take() { return this.lines[this.pos++]; }

  typeName(line, name) {
    const lower = name.trim().toLowerCase();
    if (BUILTIN_TYPES[lower]) return BUILTIN_TYPES[lower];
    const user = [...this.userTypes, ...this.knownTypes].find(u => u.name.toLowerCase() === lower);
    if (user) return user.name;
    if (UNSUPPORTED.has(lower)) fail(line, 'psErrUnsupported', { text: name.trim() });
    return fail(line, 'psErrType', { name: name.trim() });
  }

  remember(stmt, line) {
    this.stmtLine.set(stmt.id, line);
    return stmt;
  }

  // Parses statements until a line for which stop(line) is true (not consumed).
  block(stop) {
    const out = [];
    for (;;) {
      const ln = this.peek();
      if (!ln) return out;
      if (ln.comment !== undefined) {
        this.take();
        const last = out[out.length - 1];
        if (last && last.kind === 'comment' && this.stmtLine.get(last.id) === ln.n - 1 && last.text !== undefined) {
          last.text += `\n${ln.comment}`;
          this.stmtLine.set(last.id, ln.n);
        } else if (!this.isMainMarker(ln.comment)) out.push(this.remember(S('comment', { text: ln.comment }), ln.n));
        continue;
      }
      if (stop(ln)) return out;
      const s = this.statement();
      if (s) out.push(s);
    }
  }

  isMainMarker(text) {
    return ['Programma principale', 'Main program', 'Main'].includes(text);
  }

  statement() {
    const ln = this.take();
    const { n, text } = ln;
    const word = firstWord(text);
    const rest = text.slice(word.length).trim();
    if (UNSUPPORTED_STATEMENTS.has(word)) fail(n, 'psErrUnsupported', { text: word.toUpperCase() });
    switch (word) {
      case 'declare': return this.declare(n, rest);
      case 'constant': {
        const m = /^([A-Za-z_]\w*)\s*(?:=|←|<-)\s*(.+)$/.exec(rest);
        if (!m) fail(n, 'psErrConstant');
        return this.remember(S('constant', { name: m[1], value: expr(n, m[2]) }), n);
      }
      case 'input': return this.remember(S('input', { variable: target(n, rest) }), n);
      case 'output': return this.output(n, rest);
      case 'if': return this.ifStatement(n, rest);
      case 'while': {
        const cond = rest.replace(/\s+DO$/i, '');
        const s = this.remember(S('while', { expression: expr(n, cond) }), n);
        s.body = this.block(l => firstWord(l.text) === 'endwhile');
        this.expectEnd('endwhile', 'ENDWHILE', n);
        return s;
      }
      case 'repeat': {
        const s = this.remember(S('do', {}), n);
        s.body = this.block(l => firstWord(l.text) === 'until');
        const end = this.expectEnd('until', 'UNTIL', n);
        s.expression = this.negate(end.n, end.text.slice(5).trim());
        return s;
      }
      case 'for': return this.forStatement(n, rest);
      case 'case': return this.caseStatement(n, rest);
      case 'call': {
        const body = /^[A-Za-z_]\w*$/.test(rest) ? `${rest}()` : rest;
        const converted = expr(n, body);
        if (parseExpression(converted).k !== 'call') fail(n, 'psErrCall');
        return this.remember(S('call', { expression: converted }), n);
      }
      case 'openfile': {
        const m = /^(.+?)\s+FOR\s+(READ|WRITE|APPEND|RANDOM)$/i.exec(rest);
        if (!m) fail(n, 'psErrOpenFile');
        return this.remember(S('open', { expression: expr(n, m[1]), mode: m[2].toLowerCase() }), n);
      }
      case 'closefile': return this.remember(S('close'), n);
      case 'readfile': return this.remember(S('read', { variable: target(n, this.fileArgs(n, rest, 'READFILE')[1]) }), n);
      case 'writefile': return this.remember(S('write', { expression: expr(n, this.fileArgs(n, rest, 'WRITEFILE')[1]) }), n);
      case 'seek': return this.remember(S('seek', { expression: expr(n, this.fileArgs(n, rest, 'SEEK')[1]) }), n);
      case 'getrecord': return this.remember(S('getrecord', { variable: target(n, this.fileArgs(n, rest, 'GETRECORD')[1]) }), n);
      case 'putrecord': return this.remember(S('putrecord', { variable: target(n, this.fileArgs(n, rest, 'PUTRECORD')[1]) }), n);
      case 'return': return this.remember(S('return', { expression: rest ? expr(n, rest) : '' }), n);
      case 'type': case 'procedure': case 'function': return fail(n, 'psErrNested', { text: word.toUpperCase() });
      case 'else': case 'endif': case 'endwhile': case 'until': case 'next': case 'endcase': case 'otherwise': case 'endtype': case 'endprocedure': case 'endfunction':
        return fail(n, 'psErrUnexpected', { text: word.toUpperCase() });
      default: break;
    }
    // Assignment: target ← expression (ASCII <- accepted)
    let at = indexOfTop(text, '←');
    let width = 1;
    if (at < 0) { at = indexOfTop(text, '<-'); width = 2; }
    if (at < 0) fail(n, 'psErrStatement', { text });
    return this.remember(S('assign', { variable: target(n, text.slice(0, at)), expression: expr(n, text.slice(at + width)) }), n);
  }

  // "UNTIL cond": Openflow repeats while its condition is true, so the condition is negated (NOT NOT x → x).
  negate(n, cond) {
    const text = cond.trim();
    const m = /^NOT\s+(.+)$/i.exec(text);
    if (m) {
      const inner = m[1].trim();
      if (wholeParen(inner)) return expr(n, inner.slice(1, -1));
      if (/^[\w.[\]]+$/.test(inner)) return expr(n, inner);
    }
    return expr(n, `NOT (${text})`);
  }

  expectEnd(word, label, openLine) {
    const ln = this.peek();
    if (!ln || firstWord(ln.text) !== word) fail(openLine, 'psErrUnclosed', { expected: label, line: openLine });
    return this.take();
  }

  fileArgs(n, rest, example) {
    const parts = splitTop(rest, ',');
    if (parts.length < 2) fail(n, 'psErrFileArgs', { example });
    return [parts[0], parts.slice(1).join(',')];
  }

  declare(n, rest) {
    const colon = indexOfTop(rest, ':');
    if (colon < 0) fail(n, 'psErrDeclare');
    const names = rest.slice(0, colon).trim();
    const typeText = rest.slice(colon + 1).trim();
    if (!names || !typeText) fail(n, 'psErrDeclare');
    for (const name of splitNames(names)) if (!isValidIdentifier(name)) fail(n, 'psErrName', { name });
    const arr = /^ARRAY\s*\[(.*)\]\s*OF\s+(.+)$/i.exec(typeText);
    if (arr) {
      const dims = splitTop(arr[1], ',').map(d => {
        const bounds = splitTop(d, ':');
        if (bounds.length !== 2) fail(n, 'psErrBounds');
        return [expr(n, bounds[0]), expr(n, bounds[1])];
      });
      if (dims.length > 2) fail(n, 'psErrDims');
      return this.remember(S('declare', {
        names: splitNames(names).join(', '), type: this.typeName(n, arr[2]), array: true,
        lower: dims[0][0], upper: dims[0][1], lower2: dims[1]?.[0] ?? '', upper2: dims[1]?.[1] ?? '',
      }), n);
    }
    if (/^ARRAY\b/i.test(typeText)) fail(n, 'psErrBounds');
    return this.remember(S('declare', { names: splitNames(names).join(', '), type: this.typeName(n, typeText) }), n);
  }

  output(n, rest) {
    const pieces = splitTop(rest, ',');
    if (!rest.trim()) fail(n, 'psErrEmptyExpr');
    // Pieces joined with & need parentheses when they hold a comparison or a logical operator.
    const needsParens = p => {
      let flat = '';
      scan(p, (i, c, depth) => { if (depth === 0) flat += c; return false; });
      return /[=<>]|\b(and|or|not)\b/i.test(flat);
    };
    const text = pieces.length === 1 ? pieces[0] : pieces.map(p => (needsParens(p) ? `(${p})` : p)).join(' & ');
    return this.remember(S('output', { expression: expr(n, text) }), n);
  }

  ifStatement(n, rest) {
    let cond;
    const m = /^(.+?)\s+THEN$/i.exec(rest);
    if (m) cond = m[1];
    else {
      const next = this.peek();
      if (!next || next.text.toUpperCase() !== 'THEN') fail(n, 'psErrThen');
      this.take();
      cond = rest;
    }
    const s = this.remember(S('if', { expression: expr(n, cond) }), n);
    s.then = this.block(l => ['else', 'endif'].includes(firstWord(l.text)));
    if (this.peek() && firstWord(this.peek().text) === 'else') {
      this.take();
      s.else = this.block(l => firstWord(l.text) === 'endif');
    }
    this.expectEnd('endif', 'ENDIF', n);
    return s;
  }

  forStatement(n, rest) {
    const m = /^(.+?)\s*(?:←|<-)\s*(.+?)\s+TO\s+(.+?)(?:\s+STEP\s+(.+))?$/i.exec(rest);
    if (!m) fail(n, 'psErrFor');
    let step = '1', direction = 'inc';
    if (m[4]) {
      const raw = m[4].trim();
      if (raw.startsWith('-')) {
        direction = 'dec';
        const body = raw.slice(1).trim();
        step = expr(n, /^\((.*)\)$/.test(body) ? body.slice(1, -1) : body);
      } else step = expr(n, raw);
    }
    const s = this.remember(S('for', { variable: target(n, m[1]), start: expr(n, m[2]), end: expr(n, m[3]), direction, step }), n);
    s.body = this.block(l => firstWord(l.text) === 'next');
    const end = this.expectEnd('next', 'NEXT', n);
    const named = end.text.slice(4).trim();
    if (named && named.toLowerCase() !== m[1].trim().toLowerCase()) fail(end.n, 'psErrNext', { expected: m[1].trim() });
    return s;
  }

  caseStatement(n, rest) {
    const m = /^OF\s+(.+)$/i.exec(rest);
    if (!m) fail(n, 'psErrCase');
    const s = this.remember(S('case', { expression: expr(n, m[1]), branches: [], otherwise: [] }), n);
    const isLabel = l => {
      if (l.comment !== undefined) return false;
      const w = firstWord(l.text);
      if (w === 'otherwise' || w === 'endcase') return true;
      if (STATEMENT_WORDS.has(w)) return false;
      if (indexOfTop(l.text, '←') >= 0 || indexOfTop(l.text, '<-') >= 0) return false;
      return indexOfTop(l.text, ':') >= 0;
    };
    for (;;) {
      const ln = this.peek();
      if (!ln) fail(n, 'psErrUnclosed', { expected: 'ENDCASE', line: n });
      if (ln.comment !== undefined) { this.take(); continue; }
      const w = firstWord(ln.text);
      if (w === 'endcase') { this.take(); break; }
      if (!isLabel(ln)) fail(ln.n, 'psErrCaseLabel');
      this.take();
      const colon = indexOfTop(ln.text, ':');
      const label = ln.text.slice(0, colon).trim();
      const after = ln.text.slice(colon + 1).trim();
      // A statement may follow the colon on the same line.
      if (after) this.lines.splice(this.pos, 0, { n: ln.n, text: after });
      const body = this.block(l => isLabel(l));
      if (w === 'otherwise' && /^otherwise$/i.test(label)) { s.otherwise = body; continue; }
      try {
        for (const v of parseCaseValues(label)) {
          parseExpression(convertExpr(v.from));
          if (v.to !== null) parseExpression(convertExpr(v.to));
        }
      } catch (e) {
        if (e instanceof FlowError) fail(ln.n, 'psErrExpression', { text: label, detail: t(e.code, e.params) });
        throw e;
      }
      s.branches.push({ values: convertExpr(label), body });
    }
    if (!s.branches.length) fail(n, 'psErrCase');
    return s;
  }

  /* top level: types, procedures, functions and the main program */

  typeDefinition(n, rest) {
    const m = /^([A-Za-z_]\w*)\s*(?:=\s*(.*))?$/.exec(rest);
    if (!m) fail(n, 'psErrTypeDef');
    const name = m[1];
    if (m[2] !== undefined) {
      const def = m[2].trim();
      const list = /^\((.*)\)$/.exec(def);
      if (!list) fail(n, 'psErrUnsupported', { text: def.startsWith('^') ? `TYPE ${name} = ${def}` : `TYPE ${name} = ${def.split(/\s+/).slice(0, 2).join(' ')}` });
      const values = splitNames(list[1]);
      if (!values.length || values.some(v => !isValidIdentifier(v))) fail(n, 'psErrEnum');
      this.userTypes.push({ name, kind: 'enum', values });
      return;
    }
    const fields = [];
    for (;;) {
      const ln = this.take();
      if (!ln) fail(n, 'psErrUnclosed', { expected: 'ENDTYPE', line: n });
      if (ln.comment !== undefined) continue;
      const w = firstWord(ln.text);
      if (w === 'endtype') break;
      const d = /^DECLARE\s+([A-Za-z_]\w*)\s*:\s*(.+)$/i.exec(ln.text);
      if (!d) fail(ln.n, 'psErrField');
      if (/^ARRAY/i.test(d[2])) fail(ln.n, 'psErrUnsupported', { text: 'ARRAY in TYPE' });
      fields.push({ name: d[1], type: this.typeName(ln.n, d[2]) });
    }
    if (!fields.length) fail(n, 'psErrTypeEmpty', { name });
    this.userTypes.push({ name, kind: 'record', fields });
  }

  parameters(n, text) {
    const params = [];
    if (!text.trim()) return params;
    let byref = false;
    for (const part of splitTop(text, ',')) {
      let p = part.trim();
      const mode = /^(BYVAL|BYREF)\s+/i.exec(p);
      if (mode) { byref = mode[1].toUpperCase() === 'BYREF'; p = p.slice(mode[0].length); }
      const m = /^([A-Za-z_]\w*)\s*:\s*(.+)$/.exec(p);
      if (!m) fail(n, 'psErrParam', { text: part.trim() });
      const arr = /^ARRAY\s*(?:\[(.*)\])?\s*OF\s+(.+)$/i.exec(m[2].trim());
      params.push({
        name: m[1], type: this.typeName(n, arr ? arr[2] : m[2]), array: !!arr,
        ...(arr && arr[1] && splitTop(arr[1], ',').length === 2 ? { dims: 2 } : {}),
        byref: byref && !arr,
      });
    }
    return params;
  }

  routine(n, kind, rest) {
    const m = /^([A-Za-z_]\w*)\s*(?:\((.*)\))?\s*(?:RETURNS\s+(\S+))?$/i.exec(rest);
    if (!m) fail(n, 'psErrRoutine', { kind: kind.toUpperCase() });
    const isFn = kind === 'function';
    if (isFn && !m[3]) fail(n, 'psErrReturns');
    if (!isFn && m[3]) fail(n, 'psErrProcedureReturns');
    const f = createFunction(m[1], { type: isFn ? this.typeName(n, m[3]) : 'None', params: this.parameters(n, m[2] || '') });
    const endWord = `end${kind}`;
    f.body = this.block(l => firstWord(l.text) === endWord);
    this.expectEnd(endWord, endWord.toUpperCase(), n);
    return f;
  }

  program() {
    const program = createProgram();
    const main = program.functions[0];
    const mainBody = [];
    const functions = [];
    const topLevel = l => ['type', 'procedure', 'function'].includes(firstWord(l.text));
    while (this.peek()) {
      const ln = this.peek();
      if (ln.comment === undefined && topLevel(ln)) {
        this.take();
        const word = firstWord(ln.text);
        const rest = ln.text.slice(word.length).trim();
        if (word === 'type') this.typeDefinition(ln.n, rest);
        else functions.push(this.routine(ln.n, word, rest));
      } else {
        mainBody.push(...this.block(topLevel));
      }
    }
    // The names of user types are known only after TYPE blocks are read, and a declaration may precede its TYPE:
    // types are collected first by a light pre-pass in parsePseudocode.
    main.body = mainBody;
    program.functions.push(...functions);
    program.types = this.userTypes;
    return program;
  }
}

/* ---------- semantic notes ---------- */

// Guesses the type of a variable that is only ever read with INPUT: a number if the program does arithmetic with it.
function inputType(name, f, known) {
  const texts = [];
  for (const st of walkStatements(f.body)) {
    for (const key of ['expression', 'start', 'end', 'step', 'upper', 'lower', 'values']) if (typeof st[key] === 'string') texts.push(st[key]);
    if (st.kind === 'assign' && typeof st.variable === 'string') texts.push(st.variable);
  }
  const v = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const numericName = other => /^\d/.test(other) || ['integer', 'real'].includes((known.get(other.toLowerCase())?.type || '').toLowerCase());
  for (const text of texts) {
    if (new RegExp(`\\b${v}\\b\\s*([-*/^%]|<=?|>=?)|([-*/^%]|<=?|>=?)\\s*\\b${v}\\b|\\b(mod|div)\\b[^"]*\\b${v}\\b|\\b${v}\\b\\s*\\b(mod|div)\\b`, 'i').test(text)) return 'Integer';
    if (new RegExp(`\\[[^\\]]*\\b${v}\\b[^\\]]*\\]`).test(text)) return 'Integer';
    for (const m of text.matchAll(new RegExp(`(\\w+)\\s*[+=]\\s*\\b${v}\\b|\\b${v}\\b\\s*[+=]\\s*(-?\\w+)`, 'gi'))) {
      if (numericName(m[1] || m[2] || '')) return 'Integer';
    }
  }
  return 'String';
}

// Variables used but never declared: declared automatically (type inferred from the first assignment) or reported.
function checkDeclarations(program, parser, options, warnings) {
  const types = program.types;
  const baseName = text => (/^[A-Za-z_]\w*/.exec(text.trim()) || [''])[0];
  for (const f of program.functions) {
    const known = new Map(); // lowercase name → {name, type, array}
    for (const p of f.params) known.set(p.name.toLowerCase(), { name: p.name, type: p.type, array: p.array });
    for (const d of types) if (d.kind === 'enum') for (const v of d.values) known.set(v.toLowerCase(), { name: v, type: d.name, array: false });
    const additions = [];
    const scope = {
      lookup: name => known.get(name.toLowerCase()) || null,
      func: name => program.functions.find(x => x.name.toLowerCase() === name.toLowerCase()) || null,
      enumType: name => types.find(d => d.kind === 'enum' && d.values.some(v => v.toLowerCase() === name.toLowerCase()))?.name,
      fieldType: (tn, field) => types.find(d => d.name === tn)?.fields?.find(x => x.name.toLowerCase() === field.toLowerCase())?.type,
    };
    const declare = (name, type, line) => {
      known.set(name.toLowerCase(), { name, type, array: false });
      const d = S('declare', { names: name, type });
      parser.stmtLine.set(d.id, line);
      additions.push(d);
      warnings.push({ line, message: t('psWarnAutoDeclared', { name, type }) });
    };
    const see = (stmt, lineOf) => {
      const line = lineOf(stmt);
      const use = (text, hint) => {
        const name = baseName(text);
        if (!name || known.has(name.toLowerCase())) return;
        if (!options.autoDeclare || /[[.]/.test(text.trim())) {
          warnings.push({ line, message: t('psWarnUndeclared', { name }) });
          return;
        }
        declare(name, hint || 'Integer', line);
      };
      switch (stmt.kind) {
        case 'declare': for (const nm of splitNames(stmt.names)) known.set(nm.toLowerCase(), { name: nm, type: stmt.type, array: stmt.array }); break;
        case 'constant': {
          const ast = parseExpression(stmt.value);
          known.set(stmt.name.toLowerCase(), { name: stmt.name, type: typeOf(ast, scope), array: false });
          break;
        }
        case 'assign': {
          let type = null;
          try { type = typeOf(parseExpression(stmt.expression), scope); } catch { /* reported at run time */ }
          use(stmt.variable, type);
          break;
        }
        case 'input': case 'read': use(stmt.variable, inputType(baseName(stmt.variable), f, known)); break;
        case 'for': use(stmt.variable, 'Integer'); break;
        default: break;
      }
    };
    const walk = list => {
      for (const s of list) {
        see(s, st => parser.stmtLine.get(st.id) ?? 0);
        if (s.kind === 'if') { walk(s.then); walk(s.else); } else if (s.kind === 'case') { s.branches.forEach(b => walk(b.body)); walk(s.otherwise); } else if (s.body) walk(s.body);
      }
    };
    walk(f.body);
    f.body.unshift(...additions);
    // LENGTH(x) is Len(x) for text but Size(x) for an array.
    const arrays = [...known.values()].filter(v => v.array).map(v => v.name);
    for (const d of f.body.flatMap(x => (x.kind === 'declare' && x.array ? splitNames(x.names) : []))) if (!arrays.includes(d)) arrays.push(d);
    if (arrays.length) {
      const re = new RegExp(`\\bLen\\(\\s*(${arrays.map(a => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\s*\\)`, 'gi');
      const fix = text => (typeof text === 'string' ? text.replace(re, 'Size($1)') : text);
      for (const st of walkStatements(f.body)) {
        for (const key of ['expression', 'variable', 'start', 'end', 'step', 'value', 'lower', 'upper']) if (key in st) st[key] = fix(st[key]);
      }
    }
  }
}

/*
 Parses pseudocode into a program. Throws PseudoError (with the offending line) on a syntax error.
 Returns { program, warnings: [{line, message}] }. options.autoDeclare adds a DECLARE for variables used without one.
*/
export function parsePseudocode(text, options = {}) {
  const opts = { autoDeclare: true, ...options };
  const parser = new PseudoParser(text, opts);
  // User types may be used before their TYPE block (and inside functions), so read the TYPE blocks first.
  const typeParser = new PseudoParser(text, opts);
  for (let i = 0; i < typeParser.lines.length; i++) {
    const ln = typeParser.lines[i];
    if (ln.comment === undefined && firstWord(ln.text) === 'type') {
      typeParser.pos = i + 1;
      typeParser.typeDefinition(ln.n, ln.text.slice(4).trim());
    }
  }
  parser.knownTypes = typeParser.userTypes;
  const program = parser.program();
  const warnings = [];
  checkDeclarations(program, parser, opts, warnings);
  try {
    validateProgram(program);
  } catch (e) {
    if (e instanceof FlowError) warnings.push({ line: e.stmtId != null ? parser.stmtLine.get(e.stmtId) ?? null : null, message: t(e.code, e.params) });
    else throw e;
  }
  warnings.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  return { program, warnings };
}
