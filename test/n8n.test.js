import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../pipeline/${path}`, import.meta.url), 'utf8');
const text = read('n8n/daily.json');
const daily = JSON.parse(text);
const ofType = (w, type) => w.nodes.filter((n) => n.type === `n8n-nodes-base.${type}`);
const RUN = 'node "__REPO__/pipeline/run.mjs"';
const before = (w, name) => Object.entries(w.connections).flatMap(([from, { main }]) =>
  main.flatMap((links, output) => links.filter((l) => l.node === name).map(() => [from, output])));

test('the commands are fixed', () => {
  assert.deepEqual(ofType(daily, 'executeCommand').map((n) => n.parameters.command), [`${RUN} daily`, `${RUN} daily-sent`]);
});

test('no credentials, tokens or addresses are committed, and runs are not saved', () => {
  assert.doesNotMatch(text, /"credentials"|password|secret|[A-Za-z0-9_-]{32,}|@[a-z0-9-]+\.[a-z]/i);
  assert.equal(daily.settings.saveDataSuccessExecution, 'none');
});

test('SETUP.md keeps personal data, secrets and databases out of the data repo', () => {
  const block = read('SETUP.md').split(/```gitignore\r?\n/)[1].split('```')[0].split(/\r?\n/).map((line) => line.trim());
  for (const path of ['documents/', 'data/intake-snapshots/', 'data/reply-candidates.json', 'data/reply-proposals/',
    'opencode.json', 'plugins.local/', 'data/contacts.tsv', 'data/Connections.csv', 'data/offers/',
    'interview-prep/sessions/', '.career-ops-web/', '.env', '.mcp.json', '*.db', '*.db-wal', '*.db-shm']) {
    assert.ok(block.includes(path), path);
  }
});

test('SETUP.md tells people with two computers to turn syncing on', () => {
  assert.match(read('SETUP.md'), /"gitSync": true/);
});

test('the scan starts with n8n, right after it was set up, and then every hour', () => {
  assert.deepEqual(ofType(daily, 'n8nTrigger')[0].parameters.events, ['init', 'activate']);
  assert.deepEqual(ofType(daily, 'scheduleTrigger')[0].parameters.rule.interval, [{ field: 'hours', hoursInterval: 1 }]);
  assert.deepEqual(before(daily, 'Run daily').map(([from]) => from).sort(), ['Every hour', 'n8n started']);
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
