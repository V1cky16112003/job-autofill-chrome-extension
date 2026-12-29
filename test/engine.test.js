// The generic scanner, on a form from no known site, in a page that does not have focus.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';
import { browserOptions } from './browser.mjs';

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
  const browser = await chromium.launch(browserOptions);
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
  const browser = await chromium.launch(browserOptions);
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
  const browser = await chromium.launch(browserOptions);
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

test('boxes a person cannot see are not read or filled, on any site', async (t) => {
  const browser = await chromium.launch(browserOptions);
  t.after(() => browser.close());
  const hidden = {
    'see-through': ['opacity:0'], 'nearly see-through': ['opacity:.05'], 'see-through filter': ['filter:opacity(0)'],
    'see-through parent': ['', 'opacity:0'], 'faded twice': ['opacity:.3', 'opacity:.3'],
    'off to the left': ['position:absolute;left:-9999px'], 'above the page': ['position:absolute;top:-500px'], 'moved away': ['transform:translateX(-9999px)'],
    'fixed out of view': ['position:fixed;top:-300px'], 'fixed below the window': ['position:fixed;top:200vh'],
    'one pixel': ['width:1px;height:1px;padding:0;border:0'], 'shrunk': ['transform:scale(0)'], 'no height': ['height:0;padding:0;border:0'],
    'clipped': ['position:absolute;clip:rect(0 0 0 0)'], 'clip path': ['clip-path:inset(50%)'], 'clip path on the parent': ['', 'clip-path:circle(0)'],
    'cut off by the parent': ['', 'height:0;overflow:hidden'], 'pushed out of the parent': ['margin-left:500px', 'width:300px;overflow:hidden'],
    'left of a scroll area': ['position:absolute;left:-400px', 'position:relative;overflow:auto;width:300px;height:40px'],
    'clipped by the parent': ['', 'clip-path:inset(0 0 100% 0)'], 'clip shape': ['', 'clip-path:polygon(0 0,0 0,0 0)'],
    'masked': ['mask-image:linear-gradient(transparent,transparent)'], 'masked parent': ['', 'mask-image:linear-gradient(transparent,transparent)'],
    'faint filters': ['filter:opacity(.2) opacity(.2)'], 'turned away': ['transform:rotateY(180deg);backface-visibility:hidden'],
    'on a turned card': ['backface-visibility:hidden', 'transform:rotateY(180deg);transform-style:preserve-3d'], 'turned by rotate': ['rotate:y 180deg;backface-visibility:hidden'],
    'skipped content': ['', 'content-visibility:hidden'],
    'not displayed': ['display:none'], 'invisible': ['visibility:hidden'],
  };
  const visible = {
    'plain': [''], 'far down': ['margin-top:4000px'], 'half faded': ['opacity:.5'], 'small': ['width:20px;height:12px'],
    'down a scroll area': ['margin-top:900px', 'height:60px;overflow:auto'], 'rounded parent': ['', 'overflow:hidden;border-radius:9px'],
    'after an animation': ['', 'clip-path:inset(0% 0px 0% 0px round 4px);filter:opacity(1);transform:translateZ(0)'], 'front of a card': ['backface-visibility:hidden'],
    'fixed in view': ['position:fixed;bottom:5px;right:5px'], 'moved a little': ['transform:translateY(5px)'],
  };
  const rows = (set) => Object.entries(set).map(([name, [own, parent = '']]) => `<div style="${parent}"><input aria-label="${name}" style="${own}"></div>`).join('');
  const read = async (url, html) => {
    const page = await browser.newPage();
    await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: html }));
    await page.goto(url);
    await page.addScriptTag({ path: path.resolve(import.meta.dirname, '../extension/engine.js') });
    return { page, labels: await page.evaluate(async () => (await jobFill.scan()).map((f) => f.label)) };
  };
  const body = `<form>${rows(visible)}${rows(hidden)}</form>`;
  for (const url of ['https://careers.example/apply', 'https://job-boards.greenhouse.io/x']) {
    assert.deepEqual((await read(url, `<!doctype html>${body}`)).labels, Object.keys(visible), url);
  }
  // Pages that scroll in <body> or in a panel of their own, and right-to-left ones.
  for (const style of ['html{overflow:hidden;height:100%} body{overflow:auto;height:100%;margin:0}', 'body{overflow-x:hidden}', 'body{direction:rtl}']) {
    assert.deepEqual((await read('https://careers.example/apply', `<!doctype html><style>${style}</style><form>${rows({ plain: [''], 'far down': ['margin-top:4000px'] })}</form>`)).labels, ['plain', 'far down'], style);
  }
  for (const [lock, place] of [['overflow-x:hidden', 'left:3000px'], ['overflow:hidden', 'top:5000px'], ['overflow:hidden', 'left:3000px']]) {
    assert.deepEqual((await read('https://careers.example/apply', `<!doctype html><body style="${lock}"><form><input aria-label="Email" style="position:absolute;${place}"></form>`)).labels, [], place);
  }

  // Styled tick boxes and uploads hide the real control on purpose; one with nothing visible around it is still a trap.
  const styled = '<label>Remote<input type="radio" name="w" style="opacity:0;position:absolute"></label><label>CV<input type="file" style="display:none"></label>';
  assert.deepEqual((await read('https://careers.example/apply', `<!doctype html><form>${styled}</form>`)).labels.length, 2);
  assert.deepEqual((await read('https://careers.example/apply', `<!doctype html><form style="opacity:0">${styled}</form>`)).labels, []);

  // Hidden after it was read, before it is filled.
  const { page } = await read('https://careers.example/apply', '<!doctype html><form><input id="a" aria-label="Email"></form>');
  assert.deepEqual(await page.evaluate(() => { a.style.opacity = 0; return jobFill.fill([{ id: 0, values: ['me@example.com'] }]); }), { 0: false });
  assert.equal(await page.inputValue('#a'), '');
});

test('a form inside a hidden frame of the same site is not read', async (t) => {
  const browser = await chromium.launch(browserOptions);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('/form') ? '<form><input aria-label="Email"></form>'
    : '<iframe src="/form" name="ok"></iframe><iframe src="/form" name="clear" style="opacity:0"></iframe><iframe src="/form" name="dot" width="1" height="1"></iframe>' }));
  await page.goto('https://careers.example/');
  const found = {};
  for (const name of ['ok', 'clear', 'dot']) {
    const frame = page.frame(name);
    await frame.addScriptTag({ path: path.resolve(import.meta.dirname, '../extension/engine.js') });
    found[name] = await frame.evaluate(async () => (await jobFill.scan()).length);
  }
  assert.deepEqual(found, { ok: 1, clear: 0, dot: 0 });
});

test('the advert is read without the form, its questions or the answers shown in it', async (t) => {
  const browser = await chromium.launch(browserOptions);
  t.after(() => browser.close());
  const advert = `<h1>Analyst</h1><div><p>${'We need someone who knows SQL and charts. '.repeat(20)}</p><ul><li>Three years of reporting</li></ul></div>`;
  const questions = `<div class="field"><label id="g">Gender</label><div><div class="select__single-value">Female</div><input role="combobox" aria-labelledby="g"></div></div>
    <fieldset><legend>Do you need sponsorship?</legend><label><input type="radio" name="v" checked> Yes, a visa</label><label><input type="radio" name="v"> No</label></fieldset>
    <div class="field"><label for="p">Salary</label><select id="p"><option>50,000 pounds</option></select></div>
    <div class="field"><span>Tell us why</span><textarea>Secret reason</textarea></div>`;
  const pages = {
    'a form below the advert': ['https://x.test/1', `${advert}<form>${questions}</form>`],
    'the whole page in one form': ['https://x.test/2', `<form><main>${advert}<section>${questions}</section></main></form>`],
    'no form element': ['https://x.test/3', `<main>${advert}<section>${questions}</section></main>`],
    'a Greenhouse page': ['https://job-boards.greenhouse.io/acme/jobs/1', `${advert}<div id="application-form"><p>Your details, Alex</p>${questions}</div>`],
  };
  for (const [name, [address, html]] of Object.entries(pages)) {
    const page = await browser.newPage();
    await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: `<body>${html}<script>const inScript = 1</script></body>` }));
    await page.goto(address);
    await page.addScriptTag({ path: path.resolve(import.meta.dirname, '../extension/engine.js') });
    const text = await page.evaluate(() => jobFill.jobText());
    assert.match(text, /^Analyst\n[\s\S]*knows SQL[\s\S]*Three years of reporting/, name);
    assert.doesNotMatch(text, /Gender|Female|sponsorship|visa|Salary|50,000|Secret|Tell us|Alex|inScript/, name);
    await page.close();
  }
});
