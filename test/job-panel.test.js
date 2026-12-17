// The job buttons' logic, with a fake n8n and fake storage. The side panel itself is not driven.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { activeCv, analyseJob, cvNote, linkedInAdvert, resume, saveToken, submit, useCustomCv, useMainCv, view } from '../extension/job.js';

const MAIN = { name: 'main.pdf', base64: 'bWFpbg==' };
const role = (over) => ({ status: 'scored', company: 'Acme', title: 'Analyst', score: 4.2, verdict: 'Good fit', gaps: ['dbt'], reason: '', ...over });
const done = (over) => ({ id: 'a1', state: 'done', role: role(), message: '', cv: null, ...over });
const tailored = { name: 'CV - Acme - Analyst.pdf', base64: 'dGFpbG9yZWQ=', pages: 1 };

function fakeStorage(data) {
  return {
    data,
    get: async (key) => (key in data ? { [key]: structuredClone(data[key]) } : {}),
    set: async (values) => { Object.assign(data, structuredClone(values)); },
    remove: async (key) => { delete data[key]; },
  };
}

// Each reply is a status body, a number (HTTP error) or an Error (thrown, like n8n not running).
function setup(data, ...replies) {
  const calls = [];
  const shown = [];
  const deps = {
    storage: fakeStorage({ n8nToken: 't0k', ...data }),
    wait: async () => {},
    fetch: async (url, init) => {
      calls.push({ url, ...init });
      assert.ok(calls.length < 100, 'polling never stopped');
      const reply = replies.length > 1 ? replies.shift() : replies[0];
      if (reply instanceof Error) throw reply;
      // n8n's refusals are not JSON.
      if (typeof reply === 'number') return { ok: false, status: reply, json: async () => { throw new SyntaxError('not JSON'); } };
      return { ok: true, status: 200, json: async () => structuredClone(reply) };
    },
  };
  return { deps, calls, shown, show: (v, job) => shown.push({ ...v, job }), last: () => shown.at(-1) };
}

test('below 3.5 shows the score and no Customise button', () => {
  const low = view(done({ role: role({ score: 3.4 }) }));
  assert.equal(low.showCustomise, false);
  assert.equal(low.role.score, 3.4);
  assert.equal(view(done({ role: role({ score: 3.5 }) })).showCustomise, true);

  const skipped = view(done({ role: role({ status: 'skipped', company: '', title: '', score: null, reason: 'needs_confirmation: closed' }) }), { label: 'Data Analyst | Beta' });
  assert.equal(skipped.showCustomise, false);
  assert.equal(skipped.line, 'Data Analyst | Beta: Not scored: needs_confirmation: closed');
});

test('Customise stores the CV with its company, and the main CV is untouched', async () => {
  const { deps, calls, show, last } = setup({ cv: MAIN }, { id: 'c1' }, done({ id: 'c1', cv: tailored }));
  await submit(deps, { action: 'cv', url: 'https://x.test/job/1', jobText: 'the advert', label: 'Tab', role: role() }, show);
  assert.equal(calls[0].url, 'http://127.0.0.1:5678/webhook/job');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers['X-Pipeline-Token'], 't0k');
  assert.deepEqual(JSON.parse(calls[0].body), { action: 'cv', url: 'https://x.test/job/1', jobText: 'the advert' });
  assert.deepEqual(deps.storage.data.tailoredCv, { name: tailored.name, base64: tailored.base64, company: 'Acme', title: 'Analyst', url: 'https://x.test/job/1' });
  assert.deepEqual(deps.storage.data.cv, MAIN);
  assert.equal(activeCv(deps.storage.data, 'https://x.test/job/1').name, tailored.name);
  assert.equal(last().busy, false);
});

test('Use my main CV removes only tailoredCv', async () => {
  const data = { cv: MAIN, n8nToken: 't0k', profile: { email: 'a@b.test' }, tailoredCv: tailored, job: { id: 'c1', action: 'cv', url: 'https://x.test/1' } };
  const { deps, calls, show, last } = setup(data, done({ id: 'c1', cv: tailored }));
  await resume(deps, show);
  await useMainCv(deps.storage);
  assert.deepEqual(Object.keys(deps.storage.data).sort(), ['cv', 'job', 'n8nToken', 'profile']);
  assert.equal(activeCv(deps.storage.data, 'https://x.test/1').name, 'main.pdf');
  // Reopening the panel shows the result again, without bringing the tailored CV back.
  await resume(deps, show);
  assert.equal(deps.storage.data.tailoredCv, undefined);
  assert.equal(calls.length, 1, 'a finished job is not polled again');
  assert.equal(last().line, 'Acme, Analyst: CV ready.');
  assert.equal(last().busy, false);
});

test('a stored job resumes polling', async () => {
  const unknown = { id: 'a1', state: 'failed', role: null, message: 'No such job.', cv: null };
  const { deps, calls, shown, show, last } = setup(
    { job: { id: 'a1', action: 'analyse', url: 'https://x.test/1', jobText: 'ad', label: 'Tab' } },
    unknown, new TypeError('fetch failed'), { id: 'a1', state: 'running', role: null, message: '', cv: null }, done(),
  );
  await resume(deps, show);
  assert.equal(calls.length, 4);
  assert.equal(calls[0].url, 'http://127.0.0.1:5678/webhook/job-status?id=a1');
  assert.equal(calls[0].headers['X-Pipeline-Token'], 't0k');
  assert.ok(shown.every((v) => !/No such job|failed/i.test(v.line)), shown.map((v) => v.line).join(' / '));
  assert.equal(last().showCustomise, true);
  assert.equal(last().job.role.company, 'Acme');
  assert.equal(deps.storage.data.job.jobText, 'ad', 'kept for the CV request');

  // An id that stays unknown is given up on.
  const lost = setup({ job: { id: 'a2', action: 'analyse', url: 'https://x.test/2' } }, unknown);
  await resume(lost.deps, lost.show);
  assert.equal(lost.last().busy, false);
  assert.match(lost.last().line, /does not know this job/);
  assert.equal(lost.deps.storage.data.job, undefined);
});

test('a result is labelled with its own company after the tab changes', async () => {
  const stored = { id: 'a1', action: 'analyse', url: 'https://x.test/1', label: 'Some other tab title' };
  const { deps, show, last } = setup({ job: stored }, done());
  await resume(deps, show);
  assert.equal(last().line, 'Acme, Analyst: Analysed.');

  // A failed CV run still names the role, and leaves the button to try again.
  const failed = view({ state: 'failed', role: null, message: 'No LaTeX engine.' }, { action: 'cv', role: role() });
  assert.equal(failed.line, 'Acme, Analyst: No LaTeX engine.');
  assert.equal(failed.showCustomise, true);
});

test('a two-page CV shows the warning', () => {
  assert.equal(view(done({ cv: { ...tailored, pages: 2 } })).warning, '2 pages, your rule is one');
  assert.equal(view(done({ cv: tailored })).warning, '');
});

test('n8n not running says "Start n8n"; a wrong token says so', async () => {
  const request = { action: 'analyse', url: 'https://x.test/1', jobText: 'ad', label: 'Tab' };
  const down = setup({}, new TypeError('fetch failed'));
  await submit(down.deps, request, down.show);
  assert.match(down.last().line, /^Tab: Start n8n/);
  assert.equal(down.last().busy, false);

  for (const code of [401, 403]) {
    const wrong = setup({}, code);
    await submit(wrong.deps, request, wrong.show);
    assert.match(wrong.last().line, /Wrong n8n token/);
    assert.equal(wrong.calls.length, 1);
  }

  // n8n stopping during a job keeps the job, so reopening the panel picks it up.
  const stopped = setup({ job: { id: 'a1', ...request } }, new TypeError('fetch failed'));
  await resume(stopped.deps, stopped.show);
  assert.match(stopped.last().line, /Start n8n/);
  assert.equal(stopped.last().busy, false);
  assert.equal(stopped.deps.storage.data.job.id, 'a1');

  const none = setup({ n8nToken: '' }, done());
  await submit(none.deps, request, none.show);
  assert.match(none.last().line, /Paste your n8n token/);
  assert.equal(none.calls.length, 0);
});

test('the token is not inside the stored profile', async () => {
  const storage = fakeStorage({ profile: { email: 'a@b.test' } });
  await saveToken(storage, ' s3cret ');
  assert.equal(storage.data.n8nToken, 's3cret');
  assert.deepEqual(storage.data.profile, { email: 'a@b.test' });
  // The profile form saves every named field, and the profile is sent to the AI.
  const html = readFileSync(path.resolve(import.meta.dirname, '../extension/panel.html'), 'utf8');
  const input = html.match(/<input id="token"[^>]*>/)?.[0];
  assert.ok(input, 'there is a token field');
  assert.doesNotMatch(input, /\b(name|form)=/);
  assert.ok(!html.match(/<form id="profile">[\s\S]*?<\/form>/)[0].includes(input));
});

test('Fill uploads the tailored CV when there is one', async (t) => {
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<form><label for="f">Upload CV</label><input id="f" type="file"></form>');
  await page.addScriptTag({ path: path.resolve(import.meta.dirname, '../extension/engine.js') });
  await page.evaluate(() => jobFill.scan());
  await page.evaluate((cv) => jobFill.fill([{ id: 0, values: ['cv'] }], cv), activeCv({ cv: MAIN, tailoredCv: { ...tailored, url: 'https://x.test/1' } }, 'https://x.test/1'));
  assert.deepEqual(await page.evaluate(async () => [f.files[0].name, await f.files[0].text()]), [tailored.name, 'tailored']);
});

const advert = `About the job\n${'We need an analyst who knows SQL. '.repeat(10).trim()}`;
const linkedIn = `Home\nJobs\nOther Role at Elsewhere\nAnother card\n${advert}\nSet alert for similar jobs\nMore jobs\nThird Role at Nowhere`;

test('LinkedIn: only the selected advert is read, never the whole page', () => {
  const text = linkedInAdvert({ selection: '', title: 'Analyst | Acme | LinkedIn', body: linkedIn });
  assert.equal(text, `Analyst | Acme | LinkedIn\n${advert}`);

  const selection = 'Selected advert text. '.repeat(10);
  assert.equal(linkedInAdvert({ selection, title: 't', body: linkedIn }), selection.trim());
  assert.equal(linkedInAdvert({ selection: 'a word', title: 't', body: linkedIn }), `t\n${advert}`);

  for (const body of ['Jobs\nOther Role at Elsewhere\n'.repeat(50), 'Read About the job we offer. '.repeat(20), 'About the job\nShow more']) {
    assert.throws(() => linkedInAdvert({ selection: '', title: 't', body }), /Select the advert text.*Analyse job again/);
  }
});

test('LinkedIn: the messaging overlay is not part of the advert', () => {
  const read = (body) => linkedInAdvert({ selection: '', title: 't', body });
  const company = `${advert}\nAbout the company\nAcme\n12,345 followers\nWe make things.`;
  assert.equal(read(`${company}\nMessaging\nSomeone: see you tomorrow`), `t\n${company}`);
  // A skills line in the advert, even under the advert's own company heading, is kept.
  const skills = `${advert}\nAbout the company\nWe build chat tools.\nSkills\nMessaging\nKafka`;
  assert.equal(read(skills), `t\n${skills}`);
});

test('Analyse on LinkedIn does not merge frames; elsewhere it does', async () => {
  for (const [url, expected] of [['https://www.linkedin.com/jobs/search/?currentJobId=1', `Tab\n${advert}`], ['https://notlinkedin.com/1', 'top\n\nframe']]) {
    const { deps, calls, show } = setup({}, { id: 'a1' }, done());
    await analyseJob(deps, {
      connect: async () => ({ url, title: 'Tab' }),
      main: async () => ({ selection: '', title: 'Tab', body: linkedIn }),
      frames: async () => ['top', 'frame'],
    }, show);
    assert.deepEqual(JSON.parse(calls[0].body), { action: 'analyse', url, jobText: expected });
  }
});

test('a new Analyse that fails clears the previous card', async () => {
  const { deps, calls, show, last } = setup({ job: { id: 'a1', action: 'analyse', url: 'https://x.test/1', role: role() } }, done());
  await analyseJob(deps, {
    connect: async () => ({ url: 'https://www.linkedin.com/jobs/collections/recommended/', title: 'Jobs' }),
    main: async () => ({ selection: '', title: 'Jobs', body: 'a list of jobs' }),
  }, show);
  assert.equal(calls.length, 0);
  assert.match(last().line, /^Jobs: .*Select the advert text/);
  assert.equal(last().role, null);
  assert.equal(last().showCustomise, false);
  assert.equal(last().busy, false);
});

test('Analyse on another job drops the tailored CV; its own job keeps or restores it', async () => {
  const mine = { ...tailored, url: 'https://x.test/a' };
  const analyse = async (data, url, ...replies) => {
    const { deps, show } = setup({ cv: MAIN, ...data }, ...replies);
    await analyseJob(deps, { connect: async () => ({ url, title: 'Tab' }), frames: async () => ['advert'] }, show);
    return deps.storage.data;
  };
  const other = await analyse({ tailoredCv: mine }, 'https://x.test/b', new TypeError('fetch failed'));
  assert.equal(other.tailoredCv, undefined);
  assert.deepEqual(other.cv, MAIN);
  assert.deepEqual((await analyse({ tailoredCv: mine }, mine.url, new TypeError('fetch failed'))).tailoredCv, mine);
  assert.deepEqual((await analyse({ tailoredCv: mine }, `${mine.url}/apply`, new TypeError('fetch failed'))).tailoredCv, mine);
  const back = await analyse({}, mine.url, { id: 'a1' }, done({ cv: tailored }));
  assert.equal(back.tailoredCv.url, mine.url);
});

test('the tailored CV check works without URL.canParse (Chrome 117 to 119)', (t) => {
  const { canParse } = URL;
  URL.canParse = undefined;
  t.after(() => { URL.canParse = canParse; });
  assert.equal(activeCv({ cv: MAIN, tailoredCv: { ...tailored, url: 'https://x.test/1' } }, 'https://x.test/1').name, tailored.name);
  assert.equal(activeCv({ cv: MAIN, tailoredCv: tailored }, 'https://x.test/1'), MAIN);
});

test('the tailored CV goes only to its own posting and pages under it, unless chosen', async () => {
  const at = (posting, tab, extra) => activeCv({ cv: MAIN, tailoredCv: { ...tailored, url: posting, ...extra } }, tab).name === tailored.name;
  const job = 'https://x.test/jobs/1';
  for (const tab of [job, `${job}/`, `${job}/apply`, `${job}?source=li`, `${job}#form`]) assert.ok(at(job, tab), tab);
  for (const tab of ['https://x.test/jobs/2', 'https://x.test/jobs/12', 'https://x.test/jobs', 'https://ats.test/jobs/1', '', undefined]) assert.equal(at(job, tab), false, tab);
  assert.ok(at(`${job}/`, job));
  assert.equal(at('https://x.test/search?currentJobId=1', 'https://x.test/search?currentJobId=2'), false);
  assert.equal(at('https://x.test/', 'https://x.test/other'), false);
  assert.equal(at('https://x.test/#/job/1', 'https://x.test/#/job/2'), false);
  assert.equal(at(undefined, job), false);

  const storage = fakeStorage({ cv: MAIN, tailoredCv: { ...tailored, url: job } });
  await useCustomCv(storage, 'https://ats.test/acme/7');
  const chosen = (tab) => activeCv(storage.data, tab).name === tailored.name;
  assert.ok(chosen('https://ats.test/acme/7') && chosen('https://ats.test/acme/7/step2') && chosen(job));
  assert.equal(chosen('https://ats.test/other/8'), false);
});

test('Fill names the CV it uploaded', () => {
  assert.equal(cvNote([{ type: 'file', done: true, source: 'profile' }], tailored), ` CV uploaded: ${tailored.name}.`);
  assert.equal(cvNote([{ type: 'file', done: true, source: 'already there' }, { type: 'file', done: false }, { type: 'text', done: true }], tailored), '');
});

test('a status with no known state is given up on', async () => {
  for (const reply of [{}, null, { state: 'paused' }]) {
    const { deps, show, last } = setup({ job: { id: 'a1', action: 'analyse', url: 'https://x.test/1' } }, reply);
    await resume(deps, show);
    assert.equal(last().busy, false);
    assert.match(last().line, /no job state/);
  }
});

test('a storage failure during Customise leaves the button usable', async () => {
  const { deps, show, last } = setup({}, { id: 'c1' }, done({ id: 'c1', cv: tailored }));
  const { set } = deps.storage;
  deps.storage.set = async (values) => { if (values.tailoredCv) throw new Error('QUOTA_BYTES exceeded'); return set(values); };
  await submit(deps, { action: 'cv', url: 'https://x.test/1', role: role() }, show);
  assert.equal(last().busy, false);
  assert.equal(last().showCustomise, true);
  assert.match(last().line, /QUOTA_BYTES/);
});
