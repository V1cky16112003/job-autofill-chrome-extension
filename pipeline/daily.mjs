// The daily run: claim today, scan, score the new roles, write the email.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { analyse, ClaudeUnavailable, dataRepo, replaceFile, withLock } from './job.mjs';
import { keyFor, readRole, writeRole } from './roles.mjs';

const CUT_OFF = 3.5;
const LIMIT = 10;
const CLAIM_MS = 60 * 60_000;
// Both machines append to these.
const UNION = ['data/applications.md', 'data/scan-history.tsv', 'data/pipeline.md', 'data/pdf-index.tsv']
  .map((file) => `${file} merge=union`);
const SKIP = { send: false, subject: '', text: '' };

const read = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw err;
  }
};

const localDate = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');

const dayPath = (config) => join(config.dataDir, 'pipeline-state', 'day.json');
const readDay = (config) => JSON.parse(read(dayPath(config)) || 'null');
const writeDay = (config, day) => replaceFile(dayPath(config), JSON.stringify(day, null, 2));

function ensureFiles(config, today) {
  mkdirSync(join(config.dataDir, 'pipeline-state'), { recursive: true });
  const since = join(config.dataDir, 'pipeline-state', 'since');
  if (!existsSync(since)) writeFileSync(since, `${today}\n`);
  const attributes = join(config.dataDir, '.gitattributes');
  const text = read(attributes);
  const missing = UNION.filter((line) => !text.split(/\r?\n/).includes(line));
  if (missing.length) writeFileSync(attributes, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`);
}

// Today's claim, or null if the run is done or somebody is on it.
async function claim(config, deps, repo, machine) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    await repo.pull();
    const now = deps.now();
    const today = localDate(now);
    const saved = readDay(config);
    if (saved && !saved.emailed && now - Date.parse(saved.heartbeat) < CLAIM_MS) return null;
    if (saved?.date === today && saved.emailed) return null;
    ensureFiles(config, today);
    const day = {
      date: today, machine, heartbeat: now.toISOString(),
      picked: saved?.date === today ? saved.picked : [], emailed: false,
    };
    writeDay(config, day);
    if (await repo.claim()) return day;
  }
  throw new Error('Could not push today\'s claim to the data repo.');
}

// scan-history.tsv rows, keyed by the names in its header.
function history(config) {
  const lines = read(join(config.dataDir, 'data', 'scan-history.tsv')).split(/\r?\n/).filter(Boolean);
  if (!lines.length) return [];
  const header = lines.find((line) => line.startsWith('url\t'))?.split('\t') ?? [];
  if (!['first_seen', 'status'].every((name) => header.includes(name))) throw new Error('scan-history.tsv has no usable header row.');
  return lines.map((line) => {
    const cells = line.split('\t');
    return Object.fromEntries(header.map((name, i) => [name, cells[i] ?? '']));
  });
}

// Newest first; among equal dates the later row is newer.
function pick(config) {
  const since = read(join(config.dataDir, 'pipeline-state', 'since')).trim();
  const picked = new Map();
  const rows = history(config)
    .filter((r) => r.status === 'added' && r.first_seen >= since && /^https?:\/\/\S+$/i.test(r.url) && URL.canParse(r.url))
    .reverse()
    .sort((a, b) => b.first_seen.localeCompare(a.first_seen));
  for (const { url } of rows) {
    if (picked.size === LIMIT) break;
    const key = keyFor(config, url);
    if (!picked.has(key) && !readRole(config, url)) picked.set(key, url);
  }
  return [...picked.values()];
}

async function score(config, deps, url) {
  const { code, stdout } = await deps.sh('node', ['browser-extract.mjs', url], config.careerOpsDir);
  let page;
  try { page = JSON.parse(stdout.match(/^\{.*\}\s*$/m)[0]); } catch { /* crashed without its JSON */ }
  // A setup fault would otherwise mark every role skipped for good.
  if (page?.code === 'no_playwright') throw Object.assign(new Error(page.error), { fatal: true });
  if (!page) throw new Error(`browser-extract failed: ${stdout.trim().slice(-300)}`);
  if (code === 0 && typeof page.text === 'string' && page.text.length >= 200) {
    await analyse(config, deps, { url, jobText: page.text });
    return;
  }
  writeRole(config, {
    key: keyFor(config, url), url, status: 'skipped', company: '', title: '', score: null, verdict: '', gaps: [],
    report: null, reason: page.error || 'The advert could not be read.', cv: null,
  });
}

function email(config, day, failed, stopped) {
  const good = day.picked.map((url) => ({ url, role: readRole(config, url) }))
    .filter(({ role }) => role?.status === 'scored' && role.score >= CUT_OFF)
    .sort((a, b) => b.role.score - a.role.score);
  const parts = good.map(({ url, role }) => `${role.score}/5  ${role.company} — ${role.title}\n${role.verdict}\n${url}`);
  if (stopped) parts.unshift(`The run stopped early because Claude is unavailable. Unscored roles wait for the next run.\n${stopped}`);
  if (failed.length) parts.push(`Could not score:\n${failed.join('\n')}`);
  if (!good.length && !stopped) parts.unshift(`Nothing today: no new role scored ${CUT_OFF} or higher.`);
  const subject = stopped ? 'Job search stopped: Claude unavailable'
    : good.length ? `Job search: ${good.length} role${good.length > 1 ? 's' : ''} scored ${CUT_OFF}+` : 'Job search: nothing today';
  return { send: true, subject, text: parts.join('\n\n') };
}

async function run(config, deps, lock) {
  const machine = config.machine || hostname();
  const repo = await dataRepo(config, deps);
  const day = await claim(config, deps, repo, machine);
  if (!day) return SKIP;

  if (!day.picked.length) {
    const scan = await deps.sh('node', ['scan.mjs'], config.careerOpsDir);
    if (scan.code !== 0) throw new Error(`The scan failed: ${scan.stdout.trim().slice(-500)}`);
    day.picked = pick(config);
    writeDay(config, day);
    await repo.push();
  }

  // False if the other machine took over, e.g. while this one slept.
  const ours = async () => {
    await repo.pull();
    const saved = readDay(config);
    return saved?.date === day.date && saved.machine === machine;
  };
  const beat = () => {
    day.heartbeat = deps.now().toISOString();
    writeDay(config, day);
  };

  const rows = new Map(history(config).map((r) => [r.url, r]));
  const failed = [];
  let stopped = '';
  for (const url of day.picked) {
    if (readRole(config, url)) continue;
    if (await lock.yield()) {
      // Clicks can take long enough to age the claim.
      if (!await ours()) return SKIP;
      beat();
      await repo.push();
      if (readRole(config, url)) continue; // the click may have been this role
    }
    try {
      await score(config, deps, url);
    } catch (err) {
      if (err.fatal) throw err;
      if (err instanceof ClaudeUnavailable) {
        stopped = err.message;
        break;
      }
      const row = rows.get(url);
      failed.push(`${row ? `${row.company} — ${row.title}` : 'Role'}: ${err.message}\n${url}`);
    }
    if (!await ours()) {
      await repo.push();
      return SKIP;
    }
    beat();
    await repo.push();
  }

  if (!await ours()) return SKIP;
  const result = email(config, day, failed, stopped);
  day.emailed = true;
  beat();
  try {
    await repo.push();
  } catch (err) {
    // The results are already here; send them and say the other machine does not know.
    result.text += `\n\nThe data repo could not be updated: ${err.message}`;
  }
  return result;
}

export async function daily(config, deps) {
  try {
    return await withLock(config, {}, (lock) => run(config, deps, lock));
  } catch (err) {
    return { send: true, subject: 'Job search failed', text: `The daily run failed: ${err.message || err}` };
  }
}
