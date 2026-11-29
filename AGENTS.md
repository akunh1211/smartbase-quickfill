# SmartBase QuickFill: agent guide

Repo: userscript + Android wrapper that fills SmartBase (IDF) trip forms. Owner speaks Hebrew; UI text is Hebrew RTL.

## Architecture
- `smartbase-quickfill.user.js`: the whole web logic (quick-fill, quick close, trip km tracking, saved vehicles/people). Installed apps load it from the raw URL on `main`.
- `android-app/app/src/il/smartbase/quickfill/`: `MainActivity.java` (WebView), `TripForegroundService.java` (GPS km, screen-off).
- `smartbase.html`: offline simulator of SmartBase. `tests/`: offline node tests.
- Derived copies (`android-app/app/assets/quickfill.js`, `chrome-extension/`) are rebuilt by build scripts, not edited by hand.

## Commands (definition of done)
- `node --check smartbase-quickfill.user.js`
- `node tests/km-sim.js`
- `node tests/people-autolearn.test.js`
- `node tests/step2-ux-recents.test.js`
All must pass before any commit.

## Workflow
1. Spec first: read `TASKS.md` and the task text. 2. Plan first: write a short plan (files, functions, risks) before editing. 3. Small diffs, one task per commit. 4. Run the commands above. 5. Print notes: what changed, checks, risks.
Prompts should state: goal, target files, constraints (including what NOT to touch), and the runnable check.

## Guardrails
- Never commit or push to `main`; work on a branch. Installed apps auto-load `main`.
- No new dependencies or build tools. Plain JS and Java only.
- Keep saved localStorage data backward compatible.
- IDs: show and log only the last 3 digits. Store only ID number + full name per team role for people; vehicles as number + nickname.
- No secrets, tokens, keystores or passwords in the repo, logs or notes.
- No Vertex AI pay-as-you-go, no AI credit overages, no real-money charges, no Claude or other non-Google models.
- Do not rotate keys or change signing without explicit owner approval.
