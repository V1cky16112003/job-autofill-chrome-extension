# Daily job search with n8n (part 1 of 2)

Status: draft, waiting for approval.

## Why

The first time the PC or Mac is used each day, email the roles that score 3.5 or higher, with links. A posting found by hand can be scored the same way. Works on both machines with one shared history.

Part 2 (separate design): the extension shows the score, makes the tailored CV and fills the form.

## Goals and limits

- Goals: one daily email, no role scored or emailed twice, manual scoring, Windows and macOS.
- Not in this part: tailored CVs, form filling, extension changes.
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
3. An n8n form: a link, plus optional pasted advert text.

1 and 2 do nothing if today's run already happened on either machine.

### Daily run

1. `git pull` the data repo.
2. Claim today: write the date and machine name, commit, push. If the push is rejected, pull and stop if the other machine claimed it. This is the lock.
3. `node scan.mjs`.
4. Take newly found roles, up to 10 a day. The rest wait for the next day.
5. Score them one at a time with `claude -p` running `/career-ops oferta`.
6. Merge the tracker, commit, push.
7. Email the roles at 3.5 or higher: company, title, score, one-line verdict, link. No email if there are none, unless something failed.

Progress is saved after each role, so a shutdown loses at most one.

### Manual run

Same scoring and saving, without the daily claim or the limit. The result is emailed whatever the score. A link already scored returns the saved result. If the advert cannot be read, the email asks for the text to be pasted into the form. LinkedIn links will often need this.

### Data repo

A new private GitHub repo holds career-ops' user files: `cv.md`, `config/`, `portals.yml`, `data/`, `reports/`, `jds/`, `output/`, `modes/_profile.md`, `modes/_custom.md`, `interview-prep/`. Each machine points `CAREER_OPS_DATA_DIR` at its clone. career-ops itself is not edited.

- One-time step: merge the PC's and Mac's existing files. Back both up first.
- The custom CV template is in career-ops' `templates/`, outside the data folder. Both machines need a copy (matters in part 2).
- A merge conflict stops the run and is emailed. Nothing is force-pushed.
- shortcut: manual runs on both machines at the same moment can give two reports the same number. Fix only if it happens.

### Safety

- Advert text and links are untrusted: passed as files or arguments, never built into a shell command.
- `claude -p` gets only the tools an evaluation needs.
- n8n listens on 127.0.0.1 only. It needs the Execute Command node, which it blocks by default.
- Email goes to your own address through n8n's Gmail node, signed in once on each machine.

## Each machine needs

Node 24+, n8n, Claude Code signed in, career-ops, Git access to the data repo, the log-in start entry.

## Tests

`run.mjs` tested with a fake `claude`: the daily claim, the daily limit, the 3.5 cut-off, no rescoring, and a failed evaluation.

## To prove first

1. One real background `oferta` run finishes without permission prompts, writes its report, and how long it takes. If this fails, the design changes.
2. n8n's "instance started" trigger works as expected. If not, the hourly check covers it.

## Left to the builder

File layout inside `pipeline/`, email wording, how progress is recorded.
