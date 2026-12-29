// The Analyse job and Customise CV buttons. No DOM here; fetch and storage are passed in.
export const SERVER = 'http://127.0.0.1:8787'; // server/server.js
export const CUT_OFF = 3.5; // the same cut-off as pipeline/job.mjs
const MAX_MISSES = 12; // a minute of polls with no answer
const MAX_QUEUED = 720; // an hour waiting to start
const MIN_ADVERT = 200; // the same minimum as pipeline/job.mjs
const MAX_TEXT = 30000; // the same limit as server/server.js
const STATES = ['queued', 'running', 'done', 'failed'];

// URL.canParse needs Chrome 120; the manifest allows 117.
const parse = (url) => { try { return new URL(url); } catch { return null; } };
// The same page or one under it: an /apply step counts, another job's query or hash does not.
function covers(base, url) {
  const a = parse(base);
  const b = parse(url);
  if (!a || !b) return false;
  const dir = a.pathname.replace(/\/$/, '');
  if (!dir) return a.href === b.href;
  return a.origin === b.origin && (b.pathname === dir || b.pathname.startsWith(`${dir}/`))
    && [...a.searchParams].every(([key, value]) => b.searchParams.getAll(key).includes(value))
    && (!a.hash || a.hash === b.hash);
}
// Every job is kept under its posting link. A tab shows the job whose link is that page or one above it, the closest first.
export function jobFor(jobs = {}, url) {
  return Object.values(jobs).filter((j) => covers(j.url, url)).sort((a, b) => b.url.length - a.url.length)[0] ?? null;
}
// A job's tailored CV goes to its posting, or to the page the user chose it for; anywhere else gets the main one.
export function activeCv({ jobs = {}, cv }, url) {
  const own = jobFor(jobs, url);
  if (own?.cv && !own.main) return own.cv;
  return Object.values(jobs).find((j) => j.cv && !j.main && covers(j.cv.use, url))?.cv ?? cv;
}
// The newest tailored CV, for a page that is not its posting (another site's application form).
export const newestCv = (jobs = {}) => Object.values(jobs).filter((j) => j.cv).sort((a, b) => b.cv.at - a.cv.at)[0] ?? null;

// Two jobs can finish at once, so the change is made on what is stored at that moment.
async function updateJob(storage, url, change) {
  const jobs = await storage.update('jobs', (now = {}) => {
    const next = typeof change === 'function' ? change(now[url]) : { ...now[url], ...change };
    // The advert is not needed once it is sent, so it is not kept.
    return { ...now, [url]: { ...next, jobText: undefined } };
  });
  return jobs[url];
}
export async function useCustomCv(storage, url) {
  const { jobs } = await storage.get('jobs');
  const job = newestCv(jobs);
  if (job) await updateJob(storage, job.url, (j) => ({ ...j, main: false, cv: { ...j.cv, use: url } }));
}
export const saveToken = (storage, token) => storage.set({ n8nToken: token.trim() });
// Only the job on this page goes back to the main CV.
export async function useMainCv(storage, url) {
  const { jobs } = await storage.get('jobs');
  const own = jobFor(jobs, url);
  if (own) await updateJob(storage, own.url, { main: true });
  const chosen = Object.values(jobs ?? {}).find((j) => j.cv && covers(j.cv.use, url));
  if (chosen) await updateJob(storage, chosen.url, (j) => ({ ...j, cv: { ...j.cv, use: undefined } }));
}

// A file Fill found already there may be any CV, so it is not named.
export const cvNote = (fields, cv) => (fields.some((f) => f.type === 'file' && f.done && f.source !== 'already there') ? ` CV uploaded: ${cv.name}.` : '');

// LinkedIn's search and collection pages list other jobs around the selected one; never send the whole page.
export function linkedInAdvert({ selection, title, body }) {
  if (selection.trim().length >= MIN_ADVERT) return selection.trim().slice(0, MAX_TEXT);
  const from = body.search(/^[ \t]*About the job[ \t]*$/m);
  // These headings start the sections about other jobs, after the selected advert.
  const advert = from < 0 ? '' : body.slice(from).split(/^[ \t]*(?:Set alert for similar jobs|More jobs|Similar jobs|People also viewed|See more jobs like this|Looking for talent\?)[ \t]*$/m)[0]
    // "Messaging" is also a skill an advert may list: cut there only below LinkedIn's company card, known by its follower count.
    .replace(/(^[ \t]*About the company[ \t]*$[\s\S]*?^[ \t]*[\d,]+ followers\b[\s\S]*?)^[ \t]*Messaging[ \t]*$[\s\S]*/m, '$1').trim();
  if (advert.length < MIN_ADVERT) throw new Error('Could not find the advert on this page. Select the advert text, then click Analyse job again.');
  return `${title}\n${advert}`.slice(0, MAX_TEXT);
}

// `job` supplies what the status does not: a failed or waiting job has no role.
export function view(status, job = {}) {
  const role = status.role ?? job.role ?? null;
  const name = role?.company ? `${role.company}, ${role.title}` : job.label || job.url || 'This job';
  const text = {
    queued: status.message || 'Waiting to start…',
    running: job.action === 'cv' ? 'Making your CV…' : 'Scoring…',
    failed: status.message || 'The job failed.',
    done: role?.status === 'skipped' ? `Not scored: ${role.reason}` : status.cv ? 'CV ready.' : 'Analysed.',
  }[status.state];
  const scored = role?.status === 'scored';
  return {
    line: `${name}: ${text}`,
    role: scored ? role : null,
    // A CV needs no analysis: career-ops reads the link, or the description the user pastes.
    showCustomise: true,
    busy: status.state === 'queued' || status.state === 'running',
    warning: status.cv?.pages > 1 ? `This CV is ${status.cv.pages} pages long.` : '',
  };
}

export const NOT_RUNNING = 'The server is not running on this computer. Start it with "npm start".';

// `final` marks a failure that polling again cannot fix.
export const final = (message) => Object.assign(new Error(message), { final: true });

const bytes = (text) => new TextEncoder().encode(text);
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Asks the server on this computer. Another user of it could be listening there instead, so nothing personal is sent,
 *  not even the token, before the server has proved that it knows the token. */
export async function send(fetch, token, path, body) {
  const ask = (...args) => fetch(...args).catch((e) => { throw e.final ? e : new Error(NOT_RUNNING); });
  const nonce = hex(crypto.getRandomValues(new Uint8Array(32)));
  const hello = await ask(`${SERVER}/hello?nonce=${nonce}`);
  const proof = hello.ok && (await hello.json().catch(() => null))?.proof;
  if (!proof) throw final('An older copy of the server, or another program, answers on this computer. Close it, then run "npm start".');
  const key = await crypto.subtle.importKey('raw', bytes(token), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  if (proof !== hex(await crypto.subtle.sign('HMAC', key, bytes(nonce)))) throw final('Wrong token. Paste it again under "Connection". If that does not help, run "npm run doctor".');
  return ask(`${SERVER}/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-Pipeline-Token': token, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  });
}

async function request({ fetch, storage }, path, body) {
  const { n8nToken } = await storage.get('n8nToken');
  if (!n8nToken) throw final('Paste your token under "Connection" first.');
  const res = await send(fetch, n8nToken, path, body);
  const reply = await res.json().catch(() => { if (res.ok) throw new Error('The server sent an unreadable reply.'); });
  // Asking again cannot fix a refusal (a wrong token, or not set up); a fault may pass.
  if (!res.ok) throw (res.status < 500 ? final : Error)(reply?.error ?? `The server replied ${res.status}.`);
  return reply;
}

async function watch(deps, job, show) {
  const { storage, wait = () => new Promise((ok) => setTimeout(ok, 5000)) } = deps;
  const report = (status) => show(view(status, job), job);
  // Kept on the job, without the PDF, so reopening the link shows it again without polling.
  const finish = async (status) => {
    const { state, message, cv } = status;
    const role = status.role ?? job.role ?? null;
    job = await updateJob(storage, job.url, (j) => ({
      ...j, role, last: { state, message, role, cv: cv && { name: cv.name, pages: cv.pages } },
      ...(cv && { main: false, cv: { name: cv.name, base64: cv.base64, pages: cv.pages, company: role?.company, title: role?.title, url: job.url, at: Date.now() } }),
    }));
    return report(status);
  };
  let misses = 0;
  let queued = 0;
  for (;; await wait()) {
    let status;
    try {
      status = await request(deps, `job-status?id=${encodeURIComponent(job.id)}`);
    } catch (e) {
      // The job stays unfinished, so reopening the panel picks it up again.
      if (e.final || ++misses >= MAX_MISSES) return report({ state: 'failed', message: e.message });
      report({ state: 'queued', message: e.message });
      continue;
    }
    if (!STATES.includes(status?.state)) {
      if (++misses >= MAX_MISSES) return report({ state: 'failed', message: 'The server sent a reply with no job state.' });
      report({ state: 'queued' });
      continue;
    }
    // A newer job for this link, from this or another window, took over.
    const { jobs } = await storage.get('jobs');
    if (jobs?.[job.url] && jobs[job.url].id !== job.id) return;
    // Its files may be gone, or are only being written.
    const unknown = status.state === 'failed' && status.message === 'No such job.';
    if (unknown ? ++misses >= MAX_MISSES : status.state === 'queued' && ++queued >= MAX_QUEUED) {
      return finish({ state: 'failed', message: unknown ? 'The server does not know this job. Press the button again.' : 'It never started. Start the server again, then press the button.' });
    }
    if (unknown) {
      report({ state: 'queued' });
      continue;
    }
    misses = 0;
    if (status.state !== 'done' && status.state !== 'failed') {
      report(status);
      continue;
    }
    return finish(status);
  }
}

// request = {action: 'analyse'|'cv', url, jobText, label, role}
export async function submit(deps, start, show) {
  const { action, url, jobText } = start;
  show(view({ state: 'queued' }, start), start);
  let job = start;
  try {
    const { id } = await request(deps, 'job', { action, url, jobText });
    if (!id) throw new Error('The server sent no job id.');
    // A CV made earlier for this link stays with it.
    job = await updateJob(deps.storage, url, (j) => ({ ...j, ...start, id, last: undefined }));
    await watch(deps, job, show);
  } catch (e) {
    // A throw must not leave the buttons disabled.
    show(view({ state: 'failed', message: e.message }, job), job);
  }
}

// page = {connect, main, frames}: how the panel reads the open tab.
export async function analyseJob(deps, page, show) {
  let label = 'This page';
  let start;
  try {
    const { url, title } = await page.connect();
    label = title || url;
    const linkedIn = /(^|\.)linkedin\.com$/.test(new URL(url).hostname);
    const jobText = linkedIn ? linkedInAdvert(await page.main()) : (await page.frames()).join('\n\n').trim().slice(0, MAX_TEXT);
    start = { action: 'analyse', url, jobText, label };
  } catch (e) {
    // No role, so the previous job's card goes.
    return show(view({ state: 'failed', message: e.message }, { label }), { label });
  }
  await submit(deps, start, show);
}

// Customise CV on the open tab, analysed or not. `pasted` is a job description for a link career-ops cannot read.
export async function customiseJob(deps, page, show, pasted = '') {
  let label = 'This page';
  let start;
  try {
    const { url, title } = await page.connect();
    label = title || url;
    const { jobs } = await deps.storage.get('jobs');
    const own = jobs?.[url];
    start = { action: 'cv', url, jobText: pasted.trim().slice(0, MAX_TEXT), label: own?.label || label, role: own?.role };
  } catch (e) {
    return show(view({ state: 'failed', message: e.message }, { label }), { label });
  }
  await submit(deps, start, show);
}

// Stops whatever Analyse or Customise CV is queued or running; its poll then reads "Stopped."
export const stopJobs = (deps) => request(deps, 'job', { action: 'stop' });

// The daily scan: {on, seen}, where `seen` is when its runner (n8n) last asked for it, or null if none ever did.
// With `on`, switches it first and waits until the pipeline has saved it.
export async function dailyScan(deps, on) {
  const { wait = () => new Promise((ok) => setTimeout(ok, 1000)) } = deps;
  if (on !== undefined) await request(deps, 'job', { action: on ? 'daily-on' : 'daily-off' });
  for (let tries = 0; tries < 20; tries++) {
    const { daily, seen = null } = await request(deps, 'job-status?id=daily');
    if (typeof daily !== 'boolean') throw new Error('Update the pipeline on this computer to use this switch.');
    if (on === undefined || daily === on) return { on: daily, seen };
    await wait();
  }
  throw new Error('The change was not saved. Try again.');
}

// What a tab shows for its link: the stored job, or null for a fresh card. A job still running shows as running.
export function shownFor(jobs, url) {
  const job = jobFor(jobs, url);
  if (!job) return null;
  return [view(job.last ?? { state: job.id ? 'running' : 'queued' }, job), job];
}

// Picks up every job still running when the panel was closed.
export async function resume(deps, show) {
  const { jobs = {} } = await deps.storage.get('jobs');
  await Promise.all(Object.values(jobs).filter((j) => j.id && !j.last).map((job) => {
    show(view({ state: 'queued', message: 'Checking…' }, job), job);
    return watch(deps, job, show).catch((e) => show(view({ state: 'failed', message: e.message }, job), job));
  }));
}
