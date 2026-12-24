// Dubai SQL Explorer: the page. The table list is already in the HTML; this file adds the query box,
// the result, the chart, the link, the CSV and the citation. Nothing here talks to any other site.
import { Engine } from './engine.js';
import { drawChart, autoSpec, fmtNum } from './chart.js';

const HOME = location.origin + location.pathname; // links and citations name the address the page is served from
const SHOWN_ROWS = 500;
const MAX_LINK = 6000;     // longer queries are not put into the address
const MAX_SHARED = 200000; // bytes of SQL a link may unpack to
const $ = (id) => document.getElementById(id);

const ui = {
  sql: $('sql'), run: $('run'), stop: $('stop'), engine: $('engine'), progress: $('progress'),
  head: $('out-head'), title: $('out-title'), meta: $('out-meta'), note: $('note'), chart: $('chart'),
  says: $('says'), grid: $('grid'), more: $('more'), kind: $('chart-kind'), side: $('tables'),
  openSide: $('open-tables'), tip: $('tip'), citeBox: $('cite-box'),
};

const state = { asked: false, catalog: null, questions: [], engine: null, last: null, runId: 0, running: false, pending: null, hash: '' };

if (window !== window.parent && location.hostname.endsWith('.hf.space')) document.documentElement.dataset.hf = '';

/* ---------- small helpers ---------- */

function node(name, cls, text) {
  const n = document.createElement(name);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function b64u(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const unb64u = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function through(bytes, transform, limit) {
  const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (limit && size > limit) { await reader.cancel(); throw new Error('The query in this link is too long.'); }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

// SQL to a piece of an address and back: compressed where the browser can, plain otherwise.
async function pack(text) {
  const bytes = new TextEncoder().encode(text);
  if ('CompressionStream' in window) {
    const small = await through(bytes, new CompressionStream('deflate-raw'));
    if (small.length < bytes.length) return `1${b64u(small)}`;
  }
  return `0${b64u(bytes)}`;
}

async function unpack(code) {
  let bytes = unb64u(code.slice(1));
  if (code[0] === '1') bytes = await through(bytes, new DecompressionStream('deflate-raw'), MAX_SHARED);
  else if (code[0] !== '0' || bytes.length > MAX_SHARED) throw new Error('This link does not hold a query.');
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

async function copy(text, button, source) {
  const was = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    if (source) { source.focus(); source.select(); button.textContent = 'Selected: press Ctrl + C'; } else { window.prompt('Copy this link', text); }
  }
  setTimeout(() => { button.textContent = was; }, 1800);
}

// Bring the answer to the reader: on a phone, and on a low window, it starts below the questions and the query box.
// The first question, which runs by itself, moves nothing.
function reveal() {
  const top = $('out').getBoundingClientRect().top;
  const seen = !ui.chart.hidden ? ui.chart.getBoundingClientRect().bottom : top + 200;
  if (top >= 0 && seen <= window.innerHeight) return;
  $('out').scrollIntoView({ block: 'start', behavior: 'instant' });
}

const sameSql = (a, b) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
const questionFor = (sql) => state.questions.find((q) => sameSql(q.sql, sql)) || null;

/* ---------- engine status ---------- */

function status(s) {
  ui.engine.classList.remove('bad');
  if (s.state === 'loading') {
    ui.progress.hidden = false;
    ui.progress.value = Math.round(s.share * 100);
    ui.engine.textContent = `Loading the SQL engine: ${Math.round(s.share * 100)}% (about 8 MB, once)`;
    if (!state.last && !ui.note.classList.contains('bad')) say('The SQL engine is on its way: about 8 MB, once. Your browser keeps it for the next visit. The query runs as soon as it is here.');
    return;
  }
  ui.progress.hidden = true;
  if (s.state === 'tables') ui.engine.textContent = s.count === 1 ? 'Fetching one table…' : `Fetching ${s.count} tables…`;
  else if (s.state === 'running') ui.engine.textContent = 'Running…';
  else if (s.state === 'ready') ui.engine.textContent = `Engine ready: DuckDB ${s.version}, running in this tab`;
  else if (s.state === 'stopped') ui.engine.textContent = 'Stopped. The engine starts again with the next query.';
}

function engineFailed(err) {
  ui.progress.hidden = true;
  ui.engine.classList.add('bad');
  ui.engine.textContent = 'The SQL engine did not start. It needs WebAssembly: a current Chrome, Edge, Firefox or Safari.';
  console.error(err);
}

/* ---------- running a query ---------- */

function say(text, bad) {
  ui.note.hidden = !text;
  ui.note.textContent = text || '';
  ui.note.classList.toggle('bad', Boolean(bad));
}

function busy(on) {
  state.running = on;
  ui.run.disabled = on;
  ui.stop.hidden = !on;
}

function cleanError(err) {
  let text = String((err && err.message) || err).replace(/^Error:\s*/, '');
  try { const j = JSON.parse(text); if (j && j.exception_message) text = `${j.exception_type || 'Error'}: ${j.exception_message}`; } catch { /* plain text already */ }
  if (/NetworkError|Failed to fetch|HTTP Error|Cannot open file "?https?:/i.test(text)) {
    text += '\n\nThis page cannot reach other sites: it reads only the tables in the list.';
  }
  return text;
}

async function run(sql, asked = true) {
  sql = sql.trim();
  if (asked) state.asked = true;
  if (!sql) { say('Write a query first, or pick one of the questions.'); return; }
  if (state.running) return;
  if (!state.engine) { state.pending = sql; return; }
  const id = ++state.runId;
  busy(true);
  if (asked && !state.last) reveal(); // the engine is still loading: show where the answer will be
  try {
    const result = await state.engine.run(sql);
    if (id !== state.runId) return;
    state.last = { sql, result, question: questionFor(sql) };
    show();
    if (state.asked) reveal();
    remember(state.last);
  } catch (err) {
    if (id !== state.runId) return;
    if (!state.engine.conn) engineFailed(err);
    else status({ state: 'ready', version: state.engine.version });
    say(cleanError(err), true);
    ui.head.hidden = ui.chart.hidden = ui.says.hidden = ui.grid.hidden = ui.more.hidden = true;
    state.last = null;
    if (state.asked) reveal();
  } finally {
    if (id === state.runId) { busy(false); state.asked = false; }
  }
}

function stop() {
  state.runId++;
  state.engine.stop();
  busy(false);
  say('Stopped.');
}

/* ---------- showing a result ---------- */

function show() {
  const { result, question } = state.last;
  const { columns, rows, total, ms, tables } = result;
  ui.head.hidden = false;
  ui.title.textContent = question ? question.title : 'Your query';
  const bits = [`${total.toLocaleString('en-US')} ${total === 1 ? 'row' : 'rows'}`, `${columns.length} ${columns.length === 1 ? 'column' : 'columns'}`,
    `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`];
  if (tables.length) bits.push(`from ${tables.join(', ')}`);
  ui.meta.textContent = bits.join(' · ');
  for (const b of document.querySelectorAll('#questions button')) b.setAttribute('aria-pressed', String(Boolean(question) && b.dataset.q === question.id));

  drawNow();

  ui.says.hidden = !question;
  if (question) {
    ui.says.replaceChildren(node('b', '', 'What the source says. '), document.createTextNode(`${question.says} `));
    ui.says.append(document.createTextNode('See '));
    question.refs.forEach((ref, i) => {
      const a = node('a', '', `${ref.source}, ${ref.file}`);
      a.href = ref.url;
      ui.says.append(a, document.createTextNode(i < question.refs.length - 1 ? ' and ' : '. '));
    });
    ui.says.append(document.createTextNode(`The tests compare ${question.checked} figures of this answer with the source on every build.`));
  }

  const table = node('table');
  const headRow = node('tr');
  for (const c of columns) { const th = node('th', c.kind === 'number' ? 'num' : '', c.name); th.title = c.type; th.scope = 'col'; headRow.append(th); }
  const thead = node('thead'); thead.append(headRow);
  const tbody = node('tbody');
  for (const row of rows.slice(0, SHOWN_ROWS)) {
    const tr = node('tr');
    row.forEach((v, i) => {
      if (v === null) tr.append(node('td', 'nul', 'null'));
      else if (columns[i].kind === 'number') tr.append(node('td', 'num', fmtNum(v, columns[i].name)));
      else {
        const text = String(v), td = node('td', '', text);
        if (text.length > 48) td.title = text;
        tr.append(td);
      }
    });
    tbody.append(tr);
  }
  table.append(thead, tbody);
  ui.grid.replaceChildren(table);
  ui.grid.hidden = columns.length === 0;
  ui.grid.scrollTop = 0;

  const notes = [];
  if (rows.length > SHOWN_ROWS) notes.push(`Showing the first ${SHOWN_ROWS} of ${total.toLocaleString('en-US')} rows.`);
  if (total > rows.length) notes.push(`The page keeps the first ${rows.length.toLocaleString('en-US')} rows of a result; the CSV has those.`);
  else if (rows.length > SHOWN_ROWS) notes.push('The CSV has all of them.');
  ui.more.hidden = !notes.length;
  ui.more.textContent = notes.join(' ');
}

function drawNow() {
  if (!state.last) return;
  const { result, question } = state.last;
  const kind = ui.kind.value;
  const spec = kind === 'auto' && question ? question.chart : autoSpec(result, kind);
  ui.chart.hidden = false; // measured while visible
  const why = drawChart(ui.chart, result, spec, ui.tip);
  ui.chart.hidden = Boolean(why) || spec.none !== undefined;
  say(why);
}

/* ---------- the link ---------- */

async function hashFor(last) {
  if (last.question) return `#q=${last.question.id}`;
  const code = await pack(last.sql);
  return code.length <= MAX_LINK ? `#sql=${code}` : '';
}

async function remember(last) {
  const hash = await hashFor(last);
  if (state.last !== last) return;
  state.hash = hash;
  history.replaceState(null, '', hash || location.pathname + location.search);
}

async function fromHash() {
  const hash = location.hash;
  if (!hash || hash === state.hash) return false;
  state.hash = hash;
  let sql = '';
  try {
    if (hash.startsWith('#q=')) {
      const q = state.questions.find((x) => x.id === decodeURIComponent(hash.slice(3)));
      if (q) sql = q.sql;
    } else if (hash.startsWith('#sql=')) sql = await unpack(hash.slice(5));
  } catch (err) {
    say(cleanError(err), true);
    return false;
  }
  if (!sql) return false;
  fill(sql);
  run(sql);
  return true;
}

/* ---------- CSV ---------- */

function csv(result) {
  const cell = (v) => {
    if (v === null) return '';
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [result.columns.map((c) => cell(c.name)).join(',')];
  for (const row of result.rows) lines.push(row.map(cell).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function download() {
  if (!state.last) return;
  const a = node('a');
  a.href = URL.createObjectURL(new Blob([csv(state.last.result)], { type: 'text/csv;charset=utf-8' }));
  a.download = `dubai-sql-${state.last.question ? state.last.question.id : 'result'}.csv`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

/* ---------- the citation ---------- */

function shareUrl() {
  return HOME + (state.hash || '');
}

function cite() {
  const { result } = state.last;
  const { sources, licences, tables } = state.catalog;
  const today = new Date().toISOString().slice(0, 10);
  const bySource = new Map();
  for (const name of result.tables) {
    const t = tables.find((x) => x.name === name);
    if (!bySource.has(t.source)) bySource.set(t.source, []);
    bySource.get(t.source).push(t);
  }
  const text = [`Result of a query in Dubai SQL Explorer by Taza (https://taza.ae), run on ${today}.`, shareUrl(), ''];
  const bib = [];
  if (!bySource.size) text.push('This result uses no table of the catalogue.');
  for (const [key, used] of bySource) {
    const s = sources[key];
    const kinds = [...new Set(used.map((t) => t.licence))].map((l) => licences[l].name).join('; ');
    text.push(`${used.length === 1 ? 'Table' : 'Tables'} ${used.map((t) => t.name).join(', ')}:`);
    text.push(`  Taza. ${s.title}, ${s.tag}.${s.doi ? ` https://doi.org/${s.doi}` : ` ${s.url}`}`);
    text.push(`  Credit line: ${s.credit}`);
    text.push(`  Licence: ${kinds}.${s.also ? ` ${s.also}` : ''}`);
    text.push('');
    bib.push(`@misc{taza_${key.replace(/-/g, '_')},`, '  author = {{Taza}},', `  title = {${s.title}},`,
      ...(s.year ? [`  year = {${s.year}},`] : []), `  version = {${s.tag.replace(/^v/, '')}},`,
      ...(s.doi ? ['  publisher = {Zenodo},', `  doi = {${s.doi}},`] : []), `  url = {${s.doi ? `https://doi.org/${s.doi}` : s.url}}`, '}', '');
  }
  bib.push('@misc{taza_dubai_sql_explorer,', '  author = {{Taza}},', '  title = {Dubai SQL Explorer},', `  year = {${today.slice(0, 4)}},`,
    `  url = {${HOME}},`, `  note = {Query run on ${today}}`, '}');
  $('cite-text').value = text.join('\n').trim();
  $('cite-bib').value = bib.join('\n');
  ui.citeBox.showModal();
}

/* ---------- the table list ---------- */

function sidePanel(open) {
  ui.side.classList.toggle('open', open);
  ui.openSide.setAttribute('aria-expanded', String(open));
}

const found = new Map(); // the text of each table's entry, read from the page once
function findText(entry) {
  if (!found.has(entry)) {
    const parts = [...entry.querySelectorAll('summary, .t-desc, .cols li, .t-src a:first-child')].map((n) => n.textContent);
    found.set(entry, parts.join(' ').replace(/\s+/g, ' ').toLowerCase());
  }
  return found.get(entry);
}

function filterTables() {
  const q = $('find').value.trim().toLowerCase();
  let any = false;
  for (const group of document.querySelectorAll('.group')) {
    let shown = 0;
    for (const t of group.querySelectorAll('.t')) {
      const hit = !q || findText(t).includes(q);
      t.hidden = !hit;
      if (hit) shown++;
    }
    group.hidden = !shown;
    any = any || shown > 0;
  }
  $('find-none').hidden = any;
}

function insertName(name) {
  const box = ui.sql;
  box.setRangeText(name, box.selectionStart, box.selectionEnd, 'end');
  box.focus();
}

/* ---------- wiring ---------- */

// Put a query into the box and make the box as tall as the query, within reason.
function fill(sql) {
  ui.sql.value = sql;
  ui.sql.rows = Math.min(9, Math.max(5, sql.split('\n').length + 1));
  ui.sql.scrollTop = 0;
}

function setQuery(sql) {
  fill(sql);
  run(sql);
}

ui.run.addEventListener('click', () => run(ui.sql.value));
ui.stop.addEventListener('click', stop);
ui.sql.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); run(ui.sql.value); } });
ui.kind.addEventListener('change', drawNow);
$('csv').addEventListener('click', download);
$('link').addEventListener('click', (ev) => copy(shareUrl(), ev.currentTarget));
$('cite').addEventListener('click', cite);
$('to-questions').addEventListener('click', () => { $('qs-h').scrollIntoView({ block: 'start' }); $('questions').querySelector('button[aria-pressed="true"]')?.focus({ preventScroll: true }); });
for (const b of document.querySelectorAll('[data-copy]')) b.addEventListener('click', () => copy($(b.dataset.copy).value, b, $(b.dataset.copy)));
$('find').addEventListener('input', filterTables);
ui.openSide.addEventListener('click', () => sidePanel(!ui.side.classList.contains('open')));
$('close-tables').addEventListener('click', () => sidePanel(false));
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') sidePanel(false); });
ui.side.addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b) return;
  if (b.dataset.preview) { sidePanel(false); setQuery(`SELECT *\nFROM ${b.dataset.preview}\nLIMIT 100;`); }
  if (b.dataset.insert) { sidePanel(false); insertName(b.dataset.insert); }
});
$('questions').addEventListener('click', async (ev) => {
  const b = ev.target.closest('button[data-q]');
  if (!b) return;
  await ready;
  const q = state.questions.find((x) => x.id === b.dataset.q);
  if (q) setQuery(q.sql);
});
window.addEventListener('hashchange', fromHash);

let redraw = 0, width = 0;
new ResizeObserver(() => {
  const w = ui.chart.clientWidth;
  if (!w || w === width) return;
  width = w;
  clearTimeout(redraw);
  redraw = setTimeout(drawNow, 120);
}).observe(ui.chart);

const json = (file) => fetch(new URL(file, import.meta.url)).then((r) => { if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`); return r.json(); });

const ready = Promise.all([json('catalog.json'), json('questions.json')]).then(async ([catalog, questions]) => {
  state.catalog = catalog;
  state.questions = questions;
  state.engine = new Engine(catalog, status);
  // The console can use the same engine: await dubaiSql.run('SELECT 42')
  window.dubaiSql = { run: (sql) => state.engine.run(sql), tables: catalog.tables.map((t) => t.name) };

  const asked = state.pending;
  state.pending = null;
  const fromLink = !asked && await fromHash();
  if (asked) { run(asked); return; }
  if (fromLink) return;
  fill(questions[0].sql);
  const saver = navigator.connection && navigator.connection.saveData;
  if (saver) {
    ui.engine.textContent = 'Data saver is on: the SQL engine (about 8 MB) loads when you run a query.';
    say('Pick a question above, or press Run.');
    return;
  }
  // Let the page paint first, then bring the engine in and answer the first question.
  requestAnimationFrame(() => setTimeout(() => run(questions[0].sql, false), 0));
}).catch((err) => {
  say(`The page could not load its table list: ${cleanError(err)}`, true);
});
