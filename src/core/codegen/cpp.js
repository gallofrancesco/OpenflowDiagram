import { CFamilyGenerator, C_RESERVED } from './cfamily.js';
import { typeMap } from './common.js';
import { splitNames } from '../expr.js';
import { walkStatements } from '../model.js';

const RESERVED = [
  ...C_RESERVED, 'class', 'namespace', 'new', 'delete', 'this', 'template', 'typename', 'public', 'private',
  'protected', 'virtual', 'operator', 'friend', 'using', 'try', 'catch', 'throw', 'string', 'vector', 'cin',
  'cout', 'endl', 'std', 'and', 'or', 'not', 'xor', 'fg_str', 'fg_fixed', 'fg_lcase', 'fg_ucase', 'fg_bool', 'fg_in', 'fg_out',
  'fg_readline', 'fg_close', 'fg_read_bool', 'nullptr', 'explicit', 'mutable', 'export',
];

const TYPE = typeMap({ Integer: 'int', Real: 'double', String: 'string', Boolean: 'bool', Char: 'char' });
const PARSE = {
  Integer: s => `stoi(${s})`,
  Real: s => `stod(${s})`,
  Boolean: s => `fg_bool(${s})`,
  Char: s => `${s}[0]`,
  String: s => s,
};

export class CppGenerator extends CFamilyGenerator {
  static key = 'cpp';
  static label = 'C++';
  static extension = 'cpp';

  constructor(program, opts = {}) {
    super(program, { ...opts, reserved: RESERVED });
  }

  seedRandom() {
    return 'srand(time(0));';
  }

  arrayLen(upper) {
    const n = this.parse(upper);
    if (n && n.k === 'var' && !n.index && this.scope.lookup(n.name)?.constant) return this.varName(n.name);
    return super.arrayLen(upper);
  }

  enterFunction(func) {
    super.enterFunction(func);
    this.arrayLens = new Map();
    for (const s of walkStatements(func.body)) {
      if (s.kind !== 'declare' || !s.array) continue;
      const len1 = this.arrayLen(s.upper);
      const len2 = s.lower2?.trim() ? this.arrayLen(s.upper2) : null;
      for (const name of splitNames(s.names)) {
        const key = this.varName(name).toLowerCase();
        if (!this.arrayLens.has(key)) this.arrayLens.set(key, { len1, len2 });
      }
    }
  }

  sizeName(name) {
    return `${this.varName(name)}_size`;
  }

  sizeName2(name) {
    return `${this.varName(name)}_size2`;
  }

  sizeExpr(name) {
    const info = this.arrayLens?.get(this.varName(name).toLowerCase());
    return info ? info.len1 : this.sizeName(name);
  }

  sizeExpr2(name) {
    const info = this.arrayLens?.get(this.varName(name).toLowerCase());
    return info?.len2 ? info.len2 : this.sizeName2(name);
  }

  functionHeader(f) {
    const params = f.params.map(p => p.array
      ? (p.dims === 2
        ? `int ${this.sizeName(p.name)}, int ${this.sizeName2(p.name)}, ${TYPE[p.type]} ${this.varName(p.name)}[${this.sizeName(p.name)}][${this.sizeName2(p.name)}]`
        : `${TYPE[p.type]} ${this.varName(p.name)}[], int ${this.sizeName(p.name)}`)
      : `${TYPE[p.type]}${p.byref ? ' &' : ' '}${this.varName(p.name)}`);
    return `${f.type === 'None' ? 'void' : TYPE[f.type]} ${this.funcName(f.name)}(${params.join(', ')})`;
  }

  prelude() {
    const n = this.needs;
    const inc = ['iostream', 'string'];
    if (n.has('math') || n.has('pi')) inc.push('cmath');
    if (n.has('random')) inc.push('cstdlib', 'ctime');
    if (n.has('file')) inc.push('fstream');
    if (n.has('fg_str') || n.has('fg_fixed')) inc.push('sstream');
    if (n.has('fg_fixed')) inc.push('iomanip');
    if (n.has('fg_lcase') || n.has('fg_ucase')) inc.push('cctype');
    const out = inc.map(h => `#include <${h}>`);
    out.push('', 'using namespace std;', '');
    for (const d of this.program.types || []) {
      if (d.kind === 'enum') out.push(`enum ${d.name} { ${d.values.join(', ')} };`, `static const char *${d.name}_names[] = { ${d.values.map(v => `"${v}"`).join(', ')} };`, '');
      else out.push(`struct ${d.name} {`, ...d.fields.map(f => `    ${TYPE[f.type]} ${f.name};`), '};', '');
    }
    if (n.has('pi')) out.push('#ifndef M_PI', '#define M_PI 3.14159265358979323846', '#endif', '');
    if (n.has('fg_str')) {
      out.push(
        'string fg_str(int x) { return to_string(x); }',
        'string fg_str(double x) { ostringstream s; s << x; return s.str(); }',
        'string fg_str(bool x) { return x ? "true" : "false"; }',
        'string fg_str(char x) { return string(1, x); }',
        'string fg_str(const string &x) { return x; }',
        '',
      );
    }
    if (n.has('fg_fixed')) out.push('string fg_fixed(double x, int d) { ostringstream s; s << fixed << setprecision(d) << x; return s.str(); }', '');
    if (n.has('fg_lcase')) out.push('string fg_lcase(string s) { for (char &c : s) c = (char) tolower((unsigned char) c); return s; }', '');
    if (n.has('fg_ucase')) out.push('string fg_ucase(string s) { for (char &c : s) c = (char) toupper((unsigned char) c); return s; }', '');
    if (n.has('fg_bool')) out.push('bool fg_bool(const string &s) { return s == "true"; }', '');
    if (n.has('fg_read_bool')) out.push('bool fg_read_bool() { string s; cin >> s; return s == "true"; }', '');
    if (n.has('file')) {
      out.push(
        'ifstream fg_in;',
        'ofstream fg_out;',
        'string fg_readline() { string line; getline(fg_in, line); return line; }',
        'void fg_close() { if (fg_in.is_open()) fg_in.close(); if (fg_out.is_open()) fg_out.close(); }',
        '',
      );
    }
    return out;
  }

  constantLine(type, name, value) {
    return `const ${TYPE[type]} ${name} = ${value};`;
  }

  specific(s, d) {
    const id = s.id;
    switch (s.kind) {
      case 'declare':
        for (const name of splitNames(s.names)) {
          if (s.array) {
            const two = s.lower2.trim();
            this.emit(`${TYPE[s.type]} ${this.varName(name)}[${this.arrayLen(s.upper)}]${two ? `[${this.arrayLen(s.upper2)}]` : ''};`, id, d);
          } else {
            this.emit(`${TYPE[s.type]} ${this.varName(name)};`, id, d);
          }
        }
        break;
      case 'assign': {
        const copy = this.arrayCopy(s);
        if (copy) {
          if (copy.dims === 2) {
            this.emit(`for (int fg_i = 0; fg_i < ${this.sizeExpr(copy.dst)}; fg_i++) for (int fg_j = 0; fg_j < ${this.sizeExpr2(copy.dst)}; fg_j++) ${copy.dst}[fg_i][fg_j] = ${copy.src}[fg_i][fg_j];`, id, d);
          } else {
            this.emit(`for (int fg_i = 0; fg_i < ${this.sizeExpr(copy.dst)}; fg_i++) ${copy.dst}[fg_i] = ${copy.src}[fg_i];`, id, d);
          }
        } else {
          this.emit(`${this.ex(s.variable)} = ${this.ex(s.expression)};`, id, d);
        }
        break;
      }
      case 'input': {
        const t = this.parse(s.variable);
        if (t && this.type(t) === 'Boolean') {
          this.needs.add('fg_read_bool');
          this.emit(`${this.ex(s.variable)} = fg_read_bool();`, id, d);
        } else {
          this.emit(`cin >> ${this.ex(s.variable)};`, id, d);
        }
        break;
      }
      case 'output': {
        const e = this.parse(s.expression);
        let text = e ? this.expr(e) : s.expression;
        if (e && this.isEnum(this.type(e))) text = `${this.type(e)}_names[${text}]`;
        else if (e && this.type(e) === 'Boolean') text = `(${text} ? "true" : "false")`;
        else if (e && e.k === 'bin' && ['&&', '||', '==', '!=', '<', '<=', '>', '>='].includes(e.op)) text = `(${text})`;
        this.emit(`cout << ${text}${s.newline ? ' << endl' : ''};`, id, d);
        break;
      }
      case 'open':
        this.needs.add('file');
        this.emit(s.mode === 'read' ? `fg_in.open(${this.ex(s.expression)});` : `fg_out.open(${this.ex(s.expression)}${s.mode === 'append' ? ', ios::app' : ''});`, id, d);
        break;
      case 'close': this.needs.add('file'); this.emit('fg_close();', id, d); break;
      case 'read': {
        this.needs.add('file');
        const t = this.parse(s.variable);
        const type = t ? this.type(t) : 'String';
        if (type === 'Boolean') this.needs.add('fg_bool');
        this.emit(`${this.ex(s.variable)} = ${PARSE[type]('fg_readline()')};`, id, d);
        break;
      }
      case 'write': {
        this.needs.add('file');
        const e = this.parse(s.expression);
        let text = e ? this.expr(e) : s.expression;
        if (e && this.type(e) === 'Boolean') text = `(${text} ? "true" : "false")`;
        this.emit(`fg_out << ${text} << endl;`, id, d);
        break;
      }
    }
  }

  // std::string operand: literals need wrapping so "a" + "b" is not pointer arithmetic.
  strOperand(node, prec, right) {
    if (this.isEnum(this.type(node))) return `string(${this.type(node)}_names[${this.expr(node)}])`;
    if (this.type(node) !== 'String') {
      this.needs.add('fg_str');
      return `fg_str(${this.expr(node)})`;
    }
    if (node.k === 'lit' && !right) return `string(${this.expr(node)})`;
    return this.wrap(node, this.expr(node), prec, right);
  }

  binary(n) {
    const lt = this.type(n.l), rt = this.type(n.r);
    const prec = this.precOf(n);
    if (n.op === '&' || (n.op === '+' && (lt === 'String' || rt === 'String' || lt === 'Char' || rt === 'Char'))) {
      return `${this.strOperand(n.l, 6, false)} + ${this.strOperand(n.r, 6, true)}`;
    }
    const [l, r] = this.binaryParts(n, prec);
    if (lt === 'String' && n.l.k === 'lit' && ['==', '!=', '<', '<=', '>', '>='].includes(n.op)) {
      return `string(${l}) ${n.op} ${r}`;
    }
    return this.numericBinary(n, l, r);
  }

  precOf(node) {
    return node.op === '&' ? 6 : super.precOf(node);
  }

  argument(node, param) {
    if (param?.array && node.k === 'var' && !node.index) {
      return param.dims === 2
        ? `${this.sizeExpr(node.name)}, ${this.sizeExpr2(node.name)}, ${this.varName(node.name)}`
        : `${this.varName(node.name)}, ${this.sizeExpr(node.name)}`;
    }
    return this.expr(node);
  }

  call(n) {
    const a = n.args.map(x => this.expr(x));
    const m = this.mathCall(n, a);
    if (m) return m;
    const t0 = n.args[0] ? this.type(n.args[0]) : null;
    switch (n.name.toLowerCase()) {
      case 'char': return `string(1, ${this.atom(n.args[0])}[${a[1]}])`;
      case 'eof': this.needs.add('file'); return '(fg_in.peek() == EOF)';
      case 'len': return `(int) ${this.atom(n.args[0])}.length()`;
      case 'left': return `string(${a[0]}).substr(0, ${a[1]})`;
      case 'right': return `string(${a[0]}).substr(string(${a[0]}).length() - ${this.atom(n.args[1])})`;
      case 'mid': return `string(${a[0]}).substr(${this.atom(n.args[1])} - 1, ${a[2]})`;
      case 'lcase': this.needs.add('fg_lcase'); return `fg_lcase(${a[0]})`;
      case 'ucase': this.needs.add('fg_ucase'); return `fg_ucase(${a[0]})`;
      case 'size': return n.args[0]?.k === 'var' ? this.sizeExpr(n.args[0].name) : '0';
      case 'tochar': return `string(1, (char) ${this.atom(n.args[0])})`;
      case 'tocode': return `(int) ${this.atom(n.args[0])}[0]`;
      case 'tofixed': this.needs.add('fg_fixed'); return `fg_fixed(${a[0]}, ${a[1]})`;
      case 'tointeger': return t0 === 'String' ? `stoi(${a[0]})` : `(int) ${this.atom(n.args[0])}`;
      case 'toreal': return t0 === 'String' ? `stod(${a[0]})` : `(double) ${this.atom(n.args[0])}`;
      case 'tostring':
        // A string literal would pick the bool overload, so strings pass through untouched.
        if (t0 === 'String') return a[0];
        this.needs.add('fg_str');
        return `fg_str(${a[0]})`;
      default: return this.userCall(n);
    }
  }
}
