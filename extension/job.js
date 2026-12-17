// The Analyse job and Customise CV buttons. No DOM here; fetch and storage are passed in.
const BASE = 'http://127.0.0.1:5678/webhook';
export const CUT_OFF = 3.5; // the same cut-off as pipeline/job.mjs
const MAX_MISSES = 12; // a minute of polls with no answer, or an id n8n does not know yet
const MAX_QUEUED = 720; // an hour waiting to start: n8n never ran it

export const activeCv = ({ tailoredCv, cv }) => tailoredCv ?? cv;
export const saveToken = (storage, token) => storage.set({ n8nToken: token.trim() });
export const useMainCv = (storage) => storage.remove('tailoredCv');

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
    showCustomise: scored && role.score >= CUT_OFF,
    busy: status.state === 'queued' || status.state === 'running',
    warning: status.cv?.pages > 1 ? `${status.cv.pages} pages, your rule is one` : '',
  };
}

// `final` marks a failure that polling again cannot fix.
const final = (message) => Object.assign(new Error(message), { final: true });

async function request({ fetch, storage }, path, body) {
  const { n8nToken } = await storage.get('n8nToken');
  if (!n8nToken) throw final('Paste your n8n token under "n8n connection" first.');
  let res;
  try {
    res = await fetch(`${BASE}/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Pipeline-Token': n8nToken, ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error('Start n8n: it is not answering on this computer.');
  }
  if (res.status === 401 || res.status === 403) throw final('Wrong n8n token. Paste it again under "n8n connection".');
  if (!res.ok) throw new Error(`n8n replied ${res.status}. Is the webhooks workflow active?`);
  return res.json().catch(() => { throw new Error('n8n sent an unreadable reply.'); });
}

async function watch(deps, job, show) {
  const { storage, wait = () => new Promise((ok) => setTimeout(ok, 5000)) } = deps;
  const report = (status) => show(view(status, job), job);
  let misses = 0;
  let queued = 0;
  for (;; await wait()) {
    let status;
    try {
      status = await request(deps, `job-status?id=${encodeURIComponent(job.id)}`);
    } catch (e) {
      // The job stays stored, so reopening the panel picks it up again.
      if (e.final || ++misses >= MAX_MISSES) return report({ state: 'failed', message: e.message });
      report({ state: 'queued', message: e.message });
      continue;
    }
    // Another window's panel may have started a newer job.
    const { job: latest } = await storage.get('job');
    if (latest && latest.id !== job.id) {
      job = latest;
      misses = queued = 0;
      continue;
    }
    // Right after the POST, n8n may not have the id yet.
    const unknown = status.state === 'failed' && status.message === 'No such job.';
    if (unknown ? ++misses >= MAX_MISSES : status.state === 'queued' && ++queued >= MAX_QUEUED) {
      await storage.remove('job');
      return report({ state: 'failed', message: unknown ? 'n8n does not know this job. Press the button again.' : 'It never started. Check n8n, then press the button again.' });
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
    const { state, message, cv } = status;
    const role = status.role ?? job.role;
    // Kept on the job, without the PDF, so reopening the panel neither polls again nor undoes "Use my main CV".
    job = { ...job, role, last: { state, message, role, cv: cv && { name: cv.name, pages: cv.pages } } };
    // Another window may have stored this result already.
    if (!latest?.last) {
      await storage.set({ job, ...(cv && { tailoredCv: { name: cv.name, base64: cv.base64, company: role.company, title: role.title } }) });
    }
    return report(status);
  }
}

// request = {action: 'analyse'|'cv', url, jobText, label, role}
export async function submit(deps, start, show) {
  const { action, url, jobText } = start;
  show(view({ state: 'queued' }, start), start);
  let job;
  try {
    const { id } = await request(deps, 'job', { action, url, jobText });
    if (!id) throw new Error('n8n sent no job id.');
    job = { ...start, id };
    await deps.storage.set({ job });
  } catch (e) {
    return show(view({ state: 'failed', message: e.message }, start), start);
  }
  await watch(deps, job, show);
}

export async function resume(deps, show) {
  const { job } = await deps.storage.get('job');
  if (!job) return;
  if (job.last) return show(view(job.last, job), job);
  show(view({ state: 'queued', message: 'Checking…' }, job), job);
  await watch(deps, job, show);
}
