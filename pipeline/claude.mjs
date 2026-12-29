// The one place Claude is started. Adverts are written by strangers, so by default Claude runs fenced: it has no shell,
// no web fetch, no connectors, and none of the user's plugins, hooks or skills. See test/fence.live.mjs.
import { spawn, spawnSync } from 'node:child_process';

// An absolute path as a permission rule: G:\x\career-ops -> //g/x/career-ops, /Users/a -> //Users/a
const rule = (dir) => `/${dir.replace(/\\/g, '/').replace(/\/+$/, '')
  .replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`)}`;

// Neither job needs these, so a hostile advert cannot get at them either.
const PRIVATE = [
  '**/.env*', '**/*.env', '**/.git/**', '**/.capture-token', '**/settings.local.json', '.mcp.json', 'opencode.json', 'plugins.local/**', // keys, and git settings that can hold a password
  'documents/**', 'data/intake-snapshots/**', 'data/offers/**', 'config/privacy.yml', '**/.pii-token-map.json', // identity papers, contracts
  'data/references.md', 'data/contacts.tsv', 'data/Connections.csv', 'data/reply-candidates.json', 'data/reply-proposals/**', 'interview-prep/sessions/**', // other people
];

// "plainCareerOps" in config.json: the user's own career-ops, run as they do by hand, with their settings and every tool.
// Claude Code judges the risky steps itself. Their choice, for the two buttons only.
const plainArgs = (config, prompt) => ['-p', prompt, '--model', 'sonnet', '--effort', 'low', '--permission-mode', 'auto',
  '--no-session-persistence', '--output-format', 'json', '--add-dir', config.dataDir];

// `writeDir` is the only folder Claude may write in. Without it Claude can only read, and gets no web search either.
// `readDir` is one more folder it may read. `schema` is the JSON its answer must match.
export function claudeArgs(config, prompt, { writeDir, readDir, schema, plain } = {}) {
  if (plain) return plainArgs(config, prompt);
  const roots = [config.careerOpsDir, config.dataDir];
  // In a rule these characters are a pattern, so the rule would miss the folder it names.
  const odd = [...roots, ...(writeDir ? [writeDir] : [])].find((dir) => /[*?[\]{}!]/.test(dir));
  if (odd) throw new Error(`Rename this folder: Claude cannot be kept out of a path with any of * ? [ ] { } ! in it. ${odd}`);
  const permissions = {
    allow: writeDir ? ['WebSearch', `Edit(${rule(writeDir)}/**)`] : [],
    deny: roots.flatMap((dir) => PRIVATE.map((path) => `Read(${rule(dir)}/${path})`)),
  };
  return ['-p', prompt, '--model', 'sonnet', '--effort', 'low',
    '--restricted', '--strict-mcp-config',
    '--tools', writeDir ? 'Read,Glob,Grep,Write,Edit,WebSearch' : 'Read,Glob,Grep',
    // Anything not allowed here is refused, never asked about.
    '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
    '--settings', JSON.stringify({ permissions }),
    // Claude cannot read the environment, where career-ops' own scripts find this.
    '--append-system-prompt', `DATA_ROOT is ${config.dataDir}. PROJECT_ROOT is ${config.careerOpsDir}. Read cv.md, article-digest.md, config/profile.yml, portals.yml, modes/_profile.md and modes/_custom.md from DATA_ROOT, never from another copy.`,
    // The transcript would keep a copy of the CV.
    '--no-session-persistence',
    '--output-format', 'json', ...(schema ? ['--json-schema', JSON.stringify(schema)] : []),
    '--add-dir', config.dataDir, ...(writeDir ? [writeDir] : []), ...(readDir ? [readDir] : [])];
}

const running = new Set();

// Claude and everything it started. Outside Windows it leads its own process group.
function killTree(child) {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    else process.kill(-child.pid, 'SIGKILL');
  } catch { /* already gone */ }
}

// Its own group does not get this process's signals, so a stopped job must take Claude with it.
export function killClaude() {
  for (const child of running) killTree(child);
}

/** Jobs run under the user's Claude Code sign-in. An API key kept for the drafts would silently be billed instead. */
export function claudeEnv({ ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, ...env } = process.env) {
  return env;
}

export function runClaude(config, prompt, options = {}, timeoutMs = 20 * 60_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(config.claude, claudeArgs(config, prompt, options),
      { cwd: config.careerOpsDir, env: claudeEnv(), shell: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    running.add(child);
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
    // A hung run would hold the job lock forever. Do not wait for 'close': a grandchild can keep the pipes open.
    const timer = setTimeout(() => {
      killTree(child);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code: 1, stdout: `Claude timed out after ${timeoutMs / 60_000} minutes.` });
    }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); running.delete(child); reject(e); });
    child.on('exit', () => running.delete(child));
    // Sign-in errors may reach only stderr.
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout: code !== 0 && !out.trim() ? err : out });
    });
  });
}
