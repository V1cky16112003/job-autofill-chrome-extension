# Job scores, CVs and the daily scan

**Fill this page** needs none of this. **Analyse job**, **Customise CV** and the daily scan do.

Checked with real Claude Code, stock career-ops 2.0.0 and n8n 2.50.20 on Linux. Windows and macOS run the automated tests, but nobody has done the whole setup there yet. If something goes wrong, run `npm run doctor` and put what it prints in an issue: it holds no personal details.

`~` means your home folder.

## Set up

You need [Node 24](https://nodejs.org), [Git](https://git-scm.com) and [Claude Code](https://code.claude.com/docs/en/setup) 2.1.348 or newer, signed in with `claude auth login`. On Windows, install Claude Code with its own installer: the npm version does not work here.

    npm install
    npm run setup
    npm start

`npm run setup` first says what it will download and where it goes, and waits for your yes. Then it:

1. downloads career-ops into `~/career-ops`, or uses the one you have;
2. tests, on made-up files, that Claude Code cannot leave its folders. This uses a little of your Claude plan. If the test fails, the job buttons stay off;
3. makes a token in `~/.job-pipeline/token` and saves the settings in `~/.job-pipeline/config.json`.

After that, open a terminal in the career-ops folder and run `claude` once. It asks for your CV and goals. In the panel, paste the token under **Settings**, **Connection**.

Keep the `npm start` window open while you use the buttons. Closing it also ends jobs in progress.

You can run setup again at any time. It keeps your settings and adds what is missing. Do so after updating Claude Code: the test runs once for each version.

## Daily scan (optional)

    npm run setup -- --daily

Once a day it looks for new jobs, scores up to 10 and emails you the good ones, from and to your own address. It needs Node 24, about 3 GB of disk and `npm start` running. On a Mac with an Intel chip, or Windows on ARM, one part of n8n has to be built on your computer: install the [build tools](https://github.com/nodejs/node-gyp#installation) first. It starts switched off: turn on **Daily job scan** in the panel. Each scored job uses your Claude plan.

- **Email login.** For Gmail, turn on 2-Step Verification and make an [app password](https://myaccount.google.com/apppasswords). Other providers must accept port 465. Setup tries the login before it saves anything.
- **Where the password is.** Encrypted in `~/.job-pipeline/n8n`, with its key next to it. That guards against a stray copy of one file, not against someone who can read your files.
- **n8n.** The scan runs on [n8n](https://n8n.io) 2, downloaded from npm. It is not part of this project, and its [licence](https://docs.n8n.io/sustainable-use-license) allows free personal use but is not open source. n8n 3 runs only in Docker, where it cannot start Claude Code. If n8n 2 stops getting updates, the daily scan needs another runner. The two buttons do not use n8n.
- **Locked down.** This copy only answers to your own computer, has no sign-in page, no known password and no public API, and can do only what this one workflow needs. It keeps no record of its runs, and its telemetry and update checks are off. An n8n you already have is left alone.

If you run the scan from your own n8n already, it goes on working. You no longer need the old webhooks workflow: unpublish it. Do not set up the scan a second time on the same computer.

## Two computers

Skip this if you use one. Otherwise your career-ops files go into a **private** git repo that both computers pull and push, outside the career-ops folder. The path below is `~/career-ops-data`.

Both need git that can push to GitHub without a prompt (`gh auth login`), `git config --global user.name` and `user.email`, and the same version of career-ops.

First machine:

1. Copy every existing User Layer path listed in career-ops `DATA_CONTRACT.md` to a dated backup folder.
2. Go to your home folder first (`cd ~`), so the clone cannot land inside career-ops, then create a **private** repo:

       cd ~
       gh repo create career-ops-data --private --clone

3. Copy the same paths into the clone. `cv.md` must be there, at the top: without it no CV is made.
4. Add `.gitignore`:

```gitignore
# other people's personal data
data/contacts.tsv
data/Connections.csv
data/offers/
data/reply-candidates.json
data/reply-proposals/
interview-prep/sessions/
.career-ops-web/
# your identity documents and the text extracted from them
documents/
data/intake-snapshots/
# keys and personal tool config
.env
*.env
.mcp.json
opencode.json
plugins.local/
config/privacy.yml
.pii-token-map.json
# databases, rebuilt with: node tracker.mjs sync
*.db
*.db-wal
*.db-shm
# temporary files
output/payload-*.json
data/cache/
data/logs/
data/backups/
*.bak
*.bak-*
*.tmp*
*.lock
reports/*-RESERVED.md
```

   The first two groups are personal. Add any of them only on purpose: git history keeps what is pushed.
5. Before the first push, go into the clone, stage everything and list it:

       cd ~/career-ops-data
       git add -A
       git status

   Read the whole file list. Name to yourself what is going up. Look for keys, other people's names or messages (also in `data/outcomes/` and `data/follow-ups.md`) and leftover lock files. To drop something: add it to `.gitignore`, then `git rm -r --cached <path>`.
6. Commit and **push a first commit** (`git push -u origin HEAD`). A pull from an empty remote fails.
7. `gh repo view --json visibility` must report `PRIVATE`.

Second machine: back up its own data, then clone outside career-ops:

    cd ~
    gh repo clone career-ops-data

Merge in anything that differs, choosing each conflict yourself, repeat item 5, and push.

The daily run adds a `.gitattributes` with `merge=union` for the append-only tracker files, so an edited row may appear twice after both machines ran.

Set `CAREER_OPS_DATA_DIR` to the clone for your user account, so interactive career-ops uses the same files.

- Windows (PowerShell): `[Environment]::SetEnvironmentVariable('CAREER_OPS_DATA_DIR', "$HOME\career-ops-data", 'User')`
- macOS: add `export CAREER_OPS_DATA_DIR="$HOME/career-ops-data"` to `~/.zshrc`.

In a new terminal, `node doctor.mjs --json` in career-ops must report `data_root` = the clone.

Then, on **both** computers, open `~/.job-pipeline/config.json` and set these three. Without `gitSync` nothing is pulled or pushed.

    "dataDir": "C:/Users/you/career-ops-data",
    "gitSync": true,
    "machine": "pc"

- `dataDir`: the full path of the clone. Forward slashes work on Windows.
- `machine`: another name on each computer.

Run `npm run setup` again: it keeps these settings and checks them. Set up the daily scan on both if you like. Only one of them scans and emails each day.

## Start at log-in (optional)

(Not tested yet.) Replace the paths with the full ones on your computer.

**Windows**, in PowerShell:

    $a = New-ScheduledTaskAction -Execute 'node.exe' -Argument 'scripts\start.mjs' -WorkingDirectory 'C:\path\to\job-autofill-chrome-extension'
    $t = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
    $s = New-ScheduledTaskSettingsSet -ExecutionTimeLimit 0 -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName 'Job Autofill' -Action $a -Trigger $t -Settings $s

**macOS**, as `~/Library/LaunchAgents/local.job-autofill.plist`, then `launchctl load -w` that file:

    <?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
    <plist version="1.0"><dict>
      <key>Label</key><string>local.job-autofill</string>
      <key>ProgramArguments</key><array>
        <string>/opt/homebrew/bin/node</string><string>/path/to/job-autofill-chrome-extension/scripts/start.mjs</string>
      </array>
      <key>RunAtLoad</key><true/>
      <key>EnvironmentVariables</key><dict>
        <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
      </dict>
    </dict></plist>

## Remove it

1. Close `npm start`, and undo the log-in start if you made one.
2. Delete `~/.job-pipeline`. It holds the token, the settings, job files and the daily scan with its email login. Also delete the app password at your email provider.
3. Delete `~/career-ops` only if you do not use it: your CV, reports and job history are in there.
4. In the panel: **Privacy**, **Delete everything**. Then remove the extension.

## The fact check blocked my CV

career-ops compares every tailored CV with your `cv.md`. It refuses one that says you did something else, for example "Built a model" where your CV says "Trained a model". Claude gets two chances to correct it, and two more to cut a CV that is over your `max_pages`. If you still get no CV:

1. Press **Customise CV** again. Claude does not write the same CV twice.
2. If your `cv.md` is out of date, correct it there. If you did both, write both: "Built and trained a model".
3. To allow one word everywhere, add it to `config/cv-facts.json` next to your `cv.md`, for example `{ "allow_swaps": ["trained -> built"] }`. Do this only if it is true.

## Run your own career-ops, without the fence

Do you use career-ops by hand and want the two buttons to do exactly the same? Add this line to `~/.job-pipeline/config.json` and restart `npm start`:

```json
"plainCareerOps": true,
```

**Analyse job** then runs `/career-ops oferta <link>` and **Customise CV** runs `/career-ops pdf <link>` in your career-ops folder, with your rules, templates and Claude Code settings. This app adds no checks: it only finds the finished report or PDF. career-ops' own checks stay.

**Know the risk.** An advert is written by a stranger, and Claude reads it while it can run commands, open web pages and read files on your computer. Claude Code's `auto` mode judges risky steps itself, but it can be wrong. Without this line Claude has no such access. A run also takes longer and uses more of your Claude plan.

The daily scan always keeps the fence, because nobody watches it.

## Behaviour to know

- If the emails stop, run `npm run doctor`. The scan cannot email you that your email login stopped working, for example because a new Google password revoked the app password. With your own n8n, look at its **Executions** list.
- A day counts as done only after its email was sent. Until then the same email is sent again without scoring again: by this computer after 5 minutes, by the other one after an hour. An email about an error is held back for the rest of the day once it was sent.
- Rarely you get an email twice: when it was sent but that could not be noted down, or when the other computer could not be told.
- A broken `config.json` makes the scan email an error every hour until you fix it.
- **Daily job scan** is off until you turn it on in the panel. An install that already ran it stays on.
- Job files in `~/.job-pipeline/spool` are deleted once they are 7 days old, the next time a job or a daily scan runs.
