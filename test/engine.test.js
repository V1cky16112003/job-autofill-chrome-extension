// The generic scanner, on a form from no known site, in a page that does not have focus.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';

const HTML = `<form onsubmit="window.sent = true; return false">
  <label for="n">Full name *</label><input id="n" required>
  <label>Email <input id="e" value="keep@me.com"></label>
  <fieldset><legend>Can you travel?</legend><label><input type="radio" name="t" value="y"> Yes</label><label><input type="radio" name="t" value="n"> No</label></fieldset>
  <div><p>Pick your tools</p><div><label><input type="checkbox" name="k"> Git</label><label><input type="checkbox" name="k"> SQL</label></div></div>
  <label for="s">Level</label><select id="s"><option value="">Select</option><option value="1">Junior</option><option value="2">Senior</option></select>
  <label id="cl">City</label><input id="c" role="combobox" aria-labelledby="cl" aria-expanded="false" aria-controls="list">
  <div id="list" role="listbox" hidden><div role="option">Paris</div><div role="option">London, England, United Kingdom</div></div>
  <ul role="listbox"><li role="option">London, United Kingdom</li></ul>
  <label for="f">Upload CV</label><input id="f" type="file">
  <input type="password" aria-label="Password"><input type="hidden" name="h"><input style="display:none" aria-label="Trap">
  <button>Submit</button></form>
  <script>
    c.onclick = () => { list.hidden = !list.hidden; c.setAttribute('aria-expanded', !list.hidden); };
    list.onclick = (e) => { c.value = e.target.textContent; list.hidden = true; c.setAttribute('aria-expanded', false); };
    document.hasFocus = () => false;
  </script>`;

test('generic form: reads, fills, keeps existing answers, never submits', async (t) => {
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(HTML);
  await page.addScriptTag({ path: path.resolve(import.meta.dirname, '../extension/engine.js') });
  const fields = await page.evaluate(() => jobFill.scan());
  assert.deepEqual(fields.map((f) => [f.label, f.type]), [
    ['Full name *', 'text'], ['Email', 'text'], ['Can you travel?', 'radio'], ['Pick your tools', 'checkbox'],
    ['Level', 'select'], ['City', 'combo'], ['Upload CV', 'file'],
  ]);
  assert.equal(fields[0].required, true);
  assert.equal(fields[1].current, 'keep@me.com');
  assert.deepEqual(fields[5].options, ['Paris', 'London, England, United Kingdom'], 'ignores the other list on the page');

  const values = [['Test Person'], null, ['No'], ['Git', 'SQL'], ['Senior'], ['London, United Kingdom'], ['cv']];
  const done = await page.evaluate(
    (a) => jobFill.fill(a, { name: 'cv.pdf', base64: btoa('%PDF') }),
    values.flatMap((v, id) => (v ? [{ id, values: v }] : [])),
  );
  assert.ok(Object.values(done).every(Boolean), JSON.stringify(done));
  assert.deepEqual(
    await page.evaluate(() => [n.value, e.value, document.querySelector('[name=t]:checked').value, document.querySelectorAll('[name=k]:checked').length, s.value, c.value, f.files[0].name, window.sent ?? false]),
    ['Test Person', 'keep@me.com', 'n', 2, '2', 'London, England, United Kingdom', 'cv.pdf', false],
  );
  assert.equal((await page.evaluate(() => jobFill.fill([{ id: 4, values: ['Wizard'] }])))[4], false, 'an option that is not offered fails');
});

test('reads the question above a "Yes" box, and skips a form that is still hidden', async (t) => {
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: `<form id="application-form">
    <div class="field-wrapper"><fieldset><legend>You consent to us keeping your data</legend><input type="checkbox" id="y"><label for="y">Yes</label></fieldset></div>
    <div class="field-wrapper"><span class="upload-label">Resume/CV</span><input type="file" style="display:none"></div></form>` }));
  await page.goto('https://job-boards.greenhouse.io/x');
  await page.addScriptTag({ path: path.resolve(import.meta.dirname, '../extension/engine.js') });
  const labels = () => page.evaluate(async () => (await jobFill.scan()).map((f) => f.label));
  assert.deepEqual(await labels(), ['You consent to us keeping your data', 'Resume/CV']);
  await page.evaluate(() => (document.forms[0].style.display = 'none'));
  assert.deepEqual(await labels(), []);
});

test('Ashby education: each box gets its own label, and a school is chosen by its name line', async (t) => {
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: `<div id="form"><div data-field-path="edu">
    <label class="ashby-application-form-question-title">Education History</label>
    <div><label>School</label><div><input id="sc" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="res"></div></div>
    <div id="res" role="listbox"></div>
    <div><label for="dg">Degree</label><input id="dg"></div>
    <div><label>Start Date</label><div><div><select id="m"><option value="">Month...</option><option>January</option></select></div>
      <div><select id="y"><option value="">Year...</option><option>2024</option><option>2023</option></select></div></div></div>
    </div></div>
    <script>
      sc.oninput = () => { sc.setAttribute('aria-expanded', !!sc.value);
        res.innerHTML = sc.value ? '<div role="option"><span>Imperial Valley College</span><br>United States</div><div role="option"><span>Imperial College London</span><br>United Kingdom<br>imperial.ac.uk</div>' : ''; };
      res.onclick = (e) => { sc.value = e.target.closest('[role=option]').querySelector('span').textContent; res.innerHTML = ''; sc.setAttribute('aria-expanded', false); };
    </script>` }));
  await page.goto('https://jobs.ashbyhq.com/x/y/application');
  await page.addScriptTag({ path: path.resolve(import.meta.dirname, '../extension/engine.js') });
  const fields = await page.evaluate(() => jobFill.scan());
  assert.deepEqual(fields.map((f) => [f.label, f.type]), [['School', 'combo'], ['Degree', 'text'], ['Start Date Month...', 'select'], ['Start Date Year...', 'select']]);
  const done = await page.evaluate(() => jobFill.fill([{ id: 0, values: ['Imperial College London'] }, { id: 3, values: ['2023'] }]));
  assert.deepEqual(done, { 0: true, 3: true });
  assert.deepEqual(await page.evaluate(() => [sc.value, y.value]), ['Imperial College London', '2023']);
});
