// The job routes of the local server: who may use them, what they accept, and that jobs end with the server.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { send as fromPanel } from '../extension/job.js';
import { createServer } from '../server/server.js';

const extension = { origin: 'chrome-extension://abc', 'x-pipeline-token': 't0k' };
const url = 'https://jobs.example.com/1';

async function server(t, jobs) {
  const started = [];
  const s = createServer('t0k', async () => [], { start: (r) => { started.push(r); return 'a1'; }, status: (id) => ({ id, state: 'done' }), ...jobs }).listen(0, '127.0.0.1');
  t.after(() => s.close());
  await new Promise((ok) => s.once('listening', ok));
  t.mock.method(console, 'error', () => {});
  const send = (path, { body, headers = extension } = {}) => fetch(`http://127.0.0.1:${s.address().port}${path}`,
    { headers, ...(body !== undefined && { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }) });
  return { send, started };
}

test('job requests need the token and never come from a website', async (t) => {
  const { send, started } = await server(t);
  const body = { action: 'analyse', url, jobText: 'ad' };
  const { origin, ...noOrigin } = extension;
  for (const headers of [noOrigin, { ...extension, origin: 'https://evil.example' }, { ...extension, origin: 'null' }]) {
    assert.equal((await send('/job', { body, headers })).status, 403, JSON.stringify(headers));
  }
  // The question a browser asks before a website may send the token header.
  const asks = await fetch((await send('/job-status?id=a1')).url, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-headers': 'x-pipeline-token' } });
  assert.equal(asks.status, 403);
  assert.equal(asks.headers.get('access-control-allow-origin'), null);
  for (const token of ['', 'wrong']) {
    assert.equal((await send('/job', { body, headers: { ...extension, 'x-pipeline-token': token } })).status, 401);
    assert.equal((await send('/job-status?id=a1', { headers: { 'x-pipeline-token': token } })).status, 401);
  }
  assert.equal((await send('/job-status?id=a1', { headers: { ...noOrigin, origin: 'https://evil.example' } })).status, 403);
  assert.deepEqual(started, []);
  // Chrome sends no origin when the panel reads.
  assert.deepEqual(await (await send('/job-status?id=a1', { headers: noOrigin })).json(), { id: 'a1', state: 'done' });
});

test('the server proves to the panel that it knows the token, without giving it away', async (t) => {
  const { send, started } = await server(t);
  const panel = (token) => fromPanel((address, init) => send(address.replace('http://127.0.0.1:8787', ''), { headers: { origin: extension.origin, ...init?.headers }, body: init?.body }), token, 'job', { action: 'stop' });
  assert.deepEqual(await (await panel('t0k')).json(), { id: 'a1' });
  await assert.rejects(panel('other'), /Wrong token/);
  assert.equal(started.length, 1);
  for (const nonce of ['', '?nonce=', '?nonce=abc', `?nonce=${'a'.repeat(65)}`, `?nonce=${'A'.repeat(64)}`]) assert.equal((await send(`/hello${nonce}`, { headers: {} })).status, 400, nonce);
  const hello = `/hello?nonce=${'a'.repeat(64)}`;
  assert.equal((await send(hello, { headers: { origin: 'https://evil.example' } })).status, 403);
  assert.doesNotMatch(await (await send(hello, { headers: {} })).text(), /t0k/);
});

test('only the known actions, a web link and the advert reach a job', async (t) => {
  const { send, started } = await server(t);
  const good = { action: 'analyse', url, jobText: 'ad' };
  for (const body of ['nope', 'null', '[]', {}, { ...good, action: 'rm' }, { ...good, action: ['analyse'] }, { action: 'cv' }, { ...good, url: 'file:///etc/passwd' },
    { ...good, url: 'javascript:alert(1)' }, { ...good, url: ['https://x.test'] }, { ...good, url: `${url}?${'x'.repeat(8000)}` }, { ...good, jobText: 5 },
    { ...good, jobText: 'x'.repeat(30_001) }, { ...good, more: 'x'.repeat(200_001) }]) {
    assert.equal((await send('/job', { body })).status, 400, JSON.stringify(body).slice(0, 80));
  }
  assert.deepEqual(started, []);
  assert.deepEqual(await (await send('/job', { body: { ...good, id: '../x', extra: 1 } })).json(), { id: 'a1' });
  assert.deepEqual(started, [good]);
  for (const action of ['stop', 'daily-on', 'daily-off']) assert.equal((await send('/job', { body: { action } })).status, 200);
  for (const id of ['', '?id=', '?id=../x', '?id=A', '?id=a&id=b', `?id=${'a'.repeat(65)}`, '?id=a%2Fb']) assert.equal((await send(`/job-status${id}`)).status, 400, id);
  for (const path of ['/', '/jobs', '//', '/job']) assert.equal((await send(path)).status, 404, path);
});

test('the panel is told what is wrong on this computer', async (t) => {
  const fail = (err) => () => { throw err; };
  const { send } = await server(t, { start: fail(Object.assign(new Error('Run "npm run setup".'), { code: 'NOT_SET_UP' })), status: fail(new Error('Set "spool".')) });
  const start = await send('/job', { body: { action: 'stop' } });
  assert.deepEqual([start.status, await start.json()], [409, { error: 'Run "npm run setup".' }]);
  const status = await send('/job-status?id=a1');
  assert.deepEqual([status.status, await status.json()], [500, { error: 'Set "spool".' }]);
});

// ---- the real program, in a home folder of its own ----
async function program(t, config = {}) {
  const home = mkdtempSync(join(tmpdir(), 'home (1) '));
  const at = (...path) => { mkdirSync(join(home, ...path), { recursive: true }); return join(home, ...path); };
  const spool = at('.job-pipeline', 'spool');
  if (config) writeFileSync(join(home, '.job-pipeline', 'config.json'), JSON.stringify({ careerOpsDir: fileURLToPath(new URL('./career-ops', import.meta.url)), dataDir: at('data'), spool, claude: 'no-such-program', ...config }));
  writeFileSync(join(at('data'), 'cv.md'), 'x');
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `const { listen } = await import(${JSON.stringify(new URL('../server/server.js', import.meta.url).href)}); process.send((await listen(0)).address().port);`],
  { env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  const ended = new Promise((ok) => child.once('exit', ok));
  t.after(async () => { child.kill(); await ended; rmSync(home, { recursive: true, force: true, maxRetries: 5 }); });
  const port = await new Promise((ok) => child.once('message', ok));
  const headers = { ...extension, 'x-pipeline-token': readFileSync(join(home, '.job-pipeline', 'token'), 'utf8').trim() };
  const post = async (body) => (await fetch(`http://127.0.0.1:${port}/job`, { method: 'POST', headers, body: JSON.stringify(body) })).json();
  const status = async (id) => (await fetch(`http://127.0.0.1:${port}/job-status?id=${id}`, { headers })).json();
  const until = async (id, test) => { for (;;) { const s = await status(id); if (test(s)) return s; await sleep(50); } };
  return { home, spool, child, ended, post, status, until };
}

test('a job runs in its own process and its result can be read', { timeout: 30_000 }, async (t) => {
  const { spool, post, status, until } = await program(t);
  const { id } = await post({ action: 'cv', url, jobText: 'x'.repeat(300) });
  assert.match(id, /^[0-9a-f-]{36}$/, 'cannot be guessed');
  assert.match((await until(id, (s) => s.state === 'failed')).message, /Claude could not be started/);
  assert.equal((await status('0')).message, 'No such job.');
  assert.deepEqual(await status('daily'), { id: 'daily', state: 'done', daily: false, seen: null });
  const on = await post({ action: 'daily-on' });
  await until(on.id, (s) => s.state === 'done');
  assert.equal((await status('daily')).daily, true);
  assert.ok(existsSync(join(spool, 'daily-on')));
  assert.deepEqual(readdirSync(spool).filter((n) => n.endsWith('.tmp')), []);
});

test('without setup the job routes say so, and the server still starts', async (t) => {
  const { post } = await program(t, null);
  assert.match((await post({ action: 'analyse', url, jobText: 'ad' })).error, /npm run setup/);
});

// Windows cannot start a script with a #! line.
test('closing the server, or Stop, ends the job and Claude with it', { skip: process.platform === 'win32', timeout: 30_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hung-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const claude = join(dir, 'claude');
  writeFileSync(claude, `#!${process.execPath}\nrequire('fs').writeFileSync(${JSON.stringify(dir)} + '/' + process.pid, ''); setInterval(() => {}, 1000);\n`, { mode: 0o755 });
  const { child, ended, post, until } = await program(t, { claude });
  const claudes = async (n) => { for (;;) { const pids = readdirSync(dir).filter((f) => f !== 'claude').map(Number); if (pids.length === n) return pids; await sleep(50); } };
  // A killed process that nobody has collected yet is still listed.
  const alive = (pid) => { try { process.kill(pid, 0); return !/^State:\tZ/m.test(existsSync(`/proc/${pid}/status`) ? readFileSync(`/proc/${pid}/status`, 'utf8') : ''); } catch { return false; } };
  const gone = async (pids) => { for (let i = 0; i < 100 && pids.some(alive); i++) await sleep(50); return !pids.some(alive); };

  const { id } = await post({ action: 'cv', url, jobText: 'x'.repeat(300) });
  const first = await claudes(1);
  await post({ action: 'stop' });
  assert.equal((await until(id, (s) => s.state === 'failed')).message, 'Stopped.');
  assert.ok(await gone(first));

  await post({ action: 'cv', url: `${url}2`, jobText: 'x'.repeat(300) });
  const both = await claudes(2);
  assert.ok(both.some(alive));
  child.kill();
  await ended;
  assert.ok(await gone(both));
});
