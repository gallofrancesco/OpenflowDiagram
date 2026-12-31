import { CFamilyGenerator, C_RESERVED } from './cfamily.js';
import { typeMap } from './common.js';
import { splitNames } from '../expr.js';
import { walkStatements } from '../model.js';

const RESERVED = [
  ...C_RESERVED, 'fg_concat', 'fg_itos', 'fg_rtos', 'fg_btos', 'fg_input', 'fg_char', 'fg_ctos', 'fg_left', 'fg_right', 'fg_mid', 'fg_lcase', 'fg_ucase', 'fg_tochar', 'fg_tofixed',
  'fg_file', 'fg_readline', 'fg_eof', 'FILE', 'string', 'atoi', 'atof', 'fopen', 'fclose', 'fprintf', 'fgets',
];

const TYPE = typeMap({ Integer: 'int', Real: 'double', String: 'char *', Boolean: 'bool', Char: 'char' });
const FORMAT = { Integer: '%d', Real: '%g', String: '%s', Boolean: '%s', Char: '%c' };
const PARSE = {
  Integer: s => `atoi(${s})`,
  Real: s => `atof(${s})`,
  Boolean: s => `strcmp(${s}, "true") == 0`,
  Char: s => `${s}[0]`,
  String: s => s,
};

// Helper functions emitted on demand, with the helpers each one relies on.
const HELPERS = {
  fg_concat: { code: [
    'char *fg_concat(const char *a, const char *b) {',
    '    char *r = malloc(strlen(a) + strlen(b) + 1);',
    '    strcpy(r, a);',
    '    strcat(r, b);',
    '    return r;',
    '}',
  ] },
  fg_itos: { code: [
    'char *fg_itos(int x) {',
    '    char *r = malloc(16);',
    '    sprintf(r, "%d", x);',
    '    return r;',
    '}',
  ] },
  fg_rtos: { code: [
    'char *fg_rtos(double x) {',
    '    char *r = malloc(32);',
    '    sprintf(r, "%g", x);',
    '    return r;',
    '}',
  ] },
  fg_btos: { code: ['char *fg_btos(bool x) {', '    return x ? "true" : "false";', '}'] },
  fg_input: { code: [
    'char *fg_input(void) {',
    '    char buffer[1024];',
    '    if (!fgets(buffer, sizeof buffer, stdin)) buffer[0] = 0;',
    '    buffer[strcspn(buffer, "\\r\\n")] = 0;',
    '    char *r = malloc(strlen(buffer) + 1);',
    '    strcpy(r, buffer);',
    '    return r;',
    '}',
  ] },
  fg_char: { code: [
    'char *fg_char(const char *s, int i) {',
    '    char *r = malloc(2);',
    '    r[0] = s[i];',
    '    r[1] = 0;',
    '    return r;',
    '}',
  ] },
  fg_ctos: { code: [
    'char *fg_ctos(char c) {',
    '    char *r = malloc(2);',
    '    r[0] = c;',
    '    r[1] = 0;',
    '    return r;',
    '}',
  ] },
  fg_left: { code: [
    'char *fg_left(const char *s, int n) {',
    '    char *r = malloc(n + 1);',
    '    memcpy(r, s, n);',
    '    r[n] = 0;',
    '    return r;',
    '}',
  ] },
  fg_right: { code: [
    'char *fg_right(const char *s, int n) {',
    '    char *r = malloc(n + 1);',
    '    memcpy(r, s + strlen(s) - n, n);',
    '    r[n] = 0;',
    '    return r;',
    '}',
  ] },
  fg_mid: { code: [
    'char *fg_mid(const char *s, int i, int n) {',
    '    char *r = malloc(n + 1);',
    '    memcpy(r, s + i - 1, n);',
    '    r[n] = 0;',
    '    return r;',
    '}',
  ] },
  fg_lcase: { code: [
    'char *fg_lcase(const char *s) {',
    '    char *r = malloc(strlen(s) + 1);',
    '    size_t i;',
    '    for (i = 0; s[i]; i++) r[i] = (char) tolower((unsigned char) s[i]);',
    '    r[i] = 0;',
    '    return r;',
    '}',
  ] },
  fg_ucase: { code: [
    'char *fg_ucase(const char *s) {',
    '    char *r = malloc(strlen(s) + 1);',
    '    size_t i;',
    '    for (i = 0; s[i]; i++) r[i] = (char) toupper((unsigned char) s[i]);',
    '    r[i] = 0;',
    '    return r;',
    '}',
  ] },
  fg_tochar: { code: [
    'char *fg_tochar(int c) {',
    '    char *r = malloc(2);',
    '    r[0] = (char) c;',
    '    r[1] = 0;',
    '    return r;',
    '}',
  ] },
  fg_tofixed: { code: [
    'char *fg_tofixed(double x, int digits) {',
    '    char *r = malloc(64);',
    '    sprintf(r, "%.*f", digits, x);',
    '    return r;',
    '}',
  ] },
  fg_file: { code: ['FILE *fg_file;'] },
  fg_readline: { deps: ['fg_file'], code: [
    'char *fg_readline(void) {',
    '    char buffer[1024];',
    '    if (!fgets(buffer, sizeof buffer, fg_file)) buffer[0] = 0;',
    '    buffer[strcspn(buffer, "\\r\\n")] = 0;',
    '    char *r = malloc(strlen(buffer) + 1);',
    '    strcpy(r, buffer);',
    '    return r;',
    '}',
  ] },
  fg_eof: { deps: ['fg_file'], code: [
    'bool fg_eof(void) {',
    '    int c = fgetc(fg_file);',
    '    if (c == EOF) return true;',
    '    ungetc(c, fg_file);',
    '    return false;',
    '}',
  ] },
};

export class CGenerator extends CFamilyGenerator {
  static key = 'c';
  static label = 'C';
  static extension = 'c';

  constructor(program, opts = {}) {
    super(program, { ...opts, reserved: RESERVED });
  }

  seedRandom() {
    return 'srand(time(NULL));';
  }

  refName(name) {
    return `(*${this.varName(name)})`;
  }

  // C declarations of the program's enums (with a table of member names for printing) and records.
  typeLines() {
    const out = [];
    for (const d of this.program.types || []) {
      if (d.kind === 'enum') {
        out.push(`typedef enum { ${d.values.join(', ')} } ${d.name};`, `static const char *${d.name}_names[] = { ${d.values.map(v => `"${v}"`).join(', ')} };`, '');
      } else {
        out.push('typedef struct {', ...d.fields.map(f => `    ${TYPE[f.type]}${TYPE[f.type].endsWith('*') ? '' : ' '}${f.name};`), `} ${d.name};`, '');
      }
    }
    return out;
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
        ? `int ${this.sizeName(p.name)}, int ${this.sizeName2(p.name)}, ${TYPE[p.type]}${TYPE[p.type].endsWith('*') ? '' : ' '}${this.varName(p.name)}[${this.sizeName(p.name)}][${this.sizeName2(p.name)}]`
        : `${TYPE[p.type]}${TYPE[p.type].endsWith('*') ? '' : ' '}${this.varName(p.name)}[], int ${this.sizeName(p.name)}`)
      : (p.byref ? `${TYPE[p.type]} *${this.varName(p.name)}` : `${TYPE[p.type]}${TYPE[p.type].endsWith('*') ? '' : ' '}${this.varName(p.name)}`));
    const ret = f.type === 'None' ? 'void' : TYPE[f.type];
    return `${ret}${ret.endsWith('*') ? '' : ' '}${this.funcName(f.name)}(${params.length ? params.join(', ') : 'void'})`;
  }

  prelude() {
    const n = this.needs;
    const inc = ['stdio.h', 'stdlib.h', 'stdbool.h', 'string.h'];
    if (n.has('math') || n.has('pi')) inc.push('math.h');
    if (n.has('random')) inc.push('time.h');
    if (n.has('fg_lcase') || n.has('fg_ucase')) inc.push('ctype.h');
    const out = inc.map(h => `#include <${h}>`);
    out.push('');
    if (n.has('pi')) out.push('#ifndef M_PI', '#define M_PI 3.14159265358979323846', '#endif', '');
    out.push(...this.typeLines());
    const done = new Set();
    const add = name => {
      if (done.has(name)) return;
      done.add(name);
      for (const d of HELPERS[name].deps || []) add(d);
      out.push(...HELPERS[name].code, '');
    };
    for (const name of Object.keys(HELPERS)) if (n.has(name)) add(name);
    return out;
  }

  constantLine(type, name, value) {
    return `const ${TYPE[type]}${TYPE[type].endsWith('*') ? '' : ' '}${name} = ${value};`;
  }

  decl(type, name) {
    const t = TYPE[type];
    return t.endsWith('*') ? `${t}${name}` : `${t} ${name}`;
  }

  specific(s, d) {
    const id = s.id;
    switch (s.kind) {
      case 'declare':
        for (const name of splitNames(s.names)) {
          if (s.array) {
            const two = s.lower2.trim();
            this.emit(`${this.decl(s.type, this.varName(name))}[${this.arrayLen(s.upper)}]${two ? `[${this.arrayLen(s.upper2)}]` : ''};`, id, d);
          } else {
            this.emit(`${this.decl(s.type, this.varName(name))};`, id, d);
          }
        }
        break;
      case 'assign': {
        const copy = this.arrayCopy(s);
        this.emit(copy ? `memcpy(${copy.dst}, ${copy.src}, sizeof(${copy.dst}));` : `${this.ex(s.variable)} = ${this.ex(s.expression)};`, id, d);
        break;
      }
      case 'input': {
        this.needs.add('fg_input');
        const t = this.parse(s.variable);
        this.emit(`${this.ex(s.variable)} = ${PARSE[t ? this.type(t) : 'String']('fg_input()')};`, id, d);
        break;
      }
      case 'output': {
        const [fmt, arg] = this.formatted(s.expression);
        this.emit(`printf("${fmt}${s.newline ? '\\n' : ''}", ${arg});`, id, d);
        break;
      }
      case 'open':
        this.needs.add('fg_file');
        this.emit(`fg_file = fopen(${this.ex(s.expression)}, "${s.mode === 'write' ? 'w' : s.mode === 'append' ? 'a' : 'r'}");`, id, d);
        break;
      case 'close': this.needs.add('fg_file'); this.emit('fclose(fg_file);', id, d); break;
      case 'read': {
        this.needs.add('fg_readline');
        const t = this.parse(s.variable);
        this.emit(`${this.ex(s.variable)} = ${PARSE[t ? this.type(t) : 'String']('fg_readline()')};`, id, d);
        break;
      }
      case 'write': {
        this.needs.add('fg_file');
        const [fmt, arg] = this.formatted(s.expression);
        this.emit(`fprintf(fg_file, "${fmt}\\n", ${arg});`, id, d);
        break;
      }
    }
  }

  // printf format and argument for an expression of any type.
  formatted(text) {
    const e = this.parse(text);
    if (!e) return ['%s', text];
    const type = this.type(e);
    const r = this.expr(e);
    if (this.isEnum(type)) return ['%s', `${type}_names[${r}]`];
    if (type === 'Boolean') return ['%s', `${e.k === 'bin' ? `(${r})` : r} ? "true" : "false"`];
    return [FORMAT[type], r];
  }

  toStr(node) {
    const r = this.expr(node);
    switch (this.type(node)) {
      case 'Integer': this.needs.add('fg_itos'); return `fg_itos(${r})`;
      case 'Real': this.needs.add('fg_rtos'); return `fg_rtos(${r})`;
      case 'Boolean': this.needs.add('fg_btos'); return `fg_btos(${r})`;
      case 'Char': this.needs.add('fg_ctos'); return `fg_ctos(${r})`;
      default: return this.isEnum(this.type(node)) ? `${this.type(node)}_names[${r}]` : r;
    }
  }

  binary(n) {
    const lt = this.type(n.l), rt = this.type(n.r);
    if (n.op === '&' || (n.op === '+' && (lt === 'String' || rt === 'String' || lt === 'Char' || rt === 'Char'))) {
      this.needs.add('fg_concat');
      return `fg_concat(${this.toStr(n.l)}, ${this.toStr(n.r)})`;
    }
    if (lt === 'String' && rt === 'String' && ['==', '!=', '<', '<=', '>', '>='].includes(n.op)) {
      return `strcmp(${this.expr(n.l)}, ${this.expr(n.r)}) ${n.op} 0`;
    }
    const [l, r] = this.binaryParts(n);
    return this.numericBinary(n, l, r);
  }

  precOf(node) {
    // Concatenation becomes a function call, and strcmp comparisons stay relational.
    return node.op === '&' ? 10 : super.precOf(node);
  }

  argument(node, param) {
    if (param?.array && node.k === 'var' && !node.index) {
      return param.dims === 2
        ? `${this.sizeExpr(node.name)}, ${this.sizeExpr2(node.name)}, ${this.varName(node.name)}`
        : `${this.varName(node.name)}, ${this.sizeExpr(node.name)}`;
    }
    if (param?.byref && !param.array) return `&${this.expr(node)}`;
    return this.expr(node);
  }

  call(n) {
    const a = n.args.map(x => this.expr(x));
    const m = this.mathCall(n, a);
    if (m) return m;
    const t0 = n.args[0] ? this.type(n.args[0]) : null;
    switch (n.name.toLowerCase()) {
      case 'char': this.needs.add('fg_char'); return `fg_char(${a[0]}, ${a[1]})`;
      case 'eof': this.needs.add('fg_eof'); return 'fg_eof()';
      case 'len': return `(int) strlen(${a[0]})`;
      case 'left': this.needs.add('fg_left'); return `fg_left(${a[0]}, ${a[1]})`;
      case 'right': this.needs.add('fg_right'); return `fg_right(${a[0]}, ${a[1]})`;
      case 'mid': this.needs.add('fg_mid'); return `fg_mid(${a[0]}, ${a[1]}, ${a[2]})`;
      case 'lcase': this.needs.add('fg_lcase'); return `fg_lcase(${a[0]})`;
      case 'ucase': this.needs.add('fg_ucase'); return `fg_ucase(${a[0]})`;
      case 'size': return n.args[0]?.k === 'var' ? this.sizeExpr(n.args[0].name) : '0';
      case 'tochar': this.needs.add('fg_tochar'); return `fg_tochar(${a[0]})`;
      case 'tocode': return `(int) ${this.atom(n.args[0])}[0]`;
      case 'tofixed': this.needs.add('fg_tofixed'); return `fg_tofixed(${a[0]}, ${a[1]})`;
      case 'tointeger': return t0 === 'String' ? `atoi(${a[0]})` : `(int) ${this.atom(n.args[0])}`;
      case 'toreal': return t0 === 'String' ? `atof(${a[0]})` : `(double) ${this.atom(n.args[0])}`;
      case 'tostring': return this.toStr(n.args[0]);
      default: return this.userCall(n);
    }
  }
}
