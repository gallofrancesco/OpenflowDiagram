import { Generator, quote, startKey, endKey } from './common.js';
import { splitNames } from '../expr.js';

const RESERVED = [
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del',
  'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal',
  'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield', 'print', 'input', 'int', 'float', 'str',
  'bool', 'len', 'list', 'range', 'abs', 'chr', 'ord', 'format', 'open', 'type', 'id', 'max', 'min', 'sum', 'round',
  'math', 'random', 'main', 'fg', 'file', 'next', 'iter', 'map', 'filter', 'dict', 'set',
];

const DEFAULT_VALUE = { Integer: '0', Real: '0.0', String: '""', Boolean: 'False', Char: "''" };
const PY_PREC = { '||': 1, '&&': 2, '!': 3, '==': 4, '!=': 4, '<': 4, '<=': 4, '>': 4, '>=': 4, '&': 6, '+': 6, '-': 6, '*': 7, '/': 7, '%': 7, div: 7, '^': 9 };

export class PythonGenerator extends Generator {
  static key = 'python';
  static label = 'Python';
  static extension = 'py';

  constructor(program, opts = {}) {
    super(program, { ...opts, reserved: RESERVED });
  }

  precOf(node) {
    return PY_PREC[node.op] ?? 8;
  }

  // Python's `not` binds looser than comparisons, so it needs parentheses inside them.
  wrap(child, rendered, parentPrec, rightSide) {
    if (child.k === 'un' && child.op === '!' && parentPrec > PY_PREC['!']) return `(${rendered})`;
    return super.wrap(child, rendered, parentPrec, rightSide);
  }

  program_() {
    const [main, ...others] = this.program.functions;
    for (const f of others) {
      this.enterFunction(f);
      if (f.params.some(p => p.byref && !p.array)) this.emit('# BYREF parameters are passed by value in Python', null, 0);
      const params = f.params.map(p => this.varName(p.name)).join(', ');
      this.emit(`def ${this.funcName(f.name)}(${params}):`, startKey(f), 0);
      const start = this.lines.length;
      this.block(f.body, 1);
      if (f.type !== 'None' && f.variable) this.emit(`return ${this.varName(f.variable)}`, endKey(f), 1);
      if (this.lines.length === start) this.emit('pass', endKey(f), 1);
      this.emit('', null, 0);
    }
    this.enterFunction(main);
    this.emit(`# ${this.msg('mainProgram', 'Main')}`, startKey(main), 0);
    this.block(main.body, 0);
  }

  // Python source for the program's user-defined types.
  typeLines() {
    const out = [];
    for (const d of this.program.types || []) {
      if (d.kind === 'enum') {
        this.needs.add('enum');
        out.push(`class ${d.name}(enum.IntEnum):`, ...d.values.map((v, i) => `    ${v} = ${i}`), '');
      } else {
        out.push(`class ${d.name}:`, '    def __init__(self):', ...d.fields.map(f => `        self.${f.name} = ${this.defaultOf(f.type)}`), '');
      }
    }
    return out;
  }

  defaultOf(type) {
    if (this.isRecord(type)) return `${type}()`;
    if (this.isEnum(type)) return `${type}.${this.typeDefs.get(type.toLowerCase()).values[0]}`;
    return DEFAULT_VALUE[type];
  }

  enumRef(m) {
    return `${m.type}.${m.name}`;
  }

  // Text of a value inside a string: enum members show their name.
  textOf(node) {
    const r = this.expr(node);
    const type = this.type(node);
    if (this.isEnum(type)) return `${r}.name`;
    return type === 'String' ? r : `str(${r})`;
  }

  enumName(node, rendered) {
    return this.isEnum(this.type(node)) ? `${rendered}.name` : rendered;
  }

  prelude() {
    const out = [];
    const typeLines = this.typeLines();
    if (this.needs.has('math')) out.push('import math');
    if (this.needs.has('enum')) out.push('import enum');
    if (this.needs.has('copy')) out.push('import copy');
    if (this.needs.has('random')) out.push('import random');
    if (out.length) out.push('');
    out.push(...typeLines);
    if (this.needs.has('file')) {
      out.push(
        'class FgFile:',
        '    def open(self, name, mode):',
        '        self.mode = mode',
        '        if mode == "r":',
        '            with open(name) as f:',
        '                self.lines = f.read().splitlines()',
        '            self.pos = 0',
        '        else:',
        '            self.handle = open(name, mode)',
        '',
        '    def read(self):',
        '        line = self.lines[self.pos]',
        '        self.pos += 1',
        '        return line',
        '',
        '    def eof(self):',
        '        return self.pos >= len(self.lines)',
        '',
        '    def write(self, value):',
        '        self.handle.write(str(value) + "\\n")',
        '',
        '    def close(self):',
        '        if self.mode != "r":',
        '            self.handle.close()',
        '',
        'fg = FgFile()',
        '',
      );
    }
    return out;
  }

  comment(text, id, depth) {
    for (const line of String(text).split('\n')) this.emit(`# ${line}`, id, depth);
  }

  convertInput(source, type) {
    switch (type) {
      case 'Integer': return `int(${source})`;
      case 'Real': return `float(${source})`;
      case 'Boolean': return `${source}.strip().lower() == "true"`;
      case 'Char': return `${source}[0]`;
      default: return this.isEnum(type) ? `${type}[${source}.strip()]` : source;
    }
  }

  statement(s, d) {
    const id = s.id;
    switch (s.kind) {
      case 'declare':
        for (const name of splitNames(s.names)) {
          const init = this.defaultOf(s.type);
          let value = init;
          const fresh = this.isRecord(s.type); // records are objects: every element needs its own
          if (s.array) {
            value = fresh ? `[${init} for _ in range(${this.arrayLen(s.upper)})]` : `[${init}] * ${this.arrayLen(s.upper)}`;
            if (s.lower2.trim()) value = `[[${init}${fresh ? '' : ''}] * ${this.arrayLen(s.upper2)} for _ in range(${this.arrayLen(s.upper)})]`;
            if (s.lower2.trim() && fresh) value = `[[${init} for _ in range(${this.arrayLen(s.upper2)})] for _ in range(${this.arrayLen(s.upper)})]`;
          }
          this.emit(`${this.varName(name)} = ${value}`, id, d);
        }
        break;
      case 'assign': {
        const copy = this.arrayCopy(s);
        const targetType = this.parse(s.variable) ? this.type(this.parse(s.variable)) : null;
        if (copy && this.isRecord(copy.type)) { this.needs.add('copy'); this.emit(`${copy.dst} = copy.deepcopy(${copy.src})`, id, d); }
        else if (copy) this.emit(copy.dims === 2 ? `${copy.dst} = [row[:] for row in ${copy.src}]` : `${copy.dst} = ${copy.src}[:]`, id, d);
        else if (targetType && this.isRecord(targetType)) { this.needs.add('copy'); this.emit(`${this.ex(s.variable)} = copy.deepcopy(${this.ex(s.expression)})`, id, d); }
        else this.emit(`${this.ex(s.variable)} = ${this.ex(s.expression)}`, id, d);
        break;
      }
      case 'input': {
        const t = this.parse(s.variable);
        const type = t ? this.type(t) : 'String';
        this.emit(`${this.ex(s.variable)} = ${this.convertInput('input()', type)}`, id, d);
        break;
      }
      case 'output':
        {
          const e = this.parse(s.expression);
          const text = e ? this.enumName(e, this.expr(e)) : s.expression;
          this.emit(s.newline ? `print(${text})` : `print(${text}, end="")`, id, d);
        }
        break;
      case 'if': this.ifChain(s, d, 'if'); break;
      case 'case': this.ifChain(this.caseToIf(s), d, 'if'); break;
      case 'constant': this.emit(`${this.varName(s.name.trim())} = ${this.ex(s.value)}`, id, d); break;
      case 'while':
        this.emit(`while ${this.ex(s.expression)}:`, id, d);
        this.body(s.body, d + 1, id);
        break;
      case 'do': {
        this.emit('while True:', id, d);
        this.block(s.body, d + 1);
        const c = this.parse(s.expression);
        const cond = c ? (c.k === 'bin' ? `(${this.expr(c)})` : this.expr(c)) : s.expression;
        this.emit(`if not ${cond}:`, id, d + 1);
        this.emit('break', id, d + 2);
        break;
      }
      case 'for': {
        const v = this.ex(s.variable);
        const step = (s.step || '1').trim();
        const inc = s.direction !== 'dec';
        const start = this.ex(s.start);
        const endNode = this.parse(s.end);
        let endStr;
        if (endNode && endNode.k === 'lit' && endNode.type === 'Integer') {
          endStr = String(inc ? endNode.value + 1 : endNode.value - 1);
        } else {
          endStr = inc ? `${this.ex(s.end)} + 1` : `${this.ex(s.end)} - 1`;
        }
        let args;
        if (!inc) {
          const stepArg = step === '1' ? '-1' : `-${step.match(/^[a-zA-Z_]\w*$|^\d+$/) ? step : `(${this.ex(step)})`}`;
          args = `${start}, ${endStr}, ${stepArg}`;
        } else if (step !== '1') {
          args = `${start}, ${endStr}, ${this.ex(step)}`;
        } else {
          args = `${start}, ${endStr}, 1`;
        }
        this.emit(`for ${v} in range(${args}):`, id, d);
        this.body(s.body, d + 1, id);
        break;
      }
      case 'call': this.emit(this.ex(s.expression), id, d); break;
      case 'comment': this.comment(s.text, id, d); break;
      // The main program is module-level code, so a Return there ends the script.
      case 'return': this.emit(this.currentFunc === this.program.functions[0] ? 'raise SystemExit' : s.expression.trim() ? `return ${this.ex(s.expression)}` : 'return', id, d); break;
      case 'breakpoint': this.comment(this.msg('breakpoint', 'Breakpoint'), id, d); break;
      case 'open': this.needs.add('file'); this.emit(`fg.open(${this.ex(s.expression)}, "${s.mode === 'write' ? 'w' : s.mode === 'append' ? 'a' : 'r'}")`, id, d); break;
      case 'close': this.needs.add('file'); this.emit('fg.close()', id, d); break;
      case 'read': {
        this.needs.add('file');
        const t = this.parse(s.variable);
        this.emit(`${this.ex(s.variable)} = ${this.convertInput('fg.read()', t ? this.type(t) : 'String')}`, id, d);
        break;
      }
      case 'write': this.needs.add('file'); this.emit(`fg.write(${this.ex(s.expression)})`, id, d); break;
    }
  }

  ifChain(s, d, keyword) {
    this.emit(`${keyword} ${this.ex(s.expression)}:`, s.id, d);
    this.body(s.then, d + 1, s.id);
    if (s.else.length === 1 && s.else[0].elseIf) {
      this.ifChain(s.else[0], d, 'elif');
    } else if (s.else.length) {
      this.emit('else:', s.id, d);
      this.body(s.else, d + 1, s.id);
    }
  }

  body(list, depth, id) {
    const before = this.lines.length;
    this.block(list, depth);
    if (this.lines.length === before) this.emit('pass', id, depth);
  }

  literal(n) {
    switch (n.type) {
      case 'String': return quote(n.value);
      case 'Boolean': return n.value ? 'True' : 'False';
      case 'Char': return quote(n.value, { single: true });
      case 'Real': if (n.constant === 'pi') { this.needs.add('math'); return 'math.pi'; } return n.src ?? String(n.value);
      default: return n.src ?? String(n.value);
    }
  }

  unary(n) {
    if (n.op === '!') return `not ${this.unaryOperand(n)}`;
    return `-${this.unaryOperand(n)}`;
  }

  str(node) {
    return this.textOf(node);
  }

  binary(n) {
    const prec = this.precOf(n);
    const wrapS = (child, right) => {
      if (this.type(child) !== 'String') return this.textOf(child);
      return this.wrap(child, this.expr(child), prec, right);
    };
    if (n.op === '&' || (n.op === '+' && (this.type(n.l) === 'String' || this.type(n.r) === 'String'))) {
      return `${wrapS(n.l, false)} + ${wrapS(n.r, true)}`;
    }
    const [l, r] = this.binaryParts(n, prec);
    if (n.op === 'div') return `int(${l} / ${r})`;
    const ops = { '&&': 'and', '||': 'or', '^': '**' };
    return `${l} ${ops[n.op] || n.op} ${r}`;
  }

  call(n) {
    const a = n.args.map(x => this.expr(x));
    const math = f => { this.needs.add('math'); return `math.${f}(${a[0]})`; };
    switch (n.name.toLowerCase()) {
      case 'abs': return `abs(${a[0]})`;
      case 'arccos': return math('acos');
      case 'arcsin': return math('asin');
      case 'arctan': return math('atan');
      case 'char': return `${this.atom(n.args[0])}[${a[1]}]`;
      case 'cos': return math('cos');
      case 'eof': this.needs.add('file'); return 'fg.eof()';
      case 'int': return `int(${a[0]})`;
      case 'len': return `len(${a[0]})`;
      case 'left': return `${this.atom(n.args[0])}[:${a[1]}]`;
      case 'right': return `${this.atom(n.args[0])}[len(${a[0]}) - ${this.atom(n.args[1])}:]`;
      case 'mid': return `${this.atom(n.args[0])}[${this.atom(n.args[1])} - 1:${this.atom(n.args[1])} - 1 + ${this.atom(n.args[2])}]`;
      case 'lcase': return `${this.atom(n.args[0])}.lower()`;
      case 'ucase': return `${this.atom(n.args[0])}.upper()`;
      case 'rand': this.needs.add('random'); return `random.random() * ${this.atom(n.args[0])}`;
      case 'log': return math('log');
      case 'log10': return math('log10');
      case 'random': this.needs.add('random'); return `random.randint(0, ${this.atom(n.args[0])} - 1)`;
      case 'sgn': return `((${a[0]} > 0) - (${a[0]} < 0))`;
      case 'sin': return math('sin');
      case 'size': return `len(${a[0]})`;
      case 'sqrt': return math('sqrt');
      case 'tan': return math('tan');
      case 'tochar': return `chr(${a[0]})`;
      case 'tocode': return `ord(${a[0]})`;
      case 'tofixed': {
        const digits = n.args[1]?.k === 'lit' ? `".${n.args[1].value}f"` : `"." + str(${a[1]}) + "f"`;
        return `format(${a[0]}, ${digits})`;
      }
      case 'tointeger': return `int(${a[0]})`;
      case 'toreal': return `float(${a[0]})`;
      case 'tostring': return this.textOf(n.args[0]);
      default: return `${this.funcName(n.name)}(${a.join(', ')})`;
    }
  }

  atom(node) {
    const r = this.expr(node);
    return node.k === 'bin' || node.k === 'un' ? `(${r})` : r;
  }
}
