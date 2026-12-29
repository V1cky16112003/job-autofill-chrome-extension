// Everything personal the extension keeps, encrypted on disk. Used in place of chrome.storage.local, with the same get and set.
// A random key encrypts each item under its own name; the passphrase only locks that key. While unlocked, the key is in
// chrome.storage.session, which Chrome keeps in memory. No DOM here, so it can be tested in Node.
const ROUNDS = 600_000; // OWASP's figure for PBKDF2-HMAC-SHA256
export const MIN_PASSPHRASE = 12;
export const NAMES = { profile: 'profile', cv: 'CV', saved: 'saved answers', jobs: 'job results', n8nToken: 'connection token' };

const toText = (bytes) => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};
const toBytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const utf8 = (text) => new TextEncoder().encode(text);
const random = (length) => crypto.getRandomValues(new Uint8Array(length));
const aesKey = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

// The name is part of the lock: an item copied under another name does not open.
async function seal(key, name, bytes) {
  const iv = random(12);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(name) }, key, bytes);
  return { sealed: 1, iv: toText(iv), data: toText(new Uint8Array(data)) };
}
const unseal = async (key, name, { iv, data }) =>
  new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: toBytes(iv), additionalData: utf8(name) }, key, toBytes(data)));

async function passphraseKey(passphrase, salt, iterations) {
  const typed = await crypto.subtle.importKey('raw', utf8(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  return aesKey(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, typed, 256));
}
async function makeVault(passphrase, raw, rounds) {
  const salt = random(16);
  return { v: 1, rounds, salt: toText(salt), key: await seal(await passphraseKey(passphrase, salt, rounds), 'vault', raw) };
}
async function openVault(passphrase, vault) {
  const key = await passphraseKey(passphrase, toBytes(vault.salt), vault.rounds);
  try { return await unseal(key, 'vault', vault.key); } catch { throw new Error('That passphrase is not right.'); }
}

/** What is wrong with a new passphrase, or ''. */
export function weakness(passphrase, again) {
  if (passphrase.length < MIN_PASSPHRASE) return `Use at least ${MIN_PASSPHRASE} characters. A few random words work well.`;
  if (new Set(passphrase).size < 5) return 'That is too easy to guess. A few random words work well.';
  return passphrase === again ? '' : 'The two do not match.';
}

export function createStore({ local, session, locks = navigator.locks, rounds = ROUNDS }) {
  const alone = (work) => locks.request('job-autofill-store', work);
  const isSealed = (value) => value?.sealed === 1;
  const damaged = new Set(); // could not be opened, so never written over
  const plain = new Map(); // from before encryption and not replaced yet, with the reason

  // Asked for each time: another window may have locked it.
  let cached = {};
  async function dataKey() {
    const { key } = await session.get('key');
    if (!key) throw new Error('Locked. Open the panel again and type your passphrase.');
    if (cached.text !== key) cached = { text: key, key: await aesKey(toBytes(key)) };
    return cached.key;
  }
  const encrypt = (key, name, value) => seal(key, name, utf8(JSON.stringify(value)));
  const decrypt = async (key, name, item) => JSON.parse(new TextDecoder().decode(await unseal(key, name, item)));

  async function replacePlain(key, name, value) {
    const same = async (item) => JSON.stringify(await decrypt(key, name, item)) === JSON.stringify(value);
    const item = await encrypt(key, name, value);
    if (!(await same(item))) throw new Error('it did not read back');
    try {
      await local.set({ [name]: item });
      if (!(await same((await local.get(name))[name]))) throw new Error('it did not read back');
    } catch (err) {
      await local.set({ [name]: value });
      throw err;
    }
  }

  /** Leaves out items that are missing or damaged. */
  async function read(names) {
    const found = {};
    for (const [name, value] of Object.entries(await local.get(names))) {
      if (!(name in NAMES)) continue;
      if (!isSealed(value)) { found[name] = value; continue; }
      const key = await dataKey(); // locked is an error, not an empty profile
      try {
        found[name] = await decrypt(key, name, value);
        damaged.delete(name); // replaced from another window
      } catch { damaged.add(name); }
    }
    return found;
  }

  // Chrome keeps the old values when a write fails.
  async function write(values) {
    const key = await dataKey();
    const items = {};
    for (const [name, value] of Object.entries(values)) {
      if (!(name in NAMES)) throw new Error(`Not a stored item: ${name}`);
      if (damaged.has(name)) throw new Error(`Your ${NAMES[name]} cannot be read, so nothing was saved over it. Delete the damaged data first.`);
      items[name] = await encrypt(key, name, value);
    }
    await local.set(items);
    for (const name of Object.keys(items)) plain.delete(name);
  }

  return {
    /** 'new' before a passphrase is chosen, then 'locked' or 'open'. */
    async state() {
      if (!(await local.get('vault')).vault) return 'new';
      return (await session.get('key')).key ? 'open' : 'locked';
    },

    create: (passphrase) => alone(async () => {
      if ((await local.get('vault')).vault) throw new Error('Another window has already set a passphrase. Close this panel and open it again.');
      const raw = random(32);
      const vault = await makeVault(passphrase, raw, rounds);
      await local.set({ vault });
      // Nothing is encrypted with a key that could not be opened again.
      if (toText(await openVault(passphrase, (await local.get('vault')).vault)) !== toText(raw)) throw new Error('The passphrase could not be saved.');
      await session.set({ key: toText(raw) });
    }),

    unlock: (passphrase) => alone(async () => {
      const { vault } = await local.get('vault');
      if (!vault) throw new Error('Everything was deleted in another window. Close this panel and open it again.');
      await session.set({ key: toText(await openVault(passphrase, vault)) });
    }),

    lock: () => session.remove('key'),

    changePassphrase: (old, next) => alone(async () => {
      const { vault } = await local.get('vault');
      await local.set({ vault: await makeVault(next, await openVault(old, vault), rounds) });
    }),

    /** Run after unlocking: encrypts what an older version left, and finds damaged items. */
    settle: () => alone(async () => {
      const key = await dataKey();
      damaged.clear();
      plain.clear();
      for (const [name, value] of Object.entries(await local.get(Object.keys(NAMES)))) {
        if (isSealed(value)) await decrypt(key, name, value).catch(() => damaged.add(name));
        else await replacePlain(key, name, value).catch((err) => plain.set(name, err.message));
      }
      return { damaged: [...damaged], plain: Object.fromEntries(plain) };
    }),

    get: read,
    set: (values) => alone(() => write(values)),
    /** Reads, changes and writes one item with no other window in between. Returns the new value. */
    update: (name, change) => alone(async () => {
      const next = change((await read(name))[name]);
      await write({ [name]: next });
      return next;
    }),

    /** The user's own choice to give up on what cannot be read. Tried once more: another window may have replaced it. */
    dropDamaged: () => alone(async () => {
      await read([...damaged]);
      await local.remove([...damaged]);
      damaged.clear();
    }),

    wipe: () => alone(async () => {
      await local.clear();
      await session.clear();
    }),
  };
}
