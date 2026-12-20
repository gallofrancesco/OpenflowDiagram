// SQL visualizer: sample databases, a query editor, the result table and a clause-by-clause view of how the query runs.
import { t } from '../core/i18n.js';
import { SAMPLES, loadScript, execute, importCsv, formatValue, SqlError } from '../core/sql.js';
import { h, modal } from './dialogs.js';

const state = {
  sample: 'hospital',
  db: null,
  sql: '',
  result: null, // {error} | {results}
  view: 'result',
};

function resetDb() {
  state.db = loadScript(SAMPLES[state.sample].script);
}

function tableEl(columns, rows, { dropped = [], total = rows.length, tables = null, limit = 200 } = {}) {
  if (!columns.length) return h('p', { class: 'muted' }, t('sqlNoRows'));
  const head = h('tr', {}, ...columns.map((c, i) => h('th', {}, tables ? h('small', {}, tables[i], '.') : null, c)));
  const cell = v => h('td', { class: v === null ? 'null' : typeof v === 'number' ? 'num' : '' }, formatValue(v));
  const body = [
    ...rows.map(r => h('tr', {}, ...r.map(cell))),
    ...dropped.map(r => h('tr', { class: 'dropped' }, ...r.map(cell))),
  ];
  if (!body.length) body.push(h('tr', {}, h('td', { colspan: columns.length, class: 'muted' }, t('sqlNoRows'))));
  const extra = total > rows.length ? h('p', { class: 'muted' }, t('sqlShowing', { n: rows.length })) : null;
  return h('div', {}, h('div', { class: 'sql-scroll' }, h('table', { class: 'sql-table' }, h('thead', {}, head), h('tbody', {}, body))), extra);
}

const countLabel = n => (n === 1 ? t('sqlRowOne') : t('sqlRows', { n }));

function stageEl(stage, index) {
  const kept = stage.total;
  const badges = [h('span', { class: 'badge keep' }, stage.droppedTotal !== undefined ? t('sqlKept', { n: kept }) : countLabel(kept))];
  if (stage.droppedTotal) badges.push(h('span', { class: 'badge drop' }, t('sqlDroppedRows', { n: stage.droppedTotal })));
  return h('div', { class: 'stage' },
    h('div', { class: 'stage-head' }, h('span', { class: 'stage-n' }, index + 1), h('b', {}, stage.key), ...badges),
    h('code', { class: 'stage-clause' }, stage.clause || ''),
    h('p', { class: 'muted' }, t(`sqlStage_${stage.key}`)),
    tableEl(stage.columns, stage.rows, { dropped: stage.dropped || [], total: stage.total, tables: stage.key === 'FROM' ? stage.tables : null }));
}

export async function openSqlTool() {
  if (!state.db) { resetDb(); state.sql = SAMPLES[state.sample].queries[0].sql; }

  const dbSelect = h('select', { 'aria-label': t('sqlDatabase') },
    ...Object.entries(SAMPLES).map(([k, s]) => h('option', { value: k, selected: k === state.sample }, s.name)));
  const examples = h('select', { 'aria-label': t('sqlExamples') });
  const schema = h('div', { class: 'sql-schema' });
  const editor = h('textarea', { rows: 6, spellcheck: 'false', class: 'sql-input', 'aria-label': t('sqlQuery'), value: state.sql });
  const output = h('div', { class: 'sql-output' });
  const tabs = h('div', { class: 'logic-tabs' },
    ...[['result', 'sqlResult'], ['steps', 'sqlSteps']].map(([k, key]) => h('button', { 'data-tab': k, onclick: () => { state.view = k; draw(); } }, t(key))));

  function fillExamples() {
    examples.replaceChildren(h('option', { value: '' }, t('sqlExamples')),
      ...SAMPLES[state.sample].queries.map((q, i) => h('option', { value: i }, q.label)));
  }
  function drawSchema() {
    schema.replaceChildren(h('h5', {}, t('sqlTables')), ...state.db.list.map(tb => h('div', { class: 'sql-table-def' },
      h('button', { class: 'link', title: t('sqlRun'), onclick: () => { editor.value = `SELECT * FROM ${tb.name}`; run(); } }, tb.name),
      h('small', {}, `${tb.rows.length}`),
      h('div', { class: 'cols' }, tb.cols.map(c => `${c.name} ${c.type.toLowerCase()}`).join(', ')))));
  }
  function draw() {
    tabs.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.tab === state.view));
    output.replaceChildren();
    const r = state.result;
    if (!r) return;
    if (r.error) { output.append(h('p', { class: 'dialog-error-inline' }, r.error)); return; }
    const last = r.results[r.results.length - 1];
    if (last.type === 'message') {
      output.append(...r.results.map(x => h('p', { class: 'ok-note' }, x.message)));
      return;
    }
    if (state.view === 'result') {
      output.append(h('p', { class: 'muted' }, countLabel(last.rows.length)), tableEl(last.columns, last.rows));
    } else {
      output.append(h('p', { class: 'muted' }, t('sqlStepsHint')), ...last.stages.map(stageEl));
    }
  }
  function run() {
    state.sql = editor.value;
    try {
      state.result = { results: execute(state.db, editor.value) };
    } catch (e) {
      state.result = { error: e instanceof SqlError ? e.message : String(e.message || e) };
    }
    drawSchema();
    draw();
  }
  function changeDb() {
    state.sample = dbSelect.value;
    resetDb();
    state.sql = SAMPLES[state.sample].queries[0].sql;
    editor.value = state.sql;
    fillExamples();
    state.result = null;
    drawSchema();
    run();
  }
  dbSelect.addEventListener('change', changeDb);
  examples.addEventListener('change', () => {
    if (examples.value === '') return;
    editor.value = SAMPLES[state.sample].queries[Number(examples.value)].sql;
    examples.value = '';
    run();
  });
  editor.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); run(); }
  });

  fillExamples();
  drawSchema();
  const body = h('div', { class: 'sql-tool' },
    h('div', { class: 'sql-side' }, h('label', { class: 'field' }, h('span', {}, t('sqlDatabase')), dbSelect), schema,
      buildImport(),
      h('button', { class: 'small', onclick: changeDbReset }, t('sqlReset'))),
    h('div', { class: 'sql-main' },
      h('label', { class: 'field' }, h('span', {}, t('sqlQuery')), editor),
      h('div', { class: 'logic-bar' }, h('button', { class: 'primary', onclick: run }, `${t('sqlRun')} (Ctrl+Enter)`), examples),
      tabs, output));
  function buildImport() {
    const name = h('input', { type: 'text', placeholder: t('sqlTableName'), 'aria-label': t('sqlTableName') });
    const csv = h('textarea', { rows: 5, spellcheck: 'false', class: 'sql-input', 'aria-label': t('sqlImport') });
    const msg = h('p', { class: 'muted' }, t('sqlCsvHint'));
    const go = () => {
      try {
        const r = importCsv(state.db, name.value.trim(), csv.value);
        msg.className = 'ok-note';
        msg.textContent = t('sqlImported', r);
        name.value = ''; csv.value = '';
        drawSchema();
      } catch (e) {
        msg.className = 'dialog-error-inline';
        msg.textContent = e instanceof SqlError ? e.message : String(e.message || e);
      }
    };
    return h('details', { class: 'sql-import' }, h('summary', {}, t('sqlImport')), name, csv, msg, h('button', { class: 'small', onclick: go }, t('sqlImportBtn')));
  }
  function changeDbReset() { resetDb(); state.result = null; drawSchema(); draw(); }
  run();
  await modal({ title: t('sqlTitle'), body, wide: true, cls: 'tool', buttons: [{ label: t('close'), value: null }] });
}
