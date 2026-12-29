// What must be on this computer. Used by setup and doctor. Each check returns {ok, text, fix}.
// Doctor's output is pasted into public issues, so neither text may hold a path, a name or anything else of the user's.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { claudeArgs, claudeEnv } from '../pipeline/claude.mjs';

const CLAUDE = '2.1.348'; // the first with every flag in pipeline/claude.mjs

/** Runs a program without a shell. `quiet` returns its output instead of showing it. Never throws. */
export const run = (command, args, { quiet = false, timeout, ...options } = {}) => new Promise((end) => {
  const child = spawn(command, args, { stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit', windowsHide: true, ...options });
  // Node's own time limit goes on waiting after a program that could not be started.
  const timer = timeout && setTimeout(() => child.kill(), timeout);
  const done = (result) => { clearTimeout(timer); end(result); };
  let out = '';
  let err = '';
  child.stdout?.setEncoding('utf8').on('data', (text) => { out += text; });
  child.stderr?.setEncoding('utf8').on('data', (text) => { err += text; });
  child.on('error', (e) => done({ code: -1, out, err: e.message }));
  child.on('close', (code) => done({ code: code ?? 1, out, err }));
});

const atLeast = (version, least) => {
  const [a, b] = [version, least].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
};
const json = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };

export function node(version = process.versions.node) {
  const ok = atLeast(version, '22.19.0') && !/^23\.[0-3]\./.test(version);
  return { ok, text: `Node ${version}`, fix: 'Install Node 24 from https://nodejs.org.' };
}

export function packages() {
  const ok = existsSync(new URL('../node_modules/@anthropic-ai/sdk/package.json', import.meta.url));
  return { ok, text: ok ? 'Packages' : 'This app is missing its packages', fix: 'Run "npm install" in its folder.' };
}

export async function git(start = run) {
  const { code, out } = await start('git', ['--version'], { quiet: true });
  return code === 0 ? { ok: true, text: `Git ${out.match(/\d+(\.\d+)+/)?.[0] ?? ''}` }
    : { ok: false, text: 'Git is missing', fix: 'Install it from https://git-scm.com.' };
}

/** Where Claude Code is. On Windows only an .exe counts: a .cmd cannot be started without a shell. */
export function findClaude({ path = process.env.PATH ?? '', platform = process.platform, has = existsSync } = {}) {
  // Its installer's own folder, which a terminal opened before the install does not know yet.
  const folders = [...path.split(delimiter).filter(Boolean), join(homedir(), '.local', 'bin')];
  return folders.map((dir) => join(dir, platform === 'win32' ? 'claude.exe' : 'claude')).find((file) => has(file));
}

export async function claude(path, start = run) {
  // Without the user's API key: jobs do not use it, so it must not pass for a sign-in.
  const options = { quiet: true, env: claudeEnv(), timeout: 30_000 };
  const first = path ? await start(path, ['--version'], options) : { code: -1 };
  const version = first.code === 0 && first.out.match(/\d+\.\d+\.\d+/)?.[0];
  if (!version) {
    return { ok: false, text: path ? 'Claude Code does not start' : 'Claude Code is missing',
      fix: `Install it from https://code.claude.com/docs/en/setup${process.platform === 'win32' ? ', with its own installer: the npm version does not work here on Windows' : ''}.` };
  }
  if (!atLeast(version, CLAUDE)) return { ok: false, version, text: `Claude Code ${version} is too old`, fix: `Run "claude update". It must be ${CLAUDE} or newer.` };
  const { out } = await start(path, ['auth', 'status'], options);
  let signedIn = false;
  try { signedIn = JSON.parse(out).loggedIn === true; } catch { /* no answer */ }
  if (!signedIn) return { ok: false, version, text: `Claude Code ${version} is not signed in`, fix: 'Run "claude auth login".' };
  return { ok: true, version, text: `Claude Code ${version}, signed in` };
}

/** Is career-ops in this folder, complete, and the version this app knows? */
export function careerOps(dir) {
  const pack = json(join(dir, 'package.json'));
  if (pack?.name !== 'career-ops' || !existsSync(join(dir, '.claude', 'skills', 'career-ops', 'SKILL.md'))) {
    return { ok: false, text: 'career-ops was not found', fix: 'Run "npm run setup".' };
  }
  const name = `career-ops ${/^\d+\.\d+\.\d+$/.exec(pack.version)?.[0] ?? ''}`;
  if (!/^2\./.test(pack.version)) return { ok: false, found: true, old: true, text: `${name} is not version 2`, fix: 'Update it: in its folder, run "node update-system.mjs apply --confirm".' };
  let browser;
  try { browser = createRequire(join(dir, 'package.json'))('playwright').chromium.executablePath(); } catch { /* no packages yet */ }
  if (!browser || !existsSync(browser)) return { ok: false, found: true, text: `${name} is missing its ${browser ? 'browser' : 'packages'}`, fix: 'Run "npm run setup".' };
  return { ok: true, found: true, text: name };
}

/** Claude's fence is a list of path rules, in which some characters are patterns. */
export function folders(config) {
  try { claudeArgs(config, ''); return { ok: true, text: 'Folder names' }; } catch {
    return { ok: false, text: 'The career-ops folder has a name that cannot be used', fix: 'Rename it, so that its full path has none of these: * ? [ ] { } !' };
  }
}

/** What career-ops asks for on its first start. */
export function you(dataDir) {
  const missing = ['cv.md', 'config/profile.yml', 'portals.yml'].filter((file) => !existsSync(join(dataDir, file)));
  return missing.length
    ? { ok: false, text: `career-ops does not know you yet (missing: ${missing.join(', ')})`, fix: 'Open a terminal in the career-ops folder, run "claude" and answer its questions.' }
    : { ok: true, text: 'career-ops has your CV and goals' };
}

export function token(path) {
  if (!existsSync(path)) return { ok: false, text: 'There is no token yet', fix: 'Run "npm start".' };
  if (process.platform !== 'win32' && statSync(path).mode & 0o077) return { ok: false, text: 'Other users of this computer can read the token', fix: 'Run "chmod 600 ~/.job-pipeline/token".' };
  return { ok: true, text: 'Token' };
}

/** npm's own program, because npm.cmd cannot be started without a shell. */
export function npmCli(env = process.env, has = existsSync) {
  const home = dirname(process.execPath);
  const found = [/npm-cli\.js$/.test(env.npm_execpath ?? '') && env.npm_execpath, join(home, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(home, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')].find((path) => path && has(path));
  if (!found) throw new Error('npm was not found. Start this with "npm run setup".');
  return found;
}

/** The environment for an npm of its own: `npm run` tells its children about this folder and its settings. */
export const npmEnv = (env = process.env) => Object.fromEntries(Object.entries(env)
  .filter(([name]) => !/^(npm_(package|lifecycle|command|execpath|config_(local|global)_prefix|config_prefix|node_execpath)|INIT_CWD$)/i.test(name)));
