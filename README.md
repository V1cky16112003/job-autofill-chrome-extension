# Job Autofill

A Chrome extension that fills job application forms from your profile. You check the form and press Submit yourself.

Supported: Greenhouse, Lever, Ashby and Workday. Other sites use a generic scanner, and Chrome asks for permission per site.

## Set up

1. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select the `extension` folder.
2. Click the extension icon. Read what it keeps and sends, press **I agree**, and choose a passphrase of at least 12 characters. **Nobody can recover it.** You type it once each time Chrome starts, and after an update.
3. Fill in **My profile** and save. Later, open it from your name at the top. Add your CV as a PDF under **My original CV**.
4. Open an application form and press **Fill this page**.

This works without AI. Anything it cannot answer is listed under "Needs you"; answers you give there are remembered for that exact question.

### Workday

Sign in or create the account yourself, choose **Apply Manually**, and press Fill on each step. Press **Save and Continue** yourself.
Fill in your work history, education and skills in **My profile**: "My Experience" comes from there. Skills must match Workday's own names, such as "Microsoft Excel".

Workday support follows published notes and a mock page. It has not been run on a signed-in application yet.

## AI drafts (optional)

Open questions can be drafted by Claude through a small backend on your computer.

    npm install
    go install github.com/anthropics/anthropic-cli/v2/cmd/ant@latest   # once
    ant auth login      # or set ANTHROPIC_API_KEY
    npm start

The first start makes a token in `~/.job-pipeline/token`. Paste it once in the panel, under **Settings**, **Connection**. Then press **Draft open questions with Claude** after a Fill, or turn it on under **Privacy**. Chrome asks you to allow `127.0.0.1`, which is this computer. API use is billed to your Claude Console account.

A draft request holds the open questions, your work history, education, skills, links and CV, and the text of the page outside the form, which is usually the advert. Your address and phone number are sent only if your CV has them.

## Analyse job and Customise CV (optional)

**Analyse job** reads the advert on the open page and scores it with career-ops. At 3.5 or higher, **Customise CV** makes a CV for that role. **Fill this page** then uses it until you press **Use my original CV**. Save that one under **My original CV**; Fill uses it for every job without a customised CV.

You need [Node 24](https://nodejs.org), [Git](https://git-scm.com) and [Claude Code](https://code.claude.com/docs/en/setup), signed in. Then:

    npm install
    npm run setup
    npm start

Setup says what it will download and waits for your yes. Keep the `npm start` window open while you use the buttons. `npm run doctor` says what works and how to fix what does not. Its output holds no personal details, so you can paste it into an issue. More in [pipeline/SETUP.md](pipeline/SETUP.md).

The first press shows what is sent and asks you to allow it, and Chrome asks to allow `127.0.0.1`, which is this computer. The advert, your CV and your career-ops profile go to Claude under your own Claude Code account.

An advert is written by a stranger, so Claude works behind a fence: no shell, no web page fetching, no plugins or connectors, and no access to keys, `.git`, your `documents/` folder or your contacts. For a score it can search the web and write in one temporary folder; for a CV it can only read. The scripts that save the report and build the PDF are run by this app, not by Claude. This lowers the risk of a hostile advert. It does not remove it: a CV keeps only links that are in your own files, but Claude can still read your career-ops files, and a web search for a score is sent to a search engine. A setting that is off by default runs your own career-ops commands without the fence; [pipeline/SETUP.md](pipeline/SETUP.md) explains its risk.

Job files in `~/.job-pipeline/spool` are deleted once they are 7 days old, the next time a job or a daily scan runs. The reports, CVs, adverts (`jds/`) and job records (`pipeline-state/`) in your career-ops data folder stay until you delete them.

### Daily scan (optional)

`npm run setup -- --daily` adds a scan that looks for new jobs once a day and emails you the good ones. It runs on a locked-down copy of [n8n](https://n8n.io), which has its own [licence](https://docs.n8n.io/sustainable-use-license), free for personal use.

**Daily job scan** under Settings turns the scan and its email on or off. It is off until you turn it on, because each scored job uses your Claude plan. `npm start` must be running to change it. The choice is kept on this computer. Switching off lets a scan or score already in progress finish, then stops. Switching on takes effect within the hour, or at the next `npm start`.

## Rules it follows

- It never submits, never ticks legal agreements and never replaces text already in a field.
- It skips boxes you cannot see (see-through, off the page, cut off or tiny), so a page cannot collect your details with hidden ones. A page can still disguise a box in other ways, such as covering it or matching its colours. On a page that cannot scroll, close the pop-up first and press Fill again. The list under **Filled** names every box it filled.
- Questions it recognises as personal, such as visas, pay, health and diversity, never go to the AI. They use your saved answer or stay blank. It knows many wordings, not every one: check what a draft says.
- Nothing goes to Claude or the server on your computer until you allow that feature. Drafts, and job scores with CVs, are separate choices you can turn off under **Privacy**.
- Job sites may upload your CV, or save typed answers as a draft, as soon as fields are filled and before you submit.

## Your data

Your profile, CV, saved answers, job results and connection token are encrypted in this Chrome profile (AES-256-GCM; the key is locked with your passphrase through PBKDF2-SHA256, 600,000 rounds). The extension has no accounts, ads or tracking, and its makers receive nothing. It reads the address of the open tab to show the right job, and saves the address and title only for jobs you analyse or use a custom CV for. It reads the page itself when you press **Fill**, **Analyse job** or **Customise CV**.

Under **Privacy** you can lock the panel, change the passphrase, or delete everything the extension holds, with the site permissions you gave it. Deleting does not touch your career-ops files, `~/.job-pipeline`, an n8n of your own, or anything already sent to a job site or Claude.

What encryption does not do:

- It does not protect against malware, or someone using your computer, while the panel is unlocked.
- Someone who copies your Chrome files can guess a weak passphrase. A few random words are hard to guess.
- If you used a version without encryption, old copies can stay in Chrome's files until Chrome cleans them up. To clear them now, note down your profile, then remove the extension and add it again.
- Changing the passphrase does not change the key it locks. Someone with an older copy of your Chrome files and the old passphrase can still read newer copies. If that may have happened, delete everything and start again.
- An older version cannot read the encrypted data.

## Files

| File | Job |
|---|---|
| `extension/engine.js` | Reads and fills the form on the page |
| `extension/match.js` | Decides where each answer comes from |
| `extension/panel.js` | Side panel |
| `extension/gate.js` | Agreement, passphrase and the Privacy page |
| `extension/store.js` | Encrypts what is stored |
| `extension/consent.js` | What you allowed, checked before every request to this computer |
| `extension/ui.js` | Pages of the panel |
| `extension/glass.js` | Glass effect on the floating controls |
| `extension/fonts/` | Inter, under the SIL Open Font License |
| `extension/job.js` | Talks to the server for the job buttons |
| `server/server.js` | The server on your computer: drafts, and starts jobs |
| `pipeline/` | Scores jobs and makes CVs with career-ops and Claude Code |
| `scripts/` | Setup, start and doctor |

## Tests

    npx playwright install chromium
    npm test
    node test/live.mjs <application form URL> ...
    node test/fence.live.mjs

The first live test uses made-up details and blocks every request that could send data to the site. The second orders the real Claude to break out of its fence and checks that it cannot; it uses a little of your Claude plan.

The other tests use stand-ins for career-ops, Claude Code and n8n. Set `CAREER_OPS_DIR` to test against a real career-ops, and `CHROMIUM_PATH` to use a browser you already have.

## Licence

MIT, see [LICENSE](LICENSE). The bundled Inter font keeps its own licence, the SIL Open Font License, in `extension/fonts/LICENSE.txt`.
