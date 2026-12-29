// Where this app keeps its own files, and the settings in config.json. Shared by the pipeline, the server and setup.
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';

export const HOME = join(homedir(), '.job-pipeline');

export function loadConfig() {
  const path = join(HOME, 'config.json');
  let text;
  try { text = readFileSync(path, 'utf8'); } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    throw Object.assign(new Error('Job scores and CVs are not set up on this computer. Run "npm run setup".'), { code: 'NOT_SET_UP' });
  }
  let config;
  // Not the parser's own message: it quotes the file.
  try { config = JSON.parse(text); } catch { throw new Error(`${path} is not valid JSON. Correct it, or delete it and run "npm run setup".`); }
  if (!config || typeof config !== 'object') throw new Error(`${path} is not valid. Delete it and run "npm run setup".`);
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
