// The real extension in a real browser: what is stored, what is sent, and who has to agree first.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { agree, fakePermissions, firstRun, hello, launch, PASSPHRASE, read, relaunch, save } from './browser.mjs';

const shots = process.env.PANEL_SHOTS;
const url = 'https://jobs.lever.co/northwind-secret/1';
const DATA = {
  profile: { firstName: 'Alexandrina', lastName: 'Morganstern', email: 'alexandrina@example.com', jobs: [], education: [] },
  cv: { name: 'Alexandrina CV.pdf', base64: Buffer.from('%PDF-1.4 my very own CV text').toString('base64') },
  saved: { 'expected salary': ['55123-pounds'] },
  jobs: { [url]: { url, id: 'a1', label: 'Northwind-Analyst', last: { state: 'done', role: null } } },
  n8nToken: 't0ken-5ecret',
};
const NAMES = Object.keys(DATA);
const SECRETS = ['Alexandrina', 'Morganstern', 'alexandrina@example.com', DATA.cv.base64, 'my very own CV text', '55123-pounds', 'Northwind-Analyst', DATA.n8nToken, PASSPHRASE];

/** Which of these words stand in any file under a folder, as Chrome or Windows may write them. */
function onDisk(dir, words) {
  const found = new Set();
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    let bytes;
    try { bytes = readFileSync(path.join(entry.parentPath, entry.name)); } catch { continue; } // sockets and locks
    for (const word of words) if (bytes.includes(word) || bytes.includes(Buffer.from(word, 'utf16le'))) found.add(word);
  }
  return [...found];
}
/** Opens the panel, keeping every request it makes to this computer. */
async function openPanel(session, { answer = true, reply } = {}) {
  const sent = [];
  await session.ctx.route(/^http:\/\/127\.0\.0\.1/, (route) => {
    const r = route.request();
    sent.push({ url: r.url(), body: r.postDataJSON() });
    return route.fulfill({ json: hello(r.url(), DATA.n8nToken) ?? reply?.(r) ?? { state: 'done', daily: false } });
  });
  await session.ctx.route(/^https:/, (route) => route.fulfill({ contentType: 'text/html', body: `<title>Analyst</title><form>
    <label for="b">Email</label><input id="b" type="email"><label for="c">What is your favourite chart?</label><input id="c"></form><p>${'An advert about charts. '.repeat(20)}</p>` }));
  const panel = await session.ctx.newPage();
  await panel.setViewportSize({ width: 360, height: 820 });
  await fakePermissions(panel, answer);
  await panel.goto(session.panelUrl);
  return { panel, sent };
}
const shot = async (panel, name) => {
  if (!shots) return;
  await panel.waitForTimeout(700);
  await panel.screenshot({ path: path.join(shots, `${name}.png`) });
};
const stored = (panel) => panel.evaluate(() => chrome.storage.local.get());
const press = (panel, selector) => panel.evaluate((s) => document.querySelector(s).click(), selector);

// Each has its own browser, so they run side by side.
describe('privacy', { concurrency: 3 }, () => {
test('nothing readable is stored, and a restart locks the panel', async (t) => {
  let session = await launch();
  t.after(() => session.ctx.close());
  const { panel } = await openPanel(session);

  // Nothing is there to use before the user agrees and chooses a passphrase.
  assert.equal(await panel.isVisible('#root'), false);
  await shot(panel, '01-welcome');
  assert.deepEqual(await stored(panel), {});
  await panel.click('#welcome .main');
  await shot(panel, '02-passphrase');
  assert.notEqual(await panel.evaluate(() => getComputedStyle(document.querySelector('#choose input')).backgroundColor), 'rgba(0, 0, 0, 0)', 'the box can be seen');
  await panel.fill('#choose [name=first]', 'short');
  await panel.fill('#choose [name=again]', 'short');
  await panel.click('#choose .main');
  await panel.waitForFunction(() => /at least 12/.test(document.querySelector('#choose [role=alert]').textContent));
  await panel.reload(); // agreed once is enough
  await panel.waitForSelector('#choose:visible');
  await panel.fill('#choose [name=first]', PASSPHRASE);
  await panel.fill('#choose [name=again]', PASSPHRASE);
  await panel.click('#choose .main');
  await panel.waitForSelector('body:not(.gated)');

  // Typed by hand first: Chrome must not keep its own copy of what is typed.
  for (const name of ['firstName', 'lastName', 'email']) await panel.locator(`[name=${name}]`).pressSequentially(DATA.profile[name]);
  await panel.click('text=Save profile');
  await panel.waitForSelector('#setup:not(.open)');
  await save(panel, DATA);
  assert.deepEqual(await read(panel, NAMES), DATA);
  const kept = JSON.stringify(await stored(panel));
  assert.deepEqual([...SECRETS, url, 'northwind'].filter((word) => kept.includes(word)), []);

  // A script on a job page cannot reach the storage at all.
  const job = await session.ctx.newPage();
  await job.goto(url);
  const fromPage = await panel.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://jobs.lever.co/*' });
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => Promise.all(['local', 'session'].map((area) => chrome.storage[area].get().then(Object.keys, () => 'refused'))) });
    return result;
  });
  assert.deepEqual(fromPage, ['refused', 'refused']);

  session = await relaunch(session);
  assert.deepEqual(onDisk(session.dir, SECRETS), []);
  // The link of a job is in Chrome's own history, but not in what the extension keeps.
  assert.deepEqual(onDisk(path.join(session.dir, 'Default', 'Local Extension Settings'), ['northwind']), []);

  const again = (await openPanel(session)).panel;
  await again.waitForSelector('#unlock:visible');
  assert.equal(await again.isVisible('#root'), false);
  await shot(again, '03-locked');
  await again.fill('#unlock [name=passphrase]', 'not the passphrase');
  await again.click('#unlock .main');
  await again.waitForFunction(() => /not right/.test(document.querySelector('#unlock [role=alert]').textContent));
  await again.fill('#unlock [name=passphrase]', PASSPHRASE);
  await again.click('#unlock .main');
  await again.waitForSelector('body:not(.gated)');
  assert.equal(await again.textContent('#hello'), 'Alexandrina Morganstern');
  assert.deepEqual(await read(again, NAMES), DATA);
});

test('an older install is encrypted, keeps every value and has to agree first', async (t) => {
  let session = await launch();
  t.after(() => session.ctx.close());
  const old = { ...DATA, profile: { ...DATA.profile, useAi: true }, tailoredCv: { name: 'Alexandrina old.pdf' } };
  await session.ctx.serviceWorkers()[0].evaluate((d) => chrome.storage.local.set(d), old);
  session = await relaunch(session);
  // The search does find plain text, so an empty result elsewhere means something.
  assert.ok(onDisk(session.dir, SECRETS).length >= 5);

  const { panel, sent } = await openPanel(session);
  await panel.click('#welcome .main');
  await panel.waitForSelector('#upgradeNote:visible');
  await panel.reload();
  await panel.waitForSelector('#choose:visible');
  await panel.fill('#choose [name=first]', PASSPHRASE);
  await panel.fill('#choose [name=again]', PASSPHRASE);
  await panel.click('#choose .main');
  await panel.waitForSelector('body:not(.gated)');
  const { tailoredCv, ...kept } = old;
  assert.deepEqual(await read(panel, NAMES), kept);
  const now = JSON.stringify(await stored(panel));
  assert.deepEqual(SECRETS.filter((word) => now.includes(word)), []);
  assert.equal(await panel.isHidden('#trouble'), true);
  assert.match(await panel.textContent('#dailyNote'), /it still runs/, 'never shown as off');
  // The old "Draft with Claude" tick does not count as agreement.
  assert.equal(await panel.isChecked('#allow-drafts'), false);
  assert.deepEqual(sent, []);
});

test('nothing goes to this computer before Allow, and "Not now" is respected', async (t) => {
  const session = await launch();
  t.after(() => session.ctx.close());
  const { panel, sent } = await openPanel(session, { reply: (r) => (r.url().endsWith('/answers') ? { answers: [{ id: '0', values: ['Bar'] }] } : r.method() === 'POST' ? { id: 'j1' } : r.url().includes('daily') ? { daily: false } : { state: 'running' }) });
  await firstRun(panel);
  await save(panel, { profile: DATA.profile, cv: DATA.cv, n8nToken: DATA.n8nToken });
  await panel.reload();
  await panel.waitForSelector('body:not(.gated)'); // a click before that is lost
  const job = await session.ctx.newPage();
  await job.goto(url);
  await job.bringToFront();
  await panel.waitForFunction(() => /^Not allowed here\. If it was on before, it still runs/.test(document.getElementById('dailyNote').textContent));

  const asks = async (selector, page) => {
    await press(panel, selector);
    await panel.waitForSelector(`#${page}.open`);
  };
  for (const button of ['#analyse', '#customise', '#daily']) {
    await asks(button, 'ask-jobs');
    await press(panel, '#ask-jobs .no');
    await panel.waitForSelector('#ask-jobs:not(.open)');
  }
  assert.equal(await panel.isChecked('#daily'), false);

  // Fill works without AI, and offers a draft until it is answered once.
  const fill = async () => {
    await press(panel, '#fill');
    await panel.waitForFunction(() => /fields filled/.test(document.getElementById('status').textContent) && !document.getElementById('fill').disabled);
  };
  await fill();
  assert.equal(await job.inputValue('#b'), DATA.profile.email);
  await shot(panel, '04-offer');
  await asks('.offer button', 'ask-drafts');
  await shot(panel, '05-ask-drafts');
  await press(panel, '#ask-drafts .no');
  await fill();
  assert.equal(await panel.$('.offer'), null);
  assert.deepEqual(sent, []);
  assert.deepEqual(await panel.evaluate(() => asked), [], 'Chrome was not asked either');

  // Chrome's own question refused: still nothing is on.
  await asks('#analyse', 'ask-jobs');
  await shot(panel, '06-ask-jobs');
  await panel.evaluate(() => { localStorage.refuse = '1'; });
  await press(panel, '#ask-jobs .main');
  await panel.waitForFunction(() => /nothing was turned on/.test(document.querySelector('#ask-jobs [role=alert]').textContent));
  assert.equal(await panel.isChecked('#allow-jobs'), false);
  assert.deepEqual(sent, []);

  // Allowed: one question for the page and this computer together, then the job runs.
  await panel.evaluate(() => { delete localStorage.refuse; asked.length = 0; });
  await press(panel, '#ask-jobs .main');
  await panel.waitForSelector('#stop:visible');
  assert.deepEqual(await panel.evaluate(() => asked), [['http://127.0.0.1:8787/*', 'https://jobs.lever.co/*']]);
  assert.equal(sent.filter((r) => r.body?.action === 'analyse').length, 1);
  assert.equal(sent.filter((r) => r.url.endsWith('/answers')).length, 0, 'the drafts are a separate choice');

  // Permission taken away in Chrome's settings: a clear message, and no request.
  await panel.evaluate(() => { localStorage.given = '[]'; });
  await panel.waitForFunction(() => /Chrome no longer allows this/.test(document.getElementById('jobStatus').textContent), null, { timeout: 15000 });
  const before = sent.length;
  await press(panel, '#stop');
  await panel.waitForTimeout(300);
  assert.equal(sent.length, before);
});

test('turning a feature off stops it and gives its access back', async (t) => {
  const session = await launch();
  t.after(() => session.ctx.close());
  let daily = true;
  const { panel, sent } = await openPanel(session, { reply: (r) => {
    if (r.method() === 'POST') { if (r.postDataJSON().action === 'daily-off') daily = false; return { id: 'x' }; }
    return { state: 'done', daily, seen: Date.now() };
  } });
  await firstRun(panel);
  await save(panel, { profile: DATA.profile, n8nToken: DATA.n8nToken });
  await agree(panel, 'jobs', 'drafts');
  await panel.reload();
  await panel.waitForSelector('#daily:enabled:checked');
  await press(panel, '[data-open=privacy]');
  await panel.waitForFunction(() => document.getElementById('allow-jobs').checked && document.getElementById('allow-drafts').checked);
  await shot(panel, '07-privacy');
  await press(panel, '#allow-jobs');
  await panel.waitForFunction(() => /daily scan is off too/.test(document.getElementById('privacyNote').textContent));
  assert.deepEqual(sent.filter((r) => r.body).map((r) => r.body.action), ['stop', 'daily-off']);
  await panel.waitForTimeout(300);
  assert.equal(await panel.evaluate(() => localStorage.given), '["http://127.0.0.1:8787/*"]', 'drafts still need it');
  assert.equal(await panel.isChecked('#allow-jobs'), false);
  assert.equal(await panel.isChecked('#allow-drafts'), true);
  assert.equal(await panel.textContent('#dailyNote'), 'Asks you first');
  await press(panel, '#allow-drafts');
  await panel.waitForFunction(() => localStorage.given === '[]');
  // On again: it asks again.
  await press(panel, '#allow-jobs');
  await panel.waitForSelector('#ask-jobs.open');
  await panel.click('#ask-jobs .main');
  await panel.waitForSelector('#privacy.open');
  assert.equal(await panel.isChecked('#allow-jobs'), true);
});

test('two windows lock together, and the passphrase can be changed', async (t) => {
  const session = await launch();
  t.after(() => session.ctx.close());
  const { panel } = await openPanel(session);
  await firstRun(panel);
  await save(panel, DATA);
  const other = (await openPanel(session)).panel;
  await other.waitForSelector('body:not(.gated)');
  assert.equal(await other.textContent('#hello'), 'Alexandrina Morganstern');

  await press(panel, '[data-open=changePage]');
  await shot(panel, '08-change');
  const change = async (old, next) => {
    await panel.fill('#change [name=old]', old);
    await panel.fill('#change [name=first]', next);
    await panel.fill('#change [name=again]', next);
    await panel.click('#change .main');
  };
  await change('wrong one entirely', 'another good passphrase');
  await panel.waitForFunction(() => /not right/.test(document.querySelector('#change [role=alert]').textContent));
  await change(PASSPHRASE, 'another good passphrase');
  await panel.waitForFunction(() => /Passphrase changed/.test(document.getElementById('privacyNote').textContent));

  // An opened CV is a tab of its own: it goes too.
  await panel.bringToFront();
  await press(panel, '[data-open=original]');
  const [cv] = await Promise.all([session.ctx.waitForEvent('page'), press(panel, '#previewOriginal')]);
  const closed = cv.waitForEvent('close');
  await press(panel, '#lock');
  await closed;
  for (const page of [panel, other]) {
    await page.waitForSelector('#unlock:visible');
    assert.doesNotMatch(await page.content(), /Alexandrina|55123|t0ken/);
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('input:not([type=checkbox]), textarea')].map((i) => i.value).join('')), '');
  }
  await panel.bringToFront();
  await panel.fill('#unlock [name=passphrase]', 'another good passphrase');
  await panel.click('#unlock .main');
  // Unlocking one opens the other.
  for (const page of [panel, other]) await page.waitForFunction(() => document.getElementById('hello').textContent === 'Alexandrina Morganstern');
});

test('a damaged item is named, never saved over, and can be deleted', async (t) => {
  const session = await launch();
  t.after(() => session.ctx.close());
  const { panel } = await openPanel(session);
  await firstRun(panel);
  await save(panel, DATA);
  await panel.evaluate(async () => {
    const { profile, saved } = await chrome.storage.local.get();
    await chrome.storage.local.set({ profile: { ...profile, data: saved.data } });
  });
  await panel.reload();
  await panel.waitForSelector('#trouble:visible');
  assert.match(await panel.textContent('#troubleText'), /cannot be read: profile\. Everything else still works/);
  await shot(panel, '09-damaged');
  const before = (await stored(panel)).profile;
  await press(panel, '[data-open=setup]');
  await panel.fill('[name=firstName]', 'New');
  await panel.fill('[name=lastName]', 'Name');
  await panel.fill('[name=email]', 'new@example.com');
  await panel.click('text=Save profile');
  await panel.waitForFunction(() => /nothing was saved over it/.test(document.getElementById('profileNote').textContent));
  assert.deepEqual((await stored(panel)).profile, before);
  await press(panel, '#dropDamaged');
  await panel.waitForSelector('#setup.open');
  assert.equal((await stored(panel)).profile, undefined);
  assert.deepEqual((await read(panel, ['cv', 'saved'])), { cv: DATA.cv, saved: DATA.saved });
});

test('Delete everything leaves nothing behind, from the Privacy page and without the passphrase', async (t) => {
  const session = await launch();
  t.after(() => session.ctx.close());
  const { panel, sent } = await openPanel(session);
  for (const locked of [false, true]) {
    await firstRun(panel);
    await save(panel, DATA);
    await agree(panel, 'jobs', 'drafts');
    await panel.evaluate(() => chrome.permissions.request({ origins: ['https://careers.example/*'] }));
    sent.length = 0;
    if (locked) {
      await press(panel, '#lock');
      await panel.waitForSelector('#unlock:visible');
      await panel.click('#forgot');
    } else await press(panel, '[data-open=erase]');
    await panel.waitForSelector('#erase.open');
    for (const under of ['#unlock', '#root']) await panel.waitForSelector(under, { state: 'hidden', timeout: 3000 }); // nothing shows through
    await shot(panel, `10-erase${locked ? '-locked' : ''}`);
    assert.notDeepEqual(await stored(panel), {});
    await panel.click('#eraseNow');
    await panel.waitForSelector('#welcome:visible');
    assert.deepEqual(await stored(panel), {});
    assert.deepEqual(await panel.evaluate(() => chrome.storage.session.get()), {});
    assert.equal(await panel.evaluate(() => localStorage.given), '[]');
    assert.match(await panel.textContent('#welcomeNote'), locked ? /deleted\. The daily scan could not be reached/ : /deleted\.$/);
    if (!locked) assert.deepEqual(sent.filter((r) => r.body).map((r) => r.body.action), ['stop', 'daily-off']);
  }
});

test('Allow does nothing to a page opened after the question', async (t) => {
  const session = await launch();
  t.after(() => session.ctx.close());
  const { panel, sent } = await openPanel(session, { reply: () => ({ id: 'j1', state: 'running' }) });
  await firstRun(panel);
  await save(panel, { profile: DATA.profile, cv: DATA.cv, n8nToken: DATA.n8nToken });
  await panel.reload();
  await panel.waitForSelector('body:not(.gated)');
  const asked = await session.ctx.newPage();
  await asked.goto(url);
  await asked.bringToFront();
  await press(panel, '#analyse');
  await panel.waitForSelector('#ask-jobs.open');
  const other = await session.ctx.newPage();
  await other.goto('https://jobs.lever.co/other/2');
  await other.bringToFront();
  await press(panel, '#ask-jobs .main');
  await panel.waitForFunction(() => /You changed page meanwhile/.test(document.getElementById('status').textContent));
  assert.equal(await panel.isChecked('#allow-jobs'), true);
  await panel.waitForTimeout(600); // a request would have gone by now
  assert.deepEqual(sent.filter((r) => r.body), []);
});

test('a Fill keeps to the tab it began on', async (t) => {
  const session = await launch();
  t.after(() => session.ctx.close());
  const { panel } = await openPanel(session);
  let answer;
  await session.ctx.route('http://127.0.0.1:8787/answers', async (route) => {
    await new Promise((ok) => { answer = ok; });
    await route.fulfill({ json: { answers: [{ id: '0', values: ['For the first employer'] }] } });
  });
  await firstRun(panel);
  await save(panel, { profile: DATA.profile, n8nToken: DATA.n8nToken });
  await agree(panel, 'drafts', 'jobs');
  await panel.reload();
  await panel.waitForSelector('body:not(.gated)');
  const [first, second] = [await session.ctx.newPage(), await session.ctx.newPage()];
  await first.goto(url);
  await second.goto('https://jobs.lever.co/other/2');
  const fill = async (page) => {
    await page.bringToFront();
    await press(panel, '#fill');
    await panel.waitForFunction(() => /Drafting/.test(document.getElementById('status').textContent));
    while (!answer) await new Promise((ok) => setTimeout(ok, 20));
  };
  const finish = async () => {
    answer();
    answer = undefined;
    await panel.waitForFunction(() => !document.getElementById('fill').disabled);
  };
  await fill(second);
  await finish();
  await second.fill('#c', '');
  await fill(first);
  await second.bringToFront();
  await press(panel, '#analyse');
  await panel.waitForTimeout(400);
  await finish();
  assert.equal(await first.inputValue('#c'), 'For the first employer');
  assert.equal(await second.inputValue('#c'), '');
});

test('a profile changed in another window is not undone', async (t) => {
  const session = await launch();
  t.after(() => session.ctx.close());
  const { panel } = await openPanel(session);
  await firstRun(panel);
  await save(panel, DATA);
  await panel.reload();
  const other = (await openPanel(session)).panel;
  for (const page of [panel, other]) await page.waitForFunction(() => document.getElementById('hello').textContent === 'Alexandrina Morganstern');
  const change = async (page, phone) => {
    await page.bringToFront();
    await press(page, '[data-open=setup]');
    await page.fill('[name=phone]', phone);
    await page.click('text=Save profile');
  };
  await change(other, '111');
  await other.waitForSelector('#setup:not(.open)');
  await change(panel, '222');
  await panel.waitForFunction(() => /changed in another window/.test(document.getElementById('profileNote').textContent));
  assert.equal((await read(panel, 'profile')).profile.phone, '111');
  await change(other, '333'); // its own next change is fine
  await other.waitForSelector('#setup:not(.open)');
  assert.equal((await read(panel, 'profile')).profile.phone, '333');
});
});
