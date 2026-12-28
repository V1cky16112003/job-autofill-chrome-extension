// CLI: node pipeline/run.mjs job <id> | status <id> | daily | daily-sent. Prints one JSON line.
import { execFile } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { killClaude, runClaude } from './claude.mjs';
import { getStatus, runJob } from './job.mjs';

function loadConfig() {
  const path = join(homedir(), '.job-pipeline', 'config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.claude ??= 'claude';
  for (const name of ['careerOpsDir', 'dataDir', 'spool', 'claude']) {
    if (typeof config[name] !== 'string' || !config[name]) throw new Error(`Set "${name}" in ${path}.`);
    config[name] = config[name].replace(/^~(?=$|[\\/])/, () => homedir());
    // A bare "claude" stays a PATH lookup.
    if (name !== 'claude') config[name] = resolve(config[name]);
  }
  // Claude's fence names these folders, so a link must not hide where they really are.
  for (const name of ['careerOpsDir', 'dataDir']) {
    try { config[name] = realpathSync(config[name]); } catch { throw new Error(`"${name}" in ${path} is not a folder: ${config[name]}`); }
  }
  try { config.spool = realpathSync(config.spool); } catch { /* made when first used */ }
  // The data repo is committed with `add -A`: lock and status files must stay out of it.
  const inside = relative(config.dataDir, config.spool);
  if (!inside.startsWith('..') && !isAbsolute(inside)) throw new Error('"spool" must be outside "dataDir".');
  return config;
}

const scripts = new Set();
// Stop, or closing n8n: nothing this job started may live on.
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(signal, () => {
    killClaude();
    for (const child of scripts) child.kill(); // gently: git removes its lock file
    process.exit(1);
  });
}

// shortcut: one 15 minute limit for every git and script call; make it per call if a scan needs longer.
const sh = (cmd, args, cwd) => new Promise((done) => {
  const child = execFile(cmd === 'node' ? process.execPath : cmd, args,
    { cwd, shell: false, windowsHide: true, timeout: 15 * 60_000, maxBuffer: 64 * 1024 * 1024 },
    // git reports errors on stderr.
    (err, stdout, stderr) => done(err
      ? { code: typeof err.code === 'number' ? err.code : 1, stdout: `${stdout}${stderr}` || err.message }
      : { code: 0, stdout }));
  scripts.add(child);
  child.on('close', () => scripts.delete(child));
  child.on('error', () => scripts.delete(child));
});

const [command, id] = process.argv.slice(2);
try {
  const config = loadConfig();
  // Inherited by every child: claude and the career-ops scripts.
  // Files kept in career-ops itself need no variable, as in a manual run.
  if (config.dataDir === config.careerOpsDir) delete process.env.CAREER_OPS_DATA_DIR;
  else process.env.CAREER_OPS_DATA_DIR = config.dataDir;
  delete process.env.CAREER_OPS_ROOT;
  // A credential prompt would hang a job that holds the lock.
  process.env.GIT_TERMINAL_PROMPT = '0';
  process.env.GCM_INTERACTIVE = 'never';
  const deps = { sh, claude: (prompt, options) => runClaude(config, prompt, options), now: () => new Date() };

  let result;
  if (command === 'job') result = await runJob(config, deps, id);
  else if (command === 'status') result = getStatus(config, id);
  else if (command === 'daily') result = await (await import('./daily.mjs')).daily(config, deps);
  else if (command === 'daily-sent') result = await (await import('./daily.mjs')).dailySent(config, deps);
  else throw new Error('Usage: run.mjs job <id> | status <id> | daily | daily-sent');
  console.log(JSON.stringify(result ?? {}));
} catch (err) {
  console.log(JSON.stringify({ id, state: 'failed', message: err.message }));
  // n8n's Execute Command reports only stderr when a command fails.
  console.error(err.message);
  process.exitCode = 1;
}
