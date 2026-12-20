// Pseudocode editor: write Cambridge-style pseudocode, see it turn into a flowchart as you type, and apply it.
import { t } from '../core/i18n.js';
import { parsePseudocode, PseudoError } from '../core/pseudoparse.js';
import { h, modal } from './dialogs.js';

export const PSEUDO_EXAMPLE = `// Average of numbers typed by the user, until 0 is entered
DECLARE total : INTEGER
DECLARE count : INTEGER
DECLARE n : INTEGER

FUNCTION Average(sum : INTEGER, items : INTEGER) RETURNS REAL
   RETURN sum / items
ENDFUNCTION

total ← 0
count ← 0
INPUT n
WHILE n <> 0
   total ← total + n
   count ← count + 1
   INPUT n
ENDWHILE
IF count > 0 THEN
   OUTPUT "Average: ", Average(total, count)
ELSE
   OUTPUT "No numbers"
ENDIF
`;

/*
 The pseudocode editor (text + live flowchart preview) as a plain element, usable in a dialog or in a tab.
 options: { text, note, preview(func) → svg markup, openFile() → Promise<string|null>, actions: extra toolbar elements }
*/
export function createPseudoEditor({ text = '', note = '', preview, openFile, actions = [] }) {
  const area = h('textarea', { class: 'pseudo-input', spellcheck: 'false', wrap: 'off', value: text, 'aria-label': t('pseudoTitle'), placeholder: t('pseudoPlaceholder') });
  const gutter = h('pre', { class: 'pseudo-gutter', 'aria-hidden': 'true' });
  const status = h('div', { class: 'pseudo-status' });
  const messages = h('ul', { class: 'pseudo-messages' });
  const chart = h('div', { class: 'pseudo-chart' });
  const funcSelect = h('select', { 'aria-label': t('pseudoFunction') });
  const auto = h('input', { type: 'checkbox', checked: true });
  let result = null; // last successful parse
  let errorLine = null;

  function drawGutter() {
    const lines = area.value.split('\n').length;
    gutter.replaceChildren(...Array.from({ length: Math.max(lines, 1) }, (_, i) => h('div', { class: i + 1 === errorLine ? 'err' : '' }, String(i + 1))));
    gutter.scrollTop = area.scrollTop;
  }

  function selectLine(n) {
    const lines = area.value.split('\n');
    let start = 0;
    for (let i = 0; i < n - 1 && i < lines.length; i++) start += lines[i].length + 1;
    area.focus();
    area.setSelectionRange(start, start + (lines[n - 1] || '').length);
    area.scrollTop = Math.max(0, (n - 3) * 20);
  }

  // While the text has an error the last good flowchart stays visible, dimmed.
  function drawChart() {
    chart.classList.toggle('stale', !result && !!chart.firstChild);
    if (!result || !preview) { if (!area.value.trim()) chart.replaceChildren(); return; }
    chart.replaceChildren();
    const f = result.program.functions[Number(funcSelect.value) || 0] || result.program.functions[0];
    chart.innerHTML = preview(f);
  }

  const lineLink = (n, message) => h('li', {}, n ? h('button', { class: 'link', onclick: () => selectLine(n) }, t('pseudoLine', { n })) : null, ' ', message);

  function update() {
    drawGutter();
    messages.replaceChildren();
    errorLine = null;
    if (!area.value.trim()) {
      status.className = 'pseudo-status';
      status.textContent = t('pseudoEmpty');
      result = null;
      funcSelect.replaceChildren();
      drawChart();
      drawGutter();
      return;
    }
    try {
      result = parsePseudocode(area.value, { autoDeclare: auto.checked });
      status.className = 'pseudo-status ok';
      status.textContent = `✓ ${t('pseudoValid')}`;
      for (const w of result.warnings) messages.append(lineLink(w.line, w.message));
      const keep = funcSelect.value;
      funcSelect.replaceChildren(...result.program.functions.map((f, i) => h('option', { value: i }, f.name)));
      if (keep && Number(keep) < result.program.functions.length) funcSelect.value = keep;
    } catch (e) {
      if (!(e instanceof PseudoError)) throw e;
      result = null;
      errorLine = e.line;
      status.className = 'pseudo-status bad';
      status.replaceChildren(h('button', { class: 'link', onclick: () => selectLine(e.line) }, t('pseudoLine', { n: e.line })), ` ${e.message}`);
    }
    drawChart();
    drawGutter();
  }

  let timer = null;
  area.addEventListener('input', () => { clearTimeout(timer); drawGutter(); timer = setTimeout(update, 250); });
  area.addEventListener('scroll', () => { gutter.scrollTop = area.scrollTop; });
  area.addEventListener('keydown', e => {
    // Tab indents by three spaces (the Cambridge convention) instead of leaving the field.
    if (e.key === 'Tab') {
      e.preventDefault();
      const { selectionStart: a, selectionEnd: b, value } = area;
      area.value = `${value.slice(0, a)}   ${value.slice(b)}`;
      area.setSelectionRange(a + 3, a + 3);
      area.dispatchEvent(new Event('input'));
    }
  });
  funcSelect.addEventListener('change', drawChart);
  auto.addEventListener('change', update);

  const tools = h('div', { class: 'logic-bar' },
    openFile ? h('button', { class: 'small', onclick: async () => { const txt = await openFile(); if (txt != null) { area.value = txt; update(); } } }, t('pseudoOpenFile')) : null,
    h('button', { class: 'small', onclick: () => { area.value = PSEUDO_EXAMPLE; update(); } }, t('pseudoExample')),
    h('label', { class: 'check' }, auto, t('pseudoAutoDeclare')),
    ...actions);

  const body = h('div', { class: 'pseudo-tool' },
    note ? h('p', { class: 'muted hint' }, note) : null,
    h('div', { class: 'pseudo-split' },
      h('div', { class: 'pseudo-left' }, tools, h('div', { class: 'pseudo-editor' }, gutter, area), status, messages),
      h('div', { class: 'pseudo-right' },
        h('div', { class: 'logic-bar' }, h('span', { class: 'bar-label' }, t('pseudoPreview')), funcSelect), chart)));
  queueMicrotask(update);
  return {
    body,
    getResult: () => result,
    getText: () => area.value,
    setText: v => { area.value = v; update(); },
    focus: () => area.focus(),
    update,
  };
}

/*
 Opens the editor in a dialog and resolves with the parsed program (or null when cancelled).
 options: { title, text, note, applyLabel, preview(func) → svg markup, openFile() → Promise<string|null> }
*/
export async function editPseudocode({ title, text = '', note = '', applyLabel, preview, openFile }) {
  const ed = createPseudoEditor({ text, note, preview, openFile });
  const choice = await modal({
    title: title || t('pseudoTitle'), body: ed.body, wide: true, cls: 'tool',
    buttons: [{ label: applyLabel || t('pseudoApply'), value: 'apply', primary: false }, { label: t('cancel'), value: null }],
    validate: () => (ed.getResult() ? '' : t('pseudoCannotApply')),
  });
  return choice === 'apply' && ed.getResult() ? ed.getResult().program : null;
}
