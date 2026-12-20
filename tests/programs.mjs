// Sample programs shared by the tests and the examples folder.
import { createProgram, createStatement as S, createFunction } from '../src/core/model.js';

const param = (name, type, array = false) => ({ name, type, array });

function program(name, main, functions = [], types = []) {
  const p = createProgram();
  p.types = types;
  p.attributes.name = name;
  p.functions[0].body = main;
  p.functions.push(...functions);
  return p;
}

export const PROGRAMS = {
  factorial: {
    input: [],
    build: () => program('Fattoriale', [
      S('declare', { names: 'n, i', type: 'Integer' }),
      S('assign', { variable: 'n', expression: '6' }),
      S('for', { variable: 'i', start: '1', end: 'n', body: [S('output', { expression: '"Fatt(" & i & ") = " & Fact(i)' })] }),
    ], [createFunction('Fact', {
      type: 'Integer', variable: 'r', params: [param('k', 'Integer')],
      body: [
        S('declare', { names: 'r', type: 'Integer' }),
        S('if', { expression: 'k <= 1', then: [S('assign', { variable: 'r', expression: '1' })], else: [S('assign', { variable: 'r', expression: 'k * Fact(k - 1)' })] }),
      ],
    })]),
  },

  strings: {
    input: [],
    build: () => program('Stringhe', [
      S('declare', { names: 'nome, inverso', type: 'String' }),
      S('declare', { names: 'i', type: 'Integer' }),
      S('assign', { variable: 'nome', expression: '"OpenflowDiagram"' }),
      S('assign', { variable: 'inverso', expression: '""' }),
      S('for', { variable: 'i', start: 'Len(nome) - 1', end: '0', direction: 'dec', body: [
        S('assign', { variable: 'inverso', expression: 'inverso & Char(nome, i)' }),
      ] }),
      S('output', { expression: 'inverso' }),
      S('output', { expression: '"Lunghezza: " & Len(nome)' }),
      S('output', { expression: 'ToCode("A") + 1' }),
      S('output', { expression: 'ToChar(66) & ToString(42) & "!"' }),
      S('output', { expression: 'ToInteger("17") * 2' }),
      S('if', { expression: '"abc" < "abd" and nome == "OpenflowDiagram"', then: [S('output', { expression: '"ordinato"' })], else: [S('output', { expression: '"no"' })] }),
      S('output', { expression: '"a" + "b"', newline: false }),
      S('output', { expression: '"c"' }),
    ]),
  },

  arrays: {
    input: [],
    build: () => program('Ordinamento', [
      S('declare', { names: 'v', type: 'Integer', array: true, size: '6' }),
      S('declare', { names: 'i', type: 'Integer' }),
      S('assign', { variable: 'v[0]', expression: '42' }),
      S('assign', { variable: 'v[1]', expression: '7' }),
      S('assign', { variable: 'v[2]', expression: '19' }),
      S('assign', { variable: 'v[3]', expression: '-3' }),
      S('assign', { variable: 'v[4]', expression: '7' }),
      S('assign', { variable: 'v[5]', expression: '100' }),
      S('call', { expression: 'Ordina(v)' }),
      S('for', { variable: 'i', start: '0', end: 'Size(v) - 1', body: [S('output', { expression: 'v[i]' })] }),
      S('output', { expression: '"Somma = " & Somma(v)' }),
    ], [
      createFunction('Ordina', {
        params: [param('a', 'Integer', true)],
        body: [
          S('declare', { names: 'i, j, t', type: 'Integer' }),
          S('for', { variable: 'i', start: '0', end: 'Size(a) - 2', body: [
            S('for', { variable: 'j', start: '0', end: 'Size(a) - 2 - i', body: [
              S('if', { expression: 'a[j] > a[j + 1]', then: [
                S('assign', { variable: 't', expression: 'a[j]' }),
                S('assign', { variable: 'a[j]', expression: 'a[j + 1]' }),
                S('assign', { variable: 'a[j + 1]', expression: 't' }),
              ] }),
            ] }),
          ] }),
        ],
      }),
      createFunction('Somma', {
        type: 'Integer', variable: 's', params: [param('a', 'Integer', true)],
        body: [
          S('declare', { names: 's, i', type: 'Integer' }),
          S('assign', { variable: 's', expression: '0' }),
          S('for', { variable: 'i', start: '0', end: 'Size(a) - 1', body: [S('assign', { variable: 's', expression: 's + a[i]' })] }),
        ],
      }),
    ]),
  },

  loops: {
    input: [],
    build: () => program('Cicli', [
      S('declare', { names: 'n, passi', type: 'Integer' }),
      S('comment', { text: 'Congettura di Collatz' }),
      S('assign', { variable: 'n', expression: '27' }),
      S('assign', { variable: 'passi', expression: '0' }),
      S('while', { expression: 'n != 1', body: [
        S('if', { expression: 'n % 2 == 0', then: [S('assign', { variable: 'n', expression: 'Int(n / 2)' })], else: [S('assign', { variable: 'n', expression: '3 * n + 1' })] }),
        S('assign', { variable: 'passi', expression: 'passi + 1' }),
      ] }),
      S('output', { expression: '"Passi: " & passi' }),
      S('assign', { variable: 'n', expression: '0' }),
      S('do', { expression: 'n < 3', body: [
        S('output', { expression: 'n * 10', newline: false }),
        S('output', { expression: '" "', newline: false }),
        S('assign', { variable: 'n', expression: 'n + 1' }),
      ] }),
      S('output', { expression: '""' }),
      S('for', { variable: 'n', start: '10', end: '1', direction: 'dec', step: '3', body: [S('output', { expression: 'n' })] }),
      S('output', { expression: '2 ^ 10' }),
      S('output', { expression: '-7 % 3' }),
      S('output', { expression: 'not (3 > 2) or false' }),
      S('output', { expression: 'Abs(-5) + Sgn(-9)' }),
      S('breakpoint', { always: true }),
    ]),
  },

  input: {
    input: ['Ada', '3', '10', '20', '35', 'true'],
    build: () => program('Input', [
      S('declare', { names: 'nome', type: 'String' }),
      S('declare', { names: 'n, i, x, somma', type: 'Integer' }),
      S('declare', { names: 'ok', type: 'Boolean' }),
      S('output', { expression: '"Come ti chiami?"' }),
      S('input', { variable: 'nome' }),
      S('input', { variable: 'n' }),
      S('assign', { variable: 'somma', expression: '0' }),
      S('for', { variable: 'i', start: '1', end: 'n', body: [
        S('input', { variable: 'x' }),
        S('assign', { variable: 'somma', expression: 'somma + x' }),
      ] }),
      S('input', { variable: 'ok' }),
      S('output', { expression: '"Ciao " & nome & ", somma = " & somma' }),
      S('if', { expression: 'ok', then: [S('output', { expression: '"confermato"' })] }),
    ]),
  },

  files: {
    input: [],
    build: () => program('File', [
      S('declare', { names: 'i, x, tot', type: 'Integer' }),
      S('open', { expression: '"dati_esempio.txt"', mode: 'write' }),
      S('for', { variable: 'i', start: '1', end: '5', body: [S('write', { expression: 'i * i' })] }),
      S('close'),
      S('open', { expression: '"dati_esempio.txt"', mode: 'read' }),
      S('assign', { variable: 'tot', expression: '0' }),
      S('while', { expression: 'not EOF()', body: [
        S('read', { variable: 'x' }),
        S('assign', { variable: 'tot', expression: 'tot + x' }),
      ] }),
      S('close'),
      S('output', { expression: '"Totale: " & tot' }),
    ]),
  },

  cambridge: {
    input: [],
    build: () => program('Cambridge', [
      S('declare', { names: 'a, b', type: 'Integer' }),
      S('declare', { names: 's, line', type: 'String' }),
      S('assign', { variable: 'a', expression: '17' }),
      S('assign', { variable: 'b', expression: '5' }),
      S('output', { expression: 'a DIV b' }),
      S('output', { expression: '-17 DIV 5' }),
      S('output', { expression: 'a MOD b' }),
      S('assign', { variable: 's', expression: '"Cambridge"' }),
      S('output', { expression: 'Left(s, 3)' }),
      S('output', { expression: 'Right(s, 3)' }),
      S('output', { expression: 'Mid(s, 4, 3)' }),
      S('output', { expression: 'UCase(s)' }),
      S('output', { expression: 'LCase(s)' }),
      S('open', { expression: '"cambridge_esempio.txt"', mode: 'write' }),
      S('write', { expression: '"uno"' }),
      S('close'),
      S('open', { expression: '"cambridge_esempio.txt"', mode: 'append' }),
      S('write', { expression: '"due"' }),
      S('close'),
      S('open', { expression: '"cambridge_esempio.txt"', mode: 'read' }),
      S('while', { expression: 'not EOF()', body: [
        S('read', { variable: 'line' }),
        S('output', { expression: 'line' }),
      ] }),
      S('close'),
    ]),
  },

  casi: {
    input: [],
    build: () => program('Casi', [
      S('constant', { name: 'Limite', value: '10' }),
      S('declare', { names: 'n', type: 'Integer' }),
      S('declare', { names: 'c', type: 'String' }),
      S('for', { variable: 'n', start: '1', end: 'Limite - 2', body: [
        S('case', {
          expression: 'n',
          branches: [
            { values: '1', body: [S('output', { expression: 'n & ": uno"' })] },
            { values: '2, 3', body: [S('output', { expression: 'n & ": due o tre"' })] },
            { values: '4 TO 6', body: [S('output', { expression: 'n & ": quattro-sei"' })] },
          ],
          otherwise: [S('output', { expression: 'n & ": altro"' })],
        }),
      ] }),
      S('assign', { variable: 'c', expression: '"B"' }),
      S('case', {
        expression: 'c',
        branches: [
          { values: '"A"', body: [S('output', { expression: '"prima"' })] },
          { values: '"B", "C"', body: [S('output', { expression: '"seconda o terza"' })] },
        ],
        otherwise: [],
      }),
      S('output', { expression: '"Limite: " & Limite' }),
    ]),
  },

  array2d: {
    input: [],
    build: () => program('Array2D', [
      S('declare', { names: 'g', type: 'Integer', array: true, lower: '1', upper: '3', lower2: '1', upper2: '4' }),
      S('declare', { names: 'copia', type: 'Integer', array: true, lower: '1', upper: '3', lower2: '1', upper2: '4' }),
      S('declare', { names: 'v', type: 'String', array: true, lower: '1', upper: '3' }),
      S('declare', { names: 'r, c, tot', type: 'Integer' }),
      S('assign', { variable: 'tot', expression: '0' }),
      S('for', { variable: 'r', start: '1', end: '3', body: [
        S('for', { variable: 'c', start: '1', end: '4', body: [
          S('assign', { variable: 'g[r, c]', expression: 'r * 10 + c' }),
          S('assign', { variable: 'tot', expression: 'tot + g[r, c]' }),
        ] }),
        S('assign', { variable: 'v[r]', expression: '"riga" & r' }),
      ] }),
      S('assign', { variable: 'copia', expression: 'g' }),
      S('assign', { variable: 'g[1, 1]', expression: '0' }),
      S('output', { expression: 'tot' }),
      S('output', { expression: 'copia[1, 1] & " " & g[1, 1] & " " & copia[3, 4]' }),
      S('output', { expression: 'v[1] & v[3]' }),
    ]),
  },

  chars: {
    input: [],
    build: () => program('Caratteri', [
      S('declare', { names: 'c, d', type: 'Char' }),
      S('declare', { names: 's', type: 'String' }),
      S('declare', { names: 'i', type: 'Integer' }),
      S('assign', { variable: 'c', expression: "'a'" }),
      S('assign', { variable: 'd', expression: 'UCase(c)' }),
      S('output', { expression: "c & d & '!'" }),
      S('if', { expression: "c <> d and d == 'A'", then: [S('output', { expression: '"diversi"' })], else: [S('output', { expression: '"uguali"' })] }),
      S('assign', { variable: 's', expression: 'c' }),
      S('output', { expression: 's & "bc"' }),
      S('output', { expression: 'ToCode(d)' }),
      S('for', { variable: 'i', start: '0', end: '2', body: [S('output', { expression: 'ToChar(ToCode(c) + i)', newline: false })] }),
      S('output', { expression: '""' }),
    ]),
  },

  byref: {
    input: [],
    skipLangs: ['python', 'java'], // these generators cannot express by-reference scalars
    build: () => program('PerRiferimento', [
      S('declare', { names: 'x, y', type: 'Integer' }),
      S('declare', { names: 'v', type: 'Integer', array: true, lower: '1', upper: '2' }),
      S('assign', { variable: 'x', expression: '1' }),
      S('assign', { variable: 'y', expression: '2' }),
      S('call', { expression: 'Scambia(x, y)' }),
      S('output', { expression: 'x & " " & y' }),
      S('assign', { variable: 'v[1]', expression: '10' }),
      S('assign', { variable: 'v[2]', expression: '20' }),
      S('call', { expression: 'Scambia(v[1], v[2])' }),
      S('output', { expression: 'v[1] & " " & v[2]' }),
      S('call', { expression: 'Raddoppia(x, y)' }),
      S('output', { expression: 'x & " " & y' }),
    ], [
      createFunction('Scambia', {
        params: [{ name: 'a', type: 'Integer', array: false, byref: true }, { name: 'b', type: 'Integer', array: false, byref: true }],
        body: [S('declare', { names: 't', type: 'Integer' }), S('assign', { variable: 't', expression: 'a' }), S('assign', { variable: 'a', expression: 'b' }), S('assign', { variable: 'b', expression: 't' })],
      }),
      createFunction('Raddoppia', {
        params: [{ name: 'a', type: 'Integer', array: false, byref: true }, { name: 'b', type: 'Integer', array: false, byref: false }],
        body: [S('assign', { variable: 'a', expression: 'a * 2' }), S('assign', { variable: 'b', expression: 'b * 2' })],
      }),
    ]),
  },

  tipi: {
    input: [],
    build: () => program('Tipi', [
      S('declare', { names: 'p1, p2', type: 'Alunno' }),
      S('declare', { names: 'form', type: 'Alunno', array: true, lower: '1', upper: '3' }),
      S('declare', { names: 'stagione', type: 'Stagione' }),
      S('declare', { names: 'i', type: 'Integer' }),
      S('assign', { variable: 'p1.Nome', expression: '"Ada"' }),
      S('assign', { variable: 'p1.Anno', expression: '6' }),
      S('assign', { variable: 'p1.Classe', expression: "'A'" }),
      S('assign', { variable: 'p2', expression: 'p1' }),
      S('assign', { variable: 'p2.Nome', expression: '"Bob"' }),
      S('output', { expression: 'p1.Nome & p2.Nome & p2.Anno' }),
      S('for', { variable: 'i', start: '1', end: '3', body: [S('assign', { variable: 'form[i].Anno', expression: 'i * 2' })] }),
      S('assign', { variable: 'form[2].Anno', expression: 'form[2].Anno + 1' }),
      S('output', { expression: 'form[1].Anno & form[2].Anno & form[3].Anno' }),
      S('assign', { variable: 'stagione', expression: 'Estate' }),
      S('output', { expression: 'stagione' }),
      S('if', { expression: 'stagione > Primavera', then: [S('output', { expression: '"dopo"' })], else: [] }),
      S('case', {
        expression: 'stagione',
        branches: [
          { values: 'Primavera', body: [S('output', { expression: '"primavera"' })] },
          { values: 'Estate', body: [S('output', { expression: '"estate"' })] },
        ],
        otherwise: [],
      }),
      S('output', { expression: 'p1.Classe' }),
    ], [], [
      { name: 'Stagione', kind: 'enum', values: ['Primavera', 'Estate', 'Autunno', 'Inverno'] },
      { name: 'Alunno', kind: 'record', fields: [{ name: 'Nome', type: 'String' }, { name: 'Anno', type: 'Integer' }, { name: 'Classe', type: 'Char' }] },
    ]),
  },

  casuale: {
    input: [],
    skipLangs: ['c', 'cpp', 'java', 'python'], // random-access files are only run by the interpreter
    build: () => program('FileCasuale', [
      S('declare', { names: 'p, q', type: 'Persona' }),
      S('declare', { names: 'i', type: 'Integer' }),
      S('open', { expression: '"persone.dat"', mode: 'random' }),
      S('for', { variable: 'i', start: '1', end: '3', body: [
        S('assign', { variable: 'p.Nome', expression: '"N" & i' }),
        S('assign', { variable: 'p.Eta', expression: 'i * 10' }),
        S('seek', { expression: 'i' }),
        S('putrecord', { variable: 'p' }),
      ] }),
      S('close'),
      S('open', { expression: '"persone.dat"', mode: 'random' }),
      S('seek', { expression: '2' }),
      S('getrecord', { variable: 'q' }),
      S('output', { expression: 'q.Nome & q.Eta' }),
      S('seek', { expression: '3' }),
      S('getrecord', { variable: 'q' }),
      S('output', { expression: 'q.Nome' }),
      S('close'),
    ], [], [{ name: 'Persona', kind: 'record', fields: [{ name: 'Nome', type: 'String' }, { name: 'Eta', type: 'Integer' }] }]),
  },


  ricerca: {
    input: [],
    build: () => program('Ricerca', [
      S('declare', { names: 'v', type: 'Integer', array: true, lower: '0', upper: '4' }),
      S('declare', { names: 'i', type: 'Integer' }),
      S('for', { variable: 'i', start: '0', end: '4', body: [S('assign', { variable: 'v[i]', expression: '(i + 1) * 10' })] }),
      S('output', { expression: '"Posizione di 30: " & Trova(v, 30)' }),
      S('output', { expression: '"Posizione di 99: " & Trova(v, 99)' }),
      S('call', { expression: 'Controlla(-5)' }),
      S('call', { expression: 'Controlla(5)' }),
      S('output', { expression: 'Segno(7) & " " & Segno(-3) & " " & Segno(0)' }),
      S('output', { expression: 'Prima(3)' }),
      S('if', { expression: 'true', then: [S('output', { expression: '"fine"' }), S('return')] }),
      S('output', { expression: '"mai"' }),
    ], [
      createFunction('Trova', {
        type: 'Integer', params: [param('a', 'Integer', true), param('x', 'Integer')],
        body: [
          S('declare', { names: 'k', type: 'Integer' }),
          S('for', { variable: 'k', start: '0', end: 'Size(a) - 1', body: [
            S('if', { expression: 'a[k] == x', then: [S('return', { expression: 'k' })] }),
          ] }),
          S('return', { expression: '-1' }),
        ],
      }),
      createFunction('Controlla', {
        params: [param('n', 'Integer')],
        body: [
          S('if', { expression: 'n < 0', then: [S('output', { expression: '"negativo"' }), S('return')] }),
          S('output', { expression: '"ok"' }),
        ],
      }),
      createFunction('Segno', {
        type: 'Integer', params: [param('n', 'Integer')],
        body: [
          S('if', { expression: 'n > 0', then: [S('return', { expression: '1' })] }),
          S('if', { expression: 'n < 0', then: [S('return', { expression: '-1' })] }),
          S('return', { expression: '0' }),
        ],
      }),
      // Returns from inside a loop and a Case.
      createFunction('Prima', {
        type: 'String', params: [param('n', 'Integer')],
        body: [
          S('declare', { names: 'c', type: 'Integer' }),
          S('assign', { variable: 'c', expression: '0' }),
          S('while', { expression: 'true', body: [
            S('assign', { variable: 'c', expression: 'c + 1' }),
            S('case', { expression: 'c', branches: [{ values: '1', body: [] }, { values: '2', body: [S('return', { expression: '"due"' })] }], otherwise: [S('return', { expression: '"altro"' })] }),
          ] }),
          S('return', { expression: '"mai"' }),
        ],
      }),
    ]),
  },
};
