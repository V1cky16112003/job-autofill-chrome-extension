// Setup, start and doctor, with stand-ins for every program they run. Works on Windows, macOS and Linux.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, afterEach, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { hello } from './browser.mjs';

// A home folder of its own, before anything asks where that is. The name must never show up in doctor's output.
const home = realpathSync(mkdtempSync(join(tmpdir(), 'Alex Morgan ')));
process.env.HOME = process.env.USERPROFILE = home;
delete process.env.CAREER_OPS_DATA_DIR;
process.env.PATH = ''; // the real Claude Code must not be found
assert.equal(homedir(), home);
const checks = await import('../scripts/checks.mjs');
const n8n = await import('../scripts/n8n.mjs');
const { setup } = await import('../scripts/setup.mjs');
const { doctor } = await import('../scripts/doctor.mjs');
const { loadConfig } = await import('../pipeline/config.mjs');

const windows = process.platform === 'win32';
const at = (...path) => join(home, ...path);
const put = (path, text) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); };
const app = at('.job-pipeline');
const configPath = join(app, 'config.json');
const config = () => JSON.parse(readFileSync(configPath, 'utf8'));
const claudePath = at('.local', 'bin', windows ? 'claude.exe' : 'claude');

function putCareerOps(dir, { version = '2.0.0', packages = true } = {}) {
  put(join(dir, 'package.json'), JSON.stringify({ name: 'career-ops', version }));
  put(join(dir, '.claude', 'skills', 'career-ops', 'SKILL.md'), 'x');
  if (packages) putPackages(dir);
}
function putPackages(dir) {
  const browser = at('browser');
  put(browser, 'x');
  put(join(dir, 'node_modules', 'playwright', 'package.json'), '{"name":"playwright","main":"index.js"}');
  put(join(dir, 'node_modules', 'playwright', 'index.js'), `exports.chromium = { executablePath: () => ${JSON.stringify(browser)} };`);
}

/** Every program setup runs. `fail` names one that fails. */
function programs({ fail, version = '2.1.358', signedIn = true, dataRoot } = {}) {
  const ran = [];
  const run = async (command, args, options = {}) => {
    const line = [command, ...args].join(' ');
    const name = args.includes('--version') ? `${command === 'git' ? 'git' : 'claude'} version` : args[0] === 'auth' ? 'sign-in' : args.includes('clone') ? 'clone' : args[0] === 'checkout' ? 'checkout'
      : args[0]?.endsWith('npm-cli.js') ? 'npm' : args.includes('chromium') ? 'browser' : /fence\.live/.test(line) ? 'fence' : /doctor\.mjs/.test(line) ? 'career-ops doctor' : line;
    ran.push({ name, command, args, options });
    if (name === fail) return { code: 1, out: '', err: '' };
    if (name === 'clone') put(join(args.at(-1), '.git', 'HEAD'), 'x');
    if (name === 'checkout') putCareerOps(options.cwd, { packages: false });
    if (name === 'npm') putPackages(options.cwd);
    const out = { 'git version': 'git version 2.50.1.windows.1', 'claude version': `${version} (Claude Code)`, 'sign-in': JSON.stringify({ loggedIn: signedIn, email: 'alex@example.com' }),
      'career-ops doctor': JSON.stringify({ data_root: dataRoot ?? options.cwd }) }[name] ?? '';
    return { code: name === 'sign-in' && !signedIn ? 1 : 0, out, err: '' };
  };
  return { run, ran, names: () => ran.map((r) => r.name) };
}

/** Answers setup's questions: [part of the question, answer]. Any other question fails the test. */
function person(...answers) {
  const said = [];
  return {
    said, text: () => said.join('\n'),
    say: (text) => said.push(text),
    ask: async (question) => {
      const [part, answer] = answers.shift() ?? [];
      assert.ok(part && question.includes(part), `unexpected question: ${question}`);
      said.push(question);
      return answer;
    },
    done: () => assert.deepEqual(answers, []),
  };
}
const noScan = { installed: () => null, rightNode: () => true, VERSION: '1.2.3', setupDaily: async () => assert.fail('nobody asked for the daily scan') };
const usual = [['Press Enter to download', ''], ['daily scan?', ''], ['Go on?', ''], ['Show the token', 'n']];

process.env.npm_execpath = at('npm-cli.js'); // wherever npm is on this computer
beforeEach(() => { put(claudePath, 'x'); put(process.env.npm_execpath, 'x'); });
afterEach(() => { for (const name of readdirSync(home)) rmSync(at(name), { recursive: true, force: true }); });
after(() => rmSync(home, { recursive: true, force: true }));

test('from nothing: says what it will do, does it in order, and saves the settings last', async () => {
  const p = programs();
  const me = person(...usual);
  const run = (command, args, options) => {
    if (/fence/.test(args[0])) assert.ok(!existsSync(app), 'nothing is saved before the fence held');
    return p.run(command, args, options);
  };
  await setup({ ...me, run, scan: noScan });
  me.done();
  assert.deepEqual(p.names(), ['claude version', 'sign-in', 'git version', 'clone', 'checkout', 'npm', 'browser', 'career-ops doctor', 'fence']);
  const plan = me.text().indexOf('This will:');
  assert.ok(plan > 0 && plan < me.text().indexOf('Go on?'));
  for (const named of ['github.com/career-ops-hq', at('career-ops'), 'from npm', app, 'Claude plan']) assert.ok(me.text().slice(plan).includes(named), named);
  assert.doesNotMatch(me.text(), /n8n/);

  const clone = p.ran.find((r) => r.name === 'clone');
  assert.deepEqual(clone.args.slice(-4), ['--branch', 'career-ops-v2.0.0', 'https://github.com/career-ops-hq/career-ops.git', at('career-ops')]);
  assert.ok(clone.args.includes('--no-checkout'));
  assert.match(p.ran.find((r) => r.name === 'checkout').args.at(-1), /^[0-9a-f]{40}$/, 'a tag can be moved to other code');
  const npm = p.ran.find((r) => r.name === 'npm');
  assert.ok(npm.args.includes('--ignore-scripts'));
  assert.equal(npm.options.cwd, at('career-ops'));
  assert.equal(p.ran.find((r) => r.name === 'fence').options.env.CLAUDE, claudePath);
  assert.ok(p.ran.every((r) => !r.options.shell));

  assert.deepEqual(config(), { claude: claudePath, careerOpsDir: at('career-ops'), dataDir: at('career-ops'), fence: '2.1.358', spool: join(app, 'spool') });
  assert.equal(loadConfig().careerOpsDir, at('career-ops'));
  const token = readFileSync(join(app, 'token'), 'utf8').trim();
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.ok(!me.text().includes(token), 'shown only when asked for');
  assert.match(me.text(), /run "claude" and answer its questions/);
  if (!windows) assert.deepEqual([app, join(app, 'token')].map((path) => statSync(path).mode & 0o077), [0, 0]);
});

test('run again: keeps every setting and the token, and downloads nothing', async () => {
  await setup({ ...person(...usual), run: programs().run, scan: noScan });
  const token = readFileSync(join(app, 'token'), 'utf8');
  put(configPath, JSON.stringify({ ...config(), machine: 'pc', gitSync: true, plainCareerOps: true, mine: 1 }));
  const before = config();
  const p = programs();
  const me = person(['daily scan?', 'no'], ['Go on?', 'yes'], ['Show the token', 'y']);
  await setup({ ...me, run: p.run, scan: noScan });
  assert.deepEqual(p.names(), ['claude version', 'sign-in', 'git version']);
  assert.deepEqual(config(), before);
  assert.equal(readFileSync(join(app, 'token'), 'utf8'), token);
  assert.ok(me.text().includes(token.trim()));

  // Another version of Claude Code could behave differently: test the fence again.
  const updated = programs({ version: '2.1.400' });
  await setup({ ...person(['daily scan?', ''], ['Go on?', ''], ['Show the token', 'n']), run: updated.run, scan: noScan });
  assert.ok(updated.names().includes('fence'));
  assert.equal(config().fence, '2.1.400');
});

test('an older config.json: a bare "claude" becomes its full path, the rest stays', async () => {
  putCareerOps(at('ops'));
  mkdirSync(at('my data'));
  put(configPath, JSON.stringify({ careerOpsDir: '~/ops', dataDir: '~/my data', spool: at('spool'), claude: 'claude', machine: 'pc' }));
  chmodSync(app, 0o755);
  const p = programs();
  await setup({ ...person(['daily scan?', ''], ['Go on?', ''], ['Show the token', 'n']), run: p.run, scan: noScan });
  if (!windows) assert.equal(statSync(app).mode & 0o077, 0, 'closed to other users of this computer');
  assert.deepEqual(p.names(), ['claude version', 'sign-in', 'git version', 'fence']);
  assert.deepEqual(config(), { careerOpsDir: at('ops'), dataDir: '~/my data', spool: at('spool'), claude: claudePath, machine: 'pc', fence: '2.1.358' });
  assert.equal(loadConfig().dataDir, at('my data'));
  // Only a real true takes the fence away.
  for (const value of ['false', 'true', 1, null]) {
    put(configPath, JSON.stringify({ ...config(), plainCareerOps: value }));
    assert.throws(() => loadConfig(), /"plainCareerOps" in .* must be true or false/);
  }
});

test('nothing is changed on a no, a missing program, a broken config.json or a failed fence', async () => {
  const fails = async (answers, options, message) => {
    const p = programs(options);
    await assert.rejects(setup({ ...person(...answers), run: p.run, scan: noScan }), message);
    return p.names();
  };
  assert.deepEqual(await fails([['Press Enter', ''], ['daily scan?', ''], ['Go on?', 'n']], {}, /Nothing was changed/), ['claude version', 'sign-in', 'git version']);
  assert.ok(!existsSync(app) && !existsSync(at('career-ops')));
  await fails([], { signedIn: false }, /Do what the arrows say/);
  await fails([], { version: '2.1.347' }, /Do what the arrows say/);
  await fails([], { fail: 'git version' }, /Do what the arrows say/);

  await fails(usual, { fail: 'clone' }, /The download of career-ops failed/);
  assert.equal((await fails(usual, { fail: 'checkout' }, /The download of career-ops failed/)).at(-1), 'checkout', 'other code than the tested one never runs');
  rmSync(at('career-ops'), { recursive: true });
  await fails(usual, { fail: 'npm' }, /npm failed/);
  assert.ok(!existsSync(app));
  // Goes on from where it stopped.
  const p = await fails([['use the one in ~/career-ops', ''], ...usual.slice(1)], { fail: 'fence' }, /stay off/);
  assert.ok(!p.includes('clone') && p.includes('npm'));
  assert.ok(!existsSync(configPath));

  put(configPath, '{ "careerOpsDir": "/secret/place"');
  await fails([], {}, /not valid JSON/);
  assert.equal(readFileSync(configPath, 'utf8'), '{ "careerOpsDir": "/secret/place"');
  rmSync(claudePath);
  rmSync(configPath);
  assert.deepEqual(await fails([], {}, /Do what the arrows say/), ['git version'], 'no Claude Code anywhere');
});

test('the career-ops folder: quotes, ~, a wrong one, an old one and a name the fence cannot name', async () => {
  putCareerOps(at('Job (1) ops'));
  putCareerOps(at('old'), { version: '1.9.0' });
  putCareerOps(at('jobs [new]'));
  mkdirSync(at('data'));
  const run = programs({ dataRoot: at('data') }).run;
  await setup({ ...person(['type the folder', home], ['type the folder', `"${at('Job (1) ops')}"`], ...usual.slice(1)), run, scan: noScan });
  assert.deepEqual([config().careerOpsDir, config().dataDir], [at('Job (1) ops'), at('data')]);
  rmSync(app, { recursive: true });
  await assert.rejects(setup({ ...person(['type the folder', '~/old']), run, scan: noScan }), /not version 2/);
  await assert.rejects(setup({ ...person(['type the folder', at('jobs [new]')]), run, scan: noScan }), /Rename it/);
  await assert.rejects(setup({ ...person(['type the folder', at('Job (1) ops')], ...usual.slice(1)), run: programs({ dataRoot: at('jobs [new]') }).run, scan: noScan }), /Rename it/);
  assert.ok(!existsSync(app));
  put(at('career-ops', 'mine.txt'), 'x');
  const me = person(['download it to', ''], ['type the folder', '~/Job (1) ops'], ['daily scan?', ''], ['Go on?', 'n']);
  await assert.rejects(setup({ ...me, run, scan: noScan }), /Nothing was changed/);
  assert.match(me.text(), /holds something else/);
});

test('the daily scan is set up only when asked for, after everything else, and needs Node 24', async () => {
  const calls = [];
  const scan = { installed: () => null, rightNode: () => true, VERSION: '1.2.3', setupDaily: async () => { calls.push(existsSync(configPath)); } };
  const me = person(['Press Enter', ''], ['Go on?', ''], ['Show the token', 'n']);
  await setup({ ...me, run: programs().run, scan, daily: true });
  assert.deepEqual(calls, [true]);
  assert.match(me.text(), /Download n8n 1\.2\.3 from npm to .*about 3 GB/);

  const old = person(['daily scan?', 'y'], ['Go on?', ''], ['Show the token', 'n']);
  await setup({ ...old, run: programs().run, scan: { ...scan, rightNode: () => false } });
  assert.equal(calls.length, 1);
  assert.match(old.text(), /needs Node 24/);

  // Set up before: asked about again only when this app changed since.
  await setup({ ...person(['Go on?', ''], ['Show the token', 'n']), run: programs().run, scan: { ...scan, installed: () => ({ ready: true }) } });
  assert.equal(calls.length, 1);
  await setup({ ...person(['Update the daily scan too?', ''], ['Go on?', ''], ['Show the token', 'n']), run: programs().run, scan: { ...scan, installed: () => ({ ready: false }) } });
  assert.equal(calls.length, 2);
  assert.deepEqual(['24.0.0', '24.20.1', '22.24.0', '25.1.0', '2.4.0'].map((v) => n8n.rightNode(v)), [true, true, false, false, false]);
});

test('n8n gets the workflow filled in for this computer and nothing it could be misused with', () => {
  const w = n8n.workflow('alex@example.com', windows ? 'C:\\My apps\\job (1)' : '/My apps/job (1)');
  const repo = windows ? 'C:/My apps/job (1)' : '/My apps/job (1)';
  assert.deepEqual(w.nodes.map((n) => n.parameters.command).filter(Boolean), [`node "${repo}/pipeline/run.mjs" daily`, `node "${repo}/pipeline/run.mjs" daily-sent`]);
  const mail = w.nodes.find((n) => n.type.endsWith('.emailSend'));
  assert.deepEqual([mail.parameters.fromEmail, mail.parameters.toEmail, mail.parameters.subject], ['alex@example.com', 'alex@example.com', '={{ $json.subject }}']);
  assert.doesNotMatch(JSON.stringify(w), /__[A-Z]+__/);
  for (const bad of ['/a"b', '/a$(id)', '/a`id`', '/a%PATH%', '/a\nb', ...(windows ? [] : ['/a\\b'])]) assert.throws(() => n8n.workflow('a@b.test', bad), /Rename the folder/, bad);

  const env = n8n.environment({ PATH: '/usr/bin', HOME: home, HTTPS_PROXY: 'http://proxy', N8N_LISTEN_ADDRESS: '0.0.0.0', N8N_DISABLE_UI: 'false', NODES_EXCLUDE: '["x"]', NODES_INCLUDE: '["y"]', DB_TYPE: 'postgresdb', EXTERNAL_HOOK_FILES: '/x.js', npm_package_json: '/x', npm_config_local_prefix: '/x' }, 'HASH');
  assert.deepEqual(JSON.parse(env.NODES_INCLUDE).sort(), ['code', 'emailSend', 'executeCommand', 'if', 'n8nTrigger', 'scheduleTrigger'].map((n) => `n8n-nodes-base.${n}`));
  const expected = { N8N_LISTEN_ADDRESS: '127.0.0.1', N8N_RUNNERS_BROKER_LISTEN_ADDRESS: '127.0.0.1', N8N_DISABLE_UI: 'true', N8N_PUBLIC_API_DISABLED: 'true', N8N_INSTANCE_OWNER_MANAGED_BY_ENV: 'true', N8N_INSTANCE_OWNER_PASSWORD_HASH: 'HASH',
    N8N_DIAGNOSTICS_ENABLED: 'false', N8N_VERSION_NOTIFICATIONS_ENABLED: 'false', N8N_TEMPLATES_ENABLED: 'false', N8N_COMMUNITY_PACKAGES_ENABLED: 'false', EXECUTIONS_DATA_SAVE_ON_ERROR: 'none', EXECUTIONS_DATA_SAVE_ON_SUCCESS: 'none',
    NODES_EXCLUDE: '[]', N8N_USER_FOLDER: join(app, 'n8n', 'data'), HTTPS_PROXY: 'http://proxy', HOME: home, DB_TYPE: undefined, EXTERNAL_HOOK_FILES: undefined, npm_package_json: undefined, npm_config_local_prefix: undefined };
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map((name) => [name, env[name]])), expected);
  assert.ok(env.N8N_PORT !== '5678' && env.N8N_RUNNERS_BROKER_PORT !== '5679', 'a copy the user already has keeps its ports');
  assert.equal(env.PATH.split(delimiter)[0], join(process.execPath, '..'));
});

// An n8n that is already downloaded: it keeps what it was told, and `start` runs with a child of its own until it is stopped.
function putN8n() {
  const modules = join(app, 'n8n', 'node_modules');
  const lock = readFileSync(new URL('../pipeline/n8n/package-lock.json', import.meta.url));
  put(join(app, 'n8n', 'package-lock.json'), lock);
  put(join(modules, '.package-lock.json'), '{}');
  for (const [name, code] of Object.entries({
    sqlite3: '', 'isolated-vm': '', n8n: '',
    bcryptjs: 'exports.hashSync = (text) => "hash-" + text.length;',
    nodemailer: `exports.createTransport = ({ auth, secure, port }) => ({ close() {}, async verify() {
      if (!secure || port !== 465) throw new Error('not encrypted');
      if (auth.pass !== 'abcdefgh') throw Object.assign(new Error('Invalid login: ' + auth.pass), { code: 'EAUTH' }); } });`,
  })) {
    put(join(modules, name, 'package.json'), JSON.stringify({ name, main: 'index.js' }));
    put(join(modules, name, 'index.js'), code);
  }
  put(join(modules, 'n8n', 'bin', 'n8n'), `const fs = require('fs'); const [command, option] = process.argv.slice(2);
    const file = option?.startsWith('--input=') && option.slice(8);
    fs.appendFileSync(${JSON.stringify(at('told'))}, JSON.stringify({ command, option, listen: process.env.N8N_LISTEN_ADDRESS, mode: file && fs.statSync(file).mode & 0o777, given: file && JSON.parse(fs.readFileSync(file)) }) + '\\n');
    if (command === 'start') {
      const child = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      fs.writeFileSync(${JSON.stringify(at('pids'))}, process.pid + ' ' + child.pid);
      setInterval(() => {}, 1000);
    }
    if (command === 'import:workflow' && fs.existsSync(${JSON.stringify(at('refuse'))})) { console.error('No such table'); process.exit(1); }`);
}
const told = () => readFileSync(at('told'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const freePort = () => new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });

test('the email login is saved only once the mail server takes it, and the password ends up in no file', async () => {
  putN8n();
  const { confirm } = await import('../scripts/ask.mjs');
  const daily = async (port, ...answers) => {
    const me = person(...answers);
    await n8n.setupDaily({ ...me, confirm: (question, yes) => confirm(question, yes, me.ask), port });
    me.done();
    return me.text();
  };
  const port = await freePort();
  const said = await daily(port, ['email address', 'alex'], ['email address', 'alex@gmail.com'], ['App password', 'wrong'], ['email address', 'alex@gmail.com'], ['App password', 'abcd efgh']);
  assert.match(said, /not an email address[^]*refused this address and app password/);
  assert.doesNotMatch(said, /abcd|Invalid login/);
  const [login, workflow, publish] = told();
  assert.deepEqual([login.command, workflow.command, publish.command, publish.option], ['import:credentials', 'import:workflow', 'publish:workflow', '--id=jobAutofillDaily']);
  assert.deepEqual(login.given[0].data, { user: 'alex@gmail.com', password: 'abcdefgh', host: 'smtp.gmail.com', port: 465, secure: true });
  assert.equal(workflow.given.nodes.find((n) => n.type.endsWith('.emailSend')).credentials.smtp.id, login.given[0].id);
  assert.ok(told().every((t) => t.listen === '127.0.0.1'));
  if (!windows) assert.equal(login.mode, 0o600);
  rmSync(at('told'));
  for (const file of readdirSync(home, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.parentPath.includes('node_modules'))) {
    assert.doesNotMatch(readFileSync(join(file.parentPath, file.name), 'utf8'), /abcdefgh/, file.name);
  }
  assert.deepEqual(n8n.installed(), { email: 'alex@gmail.com', ready: true });

  // Again: the saved login can stay, and then no password is asked for.
  await daily(port, ['Keep sending from and to alex@gmail.com', '']);
  assert.deepEqual(told().map((t) => t.command), ['import:workflow', 'publish:workflow']);
  put(join(app, 'n8n', 'package-lock.json'), '{}');
  assert.equal(n8n.installed().ready, false, 'an update of this app brings another n8n');
  putN8n();
  assert.equal(n8n.installed().ready, true);
  put(at('refuse'), '');
  await assert.rejects(daily(port, ['Keep sending', '']), /n8n refused/);
  assert.deepEqual(n8n.installed(), { email: 'alex@gmail.com', ready: false }, 'an update that failed halfway');

  // While it runs, it is not touched. If n8n refuses, it does not count as set up.
  const running = createServer().listen(0, '127.0.0.1');
  await new Promise((ok) => running.once('listening', ok));
  await assert.rejects(daily(running.address().port), /Close "npm start" first/);
  running.close();
  rmSync(join(app, 'n8n'), { recursive: true });
  putN8n();
  await assert.rejects(daily(port, ['email address', 'alex@gmail.com'], ['App password', 'abcdefgh']), /n8n refused "import:workflow": No such table/);
  assert.equal(n8n.installed(), null);
  assert.ok(!existsSync(join(app, 'n8n', 'import.json')));
});

test('closing "npm start" ends n8n and everything it started', { timeout: 30_000 }, async () => {
  putN8n();
  const starter = spawn(process.execPath, ['--input-type=module', '-e',
    `const { startDaily } = await import(${JSON.stringify(new URL('../scripts/n8n.mjs', import.meta.url).href)});
     process.on('exit', await startDaily(() => {}, ${await freePort()}));
     process.once('message', () => process.exit(0));`], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  while (!existsSync(at('pids')) || !readFileSync(at('pids'), 'utf8')) await sleep(20);
  const pids = readFileSync(at('pids'), 'utf8').split(' ').map(Number);
  // A killed process that nobody has collected yet is still listed.
  const alive = (pid) => { try { process.kill(pid, 0); return !existsSync(`/proc/${pid}/status`) || !/^State:\tZ/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return false; } };
  assert.deepEqual(pids.map(alive), [true, true]);
  starter.send('close');
  for (let i = 0; i < 200 && pids.some(alive); i++) await sleep(50);
  assert.deepEqual(pids.map(alive), [false, false]);
});

test('every n8n package comes from npm with a checksum', () => {
  const { packages } = JSON.parse(readFileSync(new URL('../pipeline/n8n/package-lock.json', import.meta.url), 'utf8'));
  const { '': root, ...rest } = packages;
  assert.deepEqual(root.dependencies, { n8n: n8n.VERSION });
  assert.match(n8n.VERSION, /^2\.\d+\.\d+$/);
  for (const [name, p] of Object.entries(rest)) assert.ok(p.resolved?.startsWith('https://registry.npmjs.org/') && /^sha(512|1)-/.test(p.integrity), name);
});

test('finding programs: Windows needs claude.exe, npm needs no shell, and an API key is not a sign-in', async () => {
  const dirs = ['/a', '/b'];
  const find = (platform, ...files) => checks.findClaude({ path: dirs.join(delimiter), platform, has: (path) => files.includes(path) });
  assert.equal(find('win32', join('/a', 'claude.cmd'), join('/a', 'claude'), join('/b', 'claude.exe')), join('/b', 'claude.exe'));
  assert.equal(find('win32', join('/a', 'claude.cmd')), undefined);
  assert.equal(find('linux', join('/b', 'claude')), join('/b', 'claude'));
  assert.equal(find('darwin', claudePath), windows ? undefined : claudePath);
  assert.match(checks.npmCli({}, () => true), /npm-cli\.js$/);
  assert.equal(checks.npmCli({ npm_execpath: '/x/npm-cli.js' }, () => true), '/x/npm-cli.js');
  assert.throws(() => checks.npmCli({ npm_execpath: '/x/pnpm.cjs' }, () => false), /npm run setup/);

  process.env.ANTHROPIC_API_KEY = 'sk-test';
  try {
    await checks.claude('claude', async (command, args, { env }) => {
      assert.equal(env.ANTHROPIC_API_KEY, undefined);
      return { code: 0, out: '2.1.358' };
    });
  } finally { delete process.env.ANTHROPIC_API_KEY; }
  assert.deepEqual(['22.18.0', '22.19.0', '23.3.0', '23.4.0', '24.0.0'].map((v) => checks.node(v).ok), [false, true, false, true, true]);
});

test('an error in doctor itself does not print folder names', async () => {
  await setup({ ...person(...usual), run: programs().run, scan: noScan });
  put(join(app, 'n8n', 'setup.json'), 'null'); // damaged
  const child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/doctor.mjs', import.meta.url))]);
  let said = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (text) => { said += text; });
  assert.equal(await new Promise((ok) => child.once('close', ok)), 1);
  assert.match(said, /-> {2}The check itself failed/);
  assert.ok(!said.includes(home) && !/\n\s+at /.test(said), said);
});

test('a program that cannot start or hangs does not hold setup up', { timeout: 10_000 }, async () => {
  const code = (command, args, timeout) => `const { run } = await import(${JSON.stringify(new URL('../scripts/checks.mjs', import.meta.url).href)});
    console.log((await run(${JSON.stringify(command)}, ${JSON.stringify(args)}, { quiet: true, timeout: ${timeout} })).code);`;
  for (const script of [code(at('nothing-here'), [], 60_000), code(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], 300)]) {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'ignore'] });
    let said = '';
    child.stdout.on('data', (text) => { said += text; });
    await new Promise((ok) => child.once('close', ok));
    assert.notEqual(Number(said), 0);
  }
});

test('doctor says what is wrong and how to fix it, and nothing about the user', async (t) => {
  // No server of the developer's may answer.
  const server = t.mock.method(globalThis, 'fetch', async () => { throw new Error('refused'); });
  const text = async (options) => (await doctor(programs(options).run)).map((check) => `${check.ok ? 'ok' : '->'} ${check.text}${check.ok ? '' : ` | ${check.fix}`}`).join('\n');
  assert.match(await text(), /-> Analyse job and Customise CV are not set up.*npm run setup/);
  await setup({ ...person(...usual), run: programs().run, scan: noScan });
  const seen = [await text(), await text({ signedIn: false }), await text({ version: '2.1.999' })];
  assert.match(seen[0], /-> career-ops does not know you yet \(missing: cv\.md, config\/profile\.yml, portals\.yml\)/);
  assert.match(seen[0], /-> The server is not running.*npm start/);
  assert.match(seen[0], /ok Daily scan: not set up \(optional\)/);
  assert.match(seen[1], /-> Claude Code 2\.1\.358 is not signed in/);
  assert.match(seen[2], /-> This version of Claude Code was not tested yet/);

  put(at('career-ops', 'cv.md'), 'Alex Morgan, alex@example.com');
  put(at('career-ops', 'config', 'profile.yml'), 'name: Alex Morgan');
  put(at('career-ops', 'portals.yml'), 'x');
  const token = readFileSync(join(app, 'token'), 'utf8').trim();
  // Another program on the port is recognised, and does not get the token.
  server.mock.mockImplementation(async (url, { headers }) => { assert.equal(headers, undefined); return new Response('{}'); });
  const squatted = await text();
  assert.match(squatted, /-> Another program, or an older copy of this app, answers on port 8787/);
  server.mock.mockImplementation(async (url) => new Response(JSON.stringify(hello(url, token) ?? {})));
  seen.push(await text());
  assert.doesNotMatch(seen[3], /->/);
  assert.match(seen[3], /ok The server is running/);
  assert.doesNotMatch(seen[3], /without the fence/);
  put(configPath, JSON.stringify({ ...config(), plainCareerOps: true }));
  assert.match(await text(), /ok Analyse job and Customise CV run your own career-ops, without the fence/);
  put(configPath, JSON.stringify({ ...config(), plainCareerOps: false }));
  seen.push(squatted);

  // The daily scan: on, silent for hours, and an email that never went out.
  put(join(app, 'spool', 'daily-on'), '');
  put(join(app, 'spool', 'daily-seen'), '');
  put(join(app, 'spool', 'pending-send'), JSON.stringify({ at: Date.now() - 60 * 60_000 }));
  put(join(app, 'n8n', 'setup.json'), JSON.stringify({ email: 'alex@example.com', repo: '/elsewhere' }));
  seen.push(await text());
  assert.match(seen[5], /-> The daily scan was set up for another version or folder/);
  assert.match(seen[5], /-> The last daily email was not sent/);

  if (!windows) { writeFileSync(join(app, 'token'), token, { mode: 0o644 }); statSync(join(app, 'token')); }
  put(configPath, JSON.stringify({ ...config(), dataDir: at('gone') }));
  seen.push(await text());
  put(configPath, '{ "careerOpsDir": "/Users/alex/secret');
  seen.push(await text());
  for (const s of seen.slice(-2)) assert.match(s, /-> The settings in ~\/\.job-pipeline\/config\.json do not work/);
  rmSync(join(app, 'token'));
  mkdirSync(join(app, 'token')); // as unreadable as a file of another user
  seen.push(await text());
  assert.match(seen.at(-1), /-> The token cannot be read/);
  for (const s of seen) for (const private_ of [home, 'Alex', 'alex', 'Morgan', '@', token, 'elsewhere', tmpdir()]) assert.ok(!s.includes(private_), `${private_} in: ${s}`);
});
