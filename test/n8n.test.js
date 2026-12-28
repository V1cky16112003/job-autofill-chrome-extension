import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../pipeline/${path}`, import.meta.url), 'utf8');
const text = { daily: read('n8n/daily.json'), webhooks: read('n8n/webhooks.json') };
const daily = JSON.parse(text.daily);
const webhooks = JSON.parse(text.webhooks);
const ofType = (w, type) => w.nodes.filter((n) => n.type === `n8n-nodes-base.${type}`);
const RUN = 'node "__REPO__/pipeline/run.mjs"';
const before = (w, name) => Object.entries(w.connections).flatMap(([from, { main }]) =>
  main.flatMap((links, output) => links.filter((l) => l.node === name).map(() => [from, output])));

test('commands are fixed apart from a job id', () => {
  const commands = [daily, webhooks].flatMap((w) => ofType(w, 'executeCommand').map((n) => n.parameters.command));
  assert.deepEqual(commands.sort(), [
    `=${RUN} job {{ $execution.id }}`,
    `=${RUN} status {{ $json.query.id }}`,
    `${RUN} daily`,
    `${RUN} daily-sent`,
  ]);
});

test('both webhooks require the header token', () => {
  const hooks = ofType(webhooks, 'webhook');
  assert.equal(hooks.length, 2);
  for (const hook of hooks) assert.equal(hook.parameters.authentication, 'headerAuth');
});

test('the status command is reachable only through the id check', () => {
  assert.deepEqual(before(webhooks, 'Read status'), [['Id is valid?', 0]]);
  const check = webhooks.nodes.find((n) => n.name === 'Id is valid?');
  const [condition] = check.parameters.conditions.conditions;
  assert.equal(check.parameters.conditions.options.typeValidation, 'strict');
  assert.deepEqual([condition.leftValue, condition.rightValue, condition.operator.operation],
    ['={{ $json.query.id }}', '^[a-z0-9-]{1,64}$', 'regex']);
});

test('only the three request fields reach the request file, before the job runs', () => {
  const [pick] = ofType(webhooks, 'set');
  assert.equal(pick.parameters.assignments.assignments[0].value,
    '={{ JSON.stringify({ action: $json.body.action, url: $json.body.url, jobText: $json.body.jobText }) }}');
  assert.ok(!pick.parameters.includeOtherFields);
  for (const [name, from] of [['To file', 'Keep request fields'], ['Write request', 'To file'],
    ['Reply with id', 'Write request'], ['Run job', 'Reply with id']]) {
    assert.deepEqual(before(webhooks, name), [[from, 0]]);
  }
});

test('no credentials, tokens or addresses are committed, and runs with the CV are not saved', () => {
  for (const raw of Object.values(text)) {
    assert.doesNotMatch(raw, /"credentials"|password|secret|[A-Za-z0-9_-]{32,}|@[a-z0-9-]+\.[a-z]/i);
  }
  assert.equal(daily.settings.saveDataSuccessExecution, 'none');
  // These runs also hold the access token, so not even a failed one is kept. A failed daily run is: only it shows a broken email login.
  assert.deepEqual([webhooks.settings.saveDataSuccessExecution, webhooks.settings.saveDataErrorExecution], ['none', 'none']);
});

test('SETUP.md uses the same spool folder for the workflow, config and n8n file access', () => {
  const setup = read('SETUP.md');
  for (const part of ['__SPOOL__', '__REPO__', '__EMAIL__', '"spool"', 'N8N_RESTRICT_FILE_ACCESS_TO', '.job-pipeline/spool']) {
    assert.ok(setup.includes(part), part);
  }
});

test('SETUP.md keeps personal data, secrets and databases out of the data repo', () => {
  const block = read('SETUP.md').split(/```gitignore\r?\n/)[1].split('```')[0].split(/\r?\n/).map((line) => line.trim());
  for (const path of ['documents/', 'data/intake-snapshots/', 'data/reply-candidates.json', 'data/reply-proposals/',
    'opencode.json', 'plugins.local/', 'data/contacts.tsv', 'data/Connections.csv', 'data/offers/',
    'interview-prep/sessions/', '.career-ops-web/', '.env', '.mcp.json', '*.db', '*.db-wal', '*.db-shm']) {
    assert.ok(block.includes(path), path);
  }
});

test('the day is confirmed only after Send email succeeds', () => {
  assert.deepEqual(before(daily, 'Confirm sent'), [['Send email', 0]]);
  assert.equal(daily.nodes.find((n) => n.name === 'Confirm sent').parameters.command, `${RUN} daily-sent`);
  const mail = daily.nodes.find((n) => n.name === 'Send email');
  assert.equal(mail.onError, undefined); // a failed send stops the workflow here
  assert.ok(!mail.continueOnFail);
});

test('the daily result is passed on, and any command failure becomes an email', () => {
  const run = (json) => new Function('$input', daily.nodes.find((n) => n.name === 'Read result').parameters.jsCode)(
    { first: () => ({ json }) })[0].json;
  assert.deepEqual(run({ stdout: 'noise\n{"send":false,"subject":"","text":""}\n' }), { send: false, subject: '', text: '' });
  for (const [json, why] of [[{ error: 'Set "spool"' }, /Set "spool"/], [{ stdout: '' }, /unreadable/]]) {
    const email = run(json);
    assert.ok(email.send);
    assert.match(email.text, why);
  }
});
