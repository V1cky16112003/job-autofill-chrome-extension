// The optional daily scan: a copy of n8n of its own in ~/.job-pipeline/n8n. n8n can run commands on this computer, so it
// is locked down: only this computer can reach it, nobody can sign in to it, and it has only the building blocks of daily.json.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME } from '../pipeline/config.mjs';
import { npmCli, npmEnv, run } from './checks.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
const SOURCE = join(REPO, 'pipeline', 'n8n');
const DIR = join(HOME, 'n8n');
const MARK = join(DIR, 'setup.json'); // {email, repo}. `repo` is written last: with it, everything below is complete
const PROGRAM = join(DIR, 'node_modules', 'n8n', 'bin', 'n8n');
const ID = 'jobAutofillDaily';
const LOGIN = { id: 'jobAutofillEmail', name: 'Daily scan email' };
// Not n8n's usual 5678 and 5679, so a copy the user already has is left alone.
const PORT = 5688;
const BROKER = 5689;
const NODE = 24; // the only one this n8n runs on

const read = (path) => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };
export const VERSION = JSON.parse(read(join(SOURCE, 'package.json'))).dependencies.n8n;
const current = () => read(join(DIR, 'package-lock.json')) === read(join(SOURCE, 'package-lock.json'));

/** What is set up: null, or {email, ready}. Not ready: this app was updated or its folder moved since. */
export function installed() {
  let mark;
  try { mark = JSON.parse(read(MARK)); } catch { return null; }
  return { email: mark.email, ready: mark.repo === REPO && current() };
}

export const rightNode = (version = process.versions.node) => version.split('.')[0] === String(NODE);

/** The workflow for this computer. */
export function workflow(email, repo = REPO) {
  const path = process.platform === 'win32' ? repo.replaceAll('\\', '/') : repo;
  // It becomes part of a command, inside double quotes.
  if (/["$`\\%\r\n]/.test(path)) throw new Error('Rename the folder this app is in: its full path must have none of these: " $ ` \\ %');
  const w = JSON.parse(read(join(SOURCE, 'daily.json')));
  for (const node of w.nodes) {
    if (node.parameters.command) node.parameters.command = node.parameters.command.replace('__REPO__', () => path);
    if (node.type.endsWith('.emailSend')) Object.assign(node, { credentials: { smtp: LOGIN }, parameters: { ...node.parameters, fromEmail: email, toEmail: email } });
  }
  return { ...w, id: ID };
}

export function environment(base = process.env, ownerHash = nobodysPassword()) {
  // Settings meant for another copy of n8n would undo the ones below.
  const env = Object.fromEntries(Object.entries(npmEnv(base))
    .filter(([name]) => !/^(N8N|NODES|NODE_FUNCTION|DB|QUEUE|EXECUTIONS|CREDENTIALS|EXTERNAL|WORKFLOWS|ENABLE|DAYTONA|INSTANCE|GENERIC|ENVIRONMENT|DEPLOYMENT)(_|$)/i.test(name)));
  // The workflow says "node": the one this runs on.
  const path = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  const types = [...new Set(workflow('').nodes.map((node) => node.type))];
  return {
    ...env,
    [path]: [dirname(process.execPath), env[path]].filter(Boolean).join(delimiter),
    N8N_USER_FOLDER: join(DIR, 'data'),
    N8N_LISTEN_ADDRESS: '127.0.0.1',
    N8N_PORT: String(PORT),
    N8N_RUNNERS_BROKER_LISTEN_ADDRESS: '127.0.0.1',
    N8N_RUNNERS_BROKER_PORT: String(BROKER),
    // Only what the workflow uses. n8n blocks running commands unless the list of blocked types is replaced.
    NODES_INCLUDE: JSON.stringify(types),
    NODES_EXCLUDE: '[]',
    N8N_COMMUNITY_PACKAGES_ENABLED: 'false',
    // Without an owner the first visitor becomes one.
    N8N_INSTANCE_OWNER_MANAGED_BY_ENV: 'true',
    N8N_INSTANCE_OWNER_EMAIL: 'owner@localhost.localdomain',
    N8N_INSTANCE_OWNER_PASSWORD_HASH: ownerHash,
    N8N_DISABLE_UI: 'true',
    N8N_PUBLIC_API_DISABLED: 'true',
    // It talks to nobody but the mail server.
    N8N_DIAGNOSTICS_ENABLED: 'false',
    N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
    N8N_TEMPLATES_ENABLED: 'false',
    N8N_PERSONALIZATION_ENABLED: 'false',
    N8N_HIRING_BANNER_ENABLED: 'false',
    // Runs hold job results. None is kept.
    EXECUTIONS_DATA_SAVE_ON_SUCCESS: 'none',
    EXECUTIONS_DATA_SAVE_ON_ERROR: 'none',
    EXECUTIONS_DATA_SAVE_MANUAL_EXECUTIONS: 'false',
  };
}

const theirs = (name) => createRequire(join(DIR, 'node_modules', 'n8n', 'package.json'))(name);
// A new one each time, and only its hash leaves this line.
const nobodysPassword = () => theirs('bcryptjs').hashSync(randomBytes(32).toString('base64'), 10);

/** Is something listening there? */
const busy = (port) => new Promise((done) => {
  const socket = connect(port, '127.0.0.1');
  socket.once('connect', () => { socket.destroy(); done(true); });
  socket.once('error', () => done(false));
});

async function works() {
  if (!current() || !existsSync(join(DIR, 'node_modules', '.package-lock.json'))) return false;
  return (await run(process.execPath, ['-e', 'require("sqlite3"); require("isolated-vm")'], { cwd: DIR, quiet: true })).code === 0;
}

/** Downloads n8n. Every package is checked against the committed lock file, and the packages' own install scripts do not run. */
async function install() {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  if (await works()) return;
  for (const file of ['package.json', 'package-lock.json']) copyFileSync(join(SOURCE, file), join(DIR, file));
  const npm = (...args) => run(process.execPath, [npmCli(), ...args, '--no-audit', '--no-fund'], { cwd: DIR, env: npmEnv() });
  await npm('ci', '--ignore-scripts', '--loglevel=error');
  // Except these two, which cannot work without: its database, and what keeps workflow code in a box.
  // The database's script downloads a file from its GitHub releases, which the lock file does not cover.
  await npm('rebuild', 'sqlite3', 'isolated-vm');
  if (!await works()) throw new Error('n8n could not be installed. The messages above say why. The rest of this app works without it.');
}

const SERVERS = { 'gmail.com': 'smtp.gmail.com', 'googlemail.com': 'smtp.gmail.com' };
const validEmail = (text) => /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(text);

/** Asks for the mail login until the mail server accepts it, or the user stops. */
async function login({ ask, say }) {
  for (;;) {
    const user = await ask('Your email address. The daily email is sent from it, to itself: ');
    if (!validEmail(user)) { say('That is not an email address.'); continue; }
    const host = SERVERS[user.split('@')[1].toLowerCase()] ?? await ask('Your provider\'s server for sending mail, for example smtp.example.com: ');
    if (host === 'smtp.gmail.com') say('Google needs an app password, not your normal one: https://myaccount.google.com/apppasswords');
    // Google shows it in four groups.
    const password = (await ask('App password (hidden while you type): ', { hidden: true })).replace(/\s/g, '');
    // 465: encrypted from the first byte, so a network in between cannot talk it out of encryption.
    const server = { host, port: 465, secure: true };
    const mail = theirs('nodemailer').createTransport({ ...server, auth: { user, pass: password }, connectionTimeout: 15_000, greetingTimeout: 15_000 });
    try {
      await mail.verify();
      return { user, password, ...server };
    } catch (err) {
      say(err.code === 'EAUTH' ? 'The mail server refused this address and app password. Nothing was saved.'
        : `The mail server could not be reached: ${err.message}. Nothing was saved.`);
    } finally {
      mail.close();
    }
  }
}

async function cli(...args) {
  const { code, out, err } = await run(process.execPath, [PROGRAM, ...args], { cwd: DIR, env: environment(), quiet: true });
  if (code !== 0) throw new Error(`n8n refused "${args[0]}": ${`${out}${err}`.trim().split('\n').slice(-3).join('\n')}`);
}

/** Puts something into n8n through a file only this user can read, which is gone before this returns. */
async function give(command, content) {
  const path = join(DIR, 'import.json');
  const remove = () => rmSync(path, { force: true });
  const stop = () => process.exit(130); // Ctrl-C or closing the window would skip the cleaning up
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  process.once('exit', remove);
  for (const signal of signals) process.once(signal, stop);
  try {
    remove();
    writeFileSync(path, JSON.stringify(content), { mode: 0o600 });
    await cli(command, `--input=${path}`);
  } finally {
    remove();
    process.off('exit', remove);
    for (const signal of signals) process.off(signal, stop);
  }
}

export async function setupDaily({ ask, confirm, say, port = PORT }) {
  if (await busy(port)) throw new Error('The daily scan is running. Close "npm start" first, then run this again.');
  workflow(''); // a folder name it cannot use: say so before the download
  const before = installed();
  const mark = (email, repo) => writeFileSync(MARK, JSON.stringify({ email, repo }), { mode: 0o600 });
  if (before) mark(before.email); // not ready while it changes
  say('\nInstalling n8n. This takes a few minutes.');
  await install();
  let { email } = before ?? {};
  if (!email || !await confirm(`Keep sending from and to ${email}?`)) {
    const { user, ...server } = await login({ ask, say });
    email = user;
    await give('import:credentials', [{ ...LOGIN, type: 'smtp', data: { user, ...server } }]);
  }
  await give('import:workflow', workflow(email));
  await cli('publish:workflow', `--id=${ID}`);
  mark(email, REPO);
}

/** Starts n8n. Returns what stops it, with a scan in progress and its Claude. `ended` is called if it stops by itself. */
export async function startDaily(ended, port = PORT) {
  if (await busy(port)) throw new Error(`Port ${port} is in use. The daily scan may still be closing: try again in a minute.`);
  const log = openSync(join(DIR, 'n8n.log'), 'w', 0o600);
  // Outside Windows it leads a process group, so that everything it starts can be told to stop.
  const child = spawn(process.execPath, [PROGRAM, 'start'], { cwd: DIR, env: environment(), stdio: ['ignore', log, log], windowsHide: true, detached: process.platform !== 'win32' });
  closeSync(log);
  let running = true;
  const over = () => { if (running) { running = false; ended(); } };
  child.on('error', over).on('exit', over);
  return () => {
    if (!running) return;
    running = false;
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    else try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
  };
}
