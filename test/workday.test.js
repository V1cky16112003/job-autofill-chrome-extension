// A made-up page that behaves the way Workday has been seen to behave. Not a substitute for a real application.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';
import { browserOptions } from './browser.mjs';

const field = (name, id, label, control) => `<div data-automation-id="formField-${name}" data-fkit-id="${id}"><label for="${id}">${label}</label>${control}</div>`;
const HTML = `<body><div data-automation-id="applyFlowPage"><div data-automation-id="applyFlowMyExpPage">
  ${field('legalName--firstName', 'name--legalName--firstName', 'Nome', '<input id="name--legalName--firstName">')}
  ${field('degree', 'x--degree', 'Degree', '<button type="button" aria-haspopup="listbox" id="x--degree" value="">Select One</button>')}
  ${field('skills', 'skills--skills', 'Skills', '<div data-automation-id="multiSelectContainer"><ul id="chips"></ul><input id="skills--skills"></div>')}
  <input name="website" data-automation-id="beecatcher" aria-label="This input is for robots only">
  <div role="group" aria-labelledby="Work-Experience-section"><div id="panels"></div><button type="submit" data-automation-id="add-button">Add</button></div>
  </div></div><div data-automation-id="pageFooter"><button id="next">Save and Continue</button></div>
  <script>
  const $ = (i) => document.getElementById(i), NAMES = ['Python (Programming Language)', 'Python Frameworks', 'PySpark', 'Tableau'];
  next.onclick = () => (window.saved = true);
  // dropdown: the list is made on click, at the end of the page
  const b = $('x--degree');
  b.onclick = () => {
    if ($('menu')) { $('menu').remove(); b.removeAttribute('aria-expanded'); return; }
    document.body.insertAdjacentHTML('beforeend', '<ul role="listbox" id="menu"><li role="option" aria-disabled="true">Select One</li><li role="option">BSc</li><li role="option">MSc</li></ul>');
    b.setAttribute('aria-expanded', 'true'); b.setAttribute('aria-controls', 'menu');
    $('menu').onclick = (e) => { b.textContent = b.value = e.target.textContent; $('menu').remove(); b.removeAttribute('aria-expanded'); };
  };
  // search list: starts when Enter goes up, picks a lone match unasked, lists everything when nothing matches
  const s = $('skills--skills'), close = () => $('rows')?.remove();
  const choose = (n) => { chips.insertAdjacentHTML('beforeend', '<li data-automation-id="selectedItem">' + n + '<i data-automation-id="DELETE_charm"></i></li>'); chips.lastChild.lastChild.onclick = (e) => e.target.parentNode.remove(); };
  s.onkeyup = (e) => { if (e.keyCode !== 13) return; const q = s.value.toLowerCase(); setTimeout(() => {
    close(); const hit = NAMES.filter((n) => n.toLowerCase().includes(q)); if (hit.length === 1) return choose(hit[0]);
    document.body.insertAdjacentHTML('beforeend', '<div id="rows">' + (hit.length ? hit : NAMES).map((n) => '<div data-automation-id="promptLeafNode"><div data-automation-id="promptOption">' + n + '</div></div>').join('') + '</div>');
    $('rows').onclick = (ev) => choose(ev.target.textContent); }, 200); };
  document.querySelector('[data-automation-id=applyFlowPage]').addEventListener('mousedown', (e) => e.target === e.currentTarget && close());
  // entries: each has its own number, and the date boxes are replaced when the month changes
  let n = 106;
  document.querySelector('[data-automation-id=add-button]').onclick = () => { const id = 'workExperience-' + ++n + '--startDate';
    panels.insertAdjacentHTML('beforeend', '<div role="group" aria-labelledby="Work-Experience-' + (n - 106) + '-panel"><div data-automation-id="formField-startDate" data-fkit-id="' + id + '"><label>From</label><span></span></div></div>');
    const box = panels.lastChild.querySelector('span');
    const draw = (m, y) => { box.innerHTML = '<input data-automation-id="dateSectionMonth-input" aria-label="Month"><input data-automation-id="dateSectionYear-input" aria-label="Year">'; box.children[0].value = m; box.children[1].value = y; box.children[0].onchange = (e) => setTimeout(() => draw(e.target.value, ''), 20); };
    draw('', ''); };
  </script>`;
const SIGN_IN = '<div data-automation-id="applyFlowPage"><div data-automation-id="signInContent"><div data-automation-id="formField-email"><label>Email</label><input></div></div></div>';

test('Workday controls: fills them, adds entries, skips the trap, never saves', async (t) => {
  const browser = await chromium.launch(browserOptions);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const open = async (body) => {
    await page.unrouteAll();
    await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body }));
    await page.goto('https://acme.wd5.myworkdayjobs.com/x/apply/applyManually');
    await page.addScriptTag({ path: path.resolve(import.meta.dirname, '../extension/engine.js') });
  };
  await open(SIGN_IN);
  assert.deepEqual(await page.evaluate(async () => [jobFill.signIn(), (await jobFill.scan()).length]), [true, 0]);

  // Older pages name the steps differently. The box names still tell a name from a signature.
  await open(HTML.replace('applyFlowMyExpPage', 'contactInformationPage') .replace('x--degree"><label', 'selfIdentifiedDisabilityData--name"><label'));
  assert.deepEqual((await page.evaluate(() => jobFill.scan())).slice(0, 2).map((f) => f.private), [false, true]);

  await open(HTML);
  await page.evaluate(() => jobFill.addEntries('workExperience', 2));
  const fields = await page.evaluate(() => jobFill.scan());
  assert.deepEqual(fields.map((f) => [f.key, f.type, f.entry?.n]), [
    ['legalName--firstName', 'text', undefined], ['degree', 'combo', undefined], ['skills', 'search', undefined], ['startDate', 'date', '107'], ['startDate', 'date', '108'],
  ]);
  assert.deepEqual(fields[1].options, ['BSc', 'MSc']);
  const done = await page.evaluate(() => jobFill.fill([
    { id: 0, values: ['Ana'] }, { id: 1, values: ['MSc'] }, { id: 2, values: ['Python', 'Table', 'Nope', 'PySpark'] }, { id: 3, values: ['2024-06'] }, { id: 4, values: ['2021-11'] },
  ]));
  assert.deepEqual(done, { 0: true, 1: true, 2: ['Table', 'Nope'], 3: true, 4: true });
  assert.deepEqual(
    await page.evaluate(() => [$('x--degree').value, [...chips.children].map((c) => c.textContent), [...panels.querySelectorAll('input')].map((i) => i.value), document.querySelector('[name=website]').value, !!$('rows'), window.saved ?? false]),
    ['MSc', ['Python (Programming Language)', 'PySpark'], ['6', '2024', '11', '2021'], '', false, false],
  );
});
