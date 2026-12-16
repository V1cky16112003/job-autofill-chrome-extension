# Job search with n8n and the extension

Status: draft, waiting for approval.

## Why

The first time the PC or Mac is used each day, email the roles that score 3.5 or higher, with links. On a job posting, one click in the extension reads the advert and scores it; at 3.5 or higher a second button makes a tailored CV ready to autofill. Works on both machines with one shared history.

Built in two stages: the daily email first, then the extension button.

## Goals and limits

- Goals: one daily email, no role scored or emailed twice, score and CV from the extension, Windows and macOS.
- Not included: CVs for the daily email's roles until you click on one; other changes to form filling.
- Never: apply, submit, or contact an employer. Never use `--dangerously-skip-permissions`.
- Failure to avoid: a silent stop. If a run fails, an email says so.

## Approaches

| Approach | Trade-off |
|---|---|
| Local server in this repo | Least new software, but every connection (email, schedule) is hand-written |
| **n8n on each machine (chosen)** | Ready-made triggers, email and run history; one more program to run |
| Hosted service | For many users; needs accounts and a rebuild |

Sharing data: **private GitHub repo (chosen)**, over a cloud-synced folder (conflicting copies) or a PC-only run (PC must be on).

## Design

n8n does the triggers and the email. One Node script, `pipeline/run.mjs` in this repo, does the work, so the logic is the same on both systems and can be tested.

### Triggers

1. n8n starting (log-in: Task Scheduler on Windows, launchd on macOS).
2. Every hour, for a machine that only woke from sleep.
3. The extension's **Analyse job** button.

1 and 2 do nothing if today's run already happened on either machine.

### Daily run

1. `git pull` the data repo.
2. Claim today: write the date and machine name, commit, push. If the push is rejected, pull and stop if the other machine claimed it. This is the lock.
3. `node scan.mjs`.
4. Pick up to 10 of the roles this design's scans have found and not yet scored. The existing inbox backlog is left alone. Choose with career-ops' ranking (`rank-pipeline.mjs`) if it can be limited to those rows, otherwise newest first. The rest wait.
5. Score them one at a time with `claude -p` running `/career-ops oferta`. After each role, merge the tracker, commit and push.
6. Email the roles at 3.5 or higher: company, title, score, one-line verdict, link. If there are none, send a one-line "nothing today" email, so a quiet day differs from a broken one.

The email arrives when scoring finishes, not at log-in. Ten roles may take one to three hours (not yet measured). A claim with no progress push for an hour has expired: the other machine, or the same one after waking, takes over and continues with what is left.

A posting career-ops declines to score (closed, unreadable, agency, blacklisted: its `needs_confirmation` result) is recorded as skipped with the reason, not as a failure.

### From the extension

**Analyse job**:

1. The panel reads the advert with the existing `jobText()` and sends it with the page link to an n8n webhook, which replies at once with a job id.
2. n8n runs `run.mjs`, which scores with `oferta`. The advert's own text is used, so LinkedIn does not need fetching.
3. The panel asks for status until done. The job continues if the panel is closed.
4. It shows score, verdict and any skill gaps. At 3.5 or higher it then shows a **Customise CV** button.

**Customise CV**:

1. `run.mjs` runs `/career-ops pdf`, telling it to go ahead despite career-ops' 4.0 advice.
2. The CV arrives as the **active CV**, named after the company and role, with a button to open it and one to go back to your main CV. Your main CV is never overwritten.
3. **Fill this page** uses the active CV. It stays active when you move from the posting to the application form on another site, so the panel shows which CV it is above the Fill button.

Below 3.5 you get the score and no button. A link already scored is not scored again: it shows the saved score, with the button or the existing CV. If career-ops declines to score, the panel says why. A click does not count towards the daily limit and runs next, after any role being scored. Scoring and making the CV each take minutes (not yet measured). The daily email needs no extension.

### Data repo

A new private GitHub repo holds career-ops' user files. The list comes from the User Layer table in career-ops' `DATA_CONTRACT.md` (including `voice-dna.md`, `writing-samples/`, `article-digest.md` and `batch/tracker-additions/`). Each machine points `CAREER_OPS_DATA_DIR` at its clone. career-ops itself is not edited.

- One-time step: merge the PC's and Mac's existing files. Back both up first.
- The custom CV template is in career-ops' `templates/`, outside the data folder. Both machines need a copy, and a way to build the PDF (`tectonic` for LaTeX).
- A merge conflict stops the run and is emailed. Nothing is force-pushed.
- shortcut: manual runs on both machines at the same moment can give two reports the same number. Fix only if it happens.

### Safety

- Advert text and links are untrusted. n8n writes form input to a file, and the command it runs is fixed apart from an id n8n generates. No form value goes into a command string.
- `run.mjs` passes `claude -p` its allowed tools on the command line, so both machines behave the same whatever their local settings.
- n8n listens on 127.0.0.1 only. The webhooks require a secret token, pasted into the extension once, so a website you visit cannot start a run or read your CV. It needs the Execute Command and file-writing nodes unblocked.
- Email goes to your own address through n8n's email node with a Gmail app password, entered once on each machine. The password stays in n8n, never in either repo.

## Each machine needs

Node 24+, n8n, Claude Code signed in, career-ops, this repo, Git access to the data repo, the imported workflow, a Gmail app password, `tectonic`, the extension with the token, the log-in start entry.

The n8n workflow is exported as JSON and committed to this repo, so the two machines do not drift apart.

## Tests

`run.mjs` tested with a fake `claude`: the daily claim and its expiry, the daily limit, the 3.5 cut-off, no rescoring, a skipped posting and a failed evaluation. Extension tests use a fake n8n: status while running, the active CV filled into a form, and the switch back to the main CV.

## To prove first

1. One real background `oferta` run, with the exact tool flags, finishes without permission prompts and writes its report. Then the same for `pdf`, producing a one-page PDF. Time both. If this fails, the design changes.
2. n8n's "instance started" trigger works as expected. If not, the hourly check covers it.

## Left to the builder

File layout inside `pipeline/`, email wording, how progress is recorded.
