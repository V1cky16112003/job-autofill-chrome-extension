// CLI: node pipeline/run.mjs job <id> | status <id> | daily | daily-sent. Prints one JSON line.
import { execFile } from 'node:child_process';
import { killClaude, runClaude } from './claude.mjs';
import { loadConfig } from './config.mjs';
import { getStatus, runJob } from './job.mjs';

const [command, id] = process.argv.slice(2);
const scripts = new Set();
// Stop, or closing n8n: nothing this job started may live on.
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(signal, () => {
    killClaude();
    for (const child of scripts) child.kill(); // gently: git removes its lock file
    // n8n still finishes the workflow while it closes, and would email this as a failure.
    if (command === 'daily') console.log(JSON.stringify({ send: false, subject: '', text: '' }));
    process.exit(command === 'daily' ? 0 : 1);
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
