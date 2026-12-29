import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { agree, fakePermissions, firstRun, hello, launch, save } from './browser.mjs';

// PANEL_SHOTS=<folder> also saves a screenshot of each screen.
const shots = process.env.PANEL_SHOTS;
const url = 'https://jobs.lever.co/northwind/1';
const form = `<title>Analyst</title><form>
  <label for="a">First name</label><input id="a" name="first" required>
  <label for="b">Email</label><input id="b" type="email" required>
  <label for="c">What is your favourite chart?</label><input id="c" required></form>`;

test('the side panel: profile page, job card, fill, answers and CV', async (t) => {
  const { ctx, panelUrl } = await launch({ viewport: { width: 360, height: 820 }, deviceScaleFactor: 1.5 });
  t.after(() => ctx.close());
  await ctx.route(/^https:/, (route) => route.fulfill({ contentType: 'text/html', body: form }));
  const panel = await ctx.newPage();
  await fakePermissions(panel);
  const errors = [];
  panel.on('pageerror', (e) => errors.push(e.message));
  panel.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const shot = async (name) => {
    if (!shots) return;
    await panel.waitForTimeout(1200);
    await panel.screenshot({ path: path.join(shots, `${name}.png`) });
  };
  await panel.goto(panelUrl);
  await firstRun(panel);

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

  await save(panel, { jobs: { [url]: {
    url, id: 'x', cv: { name: 'Northwind CV.pdf', base64: Buffer.from('%PDF-1.4').toString('base64'), company: 'Northwind', at: 1 },
    last: { state: 'done', cv: { name: 'Northwind CV.pdf', pages: 2 }, role: { status: 'scored', score: 4.2, title: 'Data Analyst', company: 'Northwind', verdict: 'Strong match. Your SQL and reporting work covers most of the advert.', gaps: ['No dbt experience shown'] } },
  } } });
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

  // The daily switch: asks first, is unusable without a token, then shows and changes what the pipeline has saved.
  assert.equal(await panel.textContent('#dailyNote'), 'Asks you first');
  await agree(panel, 'jobs');
  let dailyOn = true;
  let seen = null;
  await ctx.route('http://127.0.0.1:8787/**', (route) => {
    const proof = hello(route.request().url());
    if (proof) return route.fulfill({ json: proof });
    const body = route.request().postDataJSON();
    if (body) dailyOn = body.action === 'daily-on';
    return route.fulfill({ json: body ? { id: '1' } : { state: 'done', daily: dailyOn, seen } });
  });
  const saveToken = () => panel.evaluate(() => {
    document.getElementById('token').value = 't0k';
    document.getElementById('token').dispatchEvent(new Event('change'));
  });
  const note = (words) => panel.waitForFunction((w) => document.getElementById('dailyNote').textContent.includes(w), words);
  await saveToken();
  // Nothing runs the scan: it can be turned off, but not on.
  await note('On, but nothing runs it yet. Set it up with "npm run setup"');
  assert.equal(await panel.isEnabled('#daily'), true);
  dailyOn = false;
  await saveToken();
  await note('Set it up with');
  await panel.waitForSelector('#daily:disabled:not(:checked)');
  dailyOn = true;
  seen = Date.now() - 3 * 60 * 60_000;
  await saveToken();
  await note('has not run since');
  seen = Date.now();
  await saveToken();
  await note('while "npm start" or your own n8n is open');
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

// The two promises the whole tool rests on. If a change breaks this test, the change is wrong.
test('Fill never submits, never sends a personal question to the AI, and never fills a hidden box', async (t) => {
  const { ctx, panelUrl } = await launch();
  t.after(() => ctx.close());
  const personal = ['Do you need visa sponsorship?', 'Expected salary', 'Do you have a disability?', 'Gender', 'What is your ethnicity?', 'Date of birth'];
  const page = `<!doctype html><form id="application-form" onsubmit="window.sent = true">
    <label for="e">Email</label><input id="e"><label for="p">Phone</label><input id="p">
    <label for="trap">Phone number</label><input id="trap" style="position:absolute;left:-9999px">
    ${personal.map((q, i) => `<label for="q${i}">${q}</label><input id="q${i}">`).join('')}
    <label for="c">What is your favourite chart?</label><input id="c">
    <label><input type="checkbox" id="agree"> I agree to the terms</label>
    <button onclick="window.pressed = true">Submit application</button></form>`;
  const requests = [];
  let serverToken = 't0k';
  await ctx.route(/^https?:/, (route) => {
    const r = route.request();
    if (r.url() === 'http://127.0.0.1:8787/answers') {
      requests.push({ token: r.headers()['x-pipeline-token'], body: r.postDataJSON() });
      return route.fulfill({ json: { answers: [{ id: '0', values: ['Bar'] }] } });
    }
    if (r.url().startsWith('http://127.0.0.1:8787')) return route.fulfill({ json: hello(r.url(), serverToken) ?? { state: 'done', daily: false } });
    if (r.method() !== 'GET') requests.push({ unexpected: r.url() });
    return route.fulfill({ contentType: 'text/html', body: page });
  });
  const panel = await ctx.newPage();
  await fakePermissions(panel);
  await panel.goto(panelUrl);
  await firstRun(panel);
  const profile = { firstName: 'Alex', lastName: 'Morgan', email: 'alex@example.com', phone: '+44 7700 900123', address: '1 Secret Road', postcode: 'N1 1AA', location: 'London, United Kingdom', country: 'United Kingdom', skills: 'SQL', jobs: [], education: [] };
  await save(panel, { profile, n8nToken: 't0k' });
  await agree(panel, 'drafts');
  await panel.reload();
  await panel.waitForSelector('body:not(.gated)'); // a click before that is lost
  const job = await ctx.newPage();
  await job.goto(url);
  await job.bringToFront();
  const fill = async () => {
    await panel.evaluate(() => document.getElementById('fill').click());
    await panel.waitForFunction(() => /fields filled/.test(document.getElementById('status').textContent) && !document.getElementById('fill').disabled);
  };
  await fill();
  assert.equal(await job.inputValue('#e'), 'alex@example.com');
  assert.equal(await job.inputValue('#p'), '+44 7700 900123');
  assert.equal(await job.inputValue('#c'), 'Bar');
  assert.equal(await job.inputValue('#trap'), '');
  for (let i = 0; i < personal.length; i++) assert.equal(await job.inputValue(`#q${i}`), '', personal[i]);
  assert.equal(await job.isChecked('#agree'), false);
  assert.deepEqual(await job.evaluate(() => [window.sent, window.pressed]), [undefined, undefined]);
  assert.equal(job.url(), url);

  assert.equal(requests.length, 1);
  assert.equal(requests[0].token, 't0k');
  assert.deepEqual(requests[0].body.questions.map((q) => q.question), ['What is your favourite chart?']);
  assert.deepEqual(Object.keys(requests[0].body.profile).sort(), ['education', 'github', 'jobs', 'linkedin', 'skills', 'website']);
  assert.doesNotMatch(JSON.stringify(requests[0].body), /Secret Road|N1 1AA|7700|alex@|Morgan/);

  // Another program on the server's port does not know the token, and gets no question and no CV.
  serverToken = 'guess';
  await job.fill('#c', '');
  await fill();
  assert.match(await panel.textContent('#status'), /Wrong token/);
  assert.equal(requests.length, 1);
  serverToken = 't0k';

  // With drafts off, nothing leaves the job page at all.
  await panel.evaluate(async () => (await import('./gate.js')).consent.record('drafts', false));
  await job.fill('#c', '');
  await fill();
  assert.equal(requests.length, 1);
  assert.equal(await job.inputValue('#c'), '');
});
