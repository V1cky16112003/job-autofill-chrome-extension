// Runs the real extension on live forms with made-up details: node test/live.mjs [url ...]
// Every request that could send data to a site is blocked, so nothing can be uploaded or submitted.
import { chromium } from 'playwright';
import { browserOptions } from './browser.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../server/server.js';

const ext = path.resolve(process.env.JOBFILL_EXT ?? path.join(import.meta.dirname, '../extension'));
const urls = process.argv.slice(2);
if (!urls.length) throw new Error('Give one or more application form URLs');

// Stand-in for Claude: answers every question it is sent, and prints them.
const TOKEN = 'live-test';
const server = createServer(TOKEN, async ({ questions }) => {
  console.log('  sent to AI:', questions.map((q) => `${q.question.slice(0, 60)} [${q.type}${q.options ? ` ${q.options.length} options` : ''}]`));
  return questions.map((q) => ({ id: q.id, values: [q.options?.[0] ?? 'Test answer'] }));
}).listen(8787, '127.0.0.1');

const ctx = await chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'jobfill-')), {
  ...browserOptions, headless: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
const blocked = [];
await ctx.route(/^https:/, (route) => {
  const r = route.request();
  // Ashby loads the form itself and its city search through these read-only POSTs.
  const read = /ashbyhq\.com\/api\/non-user-graphql\?op=Api(JobPosting|OrganizationFromHostedJobsPageName|AutocompleteGeoLocation)$/.test(r.url());
  if (read || ['GET', 'HEAD', 'OPTIONS'].includes(r.method())) return route.continue();
  blocked.push(route.request().url().slice(0, 90));
  return route.abort();
});
const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
const panel = await ctx.newPage();
await panel.goto(`chrome-extension://${new URL(worker.url()).host}/panel.html`);
await panel.evaluate((n8nToken) => chrome.storage.local.set({
  n8nToken,
  profile: { firstName: 'Test', lastName: 'Person', email: 'test@example.com', phone: '+44 7700 900123', country: 'United Kingdom', location: 'London, United Kingdom', linkedin: 'https://linkedin.com/in/test', github: 'https://github.com/test', website: 'https://example.com', company: 'Example Ltd', useAi: true },
  cv: { name: 'test-cv.pdf', base64: btoa('%PDF-1.4 test') }, saved: {},
}), TOKEN);
for (const url of urls) {
  console.log('\n===', url);
  const job = await ctx.newPage();
  await job.goto(url, { waitUntil: 'domcontentloaded' });
  await job.waitForTimeout(5000);
  await job.bringToFront();
  const fill = async () => {
    await panel.evaluate(() => document.getElementById('fill').click());
    await panel.waitForFunction(() => !document.getElementById('fill').disabled, null, { timeout: 120000 });
  };
  await fill();
  console.log(' ', await panel.textContent('#status'));
  for (const li of await panel.$$eval('#results li', (l) => l.map((x) => `${x.querySelector('.jump').textContent.slice(0, 70)} | ${x.querySelector('small').textContent}`))) console.log('   ', li);
  // Pressing Fill again must not upload the CV again or change what is there.
  const sent = blocked.length;
  await fill();
  console.log('  second press:', await panel.textContent('#status'));
  console.log('    filled again:', await panel.$$eval('#results li', (l) => l.filter((x) => /From: (?!already)/.test(x.textContent)).map((x) => x.querySelector('.jump').textContent.slice(0, 50))), 'new sends:', [...new Set(blocked.slice(sent))]);
  await job.screenshot({ path: path.join(tmpdir(), `jobfill-${new URL(url).host}.png`), fullPage: true });
  await job.close();
}
console.log('\nblocked sends:', [...new Set(blocked)]);
await panel.screenshot({ path: path.join(tmpdir(), 'jobfill-panel.png'), fullPage: true });
await ctx.close();
server.close();
