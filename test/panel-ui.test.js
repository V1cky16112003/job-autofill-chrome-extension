import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

// PANEL_SHOTS=<folder> also saves a screenshot of each screen.
const shots = process.env.PANEL_SHOTS;
const url = 'https://jobs.lever.co/northwind/1';
const form = `<title>Analyst</title><form>
  <label for="a">First name</label><input id="a" name="first" required>
  <label for="b">Email</label><input id="b" type="email" required>
  <label for="c">What is your favourite chart?</label><input id="c" required></form>`;

test('the side panel: profile page, job card, fill, answers and CV', async (t) => {
  const ext = path.resolve(import.meta.dirname, '../extension');
  const ctx = await chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'jobfill-ui-')), {
    channel: 'chromium', headless: true, viewport: { width: 360, height: 820 }, deviceScaleFactor: 1.5,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });
  t.after(() => ctx.close());
  await ctx.route(/^https:/, (route) => route.fulfill({ contentType: 'text/html', body: form }));
  const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  const panel = await ctx.newPage();
  const errors = [];
  panel.on('pageerror', (e) => errors.push(e.message));
  panel.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const shot = async (name) => {
    if (!shots) return;
    await panel.waitForTimeout(1200);
    await panel.screenshot({ path: path.join(shots, `${name}.png`) });
  };
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/panel.html`);

  // First run opens the profile. Saving returns to the main page and shows the name.
  await panel.waitForSelector('#setup.open');
  await shot('1-first-run');
  await panel.fill('[name=firstName]', 'Alex');
  await panel.fill('[name=lastName]', 'Morgan');
  await panel.fill('[name=email]', 'alex@example.com');
  await panel.click('#jobsAdd');
  await panel.fill('[data-key=title]', 'Junior Analyst');
  await panel.fill('[data-key=company]', 'Fernhill');
  await panel.fill('[data-key=from]', '2024-06');
  await shot('2-work-history');
  await panel.click('text=Save profile');
  await panel.waitForSelector('#setup:not(.open)');
  assert.equal(await panel.textContent('#hello'), 'Alex Morgan');
  assert.equal(await panel.textContent('#initials'), 'AM');

  // Escape and Back both close a page, and focus returns to its row.
  await panel.click('[data-open=answers]');
  await panel.keyboard.press('Escape');
  assert.equal(await panel.evaluate(() => document.activeElement.dataset.open), 'answers');

  await panel.click('[data-open=original]');
  await panel.setInputFiles('#cv', { name: 'Alex Morgan CV.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
  await panel.waitForSelector('#previewOriginal:visible');
  await shot('3-original-cv');
  await panel.click('#original .back');

  await panel.evaluate((u) => chrome.storage.local.set({ jobs: { [u]: {
    url: u, id: 'x', cv: { name: 'Northwind CV.pdf', base64: btoa('%PDF-1.4'), company: 'Northwind', at: 1 },
    last: { state: 'done', cv: { name: 'Northwind CV.pdf', pages: 2 }, role: { status: 'scored', score: 4.2, title: 'Data Analyst', company: 'Northwind', verdict: 'Strong match. Your SQL and reporting work covers most of the advert.', gaps: ['No dbt experience shown'] } },
  } } }), url);
  const job = await ctx.newPage();
  await job.goto(url);
  await job.bringToFront();
  await panel.waitForSelector('.dial.go-ahead');
  assert.equal(await panel.textContent('#jobStatus'), 'CV ready.');
  assert.equal(await panel.textContent('#usingKind'), 'Customised for Northwind');
  await shot('4-scored');

  await panel.evaluate(() => document.getElementById('fill').click());
  await panel.waitForSelector('#results .ask');
  await panel.waitForFunction(() => !document.getElementById('fill').disabled);
  assert.match(await panel.textContent('#status'), /^2 of 3 fields filled/);
  assert.equal(await job.inputValue('#b'), 'alex@example.com');
  assert.ok(await panel.evaluate(() => document.getElementById('results').getBoundingClientRect().top < innerHeight / 2), 'the results are scrolled into view');
  await shot('5-filled');
  await panel.evaluate(() => {
    document.querySelector('.ask input').value = 'Bar';
    document.querySelector('.ask').requestSubmit();
  });
  await panel.waitForFunction(() => document.getElementById('savedCount').textContent === '1');
  assert.equal(await job.inputValue('#c'), 'Bar');

  await panel.evaluate(() => document.getElementById('mainCv').click());
  await panel.waitForFunction(() => document.getElementById('usingKind').textContent === 'Your original CV');

  // The daily switch: unusable without a token, then it shows and changes what the pipeline has saved.
  assert.equal(await panel.isDisabled('#daily'), true);
  let dailyOn = true;
  await ctx.route('http://127.0.0.1:5678/**', (route) => {
    const body = route.request().postDataJSON();
    if (body) dailyOn = body.action === 'daily-on';
    return route.fulfill({ json: body ? { id: '1' } : { state: 'done', daily: dailyOn } });
  });
  await panel.evaluate(() => {
    document.getElementById('token').value = 't0k';
    document.getElementById('token').dispatchEvent(new Event('change'));
  });
  await panel.waitForSelector('#daily:enabled:checked');
  await panel.evaluate(() => document.getElementById('daily').click());
  await panel.waitForSelector('#daily:enabled:not(:checked)');
  assert.equal(dailyOn, false);

  // The end of the list scrolls clear of the floating bar, and nothing is wider than the panel.
  const [end, dock, wide] = await panel.evaluate(() => {
    const root = document.getElementById('root');
    root.scrollTo({ top: root.scrollHeight, behavior: 'instant' });
    return [root.lastElementChild.getBoundingClientRect().bottom, document.getElementById('dock').getBoundingClientRect().top, root.scrollWidth > root.clientWidth];
  });
  assert.ok(end <= dock, `${end} is under the bar at ${dock}`);
  assert.equal(wide, false);
  assert.match(await panel.evaluate(() => getComputedStyle(document.getElementById('dock')).backdropFilter), /url\(/);
  await shot('6-bottom');
  assert.deepEqual(errors, []);
});
