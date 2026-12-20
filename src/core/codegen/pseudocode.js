// Cambridge-style pseudocode (IGCSE 0478 / A Level 9618) generator.
import { Generator, quote, startKey, endKey } from './common.js';
import { splitNames, parseCaseValues } from '../expr.js';

const TYPE = { Integer: 'INTEGER', Real: 'REAL', String: 'STRING', Boolean: 'BOOLEAN', Char: 'CHAR' };
// User-defined types keep the name they were given.
const typeName = t => TYPE[t] || String(t);
const PS_PREC = { '||': 1, '&&': 2, '!': 3, '==': 4, '!=': 4, '<': 4, '<=': 4, '>': 4, '>=': 4, '&': 6, '+': 6, '-': 6, '*': 7, '/': 7, '%': 7, div: 7, '^': 9 };

export class PseudocodeGenerator extends Generator {
  static key = 'pseudocode';
  static label = 'Pseudocode (Cambridge)';
  static extension = 'txt';

  constructor(program, opts = {}) {
    super(program, { ...opts, reserved: [], indentUnit: '   ' }); // Cambridge guide: three spaces
    this.fileExpr = '"file"';
    this.skipsRandomFiles = false;
  }

  precOf(node) {
    return PS_PREC[node.op] ?? 8;
  }

  prelude() {
    return [];
  }

  comment(text, id, depth) {
    for (const line of String(text).split('\n')) this.emit(`// ${line}`, id, depth);
  }

  program_() {
    const [main, ...others] = this.program.functions;
    for (const d of this.program.types || []) {
      if (d.kind === 'enum') {
        this.emit(`TYPE ${d.name} = (${d.values.join(', ')})`, null, 0);
      } else {
        this.emit(`TYPE ${d.name}`, null, 0);
        for (const f of d.fields) this.emit(`DECLARE ${f.name} : ${typeName(f.type)}`, null, 1);
        this.emit('ENDTYPE', null, 0);
      }
      this.emit('', null, 0);
    }
    for (const f of others) {
      this.enterFunction(f);
      const isFn = f.type !== 'None';
      // BYVAL / BYREF is written before a parameter, and not repeated for neighbours passed the same way.
      let mode = 'BYVAL';
      const params = f.params.map(p => {
        const m = p.byref && !p.array ? 'BYREF' : 'BYVAL';
        const prefix = m !== mode ? `${m} ` : '';
        mode = m;
        return `${prefix}${this.varName(p.name)} : ${p.array ? 'ARRAY OF ' : ''}${typeName(p.type)}`;
      }).join(', ');
      const kind = isFn ? 'FUNCTION' : 'PROCEDURE';
      this.emit(`${kind} ${this.funcName(f.name)}(${params})${isFn ? ` RETURNS ${typeName(f.type)}` : ''}`, startKey(f), 0);
      this.block(f.body, 1);
      if (isFn && f.variable) this.emit(`RETURN ${this.varName(f.variable)}`, endKey(f), 1);
      this.emit(`END${kind}`, endKey(f), 0);
      this.emit('', null, 0);
    }
    this.enterFunction(main);
    this.emit(`// ${this.msg('mainProgram', 'Main')}`, startKey(main), 0);
    this.block(main.body, 0);
  }

  statement(s, d) {
    const id = s.id;
    switch (s.kind) {
      case 'declare':
        for (const name of splitNames(s.names)) {
          const n = this.varName(name);
          this.emit(
            s.array
              ? `DECLARE ${n} : ARRAY[${this.ex(s.lower)}:${this.ex(s.upper)}${s.lower2.trim() ? `,${this.ex(s.lower2)}:${this.ex(s.upper2)}` : ''}] OF ${typeName(s.type)}`
              : `DECLARE ${n} : ${typeName(s.type)}`,
            id, d);
        }
        break;
      case 'constant': this.emit(`CONSTANT ${this.varName(s.name.trim())} = ${this.ex(s.value)}`, id, d); break;
      case 'case':
        this.emit(`CASE OF ${this.ex(s.expression)}`, id, d);
        for (const b of s.branches) {
          const label = parseCaseValues(b.values).map(v => (v.to === null ? this.ex(v.from) : `${this.ex(v.from)} TO ${this.ex(v.to)}`)).join(', ');
          this.emit(`${label} :`, id, d + 1);
          this.block(b.body, d + 2);
        }
        if (s.otherwise.length) {
          this.emit('OTHERWISE :', id, d + 1);
          this.block(s.otherwise, d + 2);
        }
        this.emit('ENDCASE', id, d);
        break;
      case 'assign': this.emit(`${this.ex(s.variable)} ← ${this.ex(s.expression)}`, id, d); break;
      case 'input': this.emit(`INPUT ${this.ex(s.variable)}`, id, d); break;
      case 'output': this.emit(`OUTPUT ${this.ex(s.expression)}`, id, d); break;
      case 'if':
        this.emit(`IF ${this.ex(s.expression)} THEN`, id, d);
        this.block(s.then, d + 1);
        if (s.else.length) {
          this.emit('ELSE', id, d);
          this.block(s.else, d + 1);
        }
        this.emit('ENDIF', id, d);
        break;
      case 'while':
        this.emit(`WHILE ${this.ex(s.expression)}`, id, d);
        this.block(s.body, d + 1);
        this.emit('ENDWHILE', id, d);
        break;
      case 'do': {
        // Openflow's loop repeats while the condition is true; REPEAT ... UNTIL stops when it is true.
        this.emit('REPEAT', id, d);
        this.block(s.body, d + 1);
        const c = this.parse(s.expression);
        const cond = c ? (c.k === 'bin' ? `(${this.expr(c)})` : this.expr(c)) : s.expression;
        this.emit(`UNTIL NOT ${cond}`, id, d);
        break;
      }
      case 'for': {
        const v = this.ex(s.variable);
        const step = (s.step || '1').trim();
        const inc = s.direction !== 'dec';
        const stepPart = inc ? (step === '1' ? '' : ` STEP ${this.ex(step)}`) : ` STEP -${/^\w+$/.test(step) ? step : `(${this.ex(step)})`}`;
        this.emit(`FOR ${v} ← ${this.ex(s.start)} TO ${this.ex(s.end)}${stepPart}`, id, d);
        this.block(s.body, d + 1);
        this.emit(`NEXT ${v}`, id, d);
        break;
      }
      case 'call': this.emit(`CALL ${this.ex(s.expression)}`, id, d); break;
      case 'comment': this.comment(s.text, id, d); break;
      case 'return': this.emit(s.expression.trim() ? `RETURN ${this.ex(s.expression)}` : 'RETURN', id, d); break;
      case 'breakpoint': this.comment(this.msg('breakpoint', 'Breakpoint'), id, d); break;
      case 'open':
        this.fileExpr = this.ex(s.expression);
        this.emit(`OPENFILE ${this.fileExpr} FOR ${s.mode === 'write' ? 'WRITE' : s.mode === 'append' ? 'APPEND' : s.mode === 'random' ? 'RANDOM' : 'READ'}`, id, d);
        break;
      case 'seek': this.emit(`SEEK ${this.fileExpr}, ${this.ex(s.expression)}`, id, d); break;
      case 'getrecord': this.emit(`GETRECORD ${this.fileExpr}, ${this.ex(s.variable)}`, id, d); break;
      case 'putrecord': this.emit(`PUTRECORD ${this.fileExpr}, ${this.ex(s.variable)}`, id, d); break;
      case 'close': this.emit(`CLOSEFILE ${this.fileExpr}`, id, d); break;
      case 'read': this.emit(`READFILE ${this.fileExpr}, ${this.ex(s.variable)}`, id, d); break;
      case 'write': this.emit(`WRITEFILE ${this.fileExpr}, ${this.ex(s.expression)}`, id, d); break;
    }
  }

  expr(node) {
    if (node.k === 'var' && node.index2) return `${this.varName(node.name)}[${this.expr(node.index)}, ${this.expr(node.index2)}]`;
    return super.expr(node);
  }

  literal(n) {
    switch (n.type) {
      case 'String': return quote(n.value);
      case 'Boolean': return n.value ? 'TRUE' : 'FALSE';
      case 'Char': return quote(n.value, { single: true });
      case 'Real': if (n.constant === 'pi') return '3.14159265358979'; return n.src ?? String(n.value);
      default: return n.src ?? String(n.value);
    }
  }

  unary(n) {
    return n.op === '!' ? `NOT ${this.unaryOperand(n)}` : `-${this.unaryOperand(n)}`;
  }

  binary(n) {
    const prec = this.precOf(n);
    const [l, r] = this.binaryParts(n, prec);
    const ops = { '&&': 'AND', '||': 'OR', '==': '=', '!=': '<>', '%': 'MOD', div: 'DIV' };
    return `${l} ${ops[n.op] || n.op} ${r}`;
  }

  call(n) {
    const a = n.args.map(x => this.expr(x));
    switch (n.name.toLowerCase()) {
      case 'char': return `MID(${a[0]}, ${n.args[1].k === 'lit' ? n.args[1].value + 1 : `${a[1]} + 1`}, 1)`;
      case 'eof': return `EOF(${this.fileExpr})`;
      case 'len':
      case 'size': return `LENGTH(${a[0]})`;
      case 'random': return `INT(RAND(${a[0]}))`;
      case 'tochar': return `CHR(${a[0]})`;
      case 'tocode': return `ASC(${a[0]})`;
      case 'tofixed': return `ROUND(${a[0]}, ${a[1]})`;
      case 'tointeger': return `INT(${a[0]})`;
      case 'toreal': return `${a[0]}`;
      case 'tostring': return a[0]; // & concatenation converts to text
      case 'arccos': case 'arcsin': case 'arctan': case 'cos': case 'sin': case 'tan':
      case 'left': case 'right': case 'mid': case 'lcase': case 'ucase': case 'rand':
      case 'abs': case 'int': case 'sqrt': case 'log': case 'log10': case 'sgn':
        return `${n.name.toUpperCase()}(${a.join(', ')})`;
      default: return `${this.funcName(n.name)}(${a.join(', ')})`;
    }
  }
}
