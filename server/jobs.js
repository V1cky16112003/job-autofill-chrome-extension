// Runs Analyse job and Customise CV for the panel. Each job is its own process, so Stop can end one with everything under it.
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../pipeline/config.mjs';
import { getStatus, replaceFile, writeStatus } from '../pipeline/job.mjs';

const RUN = fileURLToPath(new URL('../pipeline/run.mjs', import.meta.url));
const running = new Set();

/** Starts a job and returns its id. The settings are read each time, so `npm run setup` needs no restart. */
export function startJob(request) {
  const config = loadConfig();
  const id = randomUUID();
  mkdirSync(config.spool, { recursive: true });
  replaceFile(join(config.spool, `${id}.request.json`), JSON.stringify(request));
  // Its output holds the result and is not needed: the status file has it.
  const child = spawn(process.execPath, [RUN, 'job', id], { stdio: 'ignore', windowsHide: true });
  running.add(child);
  const ended = () => {
    // One that died before its first word would look queued for ever.
    if (running.delete(child) && !existsSync(join(config.spool, `${id}.status.json`))) {
      writeStatus(config, id, 'failed', { message: 'The job could not be started. Run "npm run doctor".' });
    }
  };
  child.on('error', ended);
  child.on('exit', ended);
  return id;
}

export const jobStatus = (id) => getStatus(loadConfig(), id);

/** For closing the server: no job, and no Claude under it, may live on. */
export function endJobs() {
  for (const child of running) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    else child.kill(); // run.mjs takes Claude with it
  }
}
