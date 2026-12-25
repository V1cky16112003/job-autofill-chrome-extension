# Job Autofill

A Chrome extension that fills job application forms from your profile. You check the form and press Submit yourself.

Supported: Greenhouse, Lever, Ashby and Workday. Other sites use a generic scanner, and Chrome asks for permission per site.

## Set up

1. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select the `extension` folder.
2. Click the extension icon, fill in **My profile** and save. Later, open it from your name at the top. Add your CV as a PDF under **My original CV**.
3. Open an application form and press **Fill this page**.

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
    npm run server

Then tick **Draft open questions with Claude** in your profile. API use is billed to your Claude Console account.

## Analyse job and Customise CV (optional)

**Analyse job** reads the advert on the open page and scores it with career-ops. At 3.5 or higher, **Customise CV** makes a CV for that role. **Fill this page** then uses it until you press **Use my original CV**. Save that one under **My original CV**; Fill uses it for every job without a customised CV.

Both buttons need n8n running on this computer with the webhooks workflow active. Paste the workflow's token once under **n8n connection**. The advert goes to Claude through career-ops.

**Daily job scan** under Settings turns the once-a-day scan and its email on or off. n8n must be running to change it. The choice is kept on this computer. Switching off lets a scan or score already in progress finish, then stops. Switching on takes effect at the next hourly check, or when n8n next starts.

## Rules it follows

- It never submits, never ticks legal agreements and never replaces text already in a field.
- Visa, pay, diversity and similar questions never go to the AI. They use your saved answer or stay blank.
- Your profile and CV are stored unencrypted in this Chrome profile. With AI on, they and the job advert go to the Claude API.
- Job sites may upload your CV, or save typed answers as a draft, as soon as fields are filled and before you submit.

## Files

| File | Job |
|---|---|
| `extension/engine.js` | Reads and fills the form on the page |
| `extension/match.js` | Decides where each answer comes from |
| `extension/panel.js` | Side panel |
| `extension/glass.js` | Glass effect on the floating controls |
| `extension/fonts/` | Inter, under the SIL Open Font License |
| `extension/job.js` | Talks to n8n for the job buttons |
| `server/server.js` | Local backend that calls Claude |

## Tests

    npx playwright install chromium
    npm test
    node test/live.mjs <application form URL> ...

The live test uses made-up details and blocks every request that could send data to the site.

## Before going public

Add user accounts and limits to the backend and a privacy policy.

## Licence

MIT, see [LICENSE](LICENSE). The bundled Inter font keeps its own licence, the SIL Open Font License, in `extension/fonts/LICENSE.txt`.
