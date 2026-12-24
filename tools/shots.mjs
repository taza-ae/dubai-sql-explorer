// Pictures of the page for the README, taken from the real page with the real data.
//   node tools/shots.mjs <folder>     writes frames (frame-01.png ...), explorer-light.png, explorer-dark.png, phone.png
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { serve } from '../tests/helpers/server.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const out = process.argv[2] || join(ROOT, 'dist', 'shots');
mkdirSync(out, { recursive: true });
const server = await serve(join(ROOT, 'docs'));
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
const done = (page) => page.waitForFunction(() => !document.getElementById('run').disabled && !document.getElementById('out-head').hidden, null, { timeout: 90000 });
const pick = async (page, id) => {
  await page.click(`#questions button[data-q="${id}"]`);
  await page.waitForFunction((q) => !document.getElementById('run').disabled && document.querySelector('#questions button[aria-pressed="true"]')?.dataset.q === q, id, { timeout: 90000 });
  await page.evaluate(() => window.scrollTo(0, document.getElementById('sql-h').getBoundingClientRect().top + window.scrollY - 24));
  await page.waitForTimeout(250);
};
try {
  for (const scheme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 940 }, deviceScaleFactor: 2, colorScheme: scheme });
    const page = await ctx.newPage();
    await page.goto(server.url);
    await done(page);
    if (scheme === 'light') {
      let n = 0;
      for (const id of ['busiest-metro-stations', 'petrol-prices', 'hot-nights', 'sales-at-the-2m-line', 'one-point-on-a-home-loan', 'school-fees-by-curriculum']) {
        await pick(page, id);
        await page.screenshot({ path: join(out, `frame-${String(++n).padStart(2, '0')}.png`) });
      }
    }
    await pick(page, 'petrol-prices');
    await page.screenshot({ path: join(out, `explorer-${scheme}.png`) });
    await ctx.close();
  }
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  const m = await phone.newPage();
  await m.goto(server.url);
  await done(m);
  await m.locator('#out-title').scrollIntoViewIfNeeded();
  await m.evaluate(() => window.scrollBy(0, 300));
  await m.screenshot({ path: join(out, 'phone-dark.png') });
  await phone.close();
} finally {
  await browser.close();
  await server.close();
}
console.log(`pictures in ${out}`);
