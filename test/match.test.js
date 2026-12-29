import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolve, checkAnswer, draftFacts, norm } from '../extension/match.js';
import { matchEntries, wrongCountry } from '../extension/match.js';
import { createServer, askClaude, readToken } from '../server/server.js';

const profile = { firstName: 'Test', lastName: 'Person', email: 't@example.com', phone: '+44 7700 900123', linkedin: 'https://l' };
const r = (label, extra = {}, saved = {}) => resolve({ label, type: 'text', ...extra }, profile, saved);

test('profile facts match only their own question', () => {
  assert.deepEqual(r('First Name*').values, ['Test']);
  assert.deepEqual(r('Full name✱').values, ['Test Person']);
  assert.deepEqual(r('Preferred First Name*').values, ['Test']);
  assert.deepEqual(r('LinkedIn URL').values, ['https://l']);
  assert.deepEqual(r('Link to your LinkedIn profile').values, ['https://l']);
  assert.equal(r('Email of your referee'), null);
  assert.ok(r('GitHub').reason);
});

test('sensitive questions and agreements never reach the AI', () => {
  for (const q of ['Do you require visa sponsorship?', 'Are you legally authorized to work here?', 'Expected salary', 'Gender', 'Are you a permanent resident?', 'Do you consider yourself to be neurodivergent?', '🇺🇸 Are you a US Person?*', 'AI Policy for Application*', 'Pronouns',
    'What is your expected pay?', 'What is your desired hourly rate?', 'Current wage', 'What are your remuneration expectations?', 'Do you require any reasonable adjustments for the interview?', 'Do you need any accommodations during the hiring process?',
    'Do you have a long-term condition or impairment?', 'Do you identify as LGBTQ+?', 'What is your ancestry?', 'Will you require H-1B now or in the future?', 'Do you hold settled status?', 'Do you have the right to live and work in the UK?'])
    assert.ok(r(q).reason, q);
  assert.equal(r('What languages do you use?'), null);
  assert.ok(r('GDPR', {}, { gdpr: ['Yes'] }).reason, 'agreements ignore saved answers');
  assert.ok(r('Please confirm', { help: 'I agree to the Privacy Statement' }).reason);
});

test('saved answers apply to the exact question only', () => {
  const saved = { [norm('Do you need a visa?')]: ['No'] };
  assert.deepEqual(r('Do you need a visa? *', {}, saved).values, ['No']);
  assert.ok(r('Can you work without a visa?', {}, saved).reason);
});

test('only the CV goes into a CV upload', () => {
  assert.deepEqual(r('Resume/CV*', { type: 'file' }).values, ['cv']);
  assert.ok(r('Cover Letter', { type: 'file' }).reason);
});

test('invented options are dropped', () => {
  const f = { options: ['Yes', 'No'], multiple: false };
  assert.deepEqual(checkAnswer(f, ['yes']), ['Yes']);
  assert.deepEqual(checkAnswer(f, ['Maybe']), []);
  assert.deepEqual(checkAnswer(f, undefined), []);
});

test('a draft gets work history, education, skills and links, and nothing else from the profile', () => {
  const sent = { jobs: [{ title: 'Analyst' }], education: [{ school: 'S' }], skills: 'SQL', linkedin: 'l', github: 'g', website: 'w' };
  assert.deepEqual(draftFacts({ ...profile, address: '1 Road', postcode: 'N1', location: 'London', useAi: true, ...sent }), sent);
  assert.deepEqual(draftFacts({}), { jobs: [], education: [], skills: '', linkedin: '', github: '', website: '' });
});

const question = { id: '0', question: 'Why us?' };
async function backend(t, token = 't0k') {
  let asked = 0;
  const s = createServer(token, async () => (asked++, [{ id: '0', values: ['ok'] }])).listen(0, '127.0.0.1');
  t.after(() => s.close());
  await new Promise((ok) => s.once('listening', ok));
  const post = (body, headers = {}) => fetch(`http://127.0.0.1:${s.address().port}/answers`, {
    method: 'POST', headers: { origin: 'chrome-extension://abc', 'x-pipeline-token': 't0k', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { post, asked: () => asked };
}

test('the drafts server serves only the extension with the right token', async (t) => {
  const { post, asked } = await backend(t);
  const good = { questions: [question], jobText: '', profile: {} };
  for (const origin of ['https://evil.example', '', 'null']) assert.equal((await post(good, { origin })).status, 403, origin);
  for (const token of ['', 'wrong', 't0k2', 'T0K']) assert.equal((await post(good, { 'x-pipeline-token': token })).status, 401, token);
  // A wrong token is still named when a whole CV is being sent.
  assert.equal((await post({ ...good, cv: 'A'.repeat(8_000_000) }, { 'x-pipeline-token': 'wrong' })).status, 401);
  assert.equal(asked(), 0);
  assert.deepEqual(await (await post(good)).json(), { answers: [{ id: '0', values: ['ok'] }] });
  // A server that could not read its token refuses everyone, rather than taking an empty one.
  assert.equal((await (await backend(t, '')).post(good, { 'x-pipeline-token': '' })).status, 401);
});

test('the drafts server refuses anything a form would not send', async (t) => {
  const { post, asked } = await backend(t);
  const good = { questions: [question], jobText: '', profile: {} };
  for (const bad of ['nope', 'null', '[]', {}, { ...good, questions: [] }, { ...good, questions: [null] }, { ...good, questions: Array(201).fill(question) },
    { ...good, questions: [{ id: '0', question: 'x'.repeat(5001) }] }, { ...good, questions: [{ ...question, options: ['x'.repeat(50_001)] }] },
    { ...good, jobText: 'x'.repeat(100_001) }, { ...good, profile: null }, { ...good, profile: { skills: 'x'.repeat(100_001) } }, { ...good, cv: 5 }, { ...good, cv: 'not base64!' }]) {
    assert.equal((await post(bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal(asked(), 0);
});

test('the token is made once, in a file only the user can read, and an existing one is kept', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'token-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, 'log', () => {});
  const path = join(dir, 'new', 'token');
  const token = readToken(path);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(readToken(path), token);
  assert.ok(!console.log.mock.calls.some((c) => c.arguments.join(' ').includes(token)), 'the token is not printed');
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600);
  writeFileSync(path, ' mine \n');
  assert.equal(readToken(path), 'mine');
});

test('a cut-off or refused reply is an error, not an answer', async () => {
  const client = { beta: { messages: { create: async () => ({ stop_reason: 'refusal', content: [] }) } } };
  await assert.rejects(askClaude({ questions: [], jobText: '', profile: {} }, client), /refusal/);
});

test('a lone tick box or an "I agree" list is never answered for you', () => {
  const box = { label: 'Yes', type: 'checkbox', options: ['Yes'], multiple: true };
  const list = { label: 'Candidate notice', type: 'combo', options: ['I acknowledge', 'No'] };
  for (const f of [box, list]) assert.match(resolve(f, {}, { yes: ['Yes'], 'candidate notice': ['I acknowledge'] }).reason, /Agreement/);
});

test('Workday entries pair by name when the page is already filled, by order when it is blank', () => {
  const jobs = [{ title: 'Analyst', company: 'Beta' }, { title: 'Intern', company: 'Alpha' }, { title: 'Tutor', company: 'Gamma' }];
  const panel = (n, company) => ['companyName', 'jobTitle', 'location'].map((key) => ({ entry: { kind: 'workExperience', n }, key, label: key, current: key === 'companyName' ? company : '' }));
  const fields = [...panel('5', 'Alpha'), ...panel('6', 'Someone Else'), ...panel('7', '')];
  assert.deepEqual(matchEntries(fields, { jobs }), { workExperience: 1 });
  assert.deepEqual([0, 3, 6].map((i) => fields[i].item?.company), ['Alpha', undefined, 'Beta']);
  assert.match(resolve(fields[4], {}, {}).reason, /Does not match/);
});

test('Workday box names: phone loses its country code, a signature page is left alone, a wrong country is reported', () => {
  const p = { firstName: 'A', lastName: 'B', phone: '+44 7700 900123', country: 'United Kingdom', location: 'Leeds, United Kingdom' };
  const r = (key, extra) => resolve({ label: 'x', type: 'text', options: [], key, ...extra }, p, {});
  assert.deepEqual(r('phoneNumber').values, ['7700 900123']);
  assert.match(resolve({ label: 'x', type: 'text', options: [], key: 'phoneNumber' }, { phone: '+447700900123' }, {}).reason, /space/);
  assert.deepEqual(r('city').values, ['Leeds']);
  assert.match(r('name', { label: 'Name', private: true }).reason, /Personal/);
  assert.equal(wrongCountry({ key: 'country', current: 'United States of America' }, p), 'United Kingdom');
  assert.equal(wrongCountry({ key: 'countryPhoneCode', current: 'United Kingdom (+44)' }, p), '');
});

test('Workday wording: cellular phones and degrees without an apostrophe', () => {
  const entry = { entry: { kind: 'education', n: '1' }, key: 'degree', item: { degree: "Bachelor's Degree" } };
  assert.deepEqual(resolve({ ...entry, options: ['Bachelors', 'Masters', 'PhD'] }, {}, {}).values, ['Bachelors']);
  assert.deepEqual(resolve({ ...entry, options: ['Bachelor of Arts', 'Bachelor of Science'] }, {}, {}).values, ["Bachelor's Degree"], 'two fit, so it does not guess');
  assert.deepEqual(resolve({ label: 'Phone Device Type', key: 'phoneType', options: ['Home', 'Home Cellular'] }, { phone: '+44 1' }, {}).values, ['Home Cellular']);
});

test('education boxes on any site take your newest school; months are left to you', () => {
  const me = { ...profile, education: [{ school: 'Imperial College London', degree: 'Master of Science', field: 'AI', from: '2023', to: '2024' }] };
  const at = (label, extra) => resolve({ label, type: 'text', ...extra }, me, {});
  assert.deepEqual(at('School').values, ['Imperial College London']);
  assert.deepEqual(at('Degree', { type: 'select', options: ['BSc', 'MSc (Master of Science)'] }).values, ['MSc (Master of Science)']);
  assert.deepEqual(at('Field of Study').values, ['AI']);
  assert.deepEqual([at('Start Date Year...').values, at('End Date Year...').values], [['2023'], ['2024']]);
  assert.match(at('Start Date Month...').reason, /month/);
  assert.match(r('School').reason, /education/);
});
