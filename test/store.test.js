import test from 'node:test';
import assert from 'node:assert/strict';
import { createConsent, LOCAL } from '../extension/consent.js';
import { createStore, NAMES, weakness } from '../extension/store.js';

const PASS = 'four random words here';
const DATA = {
  profile: { email: 'alex@example.com', address: '1 Secret Road', jobs: [{ title: 'Analyst' }] },
  cv: { name: 'Alex Morgan CV.pdf', base64: 'JVBERi0xLjQ='.repeat(20_000) },
  saved: { 'expected salary': ['55k-secret'] },
  jobs: { 'https://acme.example/jobs/42': { url: 'https://acme.example/jobs/42', id: 'a1' } },
  n8nToken: 't0k-secret',
};
const SECRETS = /alex@|Secret Road|Alex Morgan|JVBERi0x|55k-secret|acme\.example|t0k-secret/;

// chrome.storage: values are copied in and out. `hooks.set` may throw or change what is written.
function area(data = {}, hooks = {}) {
  const names = (keys) => (keys == null ? Object.keys(data) : [keys].flat());
  return {
    data,
    get: async (keys) => Object.fromEntries(names(keys).filter((k) => k in data).map((k) => [k, structuredClone(data[k])])),
    set: async (values) => { Object.assign(data, structuredClone(hooks.set ? hooks.set(values) : values)); },
    remove: async (keys) => { for (const k of [keys].flat()) delete data[k]; },
    clear: async () => { for (const k of Object.keys(data)) delete data[k]; },
  };
}
function lockManager() {
  let last = Promise.resolve();
  return { request: (name, work) => { const next = last.then(work); last = next.catch(() => {}); return next; } };
}
// Few rounds: the real number is checked on its own.
function setup(data, hooks) {
  const areas = { local: area(data, hooks), session: area(), locks: lockManager(), rounds: 10 };
  return { ...areas, store: createStore(areas), another: () => createStore(areas) };
}
async function opened(data = {}, hooks) {
  const s = setup(data, hooks);
  await s.store.create(PASS);
  return s;
}

test('what is stored cannot be read without the passphrase', async () => {
  const s = await opened();
  await s.store.set(DATA);
  assert.deepEqual(await s.store.get(Object.keys(NAMES)), DATA);
  assert.deepEqual(await s.store.get('n8nToken'), { n8nToken: DATA.n8nToken });
  assert.doesNotMatch(JSON.stringify(s.local.data), SECRETS);
  // Nor does storage hold the key or the passphrase.
  assert.ok(!JSON.stringify(s.local.data).includes(s.session.data.key));
  assert.ok(!JSON.stringify([s.local.data, s.session.data]).includes(PASS));
  // The same value never looks the same twice.
  const before = s.local.data.n8nToken.data;
  await s.store.set({ n8nToken: DATA.n8nToken });
  assert.notEqual(s.local.data.n8nToken.data, before);
});

test('locked: nothing is read or written, and only the right passphrase opens it', async () => {
  const s = await opened();
  assert.equal(await s.store.state(), 'open');
  await s.store.set(DATA);
  await s.store.lock();
  assert.equal(await s.store.state(), 'locked');
  await assert.rejects(s.store.get('profile'), /Locked/);
  await assert.rejects(s.store.set({ profile: {} }), /Locked/);
  for (const wrong of ['', 'wrong', `${PASS} `, PASS.toUpperCase()]) await assert.rejects(s.store.unlock(wrong), /not right/);
  assert.equal(await s.store.state(), 'locked');
  await s.store.unlock(PASS);
  assert.deepEqual(await s.store.get('profile'), { profile: DATA.profile });
});

test('a fresh install is new, and one accented letter typed two ways is the same passphrase', async () => {
  const s = setup();
  assert.equal(await s.store.state(), 'new');
  await s.store.create('caf\u00e9 random words');
  await s.store.lock();
  await s.store.unlock('cafe\u0301 random words');
});

test('the real number of rounds is used', async () => {
  const areas = { local: area(), session: area(), locks: lockManager() };
  await createStore(areas).create(PASS);
  assert.equal(areas.local.data.vault.rounds, 600_000);
});

test('changing the passphrase keeps the data and retires the old passphrase', async () => {
  const s = await opened();
  await s.store.set(DATA);
  await assert.rejects(s.store.changePassphrase('wrong', 'another good passphrase'), /not right/);
  await s.store.changePassphrase(PASS, 'another good passphrase');
  await s.store.lock();
  await assert.rejects(s.store.unlock(PASS), /not right/);
  await s.store.unlock('another good passphrase');
  assert.deepEqual(await s.store.get(Object.keys(NAMES)), DATA);
});

test('weak passphrases are refused', () => {
  assert.match(weakness('short', 'short'), /at least 12/);
  assert.match(weakness('aaaaaaaaaaaaaa', 'aaaaaaaaaaaaaa'), /too easy/);
  assert.match(weakness(PASS, 'other'), /do not match/);
  assert.equal(weakness(PASS, PASS), '');
});

test('an older install is encrypted in place, with nothing lost', async () => {
  const s = await opened(structuredClone(DATA));
  assert.deepEqual(await s.store.settle(), { damaged: [], plain: {} });
  assert.doesNotMatch(JSON.stringify(s.local.data), SECRETS);
  assert.deepEqual(await s.store.get(Object.keys(NAMES)), DATA);
  // Again changes nothing.
  const before = structuredClone(s.local.data);
  await s.store.settle();
  assert.deepEqual(s.local.data, before);
});

test('an upgrade cut off at any step loses nothing and is finished later', async () => {
  for (let step = 1; step <= Object.keys(DATA).length; step++) {
    let writes = 0;
    let dead = false;
    const s = await opened(structuredClone(DATA), { set: (values) => {
      if (!('vault' in values) && ++writes >= step) dead = true;
      if (dead) throw new Error('browser closed');
      return values;
    } });
    await s.store.settle();
    const later = createStore({ ...s, local: area(s.local.data) });
    await later.lock();
    await later.unlock(PASS);
    assert.deepEqual(await later.get(Object.keys(NAMES)), DATA, `step ${step}: the mix can be read`);
    assert.deepEqual(await later.settle(), { damaged: [], plain: {} });
    assert.doesNotMatch(JSON.stringify(s.local.data), SECRETS);
    assert.deepEqual(await later.get(Object.keys(NAMES)), DATA);
  }
});

test('an item that does not read back after encrypting is put back as it was, and named', async () => {
  const s = await opened(structuredClone(DATA), { set: (values) => (values.cv?.sealed ? { cv: { ...values.cv, data: 'AAAA' } } : values) });
  const { plain } = await s.store.settle();
  assert.deepEqual(Object.keys(plain), ['cv']);
  assert.deepEqual(s.local.data.cv, DATA.cv);
  assert.deepEqual(await s.store.get('cv'), { cv: DATA.cv });
  assert.doesNotMatch(JSON.stringify(s.local.data.profile), SECRETS);
});

test('a damaged or swapped item is named, left alone and does not stop the rest', async () => {
  const spoil = {
    changed: (d) => { d.cv.data = `${d.cv.data[0] === 'A' ? 'B' : 'A'}${d.cv.data.slice(1)}`; },
    emptied: (d) => { d.cv = { sealed: 1 }; },
    swapped: (d) => { d.cv = structuredClone(d.saved); },
  };
  for (const [name, change] of Object.entries(spoil)) {
    const s = await opened();
    await s.store.set(DATA);
    change(s.local.data);
    const { cv, ...rest } = DATA;
    assert.deepEqual((await s.store.settle()).damaged, ['cv'], name);
    assert.deepEqual(await s.store.get(Object.keys(NAMES)), rest);
    const before = structuredClone(s.local.data.cv);
    await assert.rejects(s.store.set({ cv }), /CV cannot be read, so nothing was saved over it/);
    assert.deepEqual(s.local.data.cv, before);
    // Another window gave up on it and saved a new one: this window must neither block nor delete that.
    const other = s.another();
    await other.settle();
    await other.dropDamaged();
    await other.set({ cv: { name: 'new.pdf' } });
    await s.store.dropDamaged();
    assert.deepEqual(await s.store.get('cv'), { cv: { name: 'new.pdf' } });
    await s.store.set({ cv });
    assert.deepEqual(await s.store.get('cv'), { cv });
  }
});

test('a write that fails keeps the old value and says so', async () => {
  let full = false;
  const s = await opened({}, { set: (values) => { if (full) throw new Error('QUOTA_BYTES exceeded'); return values; } });
  await s.store.set({ saved: DATA.saved });
  full = true;
  await assert.rejects(s.store.set({ saved: {} }), /QUOTA_BYTES/);
  assert.deepEqual(await s.store.get('saved'), { saved: DATA.saved });
});

test('two panels: one passphrase wins, and locking or changing in one counts in the other', async () => {
  const s = setup(structuredClone(DATA));
  const other = s.another();
  const results = await Promise.allSettled([s.store.create(PASS), other.create('a different passphrase')]);
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'rejected']);
  assert.match(results[1].reason.message, /Another window/);
  // One encrypts the old data while the other saves: the newer value stays.
  await Promise.all([s.store.settle(), other.set({ saved: { new: ['1'] } })]);
  assert.deepEqual(await s.store.get(['saved', 'profile']), { saved: { new: ['1'] }, profile: DATA.profile });
  // Both change the same item at once: neither change is lost.
  await Promise.all([1, 2, 3].flatMap((n) => [s.store, other].map((store, i) => store.update('saved', (now) => ({ ...now, [`${i}-${n}`]: ['x'] })))));
  assert.equal(Object.keys((await s.store.get('saved')).saved).length, 7);
  await other.lock();
  await assert.rejects(s.store.get('profile'), /Locked/);
});

test('delete everything leaves nothing, and starts as new', async () => {
  const s = await opened();
  await s.store.set(DATA);
  await s.store.wipe();
  assert.deepEqual([s.local.data, s.session.data], [{}, {}]);
  assert.equal(await s.store.state(), 'new');
  // Unlocking in one window while another deletes: no key is left for data nobody could open later.
  await s.store.create(PASS);
  await s.store.lock();
  const results = await Promise.allSettled([s.another().wipe(), s.store.unlock(PASS)]);
  assert.match(results[1].reason.message, /deleted in another window/);
  assert.deepEqual(s.session.data, {});
});

test('agreement: each feature is its own choice, and new wording asks again', async () => {
  const local = area();
  let access = [LOCAL.jobs];
  const consent = createConsent({ local, permissions: { contains: async ({ origins }) => origins.every((o) => access.includes(o)) } });
  assert.equal(await consent.answer('jobs'), undefined);
  await assert.rejects(consent.check('jobs'), (e) => e.final && /under Privacy/.test(e.message));
  await consent.record('jobs', true);
  await consent.check('jobs');
  await assert.rejects(consent.check('drafts'), /Turn on "Draft open questions"/);
  access = [];
  await assert.rejects(consent.check('jobs'), /Chrome no longer allows this/);
  access = [LOCAL.jobs];
  await consent.record('drafts', false);
  assert.equal(await consent.answer('drafts'), false);
  // Agreed to another text than the one shown now.
  local.data['agreed-jobs'].text = 0;
  assert.equal(await consent.answer('jobs'), undefined);
  await assert.rejects(consent.check('jobs'), /under Privacy/);
});
