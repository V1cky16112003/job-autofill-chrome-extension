// Where this app keeps its own files, and the settings in config.json. Shared by the pipeline, the server and setup.
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';

export const HOME = join(homedir(), '.job-pipeline');

const path = join(HOME, 'config.json');

/** A path as people write it: ~ is the home folder. */
export const fullPath = (path) => resolve(path.replace(/^~(?=$|[\\/])/, () => homedir()));

/** config.json as it stands, or null if there is none. */
export function readConfig() {
  let text;
  try { text = readFileSync(path, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  let config;
  // Not the parser's own message: it quotes the file.
  try { config = JSON.parse(text); } catch { /* below */ }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(`${path} is not valid JSON. Correct it, or delete it and run "npm run setup".`);
  return config;
}

/** The settings, checked and with full paths. */
export function loadConfig() {
  const config = readConfig();
  if (!config) throw Object.assign(new Error('Job scores and CVs are not set up on this computer. Run "npm run setup".'), { code: 'NOT_SET_UP' });
  config.claude ??= 'claude';
  for (const name of ['careerOpsDir', 'dataDir', 'spool', 'claude']) {
    if (typeof config[name] !== 'string' || !config[name]) throw new Error(`Set "${name}" in ${path}.`);
    // A bare "claude" stays a PATH lookup.
    if (name !== 'claude' || /^~/.test(config[name])) config[name] = fullPath(config[name]);
  }
  // Anything else, such as "false" in quotes, must not take the fence away.
  if (![undefined, true, false].includes(config.plainCareerOps)) throw new Error(`"plainCareerOps" in ${path} must be true or false, without quotes.`);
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
