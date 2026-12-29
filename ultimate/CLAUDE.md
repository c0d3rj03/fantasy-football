# CLAUDE.md: Ultimate Guillotine League (`ultimate/`)

Shared repo context, conventions, and run commands are in the root `CLAUDE.md`. This file covers only the Ultimate league.

Full league rules (scoring, eliminations, roster progression, FAAB, prizes) are here:

@RULES.md

**League ID:** `25918`, defined once in `ultimate/config.js` (with `SEASON_YEAR` and `MFL_HOST`). Never read it from env vars or secrets.

---

## Project Purpose

Automates commissioner administration and provides a web dashboard for a 24-team **Ultimate Guillotine Fantasy Football League** hosted on MyFantasyLeague (MFL).

* **League Commissioner (`c0d3rj03` / Joe):** Uses automated scripts and GitHub Actions to record weekly eliminations and log prize winners. MFL makes one guillotine cut itself each week and empties that roster; in the two-cut weeks (W2–W6) `commish_mfl_actions.js` chops the second team with `C=MANDROP`.
* **24 League Contenders:** Use the GitHub Pages dashboard to track live rolling 2-week scores, see weekly high-score prize winners, and view eliminated ("axed") teams in the graveyard UI.

---

## Module Responsibilities & Data Flow

0. **`ultimate/config.js`**: Single source for `LEAGUE_ID`, `SEASON_YEAR` (env `SEASON_YEAR` overrides, default `'2026'`), and `MFL_HOST`. Every script imports from here.
0. **`ultimate/league_schedule.js`**: Per-week roster size and starting lineup limits (min/max per position, total starters) from RULES.md and `reference/Ultimate Commish Duties.csv`, plus `getCutCount()` and `getWeeklyPrize()`. `schedule.html` still has its own copy (`SCHEDULE_DATA`); keep them in sync.
1. **`ultimate/mfl_commish_client.js`** (wrapper over `common/mfl_commish_client.js`, adds Ultimate's host and User-Agent): Takes `seasonYear` and `leagueId` as constructor parameters (throws if missing). Authenticates via `https://www42.myfantasyleague.com/2026/login`, captures the `MFL_USER_ID` session cookie, and executes API requests (`apiRequest()`) or POST form submissions (`submitCommishForm()`).
2. **`ultimate/mfl_scores_fetcher.js`**: Fetches live scores from MFL, updates completed player points (`doneScore`) and remaining players (`ytp`), updates single-week scores, and sets the dashboard phase:
   * `currentWeek`: MFL's `liveScoring.week` (MFL is still on the old week on Tuesday; it rolls over later in the week).
   * `phase: 'live'` when some active starter has played and some has not (Wed/Thu game through MNF). `displayWeek = currentWeek`.
   * `phase: 'results'` when nobody has played yet, or every game is final. `displayWeek = lastCompletedWeek`.
   * `lastCompletedWeek`: `currentWeek` if every game is final, else `currentWeek - 1`. `prizes.html` and `schedule.html` use it.
   * Players are read from `lf.players.player` (MFL's actual shape). Before 2026-10-27 the fetcher read `lf.player`, so Done/Live per-player counts never worked.
   * Each starter (`status: "starter"`; `nonstarter` is bench) is classed by `gameSecondsRemaining`: 3600 = YTP, 1–3599 = live, 0 = done. `liveDetails[fid]` = `{doneScore, liveScore, ytp, inGame, finished, byeStarters, emptySlots}`; done and live are each the sum of their own starters' points. `emptySlots` = this week's `starters.total` from `league_schedule.js` minus starters listed (kept in the data, not shown on the page).
   * **Byes:** a bye starter also reports 0 seconds. Starters with 0 s and 0 pts are looked up in the `players` export and checked against this week's `nflSchedule` (both on `api.myfantasyleague.com`); a team not on the schedule is on bye. A bye player never locks, so bye starters count as YTP until the week's last NFL game kicks off (the owner can bench him for an unlocked bench player or drop him for a free agent whose game hasn't started); after that they are done with 0 pts.
   * `gamesInProgress`: NFL games in progress right now (from `nflSchedule`). The page glows "LIVE" only while it is above 0. MFL's schedule servers disagree during a game (some answers omit `gameSecondsRemaining` or still say 3600 after kickoff; Week 13 2026), so once `kickoff` has passed a missing or 3600 value counts as in progress for 4.5 h, and a missing value after that as final (same rule as PBR). The fetcher warns when the starters' sum differs from MFL's total minus the carryover adjustment.
   * `FETCH_MODE=live` (the 10-minute game-day runs) refetches only `weeklyResults` for the previous and current week and reuses older weeks from `data.json`; the daily run refetches all 17. Unknown top-level keys in `data.json` are kept.
3. **`ultimate/commish_automation.js`** (no MFL writes, no login; only a read-only `rosters` export):
   * Reads `data.json` and refuses to run if any safeguard fails (see below), without writing anything.
   * Rolling 2-week score = `weeklySingleScores[W-1] + weeklySingleScores[W]` (MFL final results, never live points).
   * Cut count: 2 teams (W2–W6), 1 team (W7–W16), none in W17.
   * Confirms MFL's own cut: the newly emptied rosters must exactly match the lowest rolling score(s). In two-cut weeks (W2–W6) MFL empties only one, so one emptied roster that is one of the two lowest is accepted and both are recorded; `commish_mfl_actions.js` then chops the other.
   * Two independent, idempotent steps, prize first:
     * `recordWeeklyWinner()`: `weeklyWinners[W] = {franchiseId, franchiseName, score, prize}`, the highest single-week score among teams alive in Week W (prize tiers from RULES.md; no weekly prize in W17). Needs only final scores (safeguards 2–3), not MFL's cut.
     * `recordCuts()`: `eliminatedTeams[fid] = {eliminatedWeek, rollingScore, singleScore, franchiseName}` (safeguards 1–4).
   * If the cut step fails (for example MFL has not cut yet), the weekly winner is still saved to `data.json` and the run then exits 1. A rerun skips whichever step is already recorded.
   * Sets `isLive = false` and writes `data.json`.
   * **Safeguards:** (1) the week's cut was already recorded → that step is skipped (both steps recorded → logs and exits 0 with no write); (2) any active team still has players yet to play or in game → error; (3) `weeklySingleScores[currentWeek]` is missing for an active team → error, run the daily sync first; (4) MFL has not emptied any new roster yet, or emptied a different team → error, rerun later or review.
   * `processEndOfWeek(data, emptyRosterFids)` is exported and pure, so it can be tested without network access.
4. **`ultimate/commish_mfl_actions.js`** (runs after `commish_automation.js`; Week W just finished, W+1 being set up):
   * Reads MFL (`league`, `rosters`, `weeklyResults&W=W+1`) and prints the commissioner checklist, also to the Actions run summary. Each step compares MFL with the target, so a done step shows ✅ and is never repeated.
   * Refuses to run unless `data.json` has `phase: 'results'`, `lastCompletedWeek === currentWeek`, and Week W's cut recorded.
   * **Every step is automated** (🤖 in the checklist, ✅ once MFL shows it done):
     * Second cut: any recorded cut team still rostered is chopped via `C=MANDROP` (`FRANCHISE`, `VERIFY`, `VERIFY2`), which also disables its abilities.
     * Clear eliminated teams' FAAB: `C=BBIDWAIV` with `ADJUST_FRANCHISE_BBID` checked and `BBID_ADJUSTMENT<fid>` = −balance (an adjustment is added to `bbidAvailableBalance`), `BBID_COMMENT<fid>`.
     * W1–W4 $10 FAAB prize: same form, `BBID_ADJUSTMENT<fid>` = +10. MFL keeps no record, so after the balance is confirmed it sets `weeklyWinners[W].faabAwarded = true` in `data.json`.
     * Roster size: `C=GENERAL` `ROSTER_SIZE` (checked via `league.rosterSize`).
     * Lineup: `C=LINEUP` `USE_/MIN_/MAX_` for QB, RB, WR, TE and `MIN_STARTERS`/`MAX_STARTERS` (checked via `league.starters`).
     * Score carryover: each survivor's Week W single score becomes its Week W+1 starting adjustment via `import?TYPE=franchiseScoreAdjustment` (`FRANCHISE`, `WEEK`, `POINTS`, `EXPLANATION`). MFL reports the existing adjustment as `adj_score` in `weeklyResults`; a missing one is added, a matching one is skipped, a different one is an error (never stacked).
   * **Forms** (`mfl_csetup_form.js`, `client.submitCsetupForm()`): each csetup page holds many settings, so the form is loaded fresh (for its `input_expires` token and current values), only our fields are changed, and every field is posted back as a browser would. A dropdown value MFL does not offer is an error. MFL answers 200 even when it rejects a form, so success is judged only by re-reading the exports.
   * **Writes** only with `--apply` or `MFL_WRITES=1`. In a dry run with MFL credentials it still logs in, loads each form and logs the exact field changes (`NAME old → new`) without posting. After applying, it re-reads MFL (up to 3 tries, 5 s apart) and fails unless every step shows ✅.
   * Do not use `import?TYPE=accounting` for FAAB: it is the league money ledger, not blind-bid balances (confirmed by the commissioner 2026-10-27).
   * `--inspect` logs in and prints the fields of the `MANDROP`, `BBIDWAIV`, `GENERAL`, `LINEUP` forms (emails masked, password fields skipped; Action logs may be public).
   * Login must switch to commissioner mode (`logout?L=…&BECOME=0000`, cookie `MFL_IS_COMMISH`), or csetup pages render with no forms.
   * `planEndOfWeekActions(data, mflState)` is exported and pure.
5. **`ultimate/data.json`**: Single source of truth for league state (`currentWeek`, `isLive`, `franchises`, `eliminatedTeams`, `weeklySingleScores`, `weeklyWinners`, `liveDetails`).

### Automation Trigger Pipeline

```text
Google Apps Script (ultimate/apps_script_triggers.gs), one trigger daily at ~2:00 AM PT
  │
  ├── Wed–Mon  ──> ultimate-dailyscore-trigger ──> ultimate_dailyscore.yml ──> mfl_scores_fetcher.js
  │
  └── Tuesday  ──> ultimate-endweek-trigger    ──> ultimate_endweek.yml    ──> mfl_scores_fetcher.js, commish_automation.js, then commish_mfl_actions.js

Google Apps Script, every 10 minutes (ultimateLiveTick)
  │  reads MFL nflSchedule (api.myfantasyleague.com, cached 30 min)
  └── a game between kickoff and kickoff + 4.5 h ──> ultimate-livescore-trigger ──> ultimate_dailyscore.yml (FETCH_MODE=live)
```
* The live tick has no day-of-week logic: MFL's schedule covers Sun/Mon/Thu, Europe mornings, and Wed/Sat games. Install it once with `installUltimateLiveTrigger()`. Each live run commits `data.json` ("live score update"), so a full Sunday is roughly 60–70 commits.
* The end-of-week job commits `data.json` even if a commish safeguard fails, so the fresh scores still publish; the job still shows as failed. Safeguard 1 makes a manual rerun safe.
* `ultimate/apps_script_triggers.gs` is a copy of the Apps Script code (no secrets). Run `installUltimateDailyTrigger()` once to create the trigger.
* **MFL writes are off by default.** `commish_mfl_actions.js` writes only when the manual run's `apply` box is checked or the repo variable `ULTIMATE_MFL_WRITES` is `1` (Settings → Secrets and variables → Actions → Variables). Otherwise the run shows the planned field changes on the run page. The manual run's `mode: inspect` only prints the commish form fields and commits nothing.
* Both workflows also keep `workflow_dispatch` for manual runs. Neither has `push` or `schedule` triggers.
* Both share the `ultimate-data` concurrency group (they both commit `data.json`) and `git pull --rebase` before pushing.
* **Apps Script settings:** Tokens are loaded via `PropertiesService.getScriptProperties()` (`GITHUB_PAT`, `GITHUB_OWNER`, `GITHUB_REPO`; see the root `CLAUDE.md`). Until 2026-10-30 the code read `OWNER`/`REPO`, which were never set, so every scheduled run failed before reaching GitHub.

### Dashboard views (`index.html`)
* **`prizes.html`:** one row per week for the single-week high score. A finished week the Tuesday run has not recorded yet shows the derived high scorer marked "(unofficial)"; the recorded `weeklyWinners` entry replaces it. The bottom table totals all cash per team (FAAB left out) plus the $85 MFL fee refund to the commissioner (`0001`), and always sums to $1,200; unwon awards sit in "Not decided yet". Once `lastCompletedWeek` is 17, the page works out 1st/2nd/3rd from Week 16 + Week 17 scores (a `weeklyWinners[17]` `{first, second, third}` entry overrides it).
* **Results phase (Tue–Thu):** opens on the last finished week (`Week N Results`); bar = Week N−1 + Week N single scores, cut teams badged. MFL makes the cut itself, so for a finished week with no recorded cut the page shows the lowest rolling score(s) per the cut schedule as cut, and the highest single score as the weekly winner; recorded entries in `data.json` take priority. `Week N+1 →` previews next week (bar = Week N only, cut teams removed).
* **Live phase (first game through MNF):** opens on `Week N Live`; bar = Week N−1 (gray, left label) + done players (red, right label) + in-game players (purple, label just right of the bar; the tracks leave 40 px at the end for it), with YTP / LIVE / DONE counts (done chips red like the done bar), and a dashed chop line above the bottom `getCutCount(N)` team(s). The header chip glows `LIVE - WEEK N` only while `gamesInProgress > 0` and shows `Week N In Progress` between game windows; an "MFL Live Scoring" link (`ajax_ls?L=25918`, MFL's main Live Scoring page) sits under it for the whole live phase. The page re-reads `data.json` every 2 minutes (and when the tab regains focus) and reloads if the phase or week changed. `← Week N−1` shows last week's results.
* Header shows `lastUpdated` in the viewer's local time.

---

## Current State

### Working
* `mfl_commish_client.js` authenticates cleanly and maintains session cookies.
* `commish_automation.js` (rewritten 2026-10-25) records the cut and weekly winner in the dashboard format, after checking the four safeguards. Tested offline against a copy of `data.json`; not yet run in Actions.
* `ultimate_endweek.yml` passes `MFL_USERNAME` / `MFL_PASSWORD` only to the `commish_mfl_actions.js` step (and inspect mode).
* `.github/workflows/ultimate_dailyscore.yml` and `.github/workflows/ultimate_endweek.yml` run via `workflow_dispatch`. The repository_dispatch types were added 2026-10-25; the Apps Script must send them (see Known Issues).
* Google Apps Script correctly fetches properties from `PropertiesService`.

---

## Known Issues (code review against RULES.md, 2026-10-25)

State at review time: `data.json` has `currentWeek: 7`, `isLive: true`. The end-of-week workflow has not committed since 2026-10-08; Weeks 5 and 6 were handled manually.

### End-of-week automation (resolved 2026-10-25)
1. **(Data fixed 2026-10-25.)** `eliminatedTeams` was rebuilt from a read-only MFL `rosters` export (10 empty rosters, 2 per week W2–W6), checked against the commissioner's published results sheet. `weeklyWinners` W4 was converted to the UI format and W5/W6 were added. Original problem: **`data.json` `eliminatedTeams` was out of sync with the league.** It lists 8 teams, all from Weeks 2–4. Four are logged as Week 4 cuts from two separate runs (2026-10-07 and 2026-10-08, both with `currentWeek` still 4). `0004` (Ichabod Crane) is marked eliminated but scored in Weeks 5 and 6, so it is still alive. Teams actually cut after Weeks 5 and 6 (for example `0020`, plus the teams with Week 6 scores but no Week 7 activity) are missing. A Tuesday run would treat eliminated teams as active, likely "cut" one with a 0 score, and MANDROP the wrong franchise. Reconcile before the next run: an eliminated team has 0 players on its MFL roster, so a read-only `export?TYPE=rosters` call identifies who is alive. Rebuild `eliminatedTeams` from that and the Weeks 2–6 results.
2. **(Fixed: safeguard 1.) No idempotency guard.** `commish_automation.js` never records which week it processed. Running it twice for the same `currentWeek` cuts again (this is how Week 4 got four cuts in `data.json`). It should refuse to run if `eliminatedTeams` already has entries for `currentWeek`.
3. **(Fixed: safeguards 2 and 3.) Wrong-week risk.** It uses `data.currentWeek`, which the fetcher sets from MFL `liveScoring.week`. If the fetcher runs after MFL rolls the week over, the commish run processes the new week with no scores.
4. **(Fixed 2026-10-27.) MANDROP result is never checked.** `commish_mfl_actions.js` now chops with the verified field names and confirms the roster is empty via the `rosters` export.

### Rules mismatches
5. **Week 6 cut count (fixed 2026-10-25).** The code and RULES.md prose cut 2 teams only through Week 5. Confirmed by the commissioner and the rules doc: **2 cuts after Weeks 2–6**, 1 after Weeks 7–16. Both are corrected.
6. **No elimination tiebreaker.** Ties in rolling score are ordered arbitrarily by `Array.sort`. The script now logs a warning on a tie at the cut line and relies on MFL's choice (safeguard 4 would flag a disagreement). RULES.md defines none; decide one (for example lower single-week score, then season total).
7. **Weekly winner (mostly fixed).** The prize from RULES.md is now recorded and Week 17 gets no weekly winner. A tie for high score is still not resolved: the script logs a warning and records the first team.
8. **Week 17 finish (page only, 2026-12-29).** `prizes.html` works out 1st/2nd/3rd from the final rolling scores; no script records them in `data.json`.
9. **(Fixed 2026-10-27: `prizes.html` now shows $85/$200/$450.) Prize table conflict in the reference docx.** Its weekly table shows $10/$10/$20/$40 and 3rd place $60, while its prose (and RULES.md) say $15/$30/$50 and $85. The prose matches the $1,115 pool, so RULES.md is treated as correct.

### Data and dashboard
10. **(Fixed 2026-10-25: data repaired and the script now writes the UI shape.) Schema mismatch between script and UI.** `commish_automation.js` writes `eliminatedTeams[fid] = {week, score, name}` and `weeklyWinners[w] = {fid, name, score}`, but `index.html` reads `eliminatedWeek` and `franchiseName`. So Week 4's cuts and winner are broken on the dashboard (Week 4 teams vanish from every week, and the winner name shows `undefined`). Older entries use `{eliminatedWeek, rollingScore, singleScore, franchiseName}` and `{franchiseId, franchiseName, score, prize}`; standardize on that.
11. **Single-week scores depend on manual MFL adjustments.** The fetcher derives `single(W) = MFL(W) − single(W−1)`, which is only right if the prior week's score was entered as a starting adjustment on MFL. Without it, `Math.max(0, …)` hides the error. This is why the `adjustScores` push (Next Steps #1) matters.
12. **Fetcher starter filter.** Players with no `status` are counted as starters, which may include bench players if MFL omits the field.
13. **Fetcher rewrites `data.json` from scratch.** Only `eliminatedTeams` and `weeklyWinners` are carried over; any other top-level key added later is lost.
14. **(Fixed 2026-11-05: file deleted.)** `ultimate/index_html.txt` was an empty stray file.

### Workflows and scheduling
15. **`ultimate-sync-trigger` is listed in `.github/workflows/pbr_endweek.yml`.** Sending that event starts the PBR end-of-week workflow. On 2026-10-27 the Ultimate daily sync moved to its own type, `ultimate-dailyscore-trigger`, so Ultimate never sends `ultimate-sync-trigger`. Still remove it from the PBR workflow once confirmed nothing on the PBR side relies on it (a PBR-side change).
16. **(Rebuilt 2026-10-27 as `ultimate/apps_script_triggers.gs`: daily 2 AM PT, repository_dispatch, properties `GITHUB_PAT`/`GITHUB_OWNER`/`GITHUB_REPO` since 2026-10-30.) Apps Script triggers were deleted (2026-10-25).** The old functions (`triggerUltimateDailyScoreUpdate`, `triggerUltimateEndOfWeekCommishActions`) called `workflow_dispatch` on `ultimate.yml` / `commish.yml`, which no longer exist, so they would have returned 404. The rebuild should either call `workflow_dispatch` on `ultimate_dailyscore.yml` / `ultimate_endweek.yml`, or send `repository_dispatch` with `ultimate-sync-trigger` / `ultimate-endweek-trigger`. The old helper read script properties `GITHUB_PAT`, `GITHUB_OWNER`, `GITHUB_REPO` (the root `CLAUDE.md` says `OWNER`/`REPO`); pick one set.
17. **Push trigger removed (2026-10-25).** `ultimate_dailyscore.yml` used to run on every push to `ultimate/**`, so doc edits started live syncs and raced local pushes. Scheduling is external, so it was dropped.

### MFL score adjustments (built 2026-10-27, writes off until enabled)
* `commish_mfl_actions.js` pushes the carryover with the documented `import?TYPE=franchiseScoreAdjustment`. `TYPE=adjustScores` is not in MFL's API docs (`api_info`); `pbr/` uses it, so check that it works there.
* None of the MFL writes (carryover, MANDROP, BBIDWAIV, GENERAL, LINEUP) has run with writes on yet. The FAAB sign is confirmed by MFL's page hint and the commissioner's practice: a positive `BBID_ADJUSTMENT` adds to the balance, a negative one subtracts.
* Not yet run against MFL with writes on. Weeks 2–7 adjustments were entered by hand.

### Second cut in Weeks 2–6 (built 2026-10-27, first used in 2027)
* MFL cuts only one team. Safeguard 4 accepts that one when it is one of the two lowest, records both, and `commish_mfl_actions.js` chops the other. Tested offline only.

---

## Shared `common/` (2026-10-27)

The client and form helper now live in `common/` (`ultimate/mfl_commish_client.js` and `ultimate/mfl_csetup_form.js` are wrappers), and PBR uses them too. Changing them affects both leagues. Still candidates:
* **Login and cookie capture** (`login()`): `Set-Cookie` header with the XML `cookie_value` fallback. Add re-login when the cookie expires.
* **`apiRequest()`**: `export`/`import` GET/POST with `L` and `JSON=1`, plus the `!res.ok` error.
* **`describeForms()`**: `commish_mfl_actions.js` still has its own copy; `common/mfl_csetup_form.js` exports one.
* **Retry / rate-limit wrapper**: only `fetchMFL()` in `mfl_scores_fetcher.js` retries (since 2026-11-02, after a 503 lost Sunday's Week 8 scores: 4 tries, 10/30/60 s waits, on 5xx, 429 and network errors). `common/` has none.
* From `mfl_scores_fetcher.js`: `fetchMFL()` (unauthenticated export GET), `normalizeArray()`, and the `weeklyResults` / `liveScoring` fetches.

Stays in `ultimate/`: `config.js`, rolling-score math, the cut schedule, prize tiers, and the `data.json` shape. The client constructor already takes `seasonYear`/`leagueId` as parameters with no league defaults, so it is ready to move.

---

## Frontend UI Theme

Heavy metal / blood-red guillotine styling, dark metallic progress bars, split 2-part scoring bars (prior week + current week), and "axed/slashed" graveyard callouts for eliminated teams.

**Light/dark (`theme.css`, 2026-11-23):** each page links `theme.css` right after its own `<style>` block. Dark is the default; when the device is in light mode it redefines the shared `:root` variables and the rules that use fixed colors (`#fff` text, `#1e293b` buttons, badge text). When a page gets a new rule with a fixed color, add its light value there, or use the variables.

---

## Next Steps

1. **Turn on the end-of-week MFL writes:** review a dry run's planned field changes on the run page, do one supervised run with `apply` checked, then set `ULTIMATE_MFL_WRITES=1`. The next roster/lineup change sets up Week 10 (after Week 9).
2. **GroupMe bot integration:** Use the GroupMe Bot API (`dev.groupme.com`) to post weekly elimination announcements and high-score prize callouts after the Tuesday 5:00 AM ET commissioner run.
3. **Finalize the GitHub Pages frontend:** Complete the dashboard (`c0d3rj03.github.io/fantasy-football/ultimate`) with split 2-part progress bars, weekly winner callout cards, and graveyard elimination visuals.
4. **Validation:** Monitor the automated daily 2:00 AM PT GitHub Action runs during active game weeks to confirm zero-error execution.
