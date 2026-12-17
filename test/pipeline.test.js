import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { roleKey, parseReport, readRole, writeRole } from '../pipeline/roles.mjs';
import { claudeArgs, runClaude } from '../pipeline/claude.mjs';
import { analyse, ClaudeUnavailable, getStatus, runJob, withLock } from '../pipeline/job.mjs';

// The real career-ops url-key.mjs; only ever imported, never written to.
const careerOpsDir = process.env.CAREER_OPS_DIR || resolve(fileURLToPath(import.meta.url), '../../../career-ops');
const urlKey = createRequire(import.meta.url)(join(careerOpsDir, 'url-key.mjs'));

const url = 'https://acme.example/jobs/42';
const jobText = 'We need a junior data scientist. '.repeat(10);
const report = (link = url, score = '3.9/5') => `# Evaluation: ACME — Data Scientist (Junior)

**Date:** 2026-01-05
**URL:** ${link}
**Score:** ${score}
**Decision:** Consider

## Verdict (lead)

**Consider.** Fit is fair; forecasting is missing.

## Machine Summary

\`\`\`yaml
company: "ACME"
role: "Data Scientist (Junior)"
score: ${score.replace('/5', '')}
hard_stops: []
soft_gaps:
  - "No forecasting work"
  - "No causal-inference work"
top_strengths:
  - "Python"
\`\`\`
`.replace(/\n/g, '\r\n');

// Fake career-ops scripts and Claude. `claude` defaults to writing the reserved report.
function setup(t, { claude, num = '007', merge = 0, sentinel = true, git = {} } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'pipe-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  mkdirSync(join(dataDir, 'reports'));
  const spool = mkdtempSync(join(tmpdir(), 'spool-'));
  t.after(() => rmSync(spool, { recursive: true, force: true }));
  const put = (name, text) => writeFileSync(join(dataDir, 'reports', name), text);
  const calls = { claude: 0, sh: [], git: [], prompt: '' };
  const deps = {
    now: () => new Date(),
    async claude(prompt) {
      calls.claude++; calls.prompt = prompt;
      if (claude) return claude(put);
      put(`${num}-acme-2026-01-05.md`, report());
      return { code: 0, stdout: JSON.stringify({ type: 'result', result: 'Done.' }) };
    },
    async sh(cmd, args, cwd) {
      if (cmd === 'git') {
        assert.equal(cwd, dataDir);
        calls.git.push(args.join(' '));
        // Default: a repository with no remote and nothing to commit.
        return { code: 0, stdout: '', ...git[args.join(' ')] };
      }
      assert.equal(cmd, 'node'); assert.equal(cwd, careerOpsDir);
      calls.sh.push(args.join(' '));
      if (args.join(' ') === 'reserve-report-num.mjs') {
        if (sentinel) put(`${num}-RESERVED.md`, '{}');
        return { code: 0, stdout: `${num}\n` };
      }
      if (args[1] === '--release') rmSync(join(dataDir, 'reports', `${num}-RESERVED.md`), { force: true });
      return { code: args[0] === 'merge-tracker.mjs' ? merge : 0, stdout: '' };
    },
  };
  return { config: { careerOpsDir, dataDir, spool, claude: 'claude' }, deps, calls, put };
}
const released = 'reserve-report-num.mjs --release 007';

test('two spellings of one LinkedIn job share a key', () => {
  assert.equal(roleKey('https://www.linkedin.com/jobs/search/?currentJobId=4501475750&utm_source=x', urlKey),
    roleKey('https://uk.linkedin.com/jobs/view/4501475750/', urlKey));
  assert.notEqual(roleKey('https://x.co/j?id=1', urlKey), roleKey('https://x.co/j?id=2', urlKey));
  assert.match(roleKey(url, urlKey), /^[0-9a-f]{16}$/);
});

test('parseReport reads the career-ops report format', () => {
  assert.deepEqual(parseReport(report()), {
    url, company: 'ACME', title: 'Data Scientist (Junior)', score: 3.9,
    verdict: 'Consider. Fit is fair; forecasting is missing.',
    gaps: ['No forecasting work', 'No causal-inference work'],
  });
  assert.equal(parseReport(report(url, 'N/A')).score, null);
});

test('roles round-trip', (t) => {
  const { config } = setup(t);
  assert.equal(readRole(config, url), null);
  const role = { key: roleKey(url, urlKey), url, status: 'failed' };
  writeRole(config, role);
  assert.deepEqual(readRole(config, `${url}?utm_source=x`), role);
});

test('analyse scores once and reuses the result', async (t) => {
  const { config, deps, calls } = setup(t);
  const a = await analyse(config, deps, { url, jobText });
  const b = await analyse(config, deps, { url, jobText });
  assert.equal(a.score, 3.9); assert.deepEqual(b, a); assert.equal(calls.claude, 1);
  assert.equal(a.status, 'scored'); assert.equal(a.report, 'reports/007-acme-2026-01-05.md');
  assert.deepEqual(calls.sh, ['reserve-report-num.mjs', 'merge-tracker.mjs', released]);
  assert.equal(readFileSync(join(config.dataDir, 'jds', `${a.key}.md`), 'utf8'), jobText);
  assert.ok(calls.prompt.includes(`Posting URL: ${url}. Use report number 007.`));
});

test('a report career-ops already has for the link is reused without Claude', async (t) => {
  const { config, deps, calls, put } = setup(t);
  put('003-acme-2026-01-01.md', report(`${url}/?utm_source=x`));
  put('004-other-2026-01-01.md', report('N/A'));
  const r = await analyse(config, deps, { url, jobText: '' });
  assert.deepEqual([r.status, r.report, calls.claude, calls.sh.length], ['scored', 'reports/003-acme-2026-01-01.md', 0, 0]);
  assert.deepEqual(readRole(config, url), r);
});

test('the new report is the one with the reserved number', async (t) => {
  const { config, deps } = setup(t, { claude: (put) => {
    put('006-decoy-2026-01-05.md', report('https://decoy.example/1', '1.0/5'));
    put('007-acme-2026-01-05.md', report('https://elsewhere.example/1', '4.2/5'));
    return { code: 0, stdout: '{"result":"Done."}' };
  } });
  const r = await analyse(config, deps, { url, jobText });
  assert.deepEqual([r.score, r.url, r.report], [4.2, url, 'reports/007-acme-2026-01-05.md']);
});

test('a short advert is refused before Claude is called', async (t) => {
  const { config, deps, calls } = setup(t);
  await assert.rejects(analyse(config, deps, { url, jobText: 'Sign in' }), /paste|could not read/i);
  assert.equal(calls.claude + calls.sh.length, 0);
});

test('needs_confirmation is skipped with its reason, not failed', async (t) => {
  const line = `needs_confirmation: posting_closed ${url} - share a live posting to evaluate`;
  const { config, deps, calls } = setup(t, { claude: () => ({ code: 0, stdout: JSON.stringify({ result: `Stopped.\n\n${line}` }) }) });
  const r = await analyse(config, deps, { url, jobText });
  assert.deepEqual([r.status, r.reason, r.score], ['skipped', line, null]);
  assert.equal(calls.sh.at(-1), released);
  assert.deepEqual(await analyse(config, deps, { url, jobText }), r);
  assert.equal(calls.claude, 1);
});

test('a non-http link is refused', async (t) => {
  const { config, deps } = setup(t);
  for (const bad of ['file:///c:/x', 'https://a.example/x y', 'https://', undefined]) {
    await assert.rejects(analyse(config, deps, { url: bad, jobText }), /link/i);
  }
});

test('login or limit failures are ClaudeUnavailable, and the number is released', async (t) => {
  for (const stdout of [JSON.stringify({ is_error: true, result: 'Invalid API key · Please run /login' }),
    'Error: rate limit exceeded', JSON.stringify({ result: "You've hit your limit · resets 3pm" })]) {
    const { config, deps, calls } = setup(t, { claude: () => ({ code: 1, stdout }) });
    await assert.rejects(analyse(config, deps, { url, jobText }), ClaudeUnavailable);
    assert.equal(calls.sh.at(-1), released);
    assert.equal(readRole(config, url), null);
  }
});

test('any other failure is a plain Error and releases the number', async (t) => {
  const cases = [
    // Every JSON result carries a "usage" object; that must not read as a usage limit.
    { claude: () => ({ code: 1, stdout: JSON.stringify({ usage: { input_tokens: 1 }, result: 'crashed' }) }) },
    { claude: () => ({ code: 0, stdout: '{"result":"Done."}' }) }, // no report
    { claude: (put) => { put('007-acme-2026-01-05.md', report(url, '7/5')); return { code: 0, stdout: '{}' }; } },
    { merge: 1 },
  ];
  for (const options of cases) {
    const { config, deps, calls } = setup(t, options);
    await assert.rejects(analyse(config, deps, { url, jobText }), (e) => !(e instanceof ClaudeUnavailable));
    assert.equal(calls.sh.at(-1), released);
    assert.equal(readRole(config, url), null);
  }
});

test('Claude arguments', () => {
  const args = claudeArgs({ careerOpsDir: 'G:\\x y\\career-ops', dataDir: 'D:\\data' }, 'PROMPT');
  assert.deepEqual(args, ['-p', 'PROMPT', '--restricted', '--strict-mcp-config', '--tools', 'Read,Glob,Grep,Write,Edit,WebSearch',
    '--permission-mode', 'acceptEdits', '--permission-prompts', 'none', '--allowedTools', 'WebSearch', '--add-dir', 'D:\\data',
    '--disallowedTools', 'Edit(//g/x y/career-ops/**)', '--output-format', 'json']);
  assert.ok(claudeArgs({ careerOpsDir: '/Users/a/career-ops' }, '').includes('Edit(//Users/a/career-ops/**)'));
});

test('runClaude reports a failing process with its error text', async () => {
  // node stands in for claude: it rejects the flags and writes only to stderr.
  const r = await runClaude({ careerOpsDir, dataDir: tmpdir(), claude: process.execPath }, '1');
  assert.notEqual(r.code, 0); assert.match(r.stdout, /bad option/);
});

test('a rejected CLI flag is not reported as signed out or out of usage', async (t) => {
  const { config, deps } = setup(t, { claude: () => ({ code: 1, stdout: "error: unknown option '--x'\nUsage: claude [options]" }) });
  await assert.rejects(analyse(config, deps, { url, jobText }), (e) => !(e instanceof ClaudeUnavailable));
});

test('a dealbreaker tracker row is merged before its number is released', async (t) => {
  const { config, deps, calls } = setup(t, { claude: () => {
    const dir = join(config.dataDir, 'batch', 'tracker-additions');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '007-acme.tsv'), 'row');
    return { code: 0, stdout: '{"result":"needs_confirmation: dealbreaker \\"bond\\" - rerun"}' };
  } });
  assert.equal((await analyse(config, deps, { url, jobText })).status, 'skipped');
  assert.deepEqual(calls.sh, ['reserve-report-num.mjs', 'merge-tracker.mjs', released]);
});

test('a failed run leaves nothing to be reused as a finished score', async (t) => {
  for (const code of [1, 0]) { // Claude fails after writing, or merge-tracker fails
    const { config, deps, calls, put } = setup(t, { merge: code ? 0 : 1, claude: () => {
      put('007-acme-2026-01-05.md', report());
      mkdirSync(join(config.dataDir, 'batch', 'tracker-additions'), { recursive: true });
      writeFileSync(join(config.dataDir, 'batch', 'tracker-additions', '007-acme.tsv'), 'row');
      return { code, stdout: '{"result":"x"}' };
    } });
    put('006-other-2026-01-01.md', report('https://other.example/1'));
    await assert.rejects(analyse(config, deps, { url, jobText }));
    await assert.rejects(analyse(config, deps, { url, jobText }));
    assert.equal(calls.claude, 2);
    assert.deepEqual(readdirSync(join(config.dataDir, 'reports')), ['006-other-2026-01-01.md']);
    assert.equal(existsSync(join(config.dataDir, 'batch', 'tracker-additions', '007-acme.tsv')), false);
  }
});

test('a reservation made outside dataDir is refused before Claude is called', async (t) => {
  const { config, deps, calls } = setup(t, { sentinel: false });
  await assert.rejects(analyse(config, deps, { url, jobText }), /CAREER_OPS_DATA_DIR/);
  assert.equal(calls.claude, 0);
  assert.equal(calls.sh.at(-1), released);
});

test('the Machine Summary score wins over the header', () => {
  assert.equal(parseReport(report().replace('**Score:** 3.9/5', '**Score:** 2.0/5')).score, 3.9);
  assert.equal(parseReport(report().replace('score: 3.9', 'other: 1')).score, 3.9);
});

test('an error result with exit 0 fails, and only error results mean Claude is unavailable', async (t) => {
  const run = (result) => {
    const s = setup(t, { claude: (put) => { put('007-acme-2026-01-05.md', report()); return { code: 0, stdout: JSON.stringify(result) }; } });
    return analyse(s.config, s.deps, { url, jobText });
  };
  await assert.rejects(run({ subtype: 'success', is_error: true, result: 'Usage limit reached' }), ClaudeUnavailable);
  await assert.rejects(run({ subtype: 'error_max_turns' }), (e) => !(e instanceof ClaudeUnavailable));
  assert.equal((await run({ subtype: 'success', is_error: false, result: 'The advert says: log in, rate limit.' })).status, 'scored');
});

test('a failing release does not replace the original error', async (t) => {
  const { config, deps } = setup(t, { claude: () => ({ code: 1, stdout: 'rate limit' }) });
  const sh = deps.sh;
  deps.sh = async (cmd, args, cwd) => {
    if (args[1] === '--release') throw new Error('release broke');
    return sh(cmd, args, cwd);
  };
  await assert.rejects(analyse(config, deps, { url, jobText }), ClaudeUnavailable);
});

test('a failed run keeps career-ops batch files named by batch ID', async (t) => {
  const { config, deps } = setup(t, { num: '012', claude: () => ({ code: 1, stdout: 'crashed' }) });
  const tsv = join(config.dataDir, 'batch', 'tracker-additions', '12.tsv');
  mkdirSync(join(tsv, '..'), { recursive: true });
  writeFileSync(tsv, 'row');
  await assert.rejects(analyse(config, deps, { url, jobText }));
  assert.ok(existsSync(tsv));
});

test('a failure after the merge keeps the report the tracker row points to', async (t) => {
  const { config, deps } = setup(t, { claude: (put) => {
    put('007-acme-2026-01-05.md', report());
    // Makes writeRole fail. Created here: before analyse, readRole would fail first on macOS and Linux.
    writeFileSync(join(config.dataDir, 'pipeline-state'), 'not a folder');
    return { code: 0, stdout: '{"result":"Done."}' };
  } });
  await assert.rejects(analyse(config, deps, { url, jobText }));
  assert.ok(existsSync(join(config.dataDir, 'reports', '007-acme-2026-01-05.md')));
});

const request = (config, id, body = {}) => writeFileSync(join(config.spool, `${id}.request.json`),
  JSON.stringify({ action: 'analyse', url, jobText, ...body }));
const statusFile = (config, id) => JSON.parse(readFileSync(join(config.spool, `${id}.status.json`), 'utf8'));
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid;

test('a bad id is refused', async (t) => {
  const { config, deps } = setup(t);
  for (const bad of ['../x', 'A', '', 'a'.repeat(65), undefined]) {
    await assert.rejects(runJob(config, deps, bad), /job id/);
    assert.throws(() => getStatus(config, bad), /job id/);
  }
});

test('status is queued, then running, then done with the role', async (t) => {
  let during;
  const { config, deps } = setup(t, { claude: (put) => {
    during = getStatus(config, 'a1').state;
    put('007-acme-2026-01-05.md', report());
    return { code: 0, stdout: '{"result":"Done."}' };
  } });
  assert.equal(getStatus(config, 'a1').state, 'failed'); // no such job
  request(config, 'a1');
  assert.deepEqual(getStatus(config, 'a1'), { id: 'a1', state: 'queued', role: null, message: '', cv: null });
  const done = await runJob(config, deps, 'a1');
  assert.equal(during, 'running');
  assert.deepEqual([done.state, done.role.score, done.cv], ['done', 3.9, null]);
  assert.deepEqual(getStatus(config, 'a1'), done);
  assert.equal(existsSync(join(config.spool, 'lock')), false);
  assert.equal(existsSync(join(config.spool, 'priority-a1')), false);
});

test('a job whose process died reads as failed and frees the lock', async (t) => {
  const { config } = setup(t);
  const pid = deadPid();
  writeFileSync(join(config.spool, 'a1.status.json'), JSON.stringify({ id: 'a1', state: 'running', role: null, message: '', cv: null, pid }));
  writeFileSync(join(config.spool, 'lock'), String(pid));
  assert.equal(getStatus(config, 'a1').state, 'failed');
  assert.match(getStatus(config, 'a1').message, /stopped/);
  await withLock(config, {}, async () => {});
  assert.equal(existsSync(join(config.spool, 'lock')), false);
});

test('two jobs never run at once', async (t) => {
  let running = 0;
  let max = 0;
  const { config, deps } = setup(t, { claude: async () => {
    max = Math.max(max, ++running);
    await sleep(300);
    running--;
    return { code: 0, stdout: '{"result":"needs_confirmation: x"}' };
  } });
  request(config, 'a1');
  request(config, 'a2', { url: 'https://acme.example/jobs/43' });
  const done = await Promise.all([runJob(config, deps, 'a1'), runJob(config, deps, 'a2')]);
  assert.deepEqual(done.map((s) => s.state), ['done', 'done']);
  assert.equal(max, 1);
});

test('yield lets a waiting click run, then takes the lock back; dead clicks are ignored', async (t) => {
  const { config } = setup(t);
  const order = [];
  writeFileSync(join(config.spool, 'priority-dead'), String(deadPid()));
  await withLock(config, {}, async (lock) => {
    await lock.yield(); // only a dead click is waiting
    assert.equal(existsSync(join(config.spool, 'priority-dead')), false);
    const click = withLock(config, { priority: 'c1' }, async () => { await sleep(50); order.push('click'); });
    await lock.yield();
    order.push('daily');
    assert.ok(existsSync(join(config.spool, 'lock')));
    await click;
  });
  assert.deepEqual(order, ['click', 'daily']);
});

test('every failure ends in a failed status with a message, and frees the lock', async (t) => {
  const { config, deps, calls } = setup(t, { claude: () => ({ code: 1, stdout: 'crashed' }) });
  writeFileSync(join(config.spool, 'bad.request.json'), '{');
  request(config, 'cv', { action: 'cv' });
  request(config, 'odd', { action: 'delete' });
  request(config, 'boom');
  for (const [id, message] of [['bad', /request/], ['missing', /request/], ['cv', /CV/], ['odd', /action/], ['boom', /crashed/]]) {
    await runJob(config, deps, id);
    assert.equal(statusFile(config, id).state, 'failed', id);
    assert.match(statusFile(config, id).message, message);
  }
  assert.equal(calls.claude, 1);
  assert.equal(existsSync(join(config.spool, 'lock')), false);
});

test('a pasted advert re-analyses a skipped role; a scored one is reused', async (t) => {
  const { config, deps, calls } = setup(t);
  const skipped = { key: roleKey(url, urlKey), url, status: 'skipped', score: null };
  writeRole(config, skipped);
  request(config, 'short', { jobText: '' });
  assert.equal((await runJob(config, deps, 'short')).role.status, 'skipped');
  assert.equal((await analyse(config, deps, { url, jobText })).status, 'skipped'); // daily keeps skips
  request(config, 'a1');
  assert.equal((await runJob(config, deps, 'a1')).role.status, 'scored');
  await runJob(config, deps, 'a1');
  assert.equal(calls.claude, 1);
});

const remote = { remote: { stdout: 'origin\n' }, 'status --porcelain': { stdout: ' M x\n' } };

test('the data repo is pulled before the job, then committed and pushed', async (t) => {
  const { config, deps, calls } = setup(t, { git: remote });
  request(config, 'a1');
  assert.equal((await runJob(config, deps, 'a1')).state, 'done');
  const [pull, push] = [calls.git.indexOf('pull --rebase'), calls.git.indexOf('push')];
  assert.ok(pull >= 0 && push > pull);
  assert.ok(calls.git.slice(pull, push).some((c) => c.startsWith('commit ')));
  assert.ok(!calls.git.some((c) => /force|-f\b/.test(c)));
});

test('no remote and nothing to commit means no pull, commit or push', async (t) => {
  const { config, deps, calls } = setup(t);
  request(config, 'a1');
  assert.equal((await runJob(config, deps, 'a1')).state, 'done');
  assert.ok(!calls.git.some((c) => /^(pull|push|commit)/.test(c)));
});

test('a pull conflict fails the job before Claude, and the rebase is aborted', async (t) => {
  const { config, deps, calls } = setup(t, { git: { ...remote, 'pull --rebase': { code: 1, stdout: 'CONFLICT in data' } } });
  request(config, 'a1');
  const status = await runJob(config, deps, 'a1');
  assert.equal(status.state, 'failed');
  assert.match(status.message, /CONFLICT in data/);
  assert.ok(calls.git.includes('rebase --abort'));
  assert.ok(!calls.git.includes('push'));
  assert.equal(calls.claude, 0);
});

test('a hung Claude is killed and reported as a failure', async () => {
  const r = await runClaude({ careerOpsDir, dataDir: tmpdir(), claude: process.execPath }, '1', 1);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /timed out/);
});

test('an old priority file is ignored even if its pid is alive', async (t) => {
  const { config } = setup(t);
  const left = join(config.spool, 'priority-old');
  writeFileSync(left, String(process.pid));
  utimesSync(left, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  await withLock(config, {}, (lock) => lock.yield());
  assert.equal(existsSync(left), false);
});

test('a push rejected because the other machine pushed is pulled and pushed again', async (t) => {
  const { config, deps, calls } = setup(t, { git: remote });
  const sh = deps.sh;
  let pushes = 0;
  deps.sh = async (cmd, args, cwd) => {
    const result = await sh(cmd, args, cwd);
    return args[0] === 'push' && ++pushes === 1 ? { code: 1, stdout: 'rejected' } : result;
  };
  request(config, 'a1');
  assert.equal((await runJob(config, deps, 'a1')).state, 'done');
  assert.equal(pushes, 2);
  assert.equal(calls.git.filter((c) => c === 'pull --rebase').length, 2);
});

test('waiters that find the same stale lock never run together', async (t) => {
  const module = pathToFileURL(resolve(fileURLToPath(import.meta.url), '../../pipeline/job.mjs')).href;
  const worker = `
    import { rmSync, writeFileSync } from 'node:fs';
    const { withLock } = await import(${JSON.stringify(module)});
    const [spool, at] = process.argv.slice(1);
    while (Date.now() < +at);
    await withLock({ spool }, {}, async () => {
      writeFileSync(spool + '/in', '', { flag: 'wx' });
      await new Promise((r) => setTimeout(r, 30));
      rmSync(spool + '/in');
    });`;
  const { config } = setup(t);
  const pid = deadPid();
  for (let trial = 0; trial < 15; trial++) {
    writeFileSync(join(config.spool, 'lock'), String(pid));
    const at = String(Date.now() + 250);
    const codes = await Promise.all([1, 2, 3, 4].map(() => new Promise((done) => {
      spawn(process.execPath, ['--input-type=module', '-e', worker, config.spool, at], { stdio: 'inherit' }).on('close', done);
    })));
    assert.deepEqual(codes, [0, 0, 0, 0], `trial ${trial}`);
  }
});

test('release leaves a lock that is no longer ours', async (t) => {
  const { config } = setup(t);
  const lock = join(config.spool, 'lock');
  await withLock(config, {}, async () => {
    assert.match(readFileSync(lock, 'utf8'), new RegExp(`^${process.pid}:[0-9a-f-]{36}$`));
    writeFileSync(lock, `${process.pid}:someone-else`);
  });
  assert.equal(readFileSync(lock, 'utf8'), `${process.pid}:someone-else`);
});

test('a waiting click puts back its removed priority file', async (t) => {
  const { config } = setup(t);
  const flag = join(config.spool, 'priority-c1');
  let click;
  await withLock(config, {}, async () => {
    click = withLock(config, { priority: 'c1' }, async () => 'ran');
    await sleep(50);
    rmSync(flag);
    await sleep(500);
    assert.ok(existsSync(flag));
  });
  assert.equal(await click, 'ran');
});

test('a data repo left mid-merge, mid-rebase or unmerged fails the job and is left alone', async (t) => {
  for (const [marker, status] of [['MERGE_HEAD'], ['rebase-merge'], ['rebase-apply'], [null, 'UU data/applications.md\n']]) {
    const { config, deps, calls } = setup(t, { git: { ...remote, ...(status && { 'status --porcelain': { stdout: status } }) } });
    mkdirSync(join(config.dataDir, '.git'));
    if (marker) mkdirSync(join(config.dataDir, '.git', marker));
    request(config, 'a1');
    const result = await runJob(config, deps, 'a1');
    assert.equal(result.state, 'failed', marker ?? status);
    assert.match(result.message, /unfinished merge or rebase/);
    assert.ok(!calls.git.some((c) => /^(add|commit|pull|push|rebase|merge)/.test(c)));
    assert.equal(calls.claude, 0);
  }
});
