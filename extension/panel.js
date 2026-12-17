import { norm, resolve, checkAnswer, isConsent, matchEntries, wrongCountry } from './match.js';
import { activeCv, analyseJob, cvNote, resume, saveToken, submit, useCustomCv, useMainCv } from './job.js';

const $ = (id) => document.getElementById(id);
const status = (t) => ($('status').textContent = t);
const load = async () => ({ profile: {}, saved: {}, cv: null, ...(await chrome.storage.local.get(['profile', 'saved', 'cv', 'tailoredCv'])) });
const make = (tag, props, ...kids) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
};

// ---- talking to the page ----
let tabId;
const run = (target, func, ...args) => chrome.scripting.executeScript({ target: { tabId, ...target }, func, args });

const activeTab = async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];

async function connect() {
  const tab = await activeTab();
  if (!/^https:/.test(tab?.url ?? '')) throw new Error('Open a job application page first.');
  const origins = [`${new URL(tab.url).origin}/*`];
  if (!(await chrome.permissions.contains({ origins })) && !(await chrome.permissions.request({ origins })))
    throw new Error('I need permission for this site to fill its form.');
  tabId = tab.id;
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['engine.js'] });
  return tab;
}

async function askAi(fields, profile, cv) {
  // An embedded form has the questions; the page around it has the advert.
  const texts = await run({ frameIds: [...new Set([0, fields[0].frameId])] }, () => jobFill.jobText());
  const jobText = texts.map((t) => t.result ?? '').join('\n\n');
  const { useAi, ...facts } = profile;
  const questions = fields.map((f, i) => ({
    id: String(i), question: f.label, help: f.help, type: f.type, multiple: f.multiple,
    // Huge lists (every university) cost too much to send; the page still checks the match.
    ...(f.options.length && f.options.length <= 300 && { options: f.options }),
  }));
  let res;
  try {
    res = await fetch('http://127.0.0.1:8787/answers', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questions, jobText, profile: facts, cv: cv?.base64 }),
    });
  } catch {
    throw new Error('The backend is not running. Start it with "npm run server".');
  }
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return new Map(body.answers.map((a) => [fields[Number(a.id)], a.values]));
}

async function write(fields, cv) {
  for (const frameId of new Set(fields.map((f) => f.frameId))) {
    const here = fields.filter((f) => f.frameId === frameId);
    const [{ result }] = await run({ frameIds: [frameId] }, (a, c) => jobFill.fill(a, c), here.map(({ id, values }) => ({ id, values })), cv);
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
    $('setup').open = true;
    return status('Add your profile below first.');
  }
  $('results').replaceChildren();
  status('Reading the form…');
  const cv = activeCv(data, (await connect()).url);
  // A company page often embeds the real form. Then ignore the page's own search and newsletter boxes.
  const all = await run({ allFrames: true }, () => globalThis.jobFill?.known);
  const known = all.filter((f) => f.result);
  const frameIds = (known.length ? known : all.filter((f) => f.result === false)).map((f) => f.frameId);
  const ask = async (func) => (await run({ frameIds }, func)).some((f) => f.result);
  if (await ask(() => jobFill.signIn())) return status('Sign in or create your account on this page first. Then press Fill on each step.');
  const scan = async () => (await run({ frameIds }, () => jobFill.scan())).flatMap(({ frameId, result }) => (result ?? []).map((f) => ({ ...f, frameId })));
  const steps = await ask(() => jobFill.steps);
  let problem = '';
  let fields = await scan();
  const more = steps ? Object.entries(matchEntries(fields, data.profile)) : [];
  if (more.length) {
    for (const [kind, count] of more) await run({ frameIds }, (k, n) => jobFill.addEntries(k, n), kind, count);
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

  if (unknown.length && data.profile.useAi) {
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
  status(`${fields.filter((f) => f.done).length} of ${fields.length} fields filled. ${steps ? 'Check them, press Save and Continue yourself, then press Fill again on the next step.' : 'Check them, then submit yourself.'}${note}${problem}`);
}

// ---- results ----
const jump = (f) => make('button', { className: 'jump', type: 'button', onclick: () => run({ frameIds: [f.frameId] }, (id) => jobFill.focus(id), f.id) }, [f.label || 'Unlabelled field', f.item?.title ?? f.item?.school].filter(Boolean).join(' · '));

function answerForm(f) {
  const listed = f.options.length > 0 && !f.multiple;
  const input = listed ? make('select', {}, make('option', { value: '' }, 'Choose…'), ...f.options.map((o) => make('option', {}, o))) : make('input', {});
  input.required = true;
  input.setAttribute('aria-label', `Answer: ${f.label}`);
  return make('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      f.values = [input.value];
      await write([f], null);
      if (!f.done) return status(f.reason);
      const { saved } = await load();
      await chrome.storage.local.set({ saved: { ...saved, [norm(f.label)]: f.values } });
      f.source = 'saved';
      e.target.closest('li').replaceChildren(jump(f), make('small', {}, 'Filled and remembered for this exact question'));
      showSaved();
    },
  }, input, make('button', {}, 'Fill and save'));
}

function show(fields) {
  const missed = fields.filter((f) => !f.done).sort((a, b) => b.required - a.required);
  const done = fields.filter((f) => f.done);
  const canAnswer = (f) => f.type !== 'file' && !f.multiple && !f.entry && f.type !== 'date' && f.label && !isConsent(f);
  const section = (title, list, row) => (list.length ? [make('h2', {}, `${title} (${list.length})`), make('ul', {}, ...list.map((f) => make('li', {}, ...row(f))))] : []);
  $('results').replaceChildren(
    ...section('Needs you', missed, (f) => [jump(f), make('small', {}, `${f.required ? 'Required. ' : ''}${f.reason}`), ...(canAnswer(f) ? [answerForm(f)] : [])]),
    ...section('Filled', done, (f) => [jump(f), make('small', {}, `From: ${f.source}`)]),
  );
}

async function showSaved() {
  const { saved } = await load();
  $('saved').replaceChildren(
    ...(Object.keys(saved).length ? [] : [make('li', {}, 'None yet. Answer a question under "Needs you" to save it.')]),
    ...Object.entries(saved).map(([q, v]) => make('li', {}, q, make('small', {}, v.join(', ')), make('button', {
      onclick: async () => {
        const now = (await load()).saved;
        delete now[q];
        await chrome.storage.local.set({ saved: now });
        showSaved();
      },
    }, 'Delete'))),
  );
}

// ---- this job ----
const n8n = { fetch: (...a) => fetch(...a), storage: chrome.storage.local };
let shown; // the job on screen, which need not be the current tab's
function showJob(v, job) {
  shown = job;
  $('jobStatus').textContent = v.line;
  const r = v.role;
  $('role').replaceChildren(
    ...(r ? [make('h2', {}, `${r.company}, ${r.title}`), make('p', {}, `Score ${r.score} of 5. ${r.verdict}`)] : []),
    ...(r?.gaps.length ? [make('ul', {}, ...r.gaps.map((g) => make('li', {}, `Gap: ${g}`)))] : []),
    ...(v.warning ? [make('p', {}, v.warning)] : []),
  );
  $('customise').hidden = !v.showCustomise;
  $('analyse').disabled = $('customise').disabled = v.busy;
}

$('analyse').onclick = () => {
  $('analyse').disabled = $('customise').disabled = true;
  analyseJob(n8n, {
    connect,
    main: async () => (await run({ frameIds: [0] }, () => ({ selection: String(getSelection()), title: document.title, body: document.body.innerText })))[0].result,
    frames: async () => (await run({ allFrames: true }, () => jobFill.jobText())).map((t) => t.result ?? ''),
  }, showJob);
};
$('customise').onclick = () => submit(n8n, { action: 'cv', url: shown.url, jobText: shown.jobText, label: shown.label, role: shown.role }, showJob);

async function showCv() {
  const data = await load();
  const { tailoredCv, cv } = data;
  const custom = !!tailoredCv && activeCv(data, (await activeTab())?.url) === tailoredCv;
  $('usingCv').hidden = !tailoredCv;
  $('usingName').textContent = custom ? tailoredCv.name : cv ? `${cv.name} (your main CV)` : 'none saved';
  $('openCv').hidden = $('mainCv').hidden = !custom;
  $('customCv').hidden = custom;
  $('customCv').textContent = `Use the custom CV for ${tailoredCv?.company || 'the analysed job'}`;
}
chrome.storage.onChanged.addListener((changes) => (changes.tailoredCv || changes.cv) && showCv());
chrome.tabs.onActivated.addListener(() => showCv());
chrome.tabs.onUpdated.addListener((id, changes) => changes.url && showCv());
$('customCv').onclick = async () => useCustomCv(chrome.storage.local, (await activeTab())?.url);
$('openCv').onclick = async () => {
  const { tailoredCv } = await load();
  const bytes = Uint8Array.from(atob(tailoredCv.base64), (c) => c.charCodeAt(0));
  chrome.tabs.create({ url: URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })) });
};
$('mainCv').onclick = () => useMainCv(chrome.storage.local);
$('token').onchange = async (e) => {
  await saveToken(chrome.storage.local, e.target.value);
  $('jobStatus').textContent = 'Token saved.';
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

$('fill').onclick = async () => {
  $('fill').disabled = true;
  try { await fillPage(); } catch (e) { status(e.message); }
  $('fill').disabled = false;
};

$('profile').onsubmit = async (e) => {
  e.preventDefault();
  const form = e.target;
  const profile = Object.fromEntries([...form.elements].filter((i) => i.name).map((i) => [i.name, i.type === 'checkbox' ? i.checked : i.value.trim()]));
  for (const list of ['jobs', 'education'])
    profile[list] = [...$(list).children].map((row) => Object.fromEntries([...row.querySelectorAll('[data-key]')].map((i) => [i.dataset.key, i.type === 'checkbox' ? i.checked : i.value.trim()])));
  const update = { profile };
  const file = $('cv').files[0];
  if (file) {
    if (file.size > 10 * 1024 * 1024) return status('That CV is over 10 MB.');
    const url = await new Promise((ok, no) => Object.assign(new FileReader(), { onload() { ok(this.result); }, onerror: no }).readAsDataURL(file));
    update.cv = { name: file.name, base64: url.split(',')[1] };
    $('cvName').textContent = `Saved CV: ${file.name}`;
  }
  await chrome.storage.local.set(update);
  $('setup').open = false;
  status('Profile saved.');
};

const { profile, cv } = await load();
for (const i of $('profile').elements) if (i.name in profile) i.type === 'checkbox' ? (i.checked = profile[i.name]) : (i.value = profile[i.name]);
for (const list of ['jobs', 'education']) for (const row of profile[list] ?? []) addRow(list, row);
if (cv) $('cvName').textContent = `Saved CV: ${cv.name}`;
$('setup').open = !profile.email;
showSaved();
showCv();
$('token').value = (await chrome.storage.local.get('n8nToken')).n8nToken ?? '';
resume(n8n, showJob);
