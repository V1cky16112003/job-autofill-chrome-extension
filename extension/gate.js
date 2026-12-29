// What stands before the panel (agreement, passphrase) and the Privacy page.
import { createConsent, LOCAL, TITLES } from './consent.js';
import { dailyScan, stopJobs } from './job.js';
import { createStore, NAMES, weakness } from './store.js';
import { $, goBack, openPage } from './ui.js';

const { local, session } = chrome.storage;
export const store = createStore({ local, session });
export const consent = createConsent({ local, permissions: chrome.permissions });
const FEATURES = Object.keys(TITLES);
export const activeTab = async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];

// ---- every window opens and locks together ----
let isOpen = false;
let busy = false; // this window is making the change itself
// A reload is how the panel locks: nothing read before stays in memory or on screen.
chrome.storage.onChanged.addListener((changes, area) => {
  if (busy) return;
  if (area === 'session' ? changes.key && !(isOpen && changes.key.newValue) : changes.vault && !isOpen) location.reload();
  if (Object.keys(changes).some((key) => key.startsWith('agreed-'))) showSwitches();
});

function gate(id) {
  for (const page of document.querySelectorAll('.gate')) page.hidden = page.id !== id;
  document.body.classList.toggle('gated', !!id);
  // Not the button: agreeing must be the user's own press.
  if (id) $(id).querySelector('input')?.focus({ preventScroll: true });
}
/** Runs `work` on each submit, showing what went wrong, until it succeeds. */
const passed = (id, work) => new Promise((done) => {
  const form = $(id);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const button = form.querySelector('.main');
    const say = form.querySelector('[role=alert]');
    button.disabled = busy = true;
    say.textContent = '';
    try {
      await work(Object.fromEntries(new FormData(form)));
      form.reset();
      done();
    } catch (err) {
      say.textContent = err.message;
      busy = false;
    }
    button.disabled = false;
  };
});

/** Resolves once the user has agreed and the store is open. Returns what could not be read or encrypted. */
export async function unlocked() {
  // If Chrome refuses, what is stored is encrypted all the same.
  await local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});
  $('welcomeNote').textContent = sessionStorage.note ?? '';
  sessionStorage.removeItem('note');
  if ((await consent.answer('basics')) !== true) {
    gate('welcome');
    await passed('welcome', () => consent.record('basics', true));
    busy = false;
  }
  const state = await store.state();
  if (state === 'new') {
    $('upgradeNote').hidden = !Object.keys(await local.get(Object.keys(NAMES))).length;
    gate('choose');
    await passed('choose', async ({ first, again }) => {
      const wrong = weakness(first, again);
      if (wrong) throw new Error(wrong);
      await store.create(first);
    });
  } else if (state === 'locked') {
    gate('unlock');
    await passed('unlock', ({ passphrase }) => store.unlock(passphrase));
  }
  isOpen = true;
  busy = false;
  // The single job and CV kept before jobs were stored per link.
  await local.remove(['job', 'tailoredCv']);
  const problems = await store.settle();
  gate();
  return problems;
}

// ---- asking before an AI feature is used ----
let waiting; // what to do after Allow, and the page it was asked for
const samePage = (a, b) => a?.id === b?.id && a?.url === b?.url;
/** Runs `go` if the feature is allowed; otherwise asks first, and runs it after Allow. `site`: it works on the open page. */
export async function withConsent(name, go = () => {}, { site = false, from = '' } = {}) {
  if ((await consent.answer(name)) === true) return go();
  const page = $(`ask-${name}`);
  waiting = { go, site, tab: site ? await activeTab() : undefined };
  page.querySelector('.back').dataset.back = from;
  page.querySelector('[role=alert]').textContent = '';
  openPage(page.id);
}
const listeners = [];
/** Runs after a feature is turned on or off, wherever that happened in this window. */
export const onConsent = (work) => listeners.push(work);

for (const name of FEATURES) {
  const page = $(`ask-${name}`);
  const allow = page.querySelector('.main');
  allow.onclick = async () => {
    allow.disabled = true; // one press, one job
    try {
      const { go, site, tab } = waiting;
      // Chrome only lets us ask right after a click, so everything this feature needs is asked for at once.
      const origins = [LOCAL];
      if (/^https:/.test(tab?.url ?? '')) origins.push(`${new URL(tab.url).origin}/*`);
      if (!(await chrome.permissions.request({ origins }))) throw new Error('Chrome has to allow this too, so nothing was turned on.');
      await consent.record(name, true);
      await showSwitches();
      goBack();
      for (const work of listeners) work(name);
      // The press was meant for the page that was open then.
      if (!site || samePage(tab, await activeTab())) go();
      else $('status').textContent = 'Allowed. You changed page meanwhile, so nothing was read or filled. Press the button again on the page you want.';
    } catch (err) {
      page.querySelector('[role=alert]').textContent = err.message;
    } finally {
      allow.disabled = false;
    }
  };
  page.querySelector('.no').onclick = async () => {
    await consent.record(name, false);
    goBack();
  };
  $(`allow-${name}`).onchange = async (e) => {
    const on = e.target.checked;
    e.target.checked = !on; // it moves when the change is made
    $('privacyNote').textContent = '';
    if (on) return withConsent(name, undefined, { from: 'privacy' });
    e.target.disabled = true;
    await withdraw(name);
    e.target.disabled = false;
  };
}

const within = (ms, work) => Promise.race([work.then(() => true, () => false), new Promise((ok) => setTimeout(ok, ms, false))]);
/** Stops the running job and the daily scan. False if the server did not confirm it in time. */
async function stopWork(n8nToken) {
  if (!n8nToken || !(await chrome.permissions.contains({ origins: [LOCAL] }))) return false;
  const server = { fetch: (...a) => fetch(...a), storage: { get: async () => ({ n8nToken }) } };
  return within(8000, stopJobs(server).then(() => dailyScan(server, false)));
}
const STILL_ON = 'The daily scan could not be reached. If it is on, close "npm start" or your own n8n.';

async function withdraw(name) {
  await consent.record(name, false);
  await showSwitches();
  const { n8nToken } = await store.get('n8nToken');
  if (name === 'jobs' && n8nToken) {
    $('privacyNote').textContent = 'Stopping the running job and the daily scan…';
    const stopped = await stopWork(n8nToken);
    $('privacyNote').textContent = stopped ? 'Turned off. The daily scan is off too.' : `Turned off here. ${STILL_ON}`;
    if (stopped && (await consent.answer(name)) !== true) await consent.record(name, false, true);
  }
  // Unless it was turned on again meanwhile, or the other feature still needs it.
  const answers = await Promise.all(FEATURES.map(consent.answer));
  if (!answers.includes(true)) await chrome.permissions.remove({ origins: [LOCAL] }).catch(() => {});
  for (const work of listeners) work(name);
}
async function showSwitches() {
  for (const name of FEATURES) $(`allow-${name}`).checked = (await consent.answer(name)) === true;
}
showSwitches();

// ---- Privacy page ----
// A CV opened with Preview is a tab of its own, which locking would leave readable.
async function closePreviews() {
  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.filter((t) => t.url?.startsWith(`blob:${location.origin}/`)).map((t) => chrome.tabs.remove(t.id).catch(() => {})));
}
$('lock').onclick = async () => {
  await closePreviews();
  await store.lock();
};

$('change').onsubmit = async (e) => {
  e.preventDefault();
  const form = e.target;
  const { old, first, again } = Object.fromEntries(new FormData(form));
  const say = form.querySelector('[role=alert]');
  const button = form.querySelector('.main');
  button.disabled = true;
  say.textContent = '';
  try {
    const wrong = weakness(first, again);
    if (wrong) throw new Error(wrong);
    await store.changePassphrase(old, first);
    form.reset();
    $('privacyNote').textContent = 'Passphrase changed.';
    goBack();
  } catch (err) { say.textContent = err.message; }
  button.disabled = false;
};

$('forgot').onclick = () => {
  $('erase').querySelector('.back').dataset.back = '';
  openPage('erase');
};
$('eraseNow').onclick = async () => {
  $('eraseNow').disabled = busy = true;
  $('eraseNote').textContent = 'Deleting…';
  try {
    const hadToken = 'n8nToken' in (await local.get('n8nToken'));
    const { n8nToken } = isOpen ? await store.get('n8nToken') : {};
    const wasStopped = await consent.stopped('jobs');
    await closePreviews();
    // First, so that closing the panel now cannot leave anything behind.
    await store.wipe();
    let note = 'Everything saved here was deleted.';
    if (!(await stopWork(n8nToken)) && hadToken && !wasStopped) note += ` ${STILL_ON}`;
    const { host_permissions: always } = chrome.runtime.getManifest();
    const { origins = [] } = await chrome.permissions.getAll();
    for (const origin of origins) if (!always.includes(origin)) await chrome.permissions.remove({ origins: [origin] }).catch(() => {});
    sessionStorage.note = note;
    location.reload();
  } catch (err) {
    $('eraseNote').textContent = `Not deleted: ${err.message}`;
    $('eraseNow').disabled = busy = false;
  }
};
