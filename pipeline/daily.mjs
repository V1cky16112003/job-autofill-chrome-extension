// The daily run: claim today, scan, score the new roles, write the email.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { analyse, ClaudeUnavailable, CUT_OFF, dailyOn, dataRepo, replaceFile, withLock } from './job.mjs';
import { keyFor, readRole, writeRole } from './roles.mjs';

const LIMIT = 10;
const CLAIM_MS = 60 * 60_000;
const ATTEMPTS = 3;
// How long n8n has to send and confirm before the same email is returned again.
const SEND_MS = 5 * 60_000;
// Both machines append to these.
const UNION = ['data/applications.md', 'data/scan-history.tsv', 'data/pipeline.md', 'data/pdf-index.tsv',
  'data/scan-runs.tsv', 'data/portal-health.tsv']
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

// The email handed to n8n and not yet confirmed by `daily-sent`. Local: only this machine sends it.
const pendingPath = (config) => join(config.spool, 'pending-send');
const errorPath = (config) => join(config.spool, 'error-email');

function readPending(config) {
  try {
    return JSON.parse(read(pendingPath(config)) || 'null');
  } catch {
    return null;
  }
}

function offer(config, deps, kind, date, result) {
  mkdirSync(config.spool, { recursive: true });
  replaceFile(pendingPath(config), JSON.stringify({ kind, date, at: deps.now().getTime() }));
  return result;
}

// Triggers that queued on the lock during a run must not send a second copy.
function inFlight(config, deps) {
  const pending = readPending(config);
  if (!pending) return false;
  const age = deps.now().getTime() - pending.at;
  return age >= 0 && age < SEND_MS;
}

// Today's claim, or null if the run is done or somebody is on it.
async function claim(config, deps, repo, machine) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    await repo.pull();
    const now = deps.now();
    const today = localDate(now);
    const saved = readDay(config);
    const unsent = saved && !saved.emailed;
    // A fresh claim keeps others off, but not the machine whose own email is still unsent.
    if (unsent && now - Date.parse(saved.heartbeat) < CLAIM_MS && !(saved.mail && saved.machine === machine)) return null;
    if (saved?.date === today && saved.emailed) return null;
    ensureFiles(config, today);
    // An unsent day's roles come along, whatever its date; a new date is scanned again.
    const day = {
      date: today, machine, heartbeat: now.toISOString(),
      picked: unsent ? saved.picked : [], emailed: false,
      scanned: saved?.date === today ? saved.scanned : false,
      // Written but never confirmed: send it again instead of rescoring. A new date builds a new one.
      mail: unsent && saved.date === today ? saved.mail : undefined,
    };
    writeDay(config, day);
    if (await repo.claim()) return day;
  }
  throw new Error('Could not push today\'s claim to the data repo.');
}

// career-ops owns the column layout; its parser also copes with old or missing headers.
async function history(config) {
  const parser = join(config.careerOpsDir, 'lib', 'scan-history-columns.mjs');
  const { parsedScanHistory } = await import(pathToFileURL(parser).href);
  return parsedScanHistory(read(join(config.dataDir, 'data', 'scan-history.tsv')));
}

// Up to LIMIT roles not already carried. Newest first; among equal dates the later row is newer.
async function pick(config, carried) {
  const since = read(join(config.dataDir, 'pipeline-state', 'since')).trim();
  const taken = new Set(carried.map((url) => keyFor(config, url)));
  const picked = new Map();
  const rows = (await history(config))
    .filter((r) => r.status === 'added' && r.first_seen >= since && /^https?:\/\/\S+$/i.test(r.url) && URL.canParse(r.url))
    .reverse()
    .sort((a, b) => b.first_seen.localeCompare(a.first_seen));
  for (const { url } of rows) {
    if (picked.size === LIMIT) break;
    const key = keyFor(config, url);
    if (!taken.has(key) && !picked.has(key) && !readRole(config, url)) picked.set(key, url);
  }
  return [...picked.values()];
}

const skip = (config, url, reason) => writeRole(config, {
  key: keyFor(config, url), url, status: 'skipped', company: '', title: '', score: null, verdict: '', gaps: [],
  report: null, reason, cv: null,
});

// Failures are counted per role, so one bad advert cannot take a slot for ever.
function countFailure(config, url, message) {
  const dir = join(config.dataDir, 'pipeline-state', 'attempts');
  const path = join(dir, keyFor(config, url));
  const count = Number(read(path)) + 1;
  mkdirSync(dir, { recursive: true });
  replaceFile(path, String(count));
  if (count >= ATTEMPTS) skip(config, url, `Failed ${count} times: ${message}`);
}

async function score(config, deps, url) {
  const { code, stdout } = await deps.sh('node', ['browser-extract.mjs', url], config.careerOpsDir);
  let page;
  // Split on newlines only: an advert may contain U+2028, which a multiline regex treats as one.
  try { page = JSON.parse(stdout.split(/\r?\n/).findLast((line) => line.startsWith('{'))); } catch { /* crashed without its JSON */ }
  // A setup fault would otherwise mark every role skipped for good.
  if (page?.code === 'no_playwright' || (!page && /Executable doesn't exist|ERR_MODULE_NOT_FOUND/.test(stdout))) {
    throw Object.assign(new Error(page?.error ?? stdout.trim().slice(0, 300)), { fatal: true });
  }
  if (!page) throw new Error(`browser-extract failed: ${stdout.trim().slice(-300)}`);
  if (code === 0 && typeof page.text === 'string' && page.text.length >= 200) {
    await analyse(config, deps, { url, jobText: page.text });
    return;
  }
  skip(config, url, page.error || 'The advert could not be read.');
}

function email(config, day, failed, stopped) {
  const good = day.picked.map((url) => ({ url, role: readRole(config, url) }))
    .filter(({ role }) => role?.status === 'scored' && role.score >= CUT_OFF)
    .sort((a, b) => b.role.score - a.role.score);
  const parts = good.map(({ url, role }) => `${role.score}/5  ${role.company} — ${role.title}\n${role.verdict}\n${url}`);
  if (stopped) parts.unshift(`The run stopped early because ${stopped.why}. Unscored roles wait for the next run.\n${stopped.message}`);
  if (failed.length) parts.push(`Could not score:\n${failed.join('\n')}`);
  if (!good.length && !stopped) parts.unshift(`Nothing today: no new role scored ${CUT_OFF} or higher.`);
  const subject = stopped ? `Job search stopped: ${stopped.subject}`
    : good.length ? `Job search: ${good.length} role${good.length > 1 ? 's' : ''} scored ${CUT_OFF}+` : 'Job search: nothing today';
  return { send: true, subject, text: parts.join('\n\n') };
}

async function run(config, deps, lock) {
  const machine = config.machine || hostname();
  const repo = await dataRepo(config, deps);
  const day = await claim(config, deps, repo, machine);
  if (!day) return SKIP;
  if (day.mail) return offer(config, deps, 'day', day.date, day.mail);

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

  if (!day.scanned || !day.picked.length) {
    const scan = await deps.sh('node', ['scan.mjs'], config.careerOpsDir);
    if (scan.code !== 0) throw new Error(`The scan failed: ${scan.stdout.trim().slice(-500)}`);
    // The machine may have slept through the scan.
    if (!await ours()) {
      await repo.push();
      return SKIP;
    }
    day.picked = [...day.picked, ...await pick(config, day.picked)];
    day.scanned = true;
    beat();
    await repo.push();
  }

  const rows = new Map((await history(config)).map((r) => [r.url, r]));
  const failed = [];
  let stopped = null;
  for (const url of day.picked) {
    if (readRole(config, url)) continue;
    // Switched off during the run: let go of today's claim, so switching on again carries on at once.
    if (!dailyOn(config)) {
      day.heartbeat = new Date(0).toISOString();
      writeDay(config, day);
      await repo.push();
      return SKIP;
    }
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
        stopped = { subject: 'Claude unavailable', why: 'Claude is unavailable', message: err.message };
        break;
      }
      if (err.setup) {
        stopped = { subject: 'setup problem', why: 'this machine is not set up correctly', message: err.message };
        break;
      }
      const row = rows.get(url);
      failed.push(`${row ? `${row.company} — ${row.title}` : 'Role'}: ${err.message}\n${url}`);
      countFailure(config, url, err.message);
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
  day.mail = { ...result };
  beat();
  try {
    await repo.push();
  } catch (err) {
    // The results are already here; send them and say the other machine does not know.
    result.text += `\n\nThe data repo could not be updated: ${err.message}`;
  }
  return offer(config, deps, 'day', day.date, result);
}

// One error email per local day, and none once the day's results are sent. The hourly trigger would repeat it.
function errorEmail(config, deps, err) {
  const today = localDate(deps.now());
  try {
    if (inFlight(config, deps)) return SKIP;
    const day = readDay(config);
    if (day?.date === today && day.emailed) return SKIP;
  } catch { /* unreadable: report the error */ }
  const result = { send: true, subject: 'Job search failed', text: `The daily run failed: ${err.message || err}` };
  try {
    if (read(errorPath(config)) === today) return SKIP;
    offer(config, deps, 'error', today);
  } catch { /* cannot remember it; better twice than never */ }
  return result;
}

export async function daily(config, deps) {
  if (!dailyOn(config)) return SKIP;
  try {
    return await withLock(config, {}, (lock) => (inFlight(config, deps) ? SKIP : run(config, deps, lock)));
  } catch (err) {
    return errorEmail(config, deps, err);
  }
}

// n8n runs this only after Send email succeeded.
export function dailySent(config, deps) {
  return withLock(config, {}, async () => {
    const pending = readPending(config);
    if (!pending) return { sent: false };
    rmSync(pendingPath(config), { force: true });
    if (pending.kind === 'error') {
      writeFileSync(errorPath(config), pending.date);
      return { sent: true };
    }
    const day = readDay(config);
    if (day?.date === pending.date && !day.emailed) {
      day.emailed = true;
      delete day.mail;
      // Before any git call, so that being offline cannot send it twice.
      writeDay(config, day);
      await (await dataRepo(config, deps)).push();
    }
    return { sent: true };
  });
}
