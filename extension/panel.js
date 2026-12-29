import { norm, resolve, checkAnswer, draftFacts, isConsent, matchEntries, wrongCountry } from './match.js';
import { LOCAL } from './consent.js';
import { activeTab, consent, onConsent, store, unlocked, withConsent } from './gate.js';
import { activeCv, analyseJob, CUT_OFF, customiseJob, cvNote, dailyScan, jobFor, newestCv, NOT_RUNNING, resume, saveToken, SERVER, shownFor, stopJobs, submit, useCustomCv, useMainCv } from './job.js';
import { NAMES } from './store.js';
import { $, make, openPage } from './ui.js';

const problems = await unlocked();
const status = (t) => ($('status').textContent = t);
const load = async () => ({ profile: {}, saved: {}, cv: null, ...(await store.get(['profile', 'saved', 'cv', 'jobs'])) });

// ---- talking to the page ----
// Always for the tab the work began on: the user may open another one meanwhile.
const run = (tabId, target, func, ...args) => chrome.scripting.executeScript({ target: { tabId, ...target }, func, args });

// `local` is the address on this computer the job also needs. Chrome only lets us ask right after a click, so it is one question.
async function connect(local) {
  const tab = await activeTab();
  if (!/^https:/.test(tab?.url ?? '')) throw new Error('Open a job application page first.');
  const site = `${new URL(tab.url).origin}/*`;
  const origins = local ? [site, local] : [site];
  const has = (list) => chrome.permissions.contains({ origins: list });
  if (!(await has(origins)) && !(await chrome.permissions.request({ origins })) && !(await has([site])))
    throw new Error('I need permission for this site to fill its form.');
  await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['engine.js'] });
  return tab;
}

async function askAi(fields, profile, cv) {
  await consent.check('drafts');
  const { n8nToken } = await store.get('n8nToken');
  if (!n8nToken) throw new Error('Paste your token under "Connection" to draft answers.');
  // An embedded form has the questions; the page around it has the advert.
  const texts = await run(fields[0].tabId, { frameIds: [...new Set([0, fields[0].frameId])] }, () => jobFill.jobText());
  const jobText = texts.map((t) => t.result ?? '').join('\n\n').slice(0, 30000);
  const questions = fields.map((f, i) => ({
    id: String(i), question: f.label.slice(0, 5000), help: f.help, type: f.type, multiple: f.multiple,
    // Huge lists (every university) cost too much to send; the page still checks the match.
    ...(f.options.length && f.options.length <= 300 && { options: f.options }),
  }));
  let res;
  try {
    res = await fetch(`${SERVER}/answers`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Pipeline-Token': n8nToken },
      body: JSON.stringify({ questions, jobText, profile: draftFacts(profile), cv: cv?.base64 }),
    });
  } catch {
    throw new Error(NOT_RUNNING);
  }
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return new Map(body.answers.map((a) => [fields[Number(a.id)], a.values]));
}

async function write(fields, cv) {
  for (const frameId of new Set(fields.map((f) => f.frameId))) {
    const here = fields.filter((f) => f.frameId === frameId);
    const [{ result }] = await run(fields[0].tabId, { frameIds: [frameId] }, (a, c) => jobFill.fill(a, c), here.map(({ id, values }) => ({ id, values })), cv);
    for (const f of here) {
      f.done = result?.[f.id] === true;
      f.gone = result?.[f.id] === null;
      // A list that took some entries answers with the ones it did not have.
      if (!f.done) f.reason = `Could not enter: ${(Array.isArray(result?.[f.id]) ? result[f.id] : f.values).join(', ')}`;
    }
  }
}

async function fillPage(retried = false, note = '') {
  const data = await load();
  if (!data.profile.email) {
    openPage('setup');
    return status('Add your profile first.');
  }
  $('results').replaceChildren();
  status('Reading the form…');
  const drafts = await consent.answer('drafts');
  const { id: tabId, url } = await connect(drafts && LOCAL);
  const cv = activeCv(data, url);
  // A company page often embeds the real form. Then ignore the page's own search and newsletter boxes.
  const all = await run(tabId, { allFrames: true }, () => globalThis.jobFill?.known);
  const known = all.filter((f) => f.result);
  const frameIds = (known.length ? known : all.filter((f) => f.result === false)).map((f) => f.frameId);
  const ask = async (func) => (await run(tabId, { frameIds }, func)).some((f) => f.result);
  if (await ask(() => jobFill.signIn())) return status('Sign in or create your account on this page first. Then press Fill on each step.');
  const scan = async () => (await run(tabId, { frameIds }, () => jobFill.scan())).flatMap(({ frameId, result }) => (result ?? []).map((f) => ({ ...f, frameId, tabId })));
  const steps = await ask(() => jobFill.steps);
  let problem = '';
  let fields = await scan();
  const more = steps ? Object.entries(matchEntries(fields, data.profile)) : [];
  if (more.length) {
    for (const [kind, count] of more) await run(tabId, { frameIds }, (k, n) => jobFill.addEntries(k, n), kind, count);
    fields = await scan();
    const left = Object.entries(matchEntries(fields, data.profile)).filter(([kind]) => fields.some((f) => kind !== 'webAddress' && f.key && ['skills', 'jobTitle', 'schoolName'].includes(f.key)));
    if (left.length) problem = ` Could not add ${left.map(([kind, n]) => `${n} ${kind === 'education' ? 'school' : 'job'}${n > 1 ? 's' : ''}`).join(' and ')}: press Add on the page, then Fill again.`;
  }
  if (!fields.length) return status('No form found here. If the page has an Apply button, press it first, then try again.');

  const unknown = [];
  for (const f of fields) {
    const other = f.current && wrongCountry(f, data.profile);
    if (other) { f.reason = `The page says ${f.current}, your profile says ${other}. Change it there if it is wrong`; continue; }
    if (f.current) { f.done = true; f.source = 'already there'; continue; }
    const r = resolve(f, data.profile, data.saved);
    if (!r) unknown.push(f);
    else if (f.type === 'file' && r.values && !cv) f.reason = 'Add your CV to your profile';
    else Object.assign(f, r);
  }
  fields = fields.filter((f) => !f.skip);
  status('Filling in your details…');
  const ready = fields.filter((f) => f.values && !f.done);
  // CV first: some sites read it and fill boxes themselves.
  await write(ready.filter((f) => f.type === 'file'), cv);
  note ||= cvNote(ready, cv); // kept across the retry, which sees the file as already there
  await write(ready.filter((f) => f.type !== 'file'), null);

  // A page that is still loading can swap its boxes or ignore us. Give it a moment, then start over once.
  if (!retried && ready.length && (ready.some((f) => f.gone) || ready.every((f) => !f.done))) {
    await new Promise((r) => setTimeout(r, 2000));
    return fillPage(true, note);
  }

  if (unknown.length && drafts) {
    status(`Drafting ${unknown.length} answers with Claude…`);
    try {
      const answers = await askAi(unknown, data.profile, cv);
      for (const f of unknown) {
        const values = checkAnswer(f, answers.get(f));
        if (values.length) Object.assign(f, { values, source: 'Claude draft' });
        else f.reason = 'Not covered by your CV or profile';
      }
      await write(unknown.filter((f) => f.values), null);
    } catch (e) {
      problem += ` ${e.message}`;
    }
  }
  for (const f of unknown) if (!f.done) f.reason ??= 'Needs your answer';
  show(fields);
  // Offered until it is answered once. After "Not now" it waits under Privacy.
  if (unknown.length && drafts === undefined) $('results').prepend(make('div', { className: 'group offer' }, make('button', { type: 'button', className: 'row blue', onclick: () => withConsent('drafts', fill, { site: true }) }, 'Draft open questions with Claude…')));
  $('results').scrollIntoView();
  status(`${fields.filter((f) => f.done).length} of ${fields.length} fields filled. ${steps ? 'Check them, press Save and Continue yourself, then press Fill again on the next step.' : 'Check them, then submit yourself.'}${note}${problem}`);
}

// ---- results ----
const jump = (f) => make('button', { className: 'jump', type: 'button', onclick: () => run(f.tabId, { frameIds: [f.frameId] }, (id) => jobFill.focus(id), f.id) }, [f.label || 'Unlabelled field', f.item?.title ?? f.item?.school].filter(Boolean).join(' · '));

function answerForm(f) {
  const listed = f.options.length > 0 && !f.multiple;
  const input = listed ? make('select', {}, make('option', { value: '' }, 'Choose…'), ...f.options.map((o) => make('option', {}, o))) : make('input', {});
  input.required = true;
  input.setAttribute('aria-label', `Answer: ${f.label}`);
  return make('form', {
    className: 'ask',
    onsubmit: async (e) => {
      e.preventDefault();
      f.values = [input.value];
      await write([f], null);
      if (!f.done) return status(f.reason);
      try {
        await store.update('saved', (now) => ({ ...now, [norm(f.label)]: f.values }));
      } catch (err) { return status(`Filled, but not remembered: ${err.message}`); }
      f.source = 'saved';
      e.target.closest('li').replaceChildren(jump(f), make('small', {}, 'Filled and remembered for this exact question'));
      showSaved();
    },
  }, input, make('button', { className: 'pill' }, 'Fill and save'));
}

function show(fields) {
  const missed = fields.filter((f) => !f.done).sort((a, b) => b.required - a.required);
  const done = fields.filter((f) => f.done);
  const canAnswer = (f) => f.type !== 'file' && !f.multiple && !f.entry && f.type !== 'date' && f.label && !isConsent(f);
  const section = (title, list, row) => (list.length ? [make('h2', { className: 'label' }, `${title} (${list.length})`), make('ul', { className: 'group' }, ...list.map((f) => make('li', { className: 'row stack' }, ...row(f))))] : []);
  $('results').replaceChildren(
    ...section('Needs you', missed, (f) => [jump(f), make('small', {}, `${f.required ? 'Required. ' : ''}${f.reason}`), ...(canAnswer(f) ? [answerForm(f)] : [])]),
    ...section('Filled', done, (f) => [jump(f), make('small', {}, `From: ${f.source}`)]),
  );
}

async function showSaved() {
  const { saved } = await load();
  $('savedCount').textContent = Object.keys(saved).length || '';
  $('saved').replaceChildren(
    ...(Object.keys(saved).length ? [] : [make('li', { className: 'row' }, 'None yet. Answer a question under "Needs you" to save it.')]),
    ...Object.entries(saved).map(([q, v]) => make('li', { className: 'row' }, make('span', { className: 't' }, q, make('small', {}, v.join(', '))), make('button', {
      className: 'red',
      ariaLabel: `Delete the answer to: ${q}`,
      onclick: async () => {
        await store.update('saved', ({ [q]: gone, ...rest }) => rest);
        showSaved();
      },
    }, 'Delete'))),
  );
}

// ---- this job ----
const server = {
  storage: store,
  // Nothing reaches the job scores unless the user allowed it.
  async fetch(...a) {
    await consent.check('jobs');
    return fetch(...a);
  },
};
// How the job buttons read the tab they were pressed on.
function openJob() {
  let tab;
  return {
    connect: async () => (tab = await connect(LOCAL)),
    main: async () => (await run(tab.id, { frameIds: [0] }, () => ({ selection: String(getSelection()), title: document.title, body: document.body.innerText })))[0].result,
    frames: async () => (await run(tab.id, { allFrames: true }, () => jobFill.jobText())).map((t) => t.result ?? ''),
  };
}
let here; // the active tab's link
let shown; // the job on screen: always this tab's
let ringFor; // the score last drawn, so polling does not replay the ring
const fresh = { line: 'Open a job posting, then analyse it or customise your CV for it.', role: null, showCustomise: true, busy: false, warning: '' };
// Each link keeps its own job: another link's updates wait until its tab is shown.
function showJob(v, job) {
  if (job?.url && !jobFor({ [job.url]: job }, here)) return;
  shown = job;
  const r = v.role;
  // The card already names the job.
  $('jobStatus').textContent = r ? v.line.replace(`${r.company}, ${r.title}: `, '') : v.line;
  const dial = (score) => {
    const el = make('div', { className: `dial${score >= CUT_OFF ? ' go-ahead' : ''}`, role: 'img', ariaLabel: `Score ${score} of 5` });
    // The radius makes the circle 100 long, so the dash is a percentage.
    el.innerHTML = '<svg viewBox="-20.5 -20.5 41 41"><circle r="15.915"/><circle r="15.915"/></svg>';
    el.append(make('b', {}, String(score)), make('small', {}, 'of 5'));
    const draw = () => el.style.setProperty('--p', String(Math.min(100, Math.max(0, (score / 5) * 100))));
    const key = `${here} ${score}`;
    if (key === ringFor) draw();
    else requestAnimationFrame(() => requestAnimationFrame(draw));
    ringFor = key;
    return el;
  };
  $('role').replaceChildren(
    ...(r ? [make('div', { className: 'head' }, dial(r.score), make('div', {}, make('h2', {}, r.title), make('p', { className: 'co' }, r.company))),
      make('p', { className: 'verdict' }, r.verdict)] : []),
    ...(r?.gaps.length ? [make('div', { className: 'gaps' }, make('h3', {}, 'Gaps to address'), make('ul', {}, ...r.gaps.map((g) => make('li', {}, g))))] : []),
    ...(v.warning ? [make('p', { className: 'warn' }, v.warning)] : []),
  );
  // While a job runs, Stop replaces the buttons.
  $('customise').hidden = !v.showCustomise || v.busy;
  $('analyse').hidden = v.busy;
  $('analyse').textContent = r ? 'Analyse again' : 'Analyse job';
  $('stop').hidden = $('progress').hidden = !v.busy;
  $('pasteBox').hidden = v.busy;
  $('analyse').disabled = $('customise').disabled = v.busy;
  if (!v.busy) $('stop').disabled = false;
}
$('stop').onclick = async () => {
  $('stop').disabled = true;
  $('jobStatus').textContent = 'Stopping…';
  try { await stopJobs(server); } catch (e) { $('jobStatus').textContent = e.message; $('stop').disabled = false; }
};

$('analyse').onclick = () => withConsent('jobs', () => {
  $('analyse').disabled = $('customise').disabled = true;
  analyseJob(server, openJob(), showJob);
}, { site: true });
$('customise').onclick = () => withConsent('jobs', () => {
  $('analyse').disabled = $('customise').disabled = true;
  const pasted = $('pasted').value;
  $('pasted').value = '';
  $('pasteBox').open = false;
  customiseJob(server, openJob(), showJob, pasted);
}, { site: true });

async function showCv() {
  const data = await load();
  const using = activeCv(data, here);
  const custom = !!using && using !== data.cv;
  const newest = newestCv(data.jobs);
  $('usingCv').hidden = !newest && !data.cv;
  $('usingName').textContent = using?.name ?? 'None saved';
  $('usingKind').textContent = custom ? `Customised for ${using.company || 'this job'}` : using ? 'Your original CV' : 'Add one under My original CV';
  $('openCv').hidden = !using;
  $('mainCv').hidden = !custom;
  $('customCv').hidden = custom || !newest;
  $('previewOriginal').hidden = !data.cv;
  if (data.cv) $('cvName').textContent = `Saved: ${data.cv.name}`;
  $('customCv').textContent = `Use the custom CV for ${newest?.cv.company || 'the analysed job'}`;
}
// Shows this tab's job where it was left, or a fresh card for a link never analysed.
async function showTab() {
  here = (await activeTab())?.url;
  const { jobs } = await load();
  const [v, job] = shownFor(jobs, here) ?? [fresh, null];
  showJob(v, job);
  showCv();
}
chrome.storage.onChanged.addListener((changes) => (changes.jobs || changes.cv) && showCv());
chrome.tabs.onActivated.addListener(() => showTab());
chrome.tabs.onUpdated.addListener((id, changes) => changes.url && showTab());
chrome.windows?.onFocusChanged.addListener(() => showTab());
$('customCv').onclick = () => useCustomCv(store, here);
const openPdf = (cv) => {
  const bytes = Uint8Array.from(atob(cv.base64), (c) => c.charCodeAt(0));
  chrome.tabs.create({ url: URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })) });
};
$('openCv').onclick = async () => openPdf(activeCv(await load(), here));
$('previewOriginal').onclick = async () => openPdf((await load()).cv);
$('cv').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    if (file.size > 10 * 1024 * 1024) throw new Error('That CV is over 10 MB.');
    const url = await new Promise((ok, no) => Object.assign(new FileReader(), { onload() { ok(this.result); }, onerror() { no(this.error); } }).readAsDataURL(file));
    await store.set({ cv: { name: file.name, base64: url.split(',')[1] } });
  } catch (err) { $('cvName').textContent = `Not saved: ${err.message}`; }
  e.target.value = '';
};
$('mainCv').onclick = () => useMainCv(store, here);
$('token').onchange = async (e) => {
  try {
    await saveToken(store, e.target.value);
    $('tokenStatus').textContent = 'Token saved.';
    showDaily();
  } catch (err) { $('tokenStatus').textContent = `Not saved: ${err.message}`; }
};

// ---- daily scan switch ----
let dailyRetry;
// n8n asks every hour. Two hours without a word: it is closed, or was never set up.
function dailyNote({ on, seen }) {
  if (!seen) return `${on ? 'On, but nothing runs it yet. ' : ''}Set it up with "npm run setup -- --daily"`;
  if (!on) return 'Off';
  return Date.now() - seen < 2 * 60 * 60_000 ? 'Runs once a day while "npm start" or your own n8n is open' : `On, but it has not run since ${new Date(seen).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`;
}
async function showDaily(on) {
  clearTimeout(dailyRetry);
  if ((await consent.answer('jobs')) !== true) {
    $('daily').checked = $('daily').disabled = false;
    // An older version may have turned it on, and only the server knows.
    const mayRun = (await store.get('n8nToken')).n8nToken && !(await consent.stopped('jobs'));
    $('dailyNote').textContent = mayRun ? 'Not allowed here. If it was on before, it still runs' : 'Asks you first';
    return;
  }
  $('daily').disabled = true;
  if (on !== undefined) $('dailyNote').textContent = 'Saving…';
  try {
    const scan = await dailyScan(server, on);
    $('daily').checked = scan.on;
    $('dailyNote').textContent = dailyNote(scan);
    $('daily').disabled = !scan.on && !scan.seen; // without a runner it could only be turned off
  } catch (e) {
    if (on !== undefined) $('daily').checked = !on;
    $('dailyNote').textContent = e.message;
    // The server may still be starting. Without a token, saving one tries again.
    if (!e.final) dailyRetry = setTimeout(showDaily, 10000);
  }
}
$('daily').onchange = async (e) => {
  const on = e.target.checked;
  e.target.disabled = true; // until it is saved, or the user is asked
  if ((await consent.answer('jobs')) !== true) e.target.checked = e.target.disabled = false;
  withConsent('jobs', () => showDaily(on));
};

// ---- profile ----
function addRow(list, values = {}) {
  const row = $(`${list}Row`).content.firstElementChild.cloneNode(true);
  for (const i of row.querySelectorAll('[data-key]')) i.type === 'checkbox' ? (i.checked = !!values[i.dataset.key]) : (i.value = values[i.dataset.key] ?? '');
  row.querySelector('button').onclick = () => row.remove();
  $(list).append(row);
  return row;
}
for (const list of ['jobs', 'education']) $(`${list}Add`).onclick = () => addRow(list).querySelector('input').focus();

async function fill() {
  $('fill').disabled = true;
  try { await fillPage(); } catch (e) { status(e.message); }
  $('fill').disabled = false;
}
$('fill').onclick = fill;

let savedProfile; // as this form was filled in
$('profile').onsubmit = async (e) => {
  e.preventDefault();
  const form = e.target;
  const profile = Object.fromEntries([...form.elements].filter((i) => i.name).map((i) => [i.name, i.type === 'checkbox' ? i.checked : i.value.trim()]));
  for (const list of ['jobs', 'education'])
    profile[list] = [...$(list).children].map((row) => Object.fromEntries([...row.querySelectorAll('[data-key]')].map((i) => [i.dataset.key, i.type === 'checkbox' ? i.checked : i.value.trim()])));
  try {
    await store.update('profile', (now) => {
      if (JSON.stringify(now ?? {}) !== savedProfile) throw new Error('it was changed in another window. Close this panel and open it again to see that, then make your change');
      return profile;
    });
    savedProfile = JSON.stringify(profile);
    $('profileNote').textContent = '';
  } catch (err) {
    $('profileNote').textContent = `Not saved: ${err.message}`;
    return;
  }
  showMe(profile);
  openPage();
  status('Profile saved.');
};

function showMe(p) {
  const first = p.preferredName || p.firstName;
  $('initials').textContent = [first, p.lastName].map((n) => n?.[0] ?? '').join('').toUpperCase();
  $('hello').textContent = [first, p.lastName].filter(Boolean).join(' ') || 'Add your profile';
  $('setupNote').hidden = !!p.email;
}

// What could not be read or encrypted when the panel opened.
function showTrouble() {
  const { damaged, plain } = problems;
  const named = (list) => list.map((name) => NAMES[name]).join(', ');
  const left = Object.entries(plain);
  $('trouble').hidden = !damaged.length && !left.length;
  $('dropDamaged').hidden = !damaged.length;
  $('troubleText').textContent = [
    damaged.length && `Damaged and cannot be read: ${named(damaged)}. Everything else still works.`,
    left.length && `Not encrypted yet: ${named(left.map(([name]) => name))} (${left[0][1]}). It is tried again when you next open the panel.`,
  ].filter(Boolean).join(' ');
}
$('dropDamaged').onclick = async () => {
  await store.dropDamaged();
  location.reload();
};

const { profile } = await load();
savedProfile = JSON.stringify(profile);
for (const i of $('profile').elements) if (i.name in profile) i.type === 'checkbox' ? (i.checked = profile[i.name]) : (i.value = profile[i.name]);
for (const list of ['jobs', 'education']) for (const row of profile[list] ?? []) addRow(list, row);
showMe(profile);
if (!profile.email && !problems.damaged.includes('profile')) openPage('setup');
showSaved();
$('token').value = (await store.get('n8nToken')).n8nToken ?? '';
showTrouble();
await showTab();
resume(server, showJob);
showDaily();
onConsent(async (name) => {
  if (name !== 'jobs') return;
  showDaily();
  // Jobs left running when the feature was turned off are picked up again.
  if (await consent.answer(name)) resume(server, showJob);
});
