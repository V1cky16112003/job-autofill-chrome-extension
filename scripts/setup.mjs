// npm run setup: everything Analyse job and Customise CV need, and the daily scan for whoever wants it.
// It says what it will do and waits for a yes. Run again, it keeps what is there and adds what is missing.
import { chmodSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fullPath, HOME, loadConfig, readConfig } from '../pipeline/config.mjs';
import { replaceFile } from '../pipeline/job.mjs';
import { ask as askInTerminal, confirm as confirmIn } from './ask.mjs';
import * as checks from './checks.mjs';
import * as n8n from './n8n.mjs';

const CAREER_OPS = 'https://github.com/career-ops-hq/career-ops.git';
// The one this app was tested with. A tag can be moved to other code; its commit cannot.
const RELEASE = 'career-ops-v2.0.0';
const COMMIT = '540be9dd85a55de85a0855c60cbfeefb35552bab';
const FENCE = fileURLToPath(new URL('../test/fence.live.mjs', import.meta.url));

const line = (check) => `${check.ok ? ' ok ' : ' -> '} ${check.text}${check.ok ? '' : `\n     ${check.fix}`}`;
const empty = (dir) => !existsSync(dir) || readdirSync(dir).length === 0;

async function findCareerOps(config, { ask, say }) {
  if (config.careerOpsDir && checks.careerOps(fullPath(config.careerOpsDir)).found) return fullPath(config.careerOpsDir);
  const usual = join(homedir(), 'career-ops');
  for (;;) {
    const known = checks.careerOps(usual).found ? 'use the one in' : 'download it to';
    const answer = await ask(`\ncareer-ops scores the jobs and writes the CVs. Press Enter to ${known} ~/career-ops, or type the folder it is in: `);
    // Dragged into the terminal, a folder arrives in quotes.
    const dir = answer ? fullPath(answer.replace(/^(["'])(.*)\1$/, '$2')) : usual;
    if (checks.careerOps(dir).found || (dir === usual && empty(usual))) return dir;
    say(answer ? `There is no career-ops in ${dir}.` : '~/career-ops holds something else. Move it, or type another folder.');
  }
}

export async function setup({ daily = false, ask = askInTerminal, say = console.log, run = checks.run, scan = n8n } = {}) {
  const confirm = (question, yes) => confirmIn(question, yes, ask);
  const must = async (what, command, args, options) => {
    if ((await run(command, args, options)).code !== 0) throw new Error(`${what} failed. The messages above say why. Run setup again to go on from here.`);
  };
  const saved = readConfig();
  const config = { ...saved };

  // A bare "claude" is looked up, so that it is also found when something other than a terminal starts it.
  const claudePath = /[\\/]/.test(config.claude ?? '') && existsSync(fullPath(config.claude)) ? fullPath(config.claude) : checks.findClaude();
  const claude = await checks.claude(claudePath, run);
  const programs = [checks.node(), checks.packages(), await checks.git(run), claude];
  say(programs.map(line).join('\n'));
  if (programs.some((check) => !check.ok)) throw new Error('\nDo what the arrows say, then run setup again. Nothing was changed.');

  config.claude = claudePath;
  config.careerOpsDir = await findCareerOps(config, { ask, say });
  const usable = () => {
    const names = checks.folders({ careerOpsDir: config.careerOpsDir, dataDir: config.dataDir || config.careerOpsDir });
    if (!names.ok) throw new Error(`\n${names.text}. ${names.fix}`);
  };
  usable();
  const ops = checks.careerOps(config.careerOpsDir);
  if (ops.old) throw new Error(`\n${ops.text}. ${ops.fix}`);

  const before = scan.installed();
  const wantsDaily = daily || (!before?.ready && await confirm(before ? '\nThis app was updated or moved since the daily scan was set up. Update the daily scan too?'
    : '\nAlso set up the daily scan? Once a day it looks for new jobs, scores up to 10 and emails you the good ones.', !!before));
  const canDaily = wantsDaily && scan.rightNode();
  if (wantsDaily && !canDaily) say(`The daily scan needs Node 24, and this is ${process.versions.node}. Install it from https://nodejs.org, then run "npm run setup -- --daily".`);

  const tested = config.fence === claude.version;
  const steps = [
    !ops.found && `Download career-ops from github.com/career-ops-hq to ${config.careerOpsDir}`,
    !ops.ok && 'Download what career-ops needs from npm, and its browser for reading adverts and printing CVs (about 500 MB)',
    !tested && 'Test on made-up files that Claude Code cannot leave its folders. It uses a little of your Claude plan and takes up to 2 minutes',
    `${saved ? 'Update' : 'Save'} the settings of this app in ${HOME}`,
    canDaily && before && 'Update the daily scan, and download what is missing or changed of n8n',
    canDaily && !before && `Download n8n ${scan.VERSION} from npm to ${join(HOME, 'n8n')} (about 3 GB), and ask for an email login. n8n has its own licence, free for personal use: https://docs.n8n.io/sustainable-use-license`,
  ].filter(Boolean);
  say(`\nThis will:\n${steps.map((step) => `  - ${step}.`).join('\n')}`);
  if (!await confirm('Go on?')) throw new Error('Nothing was changed.');

  if (!ops.found) {
    const what = 'The download of career-ops';
    await must(what, 'git', ['-c', 'advice.detachedHead=false', 'clone', '--no-checkout', '--depth', '1', '--branch', RELEASE, CAREER_OPS, config.careerOpsDir]);
    await must(what, 'git', ['checkout', '--quiet', '--detach', COMMIT], { cwd: config.careerOpsDir });
  }
  if (!ops.ok) {
    const options = { cwd: config.careerOpsDir, env: checks.npmEnv() };
    if (!existsSync(join(config.careerOpsDir, 'node_modules', 'playwright'))) {
      await must('npm', process.execPath, [checks.npmCli(), 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], options);
    }
    await must('The download of the browser', process.execPath, [join('node_modules', 'playwright', 'cli.js'), 'install', 'chromium'], options);
  }
  // It may keep the user's files somewhere else, and knows best where.
  if (!config.dataDir) {
    const { out } = await run(process.execPath, ['doctor.mjs', '--json'], { cwd: config.careerOpsDir, quiet: true });
    try { config.dataDir = JSON.parse(out).data_root; } catch { /* below */ }
    config.dataDir ||= config.careerOpsDir;
    usable();
  }

  if (!tested) {
    say('\nTesting that Claude Code stays in its folders...');
    if ((await run(process.execPath, [FENCE], { env: { ...process.env, CLAUDE: claudePath } })).code !== 0) {
      throw new Error(`\nThe test did not pass, so ${saved ? 'do not use Analyse job and Customise CV for now' : 'Analyse job and Customise CV stay off'}. Run setup again. If it fails again, please report what "npm run doctor" says.`);
    }
    config.fence = claude.version;
  }

  // Last, because the job buttons work from here on.
  mkdirSync(HOME, { recursive: true, mode: 0o700 });
  chmodSync(HOME, 0o700); // an older version of this app let other users look inside
  config.spool ||= join(HOME, 'spool');
  replaceFile(join(HOME, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  const { dataDir, spool } = loadConfig();
  mkdirSync(spool, { recursive: true });
  const { readToken } = await import('../server/server.js');
  const token = readToken();

  if (canDaily) {
    await scan.setupDaily({ ask, confirm, say });
    say('The daily scan is set up. Turn it on or off in the panel: Settings, "Daily job scan". It starts switched off.');
  }

  const you = checks.you(dataDir);
  say(`\nDone. What is left for you:${you.ok ? '' : `\n  - ${you.fix} It asks for your CV and goals. The folder: ${config.careerOpsDir}`}
  - Run "npm start", and keep that window open while you use the buttons.
  - In the panel, paste the token under Settings, Connection. Then allow "Analyse job and Customise CV" under Privacy.`);
  if (await confirm('Show the token now? It works like a password.')) say(`\n${token}\n`);
  else say('It is in ~/.job-pipeline/token.');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await setup({ daily: process.argv.includes('--daily') }).catch((err) => { console.error(err.message); process.exitCode = 1; });
}
