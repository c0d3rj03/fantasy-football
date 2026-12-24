# CLAUDE.md: Repository Context (Shared)

**Repository:** `c0d3rj03/fantasy-football`

This repo houses automation and GitHub Pages dashboards for more than one fantasy football league on MFL. More leagues may be added. Each league lives in its own folder with its own `CLAUDE.md`, `RULES.md`, and `reference/` folder:

- `ultimate/`: Ultimate Guillotine League 2026, 24 teams, MFL league `25918` (see `ultimate/CLAUDE.md`)
- `pbr/`: Premier Battle Royale, 12-team Superflex dynasty, MFL league `63213` (see `pbr/CLAUDE.md`)
- `bad/`: Become a Dynasty, 10-team dynasty, MFL league `57713` (see `bad/CLAUDE.md`). Weeks 10-14 themed matchups and standings posts, the Owner Pulse page, and the money ledger page.

**Always confirm which league a task applies to before changing code.** League rules differ, and a fix for one league must not break the other.

---

## Repository Structure

```text
fantasy-football/ (Repo Root)
├── .github/workflows/
│   ├── ultimate_dailyscore.yml   # Ultimate: live score sync (dispatch, or push to ultimate/**)
│   ├── ultimate_endweek.yml      # Ultimate: Tuesday eliminations & MANDROP
│   ├── pbr_endweek.yml           # PBR: scores → MFL commish actions (VP push, quarter changes) → Gemmy recap
│   ├── pbr_dailyscore.yml        # PBR: daily 2 AM + 10-min game-window score sync (week in progress shows as tentative); daily Owner Pulse
│   ├── pbr_tokens.yml            # PBR: daily token ledger + monthly KTC values
│   ├── pbr_sync.yml              # PBR: Tuesday sync + custom Gemmy announcement
│   ├── gemmy_alerts.yml          # PBR: ad-hoc Gemmy Slack announcement
│   ├── bad_matchups.yml          # BaD: Weeks 10-12 themed matchups (preview / dry-run / apply WEEKSCHED)
│   ├── bad_pulse.yml             # BaD: daily Owner Pulse (bad/pulse_data.json), weekend lineup watch
│   ├── playoff_scoreboard.yml    # Playoffs: once-a-minute scores for the 3-league scoreboard (live-scores branch)
│   └── pages_deploy.yml          # Both: publishes the site to GitHub Pages (see GitHub Pages below)
├── common/                       # Shared MFL client, csetup form helper, Owner Pulse, page theme (ES Modules, own package.json)
├── ultimate/                     # Ultimate league (ES Modules, own package.json)
├── pbr/                          # PBR league (currently CommonJS)
├── bad/                          # BaD league (ES Modules, own package.json)
├── playoffs/                     # Weeks 15-17 scoreboard: the commissioner's own BaD, Legends and PBR games on one page
├── index.html                    # GitHub Pages landing page
├── notify_slack.js               # Posts a markdown file to SLACK_WEBHOOK_URL (PBR only)
└── package.json                  # Root deps: @google/generative-ai, @slack/web-api
```

`common/` holds logic shared by all leagues (see Shared Code below).

---

## How to Run

### Prerequisites
* Node.js 20 (what the workflows use; 18+ works)
* Git

### Local Setup
```bash
git clone https://github.com/c0d3rj03/fantasy-football.git
cd fantasy-football
npm install
```

### Local Execution
See each league's `CLAUDE.md`. For example:
```bash
node ultimate/mfl_scores_fetcher.js
cd ultimate && node commish_automation.js
node pbr/mfl_scores_fetcher.js
```

---

## Secrets & Configuration (names only, never commit values)

### GitHub repository secrets
| Secret | Used by | Purpose |
| --- | --- | --- |
| `MFL_USERNAME` | both leagues | Commissioner MFL login (one login, owns both leagues) |
| `MFL_PASSWORD` | both leagues | Commissioner MFL password |
| `GEMINI_API_KEY` | PBR | Google Gemini API, generates the creative "Gemmy" league posts and recaps |
| `SLACK_PBR_BOT_TOKEN` | PBR | Slack bot token for the PBR workspace: post messages, read channel history for banter and recaps |
| `SLACK_WEBHOOK_URL` | PBR | Incoming webhook, a fallback way to post to Slack without the bot token |
| `PBR_SLACK_CHANNEL_OFFICIALCOMMS` | PBR | Channel ID for `#officialcomms`, where weekly recaps and official announcements go |
| `PBR_ANTHROPIC_API_KEY` | PBR | Claude API, writes Claudine's replies in the weekly Gemmy vs Claudine recap (`pbr/claudine.js`); unset = Gemmy solo |
| `BAD_SLACK_WEBHOOK_URL` | BaD | Incoming webhook to the BaD league's #general: themed-week matchup and standings posts, and the Owner Pulse lineup watch (only with repo variable `BAD_PULSE_SLACK=1`) |
| `PBR_SLACK_CHANNEL_GENERAL` | PBR | Channel ID for `#general`, read for banter context |
| `PBR_SLACK_CHANNEL_RANDOM` | PBR | Channel ID for `#random`, read for banter context |
| `PBR_SLACK_CHANNEL_TRADE_TALK` | PBR | Channel ID for `#trade-talk`, read for banter context |

* **Gemini is PBR-only; Slack is PBR plus a BaD webhook** (posting only). Ultimate does not use Slack. A GroupMe bot for Ultimate is a possible future enhancement and would get its own secret (for example `ULTIMATE_GROUPME_BOT_ID`).
* New secrets for a single league should carry the league prefix (`PBR_…`, `ULTIMATE_…`).
* `GITHUB_TOKEN` is the built-in Actions token, used to push the automated `data.json` commits.

### Not secrets
* **League IDs:** fixed per league and kept in that league's folder (see below). Never put them in secrets.
* **Season year:** set in workflow `env` (`SEASON_YEAR` / `MFL_YEAR`, currently `'2026'`) with a code default.

### Google Apps Script properties (outside GitHub)
One Apps Script project, "FFL Triggers" (script ID `1O-CjwR7ARmrIIGvR2A9d00uqY3W8JEr00XMD6T5k2C7e1pNfW399fUB-`), dispatches the workflows on a schedule for both leagues. It holds `Ultimate.gs` (= `ultimate/apps_script_triggers.gs`), `PBR.gs` (= `pbr/apps_script_triggers.gs`) and `BaD.gs` (= `bad/apps_script_triggers.gs`) and reads `GITHUB_PAT`, `GITHUB_OWNER` (`'c0d3rj03'`), and `GITHUB_REPO` (`'fantasy-football'`) from `PropertiesService.getScriptProperties()`.
* `GITHUB_PAT` is a fine-grained token on `c0d3rj03/fantasy-football` with **Contents: Read and write** (needed for `repository_dispatch`; without it GitHub answers 403 "Resource not accessible by personal access token").
* Update the scripts with clasp (`npx -y @google/clasp@2.4.2 clone <script ID>`, then `pull` before every `push`; push replaces every file). Triggers run the Head code, so a push takes effect at once. Installing triggers and reading the Executions log still happen in the Apps Script editor.

### Scheduling
* **Don't rely on GitHub `schedule:` cron triggers.** They fired unreliably.
* All timed runs are started externally by a Google Sheets Apps Script time trigger, which calls the GitHub API (`repository_dispatch` / `workflow_dispatch`).
* Every workflow must therefore keep a `workflow_dispatch` and/or `repository_dispatch` trigger. Dispatch event types must be league-prefixed and unique (`pbr-…`, `ultimate-…`) so one league's trigger never starts another league's workflow.
* A Claude scheduled routine may replace the Apps Script later.
* The workflow YAMLs are known to need cleanup; see each league's `CLAUDE.md` Known Issues.

### League IDs
League IDs never change, and each league has its own code, so the ID lives in that league's folder:
* Ultimate: `25918`. PBR: `63213`.
* Define the ID in ONE place per league (a small `config.js` in the league folder that the league's scripts import), not repeated across files. If an ID is currently hardcoded in several files, consolidate it.
* Workflows should not need to pass the league ID. If they must, it has to match the league's `config.js`.

---

## Shared Code (`common/`)

Logic that every MFL league needs belongs in one shared module so the leagues can't drift apart:
* MFL login and session-cookie handling.
* `export` API GETs, `import` API POSTs, and `csetup` form POSTs (`STANDADJ`, `MANDROP`, `adjustScores`, `DIVCONF`).
* Weekly results and live scoring fetches.
* Retry and rate-limit logic.

Built so far (moved from `ultimate/` 2026-10-27; verified live on Ultimate):
* `common/mfl_commish_client.js`: `new MflCommishClient(year, leagueId, host, { userAgent })`. Login with the `BECOME=0000` commissioner switch, `apiRequest` (export/import), `fetchPage` / `fetchCommishPage`, `submitCsetupForm(c, changes, { dryRun, params, requireExisting })`, and `submitPageForm` for non-csetup pages (e.g. `options?O=168`).
* `common/mfl_csetup_form.js`: parse a form into what a browser would send, change named fields, POST the full form back; `describeForms()` for masked `--inspect` dumps.
* `ultimate/mfl_commish_client.js` and `ultimate/mfl_csetup_form.js` are thin wrappers (Ultimate's host and User-Agent). PBR (CommonJS) loads `common/` with a dynamic `import()`.
* Owner Pulse (2026-12-06, PBR and BaD): `common/owner_pulse.js` `runOwnerPulse({ leagueId, year, host, userAgent, outPath, pageUrl, lastWeek, finalWeeks, season, post })` is the engine; each league passes which weeks are final, who is still playing (`season`), and its Slack route. `common/pulse_rules.js` has the points. The page is a league shell (header, nav) around `common/pulse_view.js` + `pulse_view.css` (`OwnerPulse.render({ focusKey, picker })`).
* `common/theme.js`: the light/dark theme for every league page (moved from `pbr/` 2026-12-06). Pages load `../common/theme.js`; Pages serves `common/` like any folder.
* Still duplicated: unauthenticated export fetches and `normalizeArray` in each league's scripts; no retry/rate-limit wrapper yet.

The pattern and its pitfalls are in `pbr/CLAUDE.md`, "MFL commish automation".

Rules for shared code:
* Shared modules take the league ID (and year) as a **parameter**. They never define, default, or read a league ID themselves.
* Each league's `config.js` passes its own ID in, so one league's scripts can never pick up another league's ID.
* League-specific rules (VP, eliminations, tokens, P&R) stay in the league folder.
* Changing `common/` affects every league, so check each league's callers before changing a shared function's behavior or signature.

---

## Conventions

* **Module system:** ES Modules (`"type": "module"`). All local relative imports MUST include the `.js` extension (e.g., `import MflCommishClient from './mfl_commish_client.js';`).
  * `ultimate/` and `common/` follow this. `pbr/` is still CommonJS; its new scripts load `common/` with `await import(...)` until it is migrated.
  * The root `package.json` has no `"type"` yet.
* **Filenames:** Use underscores in JavaScript filenames (`commish_automation.js`, `mfl_scores_fetcher.js`), NEVER hyphens.
* **MFL identifiers:** Franchise IDs MUST always be zero-padded 4-digit strings (e.g., `"0001"`, `"0009"`). Week numbers are integers `1` to `18`.
* **Git workflow:** Commit directly to `main` (no PR flow). Mark meaningful releases with **tags**. Suggested format: `<league>-<season>-w<week>` (for example `pbr-2026-w8`), or `vYYYY.MM.DD` for repo-wide changes.
* **Git staging scope:** Stage only the target directory (e.g., `git add ultimate/`) to avoid picking up uncommitted files in sibling league folders like `pbr/`.

---

## GitHub Pages

* Pages source is **GitHub Actions** (`pages_deploy.yml`), switched from "Deploy from a branch" on 2026-11-07. The branch build has a soft limit of 10 builds per hour, and game-day live syncs from both leagues (every 10 minutes each) reach about 12. A custom workflow has no such limit. No Jekyll: files are served as they are, so `.md` files show as plain text.
* It deploys on people's pushes to `main`, by hand, and via `workflow_run` after each data-committing workflow, only if that run moved `main`. Bot pushes made with `GITHUB_TOKEN` never start workflows themselves.
* **A new workflow that commits to `main` must be added to the `workflow_run` list** in `pages_deploy.yml`, or its commits won't publish until the next deploy. The names are glob patterns: avoid `* + ? ! [ ]` in workflow names (`PBR Score Sync (daily + live)` never matched until it was renamed `… (daily and live)`).
* To go back to branch builds: Settings → Pages → Source → "Deploy from a branch" (`main`, `/`).

---

## Playoff scoreboard (`playoffs/`, 2026-12-24)

`c0d3rj03.github.io/fantasy-football/playoffs/`: the commissioner's own matchups in BaD, Legends of Dynasty (`52319`, he only plays there) and PBR, for Weeks 15-17. Not linked from the league pages.
* MFL blocks browser calls from other domains, so `playoff_scoreboard.yml` runs `playoffs/scoreboard.js` and the page polls what it publishes.
* The workflow deliberately shares PBR's `pbr-livescore-trigger` / `pbr-dailyscore-trigger` dispatches (an exception to the league-prefix rule), so there is no extra Apps Script trigger. It loops once a minute for 11 minutes per dispatch.
* It pushes only to the `live-scores` branch, which the page reads from `raw.githubusercontent.com`. That host caches a path for 5 minutes, so each minute gets its own `snap/<minute>.json`. It needs no Pages deploy, so it is not in the `pages_deploy.yml` list.
* Opponents come from the MFL playoff brackets, so Week 17 needs no edit. PBR's score is the running total; `carry` = score minus this week's starters.
* Test the page with a local folder: `index.html?data=<folder>` holding a `latest.json` (`node playoffs/scoreboard.js --out <folder>`).

---

## Known Git Issue

GitHub Actions commits updated `data.json` automatically, so local pushes can be rejected (`[rejected] main -> main (fetch first)`). Fix: `git pull --rebase origin main`, or stash local edits before pulling.

---

## Decisions & History

* **Single repo, multiple leagues:** Reused `c0d3rj03/fantasy-football` with subdirectories (`ultimate/`, `pbr/`) instead of separate repos. This enables unified GitHub Pages hosting and shared code.
* **Shared `common/` code (decided 2026-10-25):** Common MFL logic will be consolidated so leagues can't drift apart. League IDs stay per-league, either hardcoded in `config.js` or otherwise local, never secrets.
* **Dual-path MFL automation:** Use standard MFL JSON API endpoints for reads and imports where supported. Use fallback form-submission POSTs (`C=MANDROP`, `C=STANDADJ`) with session cookies for admin actions that lack official REST APIs.
* **ES Module standardization:** Node scripts use ES Module syntax (`"type": "module"`, explicit `.js` import extensions) to support Node 18+.
* **Abandoned approach:** Manual Google Sheet updating (`CommishDuties` tab / `Weekly Scoring Sheet`) was replaced by headless Node.js automation triggered via GitHub Actions.
