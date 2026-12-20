// Logic circuits tool: expressions, truth tables, simplification, Karnaugh maps and an interactive gate-level simulator.
import { t } from '../core/i18n.js';
import {
  LogicError, parseOutputs, truthTable, simplify, karnaugh, formatLogic, variablesOf, equivalent, implicantToAst,
  MAX_SIMPLIFY_VARS, GATE_TYPES, newCircuit, addNode, connect, removeNode, simulate, circuitOutputs, circuitFromOutputs,
  nodeSize, inputPin, outputPin, inputCount,
} from '../core/logic.js';
import { h, modal } from './dialogs.js';

const GROUP_COLORS = ['#007aff', '#34c759', '#ff9500', '#af52de', '#ff3b30', '#5ac8fa'];
const GATE_LABEL = { and: 'AND', or: 'OR', not: 'NOT', nand: 'NAND', nor: 'NOR', xor: 'XOR', xnor: 'XNOR' };

// State survives closing and reopening the tool.
const state = {
  text: 'Q = A AND NOT B OR C',
  notation: 'words',
  useSimplified: false,
  circuit: newCircuit(),
  selected: null, // {kind:'node'|'wire', id|index}
  tab: 'expression',
};

const bit = v => (v ? '1' : '0');
const fmt = (ast, style = state.notation) => formatLogic(ast, style);

/* ---------- table renderers ---------- */

function truthTableEl(table, highlight = -1, onRow = null) {
  const head = h('tr', {}, ...table.vars.map(v => h('th', {}, v)), ...table.names.map(n => h('th', { class: 'out' }, n)));
  const rows = table.rows.map((r, i) => h('tr', { class: `${i === highlight ? 'hl' : ''}${onRow ? ' pick' : ''}`, onclick: onRow ? () => onRow(i) : null },
    ...r.inputs.map(v => h('td', { class: v ? 'one' : 'zero' }, bit(v))),
    ...r.outputs.map(v => h('td', { class: `out ${v ? 'one' : 'zero'}` }, bit(v)))));
  return h('div', { class: 'logic-scroll' }, h('table', { class: 'truth' }, h('thead', {}, head), h('tbody', {}, rows)));
}

function karnaughEl(table, index, cover) {
  const k = karnaugh(table, index, cover);
  if (!k) return h('p', { class: 'muted' }, t('noKarnaugh'));
  const corner = `${k.rowVars.join('')} \\ ${k.colVars.join('')}`;
  const head = h('tr', {}, h('th', {}, corner), ...k.colLabels.map(l => h('th', {}, l)));
  const rows = k.cells.map((row, ri) => h('tr', {}, h('th', {}, k.rowLabels[ri]), ...row.map(c => {
    const td = h('td', { class: c.value ? 'one' : 'zero', title: `m${c.minterm}` }, bit(c.value));
    c.groups.forEach((g, gi) => td.append(h('i', { class: 'dot', style: `background:${GROUP_COLORS[g % GROUP_COLORS.length]};left:${3 + gi * 8}px` })));
    return td;
  })));
  return h('table', { class: 'kmap' }, h('thead', {}, head), h('tbody', {}, rows));
}

function simplifyCard(table, index) {
  const name = table.names[index];
  const card = h('div', { class: 'logic-card' }, h('h4', {}, `${t('outputFor')} ${name}`));
  let res;
  try {
    res = simplify(table, index);
  } catch (e) {
    card.append(h('p', { class: 'muted' }, e instanceof LogicError ? e.message : String(e)));
    return card;
  }
  const constant = ast => (ast.k === 'const' ? t(ast.v ? 'constantTrue' : 'constantFalse') : null);
  card.append(
    h('div', { class: 'logic-forms' },
      h('div', {}, h('b', {}, t('sumOfProducts')), h('code', {}, constant(res.sop.ast) || fmt(res.sop.ast))),
      h('div', {}, h('b', {}, t('productOfSums')), h('code', {}, constant(res.pos.ast) || fmt(res.pos.ast)))),
    h('p', { class: 'muted' }, `${t('minterms')}: ${res.minterms.length ? res.minterms.join(', ') : '—'}`));
  if (res.sop.primes.length) {
    const rows = res.sop.primes.map(p => {
      const color = res.sop.terms.includes(p) ? GROUP_COLORS[res.sop.terms.indexOf(p) % GROUP_COLORS.length] : null;
      return h('tr', {},
        h('td', {}, color ? h('i', { class: 'dot inline', style: `background:${color}` }) : ''),
        h('td', {}, h('code', {}, fmt(implicantToAst(p, table.vars)))),
        h('td', {}, p.covers.join(', ')),
        h('td', {}, res.sop.essential.includes(p) ? t('essentialMark') : ''));
    });
    card.append(h('h5', {}, t('primeImplicants')), h('table', { class: 'plain' }, h('tbody', {}, rows)));
  }
  card.append(h('h5', {}, t('karnaughMap')), karnaughEl(table, index, res.sop.terms));
  // The simplified form must still describe the same function.
  const original = table.outputs?.[index];
  if (original && equivalent(original, res.sop.ast)) card.append(h('p', { class: 'ok-note' }, `✓ ${t('checkEquivalent')}`));
  return card;
}

/* ---------- expression pane ---------- */

function buildExpressionPane(switchTab) {
  const input = h('textarea', { rows: 3, spellcheck: 'false', value: state.text, class: 'logic-input', 'aria-label': t('logicExprLabel') });
  const result = h('div', { class: 'logic-result' });
  const notation = h('div', { class: 'radios' },
    ...['words', 'symbols'].map(k => h('label', { class: 'radio' },
      h('input', { type: 'radio', name: 'notation', checked: state.notation === k, onchange: () => { state.notation = k; analyze(); } }),
      t(k === 'words' ? 'notationWords' : 'notationSymbols'))));
  const useSimple = h('input', { type: 'checkbox', checked: state.useSimplified, onchange: e => { state.useSimplified = e.target.checked; } });

  function analyze() {
    state.text = input.value;
    result.replaceChildren();
    let outputs;
    try {
      outputs = parseOutputs(input.value);
      const table = truthTable(outputs);
      table.outputs = outputs.map(o => o.ast);
      result.append(
        h('h4', {}, t('truthTable')), truthTableEl(table),
        h('h4', {}, t('simplifiedExpr')), ...outputs.map((_, i) => simplifyCard(table, i)));
    } catch (e) {
      result.append(h('p', { class: 'dialog-error-inline' }, e.message));
    }
  }
  input.addEventListener('input', analyze);

  const build = () => {
    try {
      let outputs = parseOutputs(input.value);
      if (state.useSimplified) {
        const table = truthTable(outputs);
        outputs = outputs.map((o, i) => ({ name: o.name, ast: simplify(table, i).sop.ast }));
      }
      state.circuit = circuitFromOutputs(outputs);
      state.selected = null;
      switchTab('circuit');
    } catch (e) {
      result.replaceChildren(h('p', { class: 'dialog-error-inline' }, e.message));
    }
  };
  const pane = h('div', { class: 'logic-pane' },
    h('label', { class: 'field' }, h('span', {}, t('logicExprLabel')), input, h('small', {}, t('logicHelp'))),
    h('div', { class: 'logic-bar' },
      h('span', { class: 'bar-label' }, t('notation')), notation,
      h('label', { class: 'check' }, useSimple, t('simplifiedExpr')),
      h('button', { class: 'primary', onclick: build }, t('toCircuit'))),
    result);
  pane.refresh = () => { input.value = state.text; analyze(); };
  analyze();
  return pane;
}

/* ---------- circuit pane ---------- */

const PIN_R = 5;

function gatePath(type) {
  const inverted = type === 'nand' || type === 'nor' || type === 'xnor' || type === 'not';
  const w = inverted ? 60 : 70;
  const base = type === 'nand' || type === 'and' ? `M0 0 H${w / 2} A${w / 2} 22 0 0 1 ${w / 2} 44 H0 Z`
    : type === 'not' ? 'M0 2 L60 22 L0 42 Z'
      : `M0 0 Q${w * 0.57} 0 ${w} 22 Q${w * 0.57} 44 0 44 Q16 22 0 0 Z`;
  const extra = type === 'xor' || type === 'xnor' ? '<path d="M-7 0 Q9 22 -7 44" fill="none"/>' : '';
  const bubble = inverted ? '<circle cx="65" cy="22" r="5" fill="var(--surface)"/>' : '';
  return `<path d="${base}"/>${extra}${bubble}`;
}

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function buildCircuitPane(switchTab) {
  const host = h('div', { class: 'circuit-host', tabindex: 0 });
  const info = h('div', { class: 'logic-result' });
  const nameBox = h('div', { class: 'logic-bar name-bar' });
  let drag = null; // {id, dx, dy, moved} | {wire: {from, id, pin, x, y}}

  const c = () => state.circuit;
  const nodeById = id => c().nodes.find(n => n.id === id);

  function wirePath(a, b) {
    const dx = Math.max(30, Math.abs(b.x - a.x) / 2);
    return `M${a.x} ${a.y} C${a.x + dx} ${a.y} ${b.x - dx} ${b.y} ${b.x} ${b.y}`;
  }

  function render() {
    const circuit = c();
    const { values } = simulate(circuit);
    let maxX = 760, maxY = 340;
    for (const n of circuit.nodes) { const s = nodeSize(n); maxX = Math.max(maxX, n.x + s.w + 60); maxY = Math.max(maxY, n.y + s.h + 50); }
    const wires = circuit.wires.map((w, i) => {
      const from = nodeById(w.from), to = nodeById(w.to);
      if (!from || !to) return '';
      const v = values.get(w.from);
      const cls = v === null ? 'wire unknown' : v ? 'wire on' : 'wire off';
      const sel = state.selected?.kind === 'wire' && state.selected.index === i ? ' selected' : '';
      const d = wirePath(outputPin(from), inputPin(to, w.pin));
      return `<g data-wire="${i}"><path d="${d}" class="wire-hit"/><path d="${d}" class="${cls}${sel}"/></g>`;
    }).join('');
    const nodes = circuit.nodes.map(n => nodeSvg(n, values.get(n.id))).join('');
    const temp = drag?.wire ? `<path d="${wirePath(drag.wire.fromOut ? drag.wire.start : drag.wire.cursor, drag.wire.fromOut ? drag.wire.cursor : drag.wire.start)}" class="wire temp"/>` : '';
    host.innerHTML = `<svg width="${maxX}" height="${maxY}" class="circuit-svg">${wires}${temp}${nodes}</svg>`;
    if (!circuit.nodes.length) host.append(h('p', { class: 'muted circuit-empty' }, t('circuitEmpty')));
    renderInfo();
    renderNameBar();
  }

  function nodeSvg(n, value) {
    const sel = state.selected?.kind === 'node' && state.selected.id === n.id ? ' selected' : '';
    const size = nodeSize(n);
    let body;
    if (n.type === 'in') {
      body = `<rect width="${size.w}" height="${size.h}" rx="7" class="in-box ${n.value ? 'on' : 'off'}"/>
        <text x="${size.w / 2}" y="${size.h / 2 + 5}" text-anchor="middle" class="node-text">${esc(n.label)} = ${bit(n.value)}</text>`;
    } else if (n.type === 'out') {
      body = `<circle cx="20" cy="20" r="17" class="lamp ${value === null ? 'unknown' : value ? 'on' : 'off'}"/>
        <text x="20" y="25" text-anchor="middle" class="node-text">${value === null ? '?' : bit(value)}</text>
        <text x="20" y="${size.h + 14}" text-anchor="middle" class="node-label">${esc(n.label)}</text>`;
    } else {
      body = `<g class="gate-body">${gatePath(n.type)}</g>
        <text x="${n.type === 'not' ? 18 : 32}" y="26" text-anchor="middle" class="gate-text">${GATE_LABEL[n.type]}</text>`;
    }
    const pins = [];
    for (let p = 0; p < inputCount(n.type); p++) {
      const pt = inputPin(n, p);
      pins.push(`<circle cx="${pt.x - n.x}" cy="${pt.y - n.y}" r="${PIN_R}" class="pin in" data-pin="in" data-node="${n.id}" data-index="${p}"/>`);
    }
    if (n.type !== 'out') {
      const pt = outputPin(n);
      pins.push(`<circle cx="${pt.x - n.x}" cy="${pt.y - n.y}" r="${PIN_R}" class="pin out ${value ? 'on' : ''}" data-pin="out" data-node="${n.id}"/>`);
    }
    return `<g class="node${sel}" data-id="${n.id}" transform="translate(${n.x} ${n.y})">${body}${pins.join('')}</g>`;
  }

  function renderNameBar() {
    nameBox.replaceChildren();
    const sel = state.selected?.kind === 'node' ? nodeById(state.selected.id) : null;
    if (sel && (sel.type === 'in' || sel.type === 'out')) {
      const input = h('input', { type: 'text', value: sel.label, maxlength: 12, 'aria-label': t('nodeName') });
      input.addEventListener('input', () => {
        const v = input.value.replace(/[^A-Za-z0-9_]/g, '');
        if (v && /^[A-Za-z_]/.test(v)) { sel.label = v; updateLabels(); renderInfo(); }
      });
      nameBox.append(h('span', { class: 'bar-label' }, t('nodeName')), input);
    }
  }
  // Only the labels change while typing, so the name field keeps focus.
  function updateLabels() {
    for (const n of c().nodes) {
      const g = host.querySelector(`g.node[data-id="${n.id}"]`);
      if (!g) continue;
      if (n.type === 'in') g.querySelector('.node-text').textContent = `${n.label} = ${bit(n.value)}`;
      else if (n.type === 'out') g.querySelector('.node-label').textContent = n.label;
    }
  }

  function renderInfo() {
    info.replaceChildren();
    const circuit = c();
    const { loop } = simulate(circuit);
    if (!circuit.nodes.length) return;
    if (loop) { info.append(h('p', { class: 'dialog-error-inline' }, t('circuitLoop'))); return; }
    const outs = circuitOutputs(circuit);
    if (!outs.length) return;
    if (outs.some(o => !o.ast)) { info.append(h('p', { class: 'muted' }, t('circuitIncomplete'))); return; }
    const named = outs.map(o => ({ name: o.name, ast: o.ast }));
    const vars = variablesOf(named.map(o => o.ast));
    const list = h('div', { class: 'logic-forms' }, ...named.map(o => h('div', {}, h('b', {}, o.name), h('code', {}, fmt(o.ast)))));
    const actions = h('div', { class: 'logic-bar' },
      h('button', { onclick: () => { state.text = named.map(o => `${o.name} = ${fmt(o.ast, 'words')}`).join('\n'); switchTab('expression'); } }, t('simplifyCircuit')));
    info.append(h('h4', {}, t('fromCircuit')), list, actions);
    if (vars.length <= 6) {
      try {
        const table = truthTable(named, vars);
        const current = vars.reduce((acc, v) => {
          const node = circuit.nodes.find(n => n.type === 'in' && n.label === v);
          return acc * 2 + (node?.value ? 1 : 0);
        }, 0);
        const pickRow = i => {
          vars.forEach((v, j) => {
            const value = !!((i >> (vars.length - 1 - j)) & 1);
            for (const n of circuit.nodes) if (n.type === 'in' && n.label === v) n.value = value;
          });
          render();
        };
        info.append(h('h4', {}, t('truthTable')), h('p', { class: 'muted hint' }, t('truthRowHint')), truthTableEl(table, current, pickRow));
      } catch (e) { info.append(h('p', { class: 'muted' }, e.message)); }
    }
  }

  /* interaction */
  const pointOf = e => {
    const r = host.querySelector('svg').getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  host.addEventListener('pointerdown', e => {
    host.focus();
    const pin = e.target.closest?.('[data-pin]');
    const wire = e.target.closest?.('[data-wire]');
    const node = e.target.closest?.('g.node');
    if (pin) {
      e.preventDefault();
      const n = nodeById(Number(pin.dataset.node));
      const fromOut = pin.dataset.pin === 'out';
      const start = fromOut ? outputPin(n) : inputPin(n, Number(pin.dataset.index));
      drag = { wire: { fromOut, node: n.id, index: Number(pin.dataset.index || 0), start, cursor: pointOf(e) } };
      track();
    } else if (node) {
      e.preventDefault();
      const n = nodeById(Number(node.dataset.id));
      state.selected = { kind: 'node', id: n.id };
      const p = pointOf(e);
      drag = { id: n.id, dx: p.x - n.x, dy: p.y - n.y, moved: false };
      render();
      track();
    } else if (wire) {
      state.selected = { kind: 'wire', index: Number(wire.dataset.wire) };
      render();
    } else if (e.target.closest('svg')) {
      state.selected = null;
      render();
    }
  });

  function track() {
    const move = e => {
      if (!drag) return;
      const p = pointOf(e);
      if (drag.wire) drag.wire.cursor = p;
      else {
        const n = nodeById(drag.id);
        const nx = Math.max(0, Math.round((p.x - drag.dx) / 5) * 5), ny = Math.max(0, Math.round((p.y - drag.dy) / 5) * 5);
        if (nx !== n.x || ny !== n.y) { drag.moved = true; n.x = nx; n.y = ny; }
      }
      render();
    };
    const up = e => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const d = drag;
      drag = null;
      if (d?.wire) {
        const target = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('[data-pin]');
        if (target) {
          const other = nodeById(Number(target.dataset.node));
          const here = d.wire;
          if (here.fromOut && target.dataset.pin === 'in') connect(c(), here.node, other.id, Number(target.dataset.index));
          else if (!here.fromOut && target.dataset.pin === 'out') connect(c(), other.id, here.node, here.index);
        }
      } else if (d && !d.moved) {
        const n = nodeById(d.id);
        if (n?.type === 'in') n.value = !n.value;
      }
      render();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function deleteSelection() {
    const sel = state.selected;
    if (!sel) return;
    if (sel.kind === 'node') removeNode(c(), sel.id);
    else c().wires.splice(sel.index, 1);
    state.selected = null;
    render();
  }
  host.addEventListener('keydown', e => {
    if ((e.key === 'Delete' || e.key === 'Backspace') && !(e.target instanceof HTMLInputElement)) { e.preventDefault(); deleteSelection(); }
  });

  const palette = h('div', { class: 'logic-bar palette' },
    h('span', { class: 'bar-label' }, t('addGate')),
    h('button', { class: 'small', onclick: () => place('in') }, t('gateIn')),
    ...GATE_TYPES.map(g => h('button', { class: 'small', onclick: () => place(g) }, GATE_LABEL[g])),
    h('button', { class: 'small', onclick: () => place('out') }, t('gateOut')),
    h('span', { class: 'spacer' }),
    h('button', { class: 'small', onclick: deleteSelection }, t('deleteSelection')),
    h('button', { class: 'small', onclick: () => { state.circuit = newCircuit(); state.selected = null; render(); } }, t('clearCircuit')));

  function place(type) {
    // Drop new elements in a free spot, staggered so they do not stack.
    const count = c().nodes.length;
    const n = addNode(c(), type, 40 + (count % 6) * 90, 30 + Math.floor(count / 6) * 70 + (count % 6) * 10);
    state.selected = { kind: 'node', id: n.id };
    render();
  }

  const pane = h('div', { class: 'logic-pane' }, palette, host, nameBox, h('p', { class: 'muted hint' }, t('circuitHint')), info);
  pane.refresh = render;
  render();
  return pane;
}

/* ---------- gate reference ---------- */

const GATE_REFERENCE = [
  { type: 'not', expr: 'NOT A', algebra: "X = A'" },
  { type: 'and', expr: 'A AND B', algebra: 'X = A · B' },
  { type: 'or', expr: 'A OR B', algebra: 'X = A + B' },
  { type: 'nand', expr: 'A NAND B', algebra: "X = (A · B)'" },
  { type: 'nor', expr: 'A NOR B', algebra: "X = (A + B)'" },
  { type: 'xor', expr: 'A XOR B', algebra: "X = A ⊕ B = A' · B + A · B'" },
  { type: 'xnor', expr: 'A XNOR B', algebra: "X = (A ⊕ B)'" },
];

function gateSymbol(type) {
  const two = inputCount(type) === 2;
  const pins = two
    ? '<path d="M0 12 H-0 M-22 12 H0 M-22 32 H0" class="ref-line"/>'
    : '<path d="M-22 22 H0" class="ref-line"/>';
  const out = '<path d="M70 22 H92" class="ref-line"/>';
  return h('div', { class: 'gate-symbol', html: `<svg width="130" height="60" viewBox="-30 -8 130 60" class="circuit-svg"><g class="gate-body">${pins}${out}${gatePath(type)}</g></svg>` });
}

function buildGatesPane(switchTab) {
  const cards = GATE_REFERENCE.map(g => {
    const table = truthTable(parseOutputs(`X = ${g.expr}`));
    return h('div', { class: 'gate-card' },
      gateSymbol(g.type),
      h('div', { class: 'gate-info' },
        h('h4', {}, `${GATE_LABEL[g.type]}`),
        h('p', {}, t(`gate_${g.type}`)),
        h('p', { class: 'gate-eq' }, h('code', {}, `X = ${g.expr}`), h('code', {}, g.algebra)),
        h('p', { class: 'muted' }, h('i', {}, t(`gateModel_${g.type}`))),
        h('button', { class: 'small', onclick: () => { state.text = `X = ${g.expr}`; switchTab('expression'); } }, t('gateTry'))),
      truthTableEl(table));
  });
  return h('div', { class: 'logic-pane' }, h('p', { class: 'muted' }, t('gatesIntro')), ...cards);
}

/* ---------- window ---------- */

export async function openLogicTool() {
  let tabs;
  const panes = {};
  const switchTab = name => {
    state.tab = name;
    for (const [k, p] of Object.entries(panes)) p.hidden = k !== name;
    tabs.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    panes[name].refresh?.();
  };
  panes.expression = buildExpressionPane(switchTab);
  panes.circuit = buildCircuitPane(switchTab);
  panes.gates = buildGatesPane(switchTab);
  tabs = h('div', { class: 'logic-tabs', role: 'tablist' },
    ...[['expression', 'tabExpression'], ['circuit', 'tabCircuit'], ['gates', 'tabGates']].map(([k, key]) =>
      h('button', { 'data-tab': k, role: 'tab', onclick: () => switchTab(k) }, t(key))));
  const body = h('div', { class: 'logic-tool' }, tabs, panes.expression, panes.circuit, panes.gates);
  queueMicrotask(() => switchTab(state.tab));
  await modal({ title: t('logicTitle'), body, wide: true, cls: 'tool', buttons: [{ label: t('close'), value: null }] });
}
