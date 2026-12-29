// What the user agreed to. No DOM here.
import { final, SERVER } from './job.js';

export const LOCAL = `${SERVER}/*`; // the one address on this computer; every AI feature needs it
export const TITLES = { drafts: 'Draft open questions', jobs: 'Analyse job and Customise CV' };
// Raise a number when its text in panel.html changes what it asks for: everyone is then asked again.
const TEXT = { basics: 1, drafts: 1, jobs: 2 };

export function createConsent({ local, permissions }) {
  const slot = (name) => `agreed-${name}`; // one each, so two windows cannot undo each other
  /** true, false for "Not now", or undefined when not asked about this text yet. */
  async function answer(name) {
    const saved = (await local.get(slot(name)))[slot(name)];
    return saved?.text === TEXT[name] ? saved.yes : undefined;
  }
  return {
    answer,
    /** `stopped`: the server confirmed that nothing of this feature runs any more. */
    record: (name, yes, stopped = false) => local.set({ [slot(name)]: { yes, stopped, text: TEXT[name], on: new Date().toISOString().slice(0, 10) } }),
    stopped: async (name) => !!(await local.get(slot(name)))[slot(name)]?.stopped,
    /** Every request to this computer passes here first. */
    async check(name) {
      if ((await answer(name)) !== true) throw final(`Turn on "${TITLES[name]}" under Privacy first.`);
      if (!(await permissions.contains({ origins: [LOCAL] }))) throw final(`Chrome no longer allows this. Turn "${TITLES[name]}" off and on again under Privacy.`);
    },
  };
}
