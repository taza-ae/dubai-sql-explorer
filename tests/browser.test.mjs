// The page in a real browser, served by a plain static server.
//
//   node tests/browser.test.mjs            uses the Chrome installed on the machine (set CHROME_PATH for another one)
//   SHOTS=some/folder node tests/...       also saves screenshots at 1440 px and 390 px
//   SITE=dist/space node tests/...         the same checks on the folder for the Hugging Face Space
//
// It clicks every ready question and checks the answer against the figures in catalog/questions.json,
// then the link, the CSV, the citation, the block on outside addresses and the 390 px layout.
import { readFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { serve } from './helpers/server.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DOCS = resolve(ROOT, process.env.SITE || 'docs');
const questions = JSON.parse(readFileSync(join(ROOT, 'catalog', 'questions.json'), 'utf8'));
const catalog = JSON.parse(readFileSync(join(DOCS, 'catalog.json'), 'utf8'));
const SHOTS = process.env.SHOTS;
const WAIT = 90000;

let failed = 0, passed = 0;
async function check(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (err) { failed++; console.log(`FAIL ${name}\n     ${String(err && err.message || err).split('\n').join('\n     ')}`); }
}
function must(cond, text) { if (!cond) throw new Error(text); }
const body = (sql) => sql.trim().replace(/;$/, '');
const agrees = (got, want) => (typeof want === 'string' ? got === want : typeof got === 'number' && Math.abs(got - want) < 1e-9);

const server = await serve(DOCS);
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
const problems = [];
const outside = [];
const blocked = [];

function watch(page) {
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(String(e)));
  // A request to another site may be started by a query; the page's content policy must stop it before it leaves.
  const foreign = (u) => !u.startsWith(server.url) && !u.startsWith('blob:') && !u.startsWith('data:');
  page.on('requestfailed', (r) => { if (foreign(r.url())) blocked.push(`${r.url()} ${r.failure() && r.failure().errorText}`); });
  page.on('response', (r) => { if (foreign(r.url())) outside.push(r.url()); });
  page.on('requestfinished', (r) => { if (foreign(r.url())) outside.push(r.url()); });
}

// The run is over when the button is free again and the heading or the error is on screen.
async function settled(page) {
  await page.waitForFunction(() => !document.getElementById('run').disabled
    && (!document.getElementById('out-head').hidden || document.getElementById('note').classList.contains('bad')), null, { timeout: WAIT });
}
async function ask(page, sql) {
  await page.fill('#sql', sql);
  await page.click('#run');
  await settled(page);
}
const cells = (page) => page.$$eval('#grid td', (tds) => tds.map((td) => td.textContent));

try {
  /* ---- without scripts: the table list is already there ---- */
  await check('the table list and the questions are in the page before any script runs', async () => {
    const ctx = await browser.newContext({ javaScriptEnabled: false });
    const page = await ctx.newPage();
    await page.goto(server.url);
    must(await page.locator('details.t').count() === catalog.tables.length, 'not every table is listed');
    must(await page.locator('#questions button').count() === questions.length, 'not every question is listed');
    must((await page.locator('details.t[data-table="metro_stations"] .cols li').count()) === 12, 'columns of a table are missing');
    await ctx.close();
  });

  /* ---- desktop ---- */
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  watch(page);
  server.requests.length = 0;
  await page.goto(server.url);

  await check('first load is small: the engine and the data come after the page', async () => {
    await page.waitForFunction(() => window.dubaiSql, null, { timeout: WAIT });
    const first = server.requests.findIndex((p) => p.includes('/vendor/') || p.includes('/data/'));
    const early = server.requests.slice(0, first < 0 ? undefined : first);
    must(early.includes('/') && early.includes('/app.css') && early.includes('/app.js'), `page files were not asked first: ${early}`);
    const bytes = [...new Set(early)].reduce((n, p) => n + statSync(join(DOCS, p === '/' ? 'index.html' : p)).size, 0);
    must(bytes < 550000, `the page before the engine weighs ${bytes} bytes`);
    console.log(`     page before the engine: ${bytes.toLocaleString('en-US')} bytes in ${new Set(early).size} files`);
  });

  await check('the first question answers itself once the engine is ready', async () => {
    await settled(page);
    must(await page.textContent('#out-title') === questions[0].title, 'the first question did not run');
    must((await page.textContent('#engine')).includes('Engine ready: DuckDB'), 'the engine did not report ready');
    must(page.url().endsWith(`#q=${questions[0].id}`), 'the address does not name the question');
  });

  for (const q of questions) {
    await check(`question: ${q.title}`, async () => {
      await page.click(`#questions button[data-q="${q.id}"]`);
      await page.waitForFunction((id) => !document.getElementById('run').disabled
        && document.querySelector('#questions button[aria-pressed="true"]')?.dataset.q === id, q.id, { timeout: WAIT });
      must(!(await page.locator('#note.bad').isVisible()), `error: ${await page.textContent('#note')}`);
      must(await page.textContent('#out-title') === q.title, 'wrong heading');
      // the figures, asked from the engine of the page
      for (const c of q.checks) {
        const got = await page.evaluate(async (sql) => (await window.dubaiSql.run(sql)).rows[0][0], `WITH result AS (${body(q.sql)}) ${c.sql}`);
        must(agrees(got, c.equals), `${c.what}: the page gives ${JSON.stringify(got)}, the source says ${JSON.stringify(c.equals)}`);
      }
      // and what a visitor reads on the screen
      const seen = new Set(await cells(page));
      for (const text of q.shown) must(seen.has(text), `the table on the page does not show ${text}`);
      must((await page.textContent('#says')).includes(q.says), 'the line about the source is missing');
      must(await page.locator('#chart svg').isVisible(), 'no chart');
      const marks = q.chart.type === 'line' ? await page.locator('#chart path.ln').count() : await page.locator('#chart g path').count();
      must(marks >= q.chart.y.length, `the chart has ${marks} marks`);
      must(page.url().endsWith(`#q=${q.id}`), 'the address does not name the question');
      if (SHOTS && q.id === 'petrol-prices') { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, 'explorer-1440.png'), fullPage: false }); }
    });
  }

  await check('a chart tells its values on hover', async () => {
    await page.click('#questions button[data-q="petrol-prices"]');
    await settled(page);
    await page.locator('#chart svg').scrollIntoViewIfNeeded();
    const box = await page.locator('#chart svg').boundingBox();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5);
    await page.waitForSelector('#tip:not([hidden])', { timeout: 5000 });
    must(/super98/.test(await page.textContent('#tip')), 'the hover box does not name the series');
    await page.mouse.move(5, 5);
  });

  await check('a link to a ready question opens the same answer', async () => {
    const other = await ctx.newPage();
    watch(other);
    await other.goto(`${server.url}#q=rent-by-size`);
    await settled(other);
    must(await other.textContent('#out-title') === 'What does a flat rent for, by size?', 'wrong question');
    must(new Set(await cells(other)).has('65,000'), 'the answer is missing');
    await other.close();
  });

  const own = "SELECT station_name, trips_year\nFROM metro_ridership_annual\nWHERE year = 2025 AND mode = 'metro' -- é, ü and 数 survive a link\nORDER BY trips_year DESC\nLIMIT 3;";
  await check('a query of your own runs, and its link carries it', async () => {
    await ask(page, own);
    must(await page.textContent('#out-title') === 'Your query', 'wrong heading');
    must((await page.textContent('#out-meta')).startsWith('3 rows · 2 columns'), await page.textContent('#out-meta'));
    must(new Set(await cells(page)).has('24,121,587'), 'BurJuman 2025 trips are missing');
    must(/#sql=[01][A-Za-z0-9_-]+$/.test(page.url()), `address: ${page.url()}`);
    const other = await ctx.newPage();
    watch(other);
    await other.goto(page.url());
    await settled(other);
    must(await other.inputValue('#sql') === own, 'the link did not bring the same query');
    must(new Set(await cells(other)).has('24,121,587'), 'the link did not bring the same answer');
    await other.close();
  });

  await check('CSV download holds the whole result', async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#csv')]);
    const text = readFileSync(await download.path(), 'utf8');
    must(download.suggestedFilename() === 'dubai-sql-result.csv', download.suggestedFilename());
    const lines = text.replace(/^\uFEFF/, '').trim().split('\r\n');
    must(lines[0] === 'station_name,trips_year' && lines.length === 4, `CSV: ${JSON.stringify(lines)}`);
    must(lines[1] === 'BurJuman,24121587', lines[1]);
  });

  await check('"Cite this result" gives the credit line, the DOI and the licence of the source', async () => {
    await page.click('#cite');
    const text = await page.inputValue('#cite-text');
    const src = catalog.sources['dubai-metro'];
    must(text.includes(src.credit), 'no credit line');
    must(text.includes(`https://doi.org/${src.doi}`), 'no DOI');
    must(text.includes('Dubai Open Data Licence'), 'the Dubai Open Data Licence is not named');
    must(text.includes('#sql='), 'no link to the result');
    const bib = await page.inputValue('#cite-bib');
    must(bib.includes(`doi = {${src.doi}}`) && bib.includes('@misc{taza_dubai_sql_explorer'), 'BibTeX is incomplete');
    await page.click('#cite-box button[value="close"]');
    must(!(await page.locator('#cite-box').isVisible()), 'the box did not close');
  });

  await check('a join across repositories cites both sources', async () => {
    await page.click('#questions button[data-q="metro-rides-per-resident"]');
    await settled(page);
    await page.click('#cite');
    const text = await page.inputValue('#cite-text');
    for (const key of ['dubai-metro', 'dubai-growth']) must(text.includes(catalog.sources[key].credit) && text.includes(catalog.sources[key].doi), `${key} is not cited`);
    await page.click('#cite-box button[value="close"]');
  });

  await check('the page cannot reach any other site', async () => {
    for (const sql of ["SELECT * FROM read_csv('https://example.com/x.csv')", "SELECT * FROM 'https://raw.githubusercontent.com/taza-ae/dubai-metro/main/data/stations.csv'", "INSTALL spatial; LOAD spatial;"]) {
      await ask(page, sql);
      must(await page.locator('#note.bad').isVisible(), `this ran, and it should not: ${sql}`);
    }
    must(outside.length === 0, `requests left the site: ${outside.join(', ')}`);
    console.log(`     stopped by the content policy: ${blocked.join('; ')}`);
    must(blocked.length >= 2, 'the browser did not report the blocked requests');
  });

  await check('a mistake in the query is explained, and the next query works', async () => {
    await ask(page, 'SELECT * FROM no_such_table');
    must(/no_such_table/.test(await page.textContent('#note.bad')), 'the error does not name the table');
    await ask(page, 'SELECT count(*) AS n FROM climate_daily');
    must(new Set(await cells(page)).has('126,980'), 'the big table did not load');
    await ask(page, 'SHOW TABLES');
    must((await page.textContent('#out-meta')).startsWith(`${catalog.tables.length} rows`), 'SHOW TABLES does not list every table');
  });

  await check('a long result is cut on the screen and says so', async () => {
    await ask(page, "SELECT date, tmax_c FROM climate_daily WHERE point = 'coast' ORDER BY date");
    must(await page.locator('#grid tbody tr').count() === 500, 'more than 500 rows drawn');
    must((await page.textContent('#more')).includes('first 500 of 31,745 rows'), await page.textContent('#more'));
    must(await page.locator('#chart path.ln').count() === 1, 'no line for 31,745 days');
  });

  await check('the table list filters, previews and inserts', async () => {
    await page.fill('#find', 'diesel');
    const shown = await page.locator('details.t:visible').count();
    must(shown >= 1 && shown < 10, `"diesel" leaves ${shown} tables`);
    await page.fill('#find', 'islands');
    await page.click('details.t[data-table="islands"] summary');
    await page.click('button[data-preview="islands"]');
    await settled(page);
    must((await page.textContent('#out-meta')).startsWith('16 rows'), await page.textContent('#out-meta'));
    await page.fill('#find', '');
  });

  await ctx.close();

  /* ---- phone ---- */
  const phone = await browser.newContext({ viewport: { width: 390, height: 650 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const m = await phone.newPage();
  watch(m);
  await m.goto(server.url);
  const sideways = () => m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

  await check('390 px: the page fits, the first answer and its chart are there', async () => {
    await settled(m);
    must(await m.evaluate(() => window.scrollY) === 0, 'the question that runs by itself moved the page');
    must(await sideways() <= 0, `the page scrolls sideways by ${await sideways()} px`);
    must(await m.locator('#chart svg').isVisible(), 'no chart');
    const chart = await m.locator('#chart').boundingBox();
    must(chart.width <= 390, `the chart is ${chart.width} px wide`);
  });

  await check('390 px: every question fits', async () => {
    for (const q of questions) {
      await m.locator(`#questions button[data-q="${q.id}"]`).scrollIntoViewIfNeeded();
      await m.click(`#questions button[data-q="${q.id}"]`);
      await m.waitForFunction((id) => !document.getElementById('run').disabled
        && document.querySelector('#questions button[aria-pressed="true"]')?.dataset.q === id, q.id, { timeout: WAIT });
      must(await m.locator('#chart svg').isVisible(), `${q.id}: no chart`);
      must(await sideways() <= 0, `${q.id}: the page scrolls sideways by ${await sideways()} px`);
      const at = await m.evaluate(() => {
        const box = (id) => document.getElementById(id).getBoundingClientRect();
        return { title: box('out-title').top, chart: box('chart').top, high: window.innerHeight };
      });
      must(at.title >= 0 && at.title < 120, `${q.id}: after the tap the heading of the answer is at ${Math.round(at.title)} px`);
      must(at.chart < at.high - 250, `${q.id}: after the tap the chart starts at ${Math.round(at.chart)} px of ${at.high}`);
      if (SHOTS && q.id === 'busiest-metro-stations') await m.screenshot({ path: join(SHOTS, 'explorer-390.png'), fullPage: false });
      if (SHOTS && q.id === 'petrol-prices') { await m.locator('#out').scrollIntoViewIfNeeded(); await m.screenshot({ path: join(SHOTS, 'explorer-390-result.png'), fullPage: true }); }
    }
  });

  await check('390 px: a link to a question opens at its answer, and the button leads back to the questions', async () => {
    const linked = await phone.newPage();
    watch(linked);
    await linked.goto(`${server.url}#q=base-rate`);
    await settled(linked);
    const top = await linked.evaluate(() => document.getElementById('out-title').getBoundingClientRect().top);
    must(top >= 0 && top < 120, `the heading of the answer is at ${Math.round(top)} px`);
    await linked.click('#to-questions');
    must(await linked.locator('#questions button[data-q="base-rate"]').isVisible(), 'the questions are not there');
    const list = await linked.evaluate(() => document.getElementById('qs-h').getBoundingClientRect().top);
    must(list >= 0 && list < 120, `the list of questions is at ${Math.round(list)} px`);
    await linked.close();
  });

  await check('390 px: the table list opens over the page and a preview closes it', async () => {
    must(!(await m.locator('#tables').isVisible()), 'the list should start closed');
    await m.click('#open-tables');
    must(await m.locator('#tables').isVisible(), 'the list did not open');
    if (SHOTS) await m.screenshot({ path: join(SHOTS, 'explorer-390-tables.png'), fullPage: false });
    await m.fill('#find', 'metro_stations');
    await m.click('details.t[data-table="metro_stations"] summary');
    await m.click('button[data-preview="metro_stations"]');
    await settled(m);
    must(!(await m.locator('#tables').isVisible()), 'the list did not close');
    must((await m.textContent('#out-meta')).startsWith('76 rows'), await m.textContent('#out-meta'));
    must(await sideways() <= 0, 'a wide table makes the page scroll sideways');
  });
  await phone.close();

  await check('no errors in the console, nothing asked from another site', async () => {
    const real = problems.filter((p) => !/no_such_table|example\.com|raw\.githubusercontent|spatial|Failed to load resource/.test(p));
    must(real.length === 0, real.join('\n'));
    must(outside.length === 0, outside.join(', '));
  });
} finally {
  await browser.close();
  await server.close();
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
