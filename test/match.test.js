import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve, checkAnswer, norm } from '../extension/match.js';
import { createServer, askClaude } from '../server/server.js';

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
  for (const q of ['Do you require visa sponsorship?', 'Are you legally authorized to work here?', 'Expected salary', 'Gender', 'Are you a permanent resident?', 'Do you consider yourself to be neurodivergent?', '🇺🇸 Are you a US Person?*', 'AI Policy for Application*', 'Pronouns'])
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

test('backend refuses websites and serves the extension', async (t) => {
  const s = createServer(async () => [{ id: '0', values: ['ok'] }]).listen(0, '127.0.0.1');
  t.after(() => s.close());
  await new Promise((ok) => s.once('listening', ok));
  const post = (origin, body) => fetch(`http://127.0.0.1:${s.address().port}/answers`, { method: 'POST', headers: origin ? { origin } : {}, body });
  const good = JSON.stringify({ questions: [], jobText: '', profile: {} });
  assert.equal((await post('https://evil.example', good)).status, 403);
  assert.equal((await post(undefined, good)).status, 403);
  assert.equal((await post('chrome-extension://abc', 'nope')).status, 400);
  assert.deepEqual(await (await post('chrome-extension://abc', good)).json(), { answers: [{ id: '0', values: ['ok'] }] });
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
