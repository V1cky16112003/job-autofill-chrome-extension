// The job buttons' logic, with a fake server and fake storage. The side panel itself is not driven.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { browserOptions, hello } from './browser.mjs';
import { activeCv, analyseJob, customiseJob, cvNote, dailyScan, linkedInAdvert, resume, saveToken, send, shownFor, stopJobs, submit, useCustomCv, useMainCv, view } from '../extension/job.js';

const MAIN = { name: 'main.pdf', base64: 'bWFpbg==' };
const role = (over) => ({ status: 'scored', company: 'Acme', title: 'Analyst', score: 4.2, verdict: 'Good fit', gaps: ['dbt'], reason: '', ...over });
const done = (over) => ({ id: 'a1', state: 'done', role: role(), message: '', cv: null, ...over });
const tailored = { name: 'CV - Acme - Analyst.pdf', base64: 'dGFpbG9yZWQ=', pages: 1 };
// Stored data with one job that has a tailored CV.
const withCv = (posting, extra = {}) => ({ cv: MAIN, jobs: posting ? { [posting]: { id: 'c1', url: posting, cv: { ...tailored, url: posting, at: 1, ...extra } } } : {} });

function fakeStorage(data) {
  return {
    data,
    get: async (key) => (key in data ? { [key]: structuredClone(data[key]) } : {}),
    set: async (values) => { Object.assign(data, structuredClone(values)); },
    async update(key, change) { const next = change((await this.get(key))[key]); await this.set({ [key]: next }); return next; },
    remove: async (key) => { delete data[key]; },
  };
}

const REFUSALS = { 401: 'Wrong token. Paste it again under "Connection".', 409: 'Not set up. Run "npm run setup".', 500: 'Disk full.' };
// Each reply is a status body, a number (HTTP error) or an Error (thrown, like the server not running).
function setup(data, ...replies) {
  const calls = [];
  const shown = [];
  const deps = {
    storage: fakeStorage({ n8nToken: 't0k', ...data }),
    wait: async () => {},
    fetch: async (url, init) => {
      const proof = hello(url);
      if (proof) return { ok: true, status: 200, json: async () => proof };
      calls.push({ url, ...init });
      assert.ok(calls.length < 100, 'polling never stopped');
      const reply = replies.length > 1 ? replies.shift() : replies[0];
      if (reply instanceof Error) throw reply;
      if (typeof reply === 'number') return { ok: false, status: reply, json: async () => ({ error: REFUSALS[reply] }) };
      return { ok: true, status: 200, json: async () => structuredClone(reply) };
    },
  };
  return { deps, calls, shown, show: (v, job) => shown.push({ ...v, job }), last: () => shown.at(-1) };
}

test('Customise shows for any role, scored, skipped or not analysed', () => {
  const low = view(done({ role: role({ score: 1.2 }) }));
  assert.equal(low.showCustomise, true);
  assert.equal(low.role.score, 1.2);

  const skipped = view(done({ role: role({ status: 'skipped', company: '', title: '', score: null, reason: 'needs_confirmation: closed' }) }), { label: 'Data Analyst | Beta' });
  assert.equal(skipped.showCustomise, true);
  assert.equal(skipped.line, 'Data Analyst | Beta: Not scored: needs_confirmation: closed');
});

test('Customise keeps the CV with its own job, and the main CV is untouched', async () => {
  const { deps, calls, show, last } = setup({ cv: MAIN }, { id: 'c1' }, done({ id: 'c1', cv: tailored }));
  await submit(deps, { action: 'cv', url: 'https://x.test/job/1', jobText: 'the advert', label: 'Tab', role: role() }, show);
  assert.equal(calls[0].url, 'http://127.0.0.1:8787/job');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers['X-Pipeline-Token'], 't0k');
  assert.deepEqual(JSON.parse(calls[0].body), { action: 'cv', url: 'https://x.test/job/1', jobText: 'the advert' });
  const job = deps.storage.data.jobs['https://x.test/job/1'];
  assert.doesNotMatch(JSON.stringify(deps.storage.data), /the advert/);
  assert.deepEqual({ ...job.cv, at: 0 }, { name: tailored.name, base64: tailored.base64, pages: 1, company: 'Acme', title: 'Analyst', url: 'https://x.test/job/1', at: 0 });
  assert.deepEqual(deps.storage.data.cv, MAIN);
  assert.equal(activeCv(deps.storage.data, 'https://x.test/job/1').name, tailored.name);
  assert.equal(activeCv(deps.storage.data, 'https://x.test/job/2'), MAIN);
  assert.equal(last().busy, false);
});

test('each link keeps its own result; a new link shows nothing', async () => {
  const a = setup({}, { id: 'a1' }, done({ id: 'a1' }));
  await submit(a.deps, { action: 'analyse', url: 'https://x.test/a', jobText: 'ad', label: 'A' }, a.show);
  const b = { ...a, deps: { ...a.deps, fetch: setup({}, { id: 'b1' }, done({ id: 'b1', role: role({ company: 'Beta', score: 2.1 }) })).deps.fetch } };
  await submit(b.deps, { action: 'analyse', url: 'https://x.test/b', jobText: 'ad', label: 'B' }, b.show);
  const { jobs } = a.deps.storage.data;
  assert.equal(shownFor(jobs, 'https://x.test/a')[0].role.company, 'Acme');
  assert.equal(shownFor(jobs, 'https://x.test/a/apply')[0].role.company, 'Acme');
  assert.equal(shownFor(jobs, 'https://x.test/b')[0].role.score, 2.1);
  assert.equal(shownFor(jobs, 'https://x.test/c'), null);
  // Analysing a link again keeps the CV it already has.
  jobs['https://x.test/a'].cv = { ...tailored, url: 'https://x.test/a', at: 1 };
  const again = setup({ jobs }, { id: 'a2' }, done({ id: 'a2' }));
  await submit(again.deps, { action: 'analyse', url: 'https://x.test/a', jobText: 'ad', label: 'A' }, again.show);
  assert.equal(again.deps.storage.data.jobs['https://x.test/a'].cv.name, tailored.name);
});

test('a job still running shows as running on its link', () => {
  const jobs = { 'https://x.test/a': { id: 'a1', action: 'cv', url: 'https://x.test/a', role: role() } };
  const [v] = shownFor(jobs, 'https://x.test/a');
  assert.equal(v.busy, true);
  assert.match(v.line, /Making your CV/);
});

test('Use my main CV changes only this link\'s job', async () => {
  const jobs = {
    'https://x.test/1': { id: 'c1', url: 'https://x.test/1', last: done(), cv: { ...tailored, url: 'https://x.test/1', at: 1 } },
    'https://x.test/2': { id: 'c2', url: 'https://x.test/2', last: done(), cv: { ...tailored, name: 'two.pdf', url: 'https://x.test/2', at: 2 } },
  };
  const storage = fakeStorage({ cv: MAIN, jobs });
  await useMainCv(storage, 'https://x.test/1');
  assert.equal(activeCv(storage.data, 'https://x.test/1'), MAIN);
  assert.equal(activeCv(storage.data, 'https://x.test/2').name, 'two.pdf');
  assert.ok(storage.data.jobs['https://x.test/1'].cv, 'the CV is kept, only not used');
});

test('stored jobs still running resume polling; finished ones are not polled', async () => {
  const unknown = { id: 'a1', state: 'failed', role: null, message: 'No such job.', cv: null };
  const jobs = {
    'https://x.test/1': { id: 'a1', action: 'analyse', url: 'https://x.test/1', jobText: 'ad', label: 'Tab' },
    'https://x.test/9': { id: 'z9', action: 'analyse', url: 'https://x.test/9', last: done({ id: 'z9' }) },
  };
  const { deps, calls, shown, show, last } = setup({ jobs },
    unknown, new TypeError('fetch failed'), { id: 'a1', state: 'running', role: null, message: '', cv: null }, done());
  await resume(deps, show);
  assert.equal(calls.length, 4);
  assert.ok(calls.every((c) => c.url === 'http://127.0.0.1:8787/job-status?id=a1'));
  assert.ok(shown.every((v) => !/No such job|failed/i.test(v.line)), shown.map((v) => v.line).join(' / '));
  assert.equal(last().showCustomise, true);
  assert.equal(last().job.role.company, 'Acme');
  assert.equal(deps.storage.data.jobs['https://x.test/1'].jobText, undefined, 'the advert is not kept');

  // An id that stays unknown is given up on, and says so when its link is opened again.
  const lost = setup({ jobs: { 'https://x.test/2': { id: 'a2', action: 'analyse', url: 'https://x.test/2' } } }, unknown);
  await resume(lost.deps, lost.show);
  assert.equal(lost.last().busy, false);
  assert.match(lost.last().line, /does not know this job/);
  assert.match(shownFor(lost.deps.storage.data.jobs, 'https://x.test/2')[0].line, /does not know this job/);
});

test('a result is labelled with its own company after the tab changes', async () => {
  const stored = { id: 'a1', action: 'analyse', url: 'https://x.test/1', label: 'Some other tab title' };
  const { deps, show, last } = setup({ jobs: { [stored.url]: stored } }, done());
  await resume(deps, show);
  assert.equal(last().line, 'Acme, Analyst: Analysed.');

  // A failed CV run still names the role, and leaves the button to try again.
  const failed = view({ state: 'failed', role: null, message: 'No LaTeX engine.' }, { action: 'cv', role: role() });
  assert.equal(failed.line, 'Acme, Analyst: No LaTeX engine.');
  assert.equal(failed.showCustomise, true);
});

test('a two-page CV shows the warning', () => {
  assert.equal(view(done({ cv: { ...tailored, pages: 2 } })).warning, 'This CV is 2 pages long.');
  assert.equal(view(done({ cv: tailored })).warning, '');
});

test('another program on the port gets neither the token nor anything else', async () => {
  const proofs = [];
  const squatter = (answer) => async (address, init) => {
    assert.match(address, /^http:\/\/127\.0\.0\.1:8787\/hello\?nonce=[0-9a-f]{64}$/, 'only this question is asked');
    assert.equal(init, undefined, 'without the token');
    proofs.push(hello(address));
    return answer(address);
  };
  const ok = (body) => new Response(JSON.stringify(body));
  const answers = [[/another program/, () => new Response('<html>')], [/another program/, () => new Response('{}', { status: 401 })], [/another program/, () => ok(null)],
    [/Wrong token/, (address) => ok(hello(address, 'guess'))], [/Wrong token/, () => ok(proofs[0])]]; // the last one heard an earlier answer
  for (const [why, answer] of answers) {
    await assert.rejects(send(squatter(answer), 't0k', 'answers', { cv: 'secret' }), (err) => why.test(err.message) && err.final);
  }
});

test('a server that is not running says how to start it; a refusal says why', async () => {
  const request = { action: 'analyse', url: 'https://x.test/1', jobText: 'ad', label: 'Tab' };
  const down = setup({}, new TypeError('fetch failed'));
  await submit(down.deps, request, down.show);
  assert.match(down.last().line, /^Tab: The server is not running.*npm start/);
  assert.equal(down.last().busy, false);

  for (const [code, why] of [[401, /Wrong token/], [409, /npm run setup/]]) {
    const wrong = setup({ jobs: { [request.url]: { id: 'a1', ...request } } }, code);
    await resume(wrong.deps, wrong.show);
    assert.match(wrong.last().line, why);
    assert.equal(wrong.calls.length, 1, 'asking again cannot help');
  }
  const passing = setup({ jobs: { [request.url]: { id: 'a1', ...request } } }, 500, done());
  await resume(passing.deps, passing.show);
  assert.match(passing.shown.at(-2).line, /Disk full/);
  assert.match(passing.last().line, /Analysed/);

  // The server stopping during a job keeps the job, so reopening the panel picks it up.
  const stopped = setup({ jobs: { [request.url]: { id: 'a1', ...request } } }, new TypeError('fetch failed'));
  await resume(stopped.deps, stopped.show);
  assert.match(stopped.last().line, /not running/);
  assert.equal(stopped.last().busy, false);
  assert.equal(stopped.deps.storage.data.jobs[request.url].id, 'a1');
assert.equal(stopped.deps.storage.data.jobs[request.url].last, undefined, 'still unfinished, so it is polled again');

  const none = setup({ n8nToken: '' }, done());
  await submit(none.deps, request, none.show);
  assert.match(none.last().line, /Paste your token/);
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
  assert.ok(!html.match(/<form id="profile"[^>]*>[\s\S]*?<\/form>/)[0].includes(input));
});

test('Fill uploads the tailored CV when there is one', async (t) => {
  const browser = await chromium.launch(browserOptions);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<form><label for="f">Upload CV</label><input id="f" type="file"></form>');
  await page.addScriptTag({ path: path.resolve(import.meta.dirname, '../extension/engine.js') });
  await page.evaluate(() => jobFill.scan());
  await page.evaluate((cv) => jobFill.fill([{ id: 0, values: ['cv'] }], cv), activeCv(withCv('https://x.test/1'), 'https://x.test/1'));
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
  assert.equal(last().showCustomise, true);
  assert.equal(last().busy, false);
});

test('the tailored CV check works without URL.canParse (Chrome 117 to 119)', (t) => {
  const { canParse } = URL;
  URL.canParse = undefined;
  t.after(() => { URL.canParse = canParse; });
  assert.equal(activeCv(withCv('https://x.test/1'), 'https://x.test/1').name, tailored.name);
  assert.equal(activeCv(withCv('https://x.test/2'), 'https://x.test/1'), MAIN);
});

test('the tailored CV goes only to its own posting and pages under it, unless chosen', async () => {
  const at = (posting, tab) => activeCv(withCv(posting), tab).name === tailored.name;
  const job = 'https://x.test/jobs/1';
  for (const tab of [job, `${job}/`, `${job}/apply`, `${job}?source=li`, `${job}#form`]) assert.ok(at(job, tab), tab);
  for (const tab of ['https://x.test/jobs/2', 'https://x.test/jobs/12', 'https://x.test/jobs', 'https://ats.test/jobs/1', '', undefined]) assert.equal(at(job, tab), false, tab);
  assert.ok(at(`${job}/`, job));
  assert.equal(at('https://x.test/search?currentJobId=1', 'https://x.test/search?currentJobId=2'), false);
  assert.equal(at('https://x.test/', 'https://x.test/other'), false);
  assert.equal(at('https://x.test/#/job/1', 'https://x.test/#/job/2'), false);
  assert.equal(at(undefined, job), false);

  const storage = fakeStorage(withCv(job));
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
    const { deps, show, last } = setup({ jobs: { 'https://x.test/1': { id: 'a1', action: 'analyse', url: 'https://x.test/1' } } }, reply);
    await resume(deps, show);
    assert.equal(last().busy, false);
    assert.match(last().line, /no job state/);
  }
});

test('a storage failure during Customise leaves the button usable', async () => {
  const { deps, show, last } = setup({}, { id: 'c1' }, done({ id: 'c1', cv: tailored }));
  const { set } = deps.storage;
  deps.storage.set = async (values) => { if (Object.values(values.jobs ?? {}).some((j) => j.cv)) throw new Error('QUOTA_BYTES exceeded'); return set(values); };
  await submit(deps, { action: 'cv', url: 'https://x.test/1', role: role() }, show);
  assert.equal(last().busy, false);
  assert.equal(last().showCustomise, true);
  assert.match(last().line, /QUOTA_BYTES/);
});

test('Stop posts a stop request with the token', async () => {
  const { deps, calls } = setup({}, { id: 's1' });
  await stopJobs(deps);
  assert.deepEqual([calls[0].url, calls[0].method, calls[0].headers['X-Pipeline-Token'], JSON.parse(calls[0].body)],
    ['http://127.0.0.1:8787/job', 'POST', 't0k', { action: 'stop' }]);
});

test('the daily switch reads its state, and a change waits until it is saved', async () => {
  const read = setup({}, { state: 'done', daily: true, seen: 5 });
  assert.deepEqual(await dailyScan(read.deps), { on: true, seen: 5 });
  assert.deepEqual(read.calls.map((c) => [c.method, c.url]), [['GET', 'http://127.0.0.1:8787/job-status?id=daily']]);

  const off = setup({}, { id: 'd1' }, { daily: true }, { daily: false });
  assert.deepEqual(await dailyScan(off.deps, false), { on: false, seen: null });
  assert.deepEqual(JSON.parse(off.calls[0].body), { action: 'daily-off' });
  assert.equal(off.calls.length, 3);

  await assert.rejects(dailyScan(setup({}, { id: 'd1' }, { daily: true }).deps, false), /not saved/);
  await assert.rejects(dailyScan(setup({}, { state: 'failed', message: 'No such job.' }).deps), /Update the pipeline/);
});

test('Customise CV runs on a link never analysed, sending only the pasted description', async () => {
  const { deps, calls, show } = setup({}, { id: 'c1' }, done({ id: 'c1', role: role({ status: 'unscored', score: null }), cv: tailored }));
  await customiseJob(deps, { connect: async () => ({ url: 'https://x.test/new', title: 'New job' }) }, show, '  the pasted advert ');
  assert.deepEqual(JSON.parse(calls[0].body), { action: 'cv', url: 'https://x.test/new', jobText: 'the pasted advert' });
  assert.equal(deps.storage.data.jobs['https://x.test/new'].cv.name, tailored.name);
  const plain = setup({}, { id: 'c2' }, done({ id: 'c2' }));
  await customiseJob(plain.deps, { connect: async () => ({ url: 'https://x.test/a', title: 'A' }) }, plain.show);
  assert.equal(JSON.parse(plain.calls[0].body).jobText, '');
});
