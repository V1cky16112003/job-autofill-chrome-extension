import { createHmac } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

// The Chromium that Playwright installs, or the one CHROMIUM_PATH names.
export const browserOptions = process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' };
export const extension = path.resolve(import.meta.dirname, '../extension');
export const PASSPHRASE = 'four random words here';
export const tempDir = (name) => mkdtempSync(path.join(tmpdir(), `jobfill-${name}-`));

/** Stands in for the server's proof that it knows the token. Nothing for any other address. */
export function hello(url, token = 't0k') {
  const { pathname, searchParams } = new URL(url);
  return pathname === '/hello' ? { proof: createHmac('sha256', token).update(searchParams.get('nonce')).digest('hex') } : undefined;
}

/** A Chrome profile with the extension loaded, and the address of its panel. */
export async function launch({ dir = tempDir('profile'), ext = extension, ...options } = {}) {
  const ctx = await chromium.launchPersistentContext(dir, {
    ...browserOptions, headless: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
    ...(process.env.PANEL_SHOTS && { deviceScaleFactor: 2 }), ...options,
  });
  const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  return { ctx, dir, panelUrl: `chrome-extension://${new URL(worker.url()).host}/panel.html` };
}

/** A copy of the extension that already has the addresses on this computer: a test cannot press Chrome's own question. */
export function withLocalAccess(ext = extension) {
  const copy = tempDir('ext');
  cpSync(ext, copy, { recursive: true });
  const file = path.join(copy, 'manifest.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  manifest.host_permissions.push(...manifest.optional_host_permissions.splice(1));
  writeFileSync(file, JSON.stringify(manifest));
  return copy;
}

/** Stands in for Chrome's permission question on a panel page. `answer` is what the user presses; the page keeps what was asked and given. */
export const fakePermissions = (panel, answer = true) => panel.addInitScript((yes) => {
  const always = chrome.runtime.getManifest().host_permissions;
  const read = () => JSON.parse(localStorage.given ?? '[]');
  const covers = (given, origin) => given === origin || (given === 'https://jobs.lever.co/*' && origin === given);
  globalThis.asked = [];
  chrome.permissions.contains = async ({ origins }) => origins.every((o) => [...always, ...read()].some((g) => covers(g, o)));
  chrome.permissions.request = async ({ origins }) => {
    asked.push(origins);
    const ok = localStorage.refuse ? false : yes;
    if (ok) localStorage.given = JSON.stringify([...new Set([...read(), ...origins.filter((o) => !always.includes(o))])]);
    return ok;
  };
  chrome.permissions.getAll = async () => ({ origins: [...always, ...read()] });
  chrome.permissions.remove = async ({ origins }) => {
    if (origins.some((o) => always.includes(o))) throw new Error('You cannot remove required permissions.');
    localStorage.given = JSON.stringify(read().filter((o) => !origins.includes(o)));
    return true;
  };
}, answer);

/** First run: agree and choose the passphrase, as a person would. */
export async function firstRun(panel) {
  await panel.click('#welcome .main');
  await panel.fill('#choose [name=first]', PASSPHRASE);
  await panel.fill('#choose [name=again]', PASSPHRASE);
  await panel.click('#choose .main');
  await panel.waitForSelector('body:not(.gated)');
}

/** Saves data through the extension's own store, once it is open. */
export const save = (panel, values) => panel.evaluate(async (v) => (await import('./gate.js')).store.set(v), values);
export const read = (panel, names) => panel.evaluate(async (n) => (await import('./gate.js')).store.get(n), names);
/** Turns an AI feature on without the notice. */
export const agree = (panel, ...names) => panel.evaluate(async (list) => {
  const { consent } = await import('./gate.js');
  const { LOCAL } = await import('./consent.js');
  for (const name of list) await consent.record(name, true);
  await chrome.permissions.request({ origins: [LOCAL] });
}, names);

/** Closes the browser, waiting for it to write its files, and opens the same profile again. */
export async function relaunch({ ctx, dir }, options) {
  await ctx.close();
  return launch({ dir, ...options });
}
