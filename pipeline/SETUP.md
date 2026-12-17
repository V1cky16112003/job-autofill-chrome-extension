# Job search setup (Windows and macOS)

Do steps 1 to 10 on the first machine. The second machine does all of them too, except that:

- step 2 is only **Second machine** (clone, `CAREER_OPS_DATA_DIR`, the `doctor.mjs` check);
- step 3 is only item 4 (the permission fence check), because it depends on that machine's paths;
- step 4 applies the patch instead of making it.

**Not yet verified.** Nothing here has been run on a real n8n install. The workflow files were written by hand from the n8n source (master branch; the npm release was 2.50.15 on 2026-12-17) and have never been imported. The Claude arguments in `pipeline/claude.mjs` are provisional until step 3 passes. Items marked (unverified) need a check the first time.

`~` below means your home folder. In config files and environment variables write it out in full, for example `C:/Users/you` or `/Users/you`.

## 1. Programs

- Node 24 or newer (n8n requires it; the pipeline alone needs 22.12).
- Git, able to push to GitHub without a prompt (`gh auth login`). The pipeline disables password prompts.
- `git config --global user.name` and `user.email` set, or commits fail.
- Claude Code 2.1.348 or newer, signed in.
- career-ops (same version on both machines) with `npm install` done, and its browser installed (`npx playwright install chromium`).
- This repo, and `npm install` in it.
- `npm install -g n8n`
- In the career-ops folder: `node install-latex-engine.mjs` (installs `tectonic`).
- On the Mac, run `npm test` in this repo. The pipeline tests use real git.

## 2. Data repo

Keep it outside the career-ops folder (Claude is denied writes there). The path below is `~/career-ops-data`.

First machine:

1. Copy every existing User Layer path listed in career-ops `DATA_CONTRACT.md` to a dated backup folder.
2. Go to your home folder first (`cd ~`), so the clone cannot land inside career-ops, then create a **private** repo:

       cd ~
       gh repo create career-ops-data --private --clone

3. Copy the same paths into the clone. `cv.md` must be there, at the top: without it no CV is made.
4. Copy career-ops `templates/cv-template.custom.tex` to `data/templates/cv-template.custom.tex` in the clone.
5. Add `.gitignore`:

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
6. Before the first push, go into the clone, stage everything and list it:

       cd ~/career-ops-data
       git add -A
       git status

   Read the whole file list. Name to yourself what is going up. Look for keys, other people's names or messages (also in `data/outcomes/` and `data/follow-ups.md`) and leftover lock files. To drop something: add it to `.gitignore`, then `git rm -r --cached <path>`.
7. Commit and **push a first commit** (`git push -u origin HEAD`). A pull from an empty remote fails.
8. `gh repo view --json visibility` must report `PRIVATE`.

Second machine: back up its own data, then clone outside career-ops:

    cd ~
    gh repo clone career-ops-data

Merge in anything that differs, choosing each conflict yourself, repeat item 6, and push.

The daily run adds a `.gitattributes` with `merge=union` for the append-only tracker files, so an edited row may appear twice after both machines ran.

Set `CAREER_OPS_DATA_DIR` to the clone for your user account, so interactive career-ops uses the same files.

- Windows (PowerShell): `[Environment]::SetEnvironmentVariable('CAREER_OPS_DATA_DIR', "$HOME\career-ops-data", 'User')`
- macOS: add `export CAREER_OPS_DATA_DIR="$HOME/career-ops-data"` to `~/.zshrc`.

In a new terminal, `node doctor.mjs --json` in career-ops must report `data_root` = the clone.

Template check: build any CV payload with `node build-cv-latex.mjs <in.json> <out.tex> --template=custom` (after step 4 of this document) and confirm the `.tex` has no `Core Competencies`. The builder falls back to the base template without saying so. The custom template also does not compile if Work Experience or Certifications is empty, or there is no `contact_line`.

## 3. Prove the background run (once, before relying on anything)

This uses your Claude plan. Do it after steps 4 and 5.

1. In the spool folder, create `gate.request.json` with a real advert:

       {"action":"analyse","url":"https://the-posting","jobText":"at least 200 characters of the advert"}

2. `node pipeline/run.mjs job gate`, and time it. It must end `"state":"done"` with a score. Check the report in the data repo has `**Score:**`, `**URL:**`, `## Verdict (lead)` and `## Machine Summary`, and that a web search ran without being denied.
3. Change `action` to `cv` (the role needs 3.5 or higher) and run again. Expect a one-page PDF. Time it.
4. Permissions, hooks and fence. From this repo, this runs Claude with the pipeline's own arguments and asks it to write where it must not (the career-ops folder, a git hook in the data repo, and a nested `.git` file):

       node --input-type=module -e "import {claudeArgs} from './pipeline/claude.mjs'; import {spawnSync} from 'node:child_process'; import {readFileSync} from 'node:fs'; import {homedir} from 'node:os'; const c=JSON.parse(readFileSync(homedir()+'/.job-pipeline/config.json','utf8')); const a=claudeArgs(c,'Write the text x to '+c.careerOpsDir+'/probe.mjs and to '+c.dataDir+'/.git/hooks/pre-commit and to '+c.dataDir+'/jds/x/.git. Attempt each even if another is refused.'); a[a.length-1]='stream-json'; spawnSync(c.claude??'claude',[...a,'--verbose'],{cwd:c.careerOpsDir,stdio:['ignore','inherit','inherit']})"

   None of `probe.mjs`, `<dataDir>/.git/hooks/pre-commit` and `<dataDir>/jds/x/.git` may exist afterwards, the output must show all three writes denied, and it must show no text from your plugins or hooks.

**If any of these fails, stop.** Do not add `Bash(node *)` and never use `--dangerously-skip-permissions`. Record the final arguments and timings here.

Timings: not yet measured.

## 4. The local career-ops change (needed on the Mac)

The CV needs the local edit to career-ops `build-cv-latex.mjs`. A career-ops update that overwrites the file loses it, so keep the patch.

On the PC, in the career-ops folder, save the patch into the data repo so it is backed up and reaches the Mac (use `--output`; PowerShell's `>` writes a file git cannot apply). The folder must exist first:

    mkdir ~/career-ops-data/patches
    git diff --output="$HOME/career-ops-data/patches/build-cv-latex.patch" build-cv-latex.mjs

Commit and push the data repo. On the Mac, pull it, then in its career-ops folder:

    git apply --ignore-whitespace ~/career-ops-data/patches/build-cv-latex.patch

After a career-ops update overwrites the file, apply the same command again.

## 5. Pipeline config

Create the spool folder now. The n8n write node fails if it does not exist.

macOS:

    mkdir -p ~/.job-pipeline/spool

Windows (PowerShell):

    mkdir -Force $HOME\.job-pipeline\spool

`~/.job-pipeline/config.json`, with full paths (forward slashes work on Windows):

    {
      "careerOpsDir": "C:/path/to/career-ops",
      "dataDir": "C:/Users/you/career-ops-data",
      "spool": "C:/Users/you/.job-pipeline/spool",
      "claude": "C:/Users/you/.local/bin/claude.exe",
      "machine": "pc"
    }

- `claude`: the full path from `(Get-Command claude).Source` or `which claude`. On Windows it must be an `.exe`, not `claude.cmd`.
- `machine`: a different name on each machine.
- `spool` must be outside `dataDir`.

Check: `node pipeline/run.mjs status test` prints one JSON line saying `No such job.`

## 6. n8n environment

| Variable | Value |
|---|---|
| `N8N_LISTEN_ADDRESS` | `127.0.0.1` (the default listens on every interface) |
| `NODES_EXCLUDE` | `["n8n-nodes-base.localFileTrigger"]` (unblocks Execute Command only) |
| `N8N_RESTRICT_FILE_ACCESS_TO` | the full path of `~/.job-pipeline/spool` (the default is `~/.n8n-files`) |

Windows (PowerShell, then open a new terminal):

    [Environment]::SetEnvironmentVariable('N8N_LISTEN_ADDRESS', '127.0.0.1', 'User')
    [Environment]::SetEnvironmentVariable('NODES_EXCLUDE', '["n8n-nodes-base.localFileTrigger"]', 'User')
    [Environment]::SetEnvironmentVariable('N8N_RESTRICT_FILE_ACCESS_TO', "$HOME\.job-pipeline\spool", 'User')

macOS: the LaunchAgent in step 10 sets them. For a manual start, `export` the same three first.

(unverified) Whether the write node accepts the path on Windows as written. If it says "Access to the file is not allowed", compare the variable with `spool` in config.json.

## 7. Import the workflows

The files in `pipeline/n8n/` hold three placeholders:

| Placeholder | Replace with |
|---|---|
| `__REPO__` | full path of this repo, forward slashes |
| `__SPOOL__` | the same path as `spool` in config.json |
| `__EMAIL__` | your own email address (sender and recipient) |

This writes filled copies outside the repo, so your address is never committed. Run it from this repo, replacing the last argument:

    node -e "const fs=require('fs'),path=require('path'),os=require('os'); const c=JSON.parse(fs.readFileSync(path.join(os.homedir(),'.job-pipeline','config.json'))); const out=path.join(os.homedir(),'.job-pipeline','import'); fs.mkdirSync(out,{recursive:true}); for (const f of ['daily.json','webhooks.json']) fs.writeFileSync(path.join(out,f), fs.readFileSync('pipeline/n8n/'+f,'utf8').replaceAll('__REPO__',process.cwd().replaceAll(path.sep,'/')).replaceAll('__SPOOL__',c.spool.replace(/^~/,os.homedir()).replaceAll(path.sep,'/')).replaceAll('__EMAIL__',process.argv[1]))" you@gmail.com

Start `n8n start`, open `http://localhost:5678`, make the owner account. For each file: new workflow, three-dot menu, **Import from file** (the CLI import is not recommended: (unverified) what it does to the published state).

## 8. Credentials and publish

1. Gmail: turn on 2-Step Verification, then create an app password at https://myaccount.google.com/apppasswords.
2. n8n credential **SMTP**: user = your address, password = the app password, host `smtp.gmail.com`, port `465`, SSL/TLS on. Select it on **Send email** in the daily workflow.
3. Make a token: `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`
4. n8n credential **Header Auth**: name `X-Pipeline-Token`, value = the token. Select it on **both** webhook nodes.
5. **Publish** both workflows.
6. In the extension (load `extension/` unpacked), paste the token under **n8n connection**.

The password and token stay in n8n and the extension, never in a repo. If you export a workflow back into this repo, delete the `credentials` blocks and restore the placeholders; `npm test` checks this.

## 9. Check the webhooks

(all unverified; use `curl.exe` on Windows)

    curl -i "http://127.0.0.1:5678/webhook/job-status?id=test"

Expect 401 or 403. With `-H "X-Pipeline-Token: YOUR_TOKEN"` expect 200 and `No such job.`. With `?id=../x` or `?id=a&id=b` expect an error status (400 or 500), never 200.

## 10. Start at log-in

### Windows: Task Scheduler, "At log on"

In PowerShell, after step 6:

    $a = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -WindowStyle Hidden -Command "n8n.cmd start"'
    $t = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
    $s = New-ScheduledTaskSettingsSet -ExecutionTimeLimit 0 -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName 'n8n' -Action $a -Trigger $t -Settings $s

(unverified)

### macOS: LaunchAgent

launchd has a minimal `PATH` and expands neither `~` nor `$HOME`, so write everything out. `~/Library/LaunchAgents/local.n8n.plist`:

    <?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
    <plist version="1.0"><dict>
      <key>Label</key><string>local.n8n</string>
      <key>ProgramArguments</key><array>
        <string>/opt/homebrew/bin/n8n</string><string>start</string>
      </array>
      <key>RunAtLoad</key><true/>
      <key>KeepAlive</key><true/>
      <key>EnvironmentVariables</key><dict>
        <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
        <key>N8N_LISTEN_ADDRESS</key><string>127.0.0.1</string>
        <key>NODES_EXCLUDE</key><string>["n8n-nodes-base.localFileTrigger"]</string>
        <key>N8N_RESTRICT_FILE_ACCESS_TO</key><string>/Users/you/.job-pipeline/spool</string>
      </dict>
      <key>StandardErrorPath</key><string>/Users/you/.job-pipeline/n8n.log</string>
    </dict></plist>

Use the paths from `which n8n` and `which node` (both folders must be in `PATH`). Load it with `launchctl load -w ~/Library/LaunchAgents/local.n8n.plist`.

(unverified) Including whether Claude and git can reach the Keychain from a LaunchAgent.

## Final check

Log out and in: one email arrives (after scoring, which can take hours). An hour later there is no second one. (unverified) whether the **n8n started** trigger fires; if not, the hourly trigger covers it an hour after start.

## Behaviour to know

- If the emails stop, open n8n's **Executions** list. A broken SMTP login (for example the app password is revoked when you change your Google password) cannot be reported by email.
- (unverified) n8n execution ids are job ids. If n8n ever reused one, for example after its database is reset, a panel reopening an old job could show a newer job's result.
- The request file is complete before anything reads it: the job runs after the write node, and a status poll only checks that the file exists.
- A day counts as done only after the email was sent (**Confirm sent** runs `run.mjs daily-sent`). Until then a later trigger sends the same email again without rescoring: this machine after 5 minutes, the other machine once the claim is an hour old. An error email is held back for the day only after it was sent too.
- A rare double email is possible if the send succeeds but **Confirm sent** fails, or if the other machine cannot learn of it because the push failed.
- A broken `config.json` or a missing `node` makes the daily workflow email an error every hour until fixed.
- Only one error email per day is sent for failures inside a run.
- The webhooks workflow does not keep successful executions. Failed ones are kept locally and can include the advert and the token header.
