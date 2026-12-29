// npm run doctor: what works on this computer, and how to fix what does not. It only reads.
// People paste this into public issues: print fixed texts and version numbers, never a path, a name or an error message.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { NOT_RUNNING, send } from '../extension/job.js';
import { HOME, loadConfig } from '../pipeline/config.mjs';
import { dailyOn, getStatus } from '../pipeline/job.mjs';
import * as checks from './checks.mjs';
import * as n8n from './n8n.mjs';

const HOUR = 60 * 60_000;
const ok = (text) => ({ ok: true, text });
const wrong = (text, fix) => ({ ok: false, text, fix });

async function server(path) {
  let token;
  try { token = readFileSync(path, 'utf8').trim(); } catch {
    return wrong('The token cannot be read', 'Delete ~/.job-pipeline/token and run "npm start". It makes a new one to paste in the panel.');
  }
  try {
    await send((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(5000) }), token, 'job-status?id=0');
    return ok('The server is running');
  } catch (err) {
    return err.message === NOT_RUNNING ? wrong('The server is not running', 'Run "npm start" while you use the panel.')
      : wrong('Another program, or an older copy of this app, answers on port 8787', 'Close it, then run "npm start" once.');
  }
}

function lastEmail(config) {
  try {
    // Kept until n8n reports that the email went out.
    const { at } = JSON.parse(readFileSync(join(config.spool, 'pending-send'), 'utf8'));
    return Date.now() - at > HOUR / 6 ? wrong('The last daily email was not sent', 'The app password may have stopped working. Run "npm run setup -- --daily" and enter it again.') : null;
  } catch { return null; }
}

function dailyScan(config) {
  const mine = n8n.installed();
  const { seen } = getStatus(config, 'daily');
  if (!mine && seen === null) return [ok('Daily scan: not set up (optional)')];
  const setup = mine && !mine.ready ? wrong('The daily scan was set up for another version or folder of this app', 'Run "npm run setup -- --daily".')
    : mine && !n8n.rightNode() ? wrong('The daily scan needs Node 24', 'Install it from https://nodejs.org.')
      : ok(`Daily scan: set up with ${mine ? `n8n ${n8n.VERSION}` : 'your own n8n'}, turned ${dailyOn(config) ? 'on' : 'off'}`);
  const asleep = dailyOn(config) && !(Date.now() - seen < 2 * HOUR) && wrong('The daily scan is on, but has not run in the last two hours', `Keep ${mine ? '"npm start"' : 'n8n'} running.`);
  return [setup, asleep, lastEmail(config)].filter(Boolean);
}

export async function doctor(run = checks.run) {
  const found = [checks.node(), checks.packages(), await checks.git(run)];

  let config = null;
  let settings = wrong('Analyse job and Customise CV are not set up (optional)', 'Run "npm run setup".');
  try {
    if (existsSync(join(HOME, 'config.json'))) {
      settings = wrong('The settings in ~/.job-pipeline/config.json do not work', 'Run "npm run setup". It says what is wrong.');
      config = loadConfig();
      settings = ok('Settings');
    }
  } catch { /* said above */ }
  const claude = await checks.claude(config && /[\\/]/.test(config.claude) ? config.claude : checks.findClaude(), run);
  found.push(claude, settings);
  if (config) {
    found.push(checks.careerOps(config.careerOpsDir), checks.folders(config), checks.you(config.dataDir));
    if (claude.ok) {
      found.push(config.fence === claude.version ? ok('Claude Code stays in its folders')
        : wrong('This version of Claude Code was not tested yet for staying in its folders', 'Run "npm run setup".'));
    }
    if (config.plainCareerOps) found.push(ok('Analyse job and Customise CV run your own career-ops, without the fence (your setting)'));
    found.push(...dailyScan(config));
  }
  const path = join(HOME, 'token');
  found.push(checks.token(path));
  if (existsSync(path)) found.push(await server(path));
  return found;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // An error of Node names folders, and with them the user.
  const found = await doctor().catch(() => [wrong('The check itself failed', 'Please report this, and say what you did before.')]);
  console.log(`Job Autofill on ${process.platform} ${process.arch}. This text holds no personal details.\n`);
  for (const check of found) console.log(check.ok ? ` ok  ${check.text}` : ` ->  ${check.text}\n     ${check.fix}`);
  process.exitCode = found.every((check) => check.ok) ? 0 : 1;
}
