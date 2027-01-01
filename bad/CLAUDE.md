# CLAUDE.md: Become a Dynasty (BaD)

10-team dynasty league on MFL, league `57713` (`www42`), one division. Commissioner: the repo owner.
Bylaws (Google Doc, published): https://docs.google.com/document/d/e/2PACX-1vQYvLUzLchMlnSUtTYcxMYHIKgiG--u5Hg56Io-KLf8xC6Oui1Xe4Y_OL9YgufWJ0v1s-WaErSMp184/pub

## Rules that matter for automation
* Lineup: 2 QB, 2 RB, 3 WR, 1 TE, 3 flex (RB/WR/TE). 27-man rosters, no IR or taxi. 0.5 PPR.
* Standings: victory points: 2 for an H2H win, 1 for a top-5 score of the week. Tiebreakers: win %, head-to-head (2 teams: their record; 3+: only a sweep), points for, points against.
* Weeks 1-9: fixed round-robin. Weeks 10-14 are themed and set by the commissioner:
  * 10 "I've Earned This": 1st vs 10th, 2nd vs 9th, ... by standings (Tuesday).
  * 11 "Ten Kissing Sisters": pair by best projected lineup, 1st vs 2nd, 3rd vs 4th, ... (Thursday 3pm ET).
  * 12 "Separate the Wheat from the Chaff": 1-6, 2-7, 3-8, 4-9, 5-10 by standings (Tuesday).
  * Weeks 10-12 are automated in `themed_matchups.js`. The higher-ranked team is home.
  * 13 / 14: teams pick opponents (order by points for / by playoff bubble), Wednesday 12:30pm ET.
* Playoffs Weeks 15-17, top 6.

## Scripts
* `config.js`: league ID, host, season, lineup shape. ES Modules (`bad/package.json`).
* `themed_matchups.js --week N`: prints a Slack post (code-block table) and the detail behind it. `--inspect | --dry-run | --apply [--force] [--post-slack]`; apply refuses to replace existing matchups unless forced. `--post-slack` posts the Slack text only when this run saved and MFL confirmed (never on a dry run or an "already set" rerun). `--slack-test` posts a one-line test.
  * Week 11: best lineup per team from `export?TYPE=projectedScores&W=N&PLAYERS=...` (blank score = no projection = 0).
  * Weeks 10/12: standings computed from the `schedule` export (scores and W/L appear only once a week is final; until then score 0, result T). Refuses until the previous week is final and MFL's `leagueStandings` include it, and fails if computed VP differs from MFL's (standings adjustments). Checked 2026-11-23: replaying Week 10 gave MFL's actual Week 10 games, and VP/PF after Week 10 matched MFL for all 10 teams.
* `standings_post.js --after N [--post-slack]` (Weeks 11-14): standings with `y` (clinched bye, top 2), `x` (clinched top 6), `e` (eliminated), next week's scenarios ("clinches with a win", "eliminated with a loss"), the Week 13 pick order (by PF) after Week 12, the Week 14 pick order (7,6,8,5,4,3,9,2,1,10) after Week 13, and after Week 14 the playoff field and Week 15 games. Clinch math is sound but conservative: 15 VP a week, at most 3 per team, a VP tie counts as being caught; next week's real matchups are enumerated (1,632 outcomes) when MFL has them, later weeks use only the totals. Checked 2026-11-24 against Weeks 9 and 10 by hand.
* Workflow `.github/workflows/bad_matchups.yml` "BaD Themed Matchups" (`workflow_dispatch`, or `repository_dispatch` type `bad-matchups-trigger` with `client_payload.week`/`mode`): `week` 10-14, `mode` preview / inspect / dry-run / apply / standings / slack-test, `post_to_slack` (apply, standings); run names read "BaD <mode> week <N>[ + Slack]". It commits nothing.
* `owner_pulse.js` (2026-12-06): the Owner Pulse, PBR's inactive-owner "bruise" (same engine, points and page: `common/owner_pulse.js`, `common/pulse_rules.js`, `common/pulse_view.js`; the rules are in `pbr/CLAUDE.md` "Owner Pulse"). Writes `pulse_data.json` for `pulse.html`. BaD's own parts:
  * Final weeks: BaD has no `data.json`, so a week counts as final 8 h after its last NFL kickoff (from `nflSchedule`).
  * Season over: from MFL's playoff bracket (`playoffBrackets`, then `playoffBracket&BRACKET_ID=…`; 2026 is bracket 1, 6 teams, starts Week 15). Until it is seeded everyone counts. After that, teams outside it stop being scored after Week 14 ("missed the playoffs"), a playoff team after a final week it lost, and the two byes aren't scored in Week 15.
  * `--post` sends the lineup watch to #general by the webhook (`postToSlack` in `themed_matchups.js`); `--dry-run` prints it.
  * Through Week 12 of 2026: one major (Walla Walla Winos started Lamar Jackson, Out, in Week 8); Global Camdemic is Bruised (no pickup or trade all season).
* Workflow `.github/workflows/bad_pulse.yml` "BaD Owner Pulse" (`workflow_dispatch` with `pulse_post`, or `repository_dispatch` `bad-pulse-trigger`): runs `owner_pulse.js`, commits `bad/pulse_data.json` if it changed (listed in `pages_deploy.yml`). On Saturday/Sunday dispatches it posts the watch only when repo variable `BAD_PULSE_SLACK` is `1`.
* `apps_script_triggers.gs` (= `BaD.gs` in the "FFL Triggers" Apps Script project): `installBadDailyPulseTrigger()` → `badPulseRun` daily about 3 AM Pacific, sending `bad-pulse-trigger`.

## Money ledger (`ledger.html`, `ledger.json`, `ledger.js`, 2026-12-13)
Replaces the "BaD League Ledger" Google Sheet (`10o2vo94BWxZC7u_V9Scoc0WKwpYGpMeKHgQFXHToVSY`, left as it was; its "2021+ Ledger" tab was imported row for row). No LeagueSafe: owners pay the commissioner directly and the money sits in his savings account, which holds only BaD money. Starts at the 2021 reset; the 2019-2020 tab is left out.
* **`ledger.json`** (hand-maintained): `entries[] = { date, season, type, fid?, amount, via?, award?, note? }`. Team rows are signed from the team's account (sheet style): `dues` / `mfl_share` charged −, `payment` +, `award` (prize credited) +, `payout` −, `opening` + (the $40-a-team reset credit, money already held), `adjustment` ±. `mfl_fee` is cash paid to MFL (−, no fid). `gift` is the commissioner's own money into the pool (+, no fid; adds to cash and the season pool). `season` = season the dues/prize belong to; for a payment, the season it pays for. `savings = { balance, checked }` is what the account shows. `teams[fid]` = names and owners (first names) by year.
* **Identity** the page and `check` enforce: cash (opening + payments + payouts + MFL fees) = current pool + dues charged for later seasons + sum of team balances. Savings passes when it is **at or above** the cash figure (it earns interest, so it drifts up by pennies).
* Prizes are often kept toward next year's dues, so a payout can be less than the prize; the team account shows it.
* Imported 2026-12-13: team balances match the sheet's totals row exactly (all $0, Damn Patriots +$110 = 2028 dues paid ahead). Ledger cash $2,207. Differences from the sheet's Yearly Fees tab: it booked 2024 dues as $1,100, but $1,000 + $80 MFL shares were charged, so the 2025 prizes ($2,277) were $20 over the pool. The commissioner covered it (2026-12-14) with a $20 `gift` entry dated 2026-01-07, so 2025 ends at $0 and 2026 starts fresh (pool $1,017, cash $2,227). No MFL fee is recorded for the 2023 season; the June 2023 $8 shares are booked against the 2024 $80 fee, as Yearly Fees does. MFL fee dates for 2024-2026 are not in the sheet (placeholders 05-01).
* `notes[season]` (optional): a sentence shown under that season's statement (2025 explains the $20 gift).
* The page has **no league switcher** (2026-12-14, the commissioner: he may share it with BaD owners, so it must not link to PBR). With no savings balance entered, it shows only what savings should hold.
* Page (simplified 2026-12-14 at the commissioner's request, laid out like the old "20xx Prizes" tabs): league balance banner and card, season picker, a season statement (Carryover, + Dues collected [expands: each team paid/owes and how, the MFL note], − MFL fee, = Season prize pool, − Prizes won [expands: prizes in sheet order with the pool left after each], = Carryover), tabs Season (teams as columns; rows Dues paid / Prizes won / Prize paid out, with what was kept toward dues) and Money in / out (cash rows only for that calendar year). **No all-time Teams tab** (the commissioner: it would make losing owners want to quit). No tiles, no waterfall. Under the statement, "Total cash payouts by team" (2027-01-01, `renderPayouts`) groups the chosen season's prizes by team with each award listed: booked `award` entries, or `outlook` before they are booked (no fid = "Not decided yet"). Dues paid applies each team's credits to its charges oldest season first (`duesFor`). The page's current season rolls over on March 1 (`seasonAt`), so `current_season` in the JSON is only a floor.
* **Logging from the phone (2026-12-14):** the page footer links to the issue form (shown only on a browser that opened the page once with `?commish`; `?commish=off` hides it again, since owners can't open the private repo) `.github/ISSUE_TEMPLATE/bad_ledger.yml` (label `bad-ledger`; the repo is private, so only the commissioner can open it). Only four choices, as the commissioner asked: **Payment received** (dues), **Payment sent** (prize payout), **Prize applied to future dues**, **MFL fee paid**. Workflow `bad_ledger.yml` "BaD Ledger Entry" (issues opened/edited by the repo owner, or `workflow_dispatch` with an issue number) runs `ledger_issue.js`, commits `ledger.json`, comments the result and closes the issue; on a bad form it comments why and changes nothing. The team dropdown is static: edit the template when an owner or team name changes.
  * **Dues are never entered:** each calendar year Y collects season Y+1 dues. Any entry dated on/after Feb 1 of Y (or any payment received / prize applied) first charges every team that season's dues, dated Y-02-01 (`chargeDues`, once per season).
  * Defaults: payment received → the oldest season the team owes, else the season after its last charge/payment; amount = that season's dues. Payment sent / prize applied → the team's latest prize season; prize applied amount = what's left of that season's prizes. Date blank = today (Pacific).
  * `applied` entries (Prize applied) move no money and change no balance (the prize credit already covers dues); they only mark the prize settled. On the Season table, past seasons treat any prize not sent as kept toward dues; the current season shows "not settled yet" until it is sent or applied.
  * **Known and possible prizes (`outlook`, added 2026-12-21):** until a season's prizes are booked, the Prizes won row shows `ledger.json` `outlook[season] = { updated, stage, prizes[{award, fid?, amount, streak?, note?}] }` in the old Prizes-tab order: runner-up and champion with no fid until the final, "Consecutive Playoff Award" rows with fid + streak (page shows the years as small text by the team), Dynasty Pot with no fid and a `note` on who can win it (amount `null` = rest of the pool, the Dynasty Pot). It moves no money. Update it twice a year: after Week 14 (consecutive playoff awards: streak 2 = $50, 3 = $100, 4+ = $150, 1 = $0; playoff field from MFL `playoffBracket`) and after Week 17 (book everything as `award` entries, then delete that season's `outlook`). Dynasty Pot goes to a champion who also won one of the two seasons before (champ 2 of last 3); otherwise the pool carries over.
  * **Prizes won are booked by Claude**, not the form: after the playoffs (Week 17), add `award` entries per prize (`node bad/ledger.js add --type award --award "..."`), in the order of the old Prizes tabs (runner-up, champion, consecutive playoff awards, Dynasty Pot). No savings-balance or gift choices on the form (the commissioner keeps savings at the league balance himself).
```bash
node bad/ledger.js check                       # exits 1 if it doesn't add up or savings is short
node bad/ledger.js add --date 2027-02-10 --season 2028 --type payment --fid 0005 --amount 110 --via Zelle
node bad/ledger.js charge-dues --season 2028 --date 2027-02-01 --apply   # charge every team
node bad/ledger.js balance --amount 2215.43 --checked 2027-01-05
```
`add` applies the type's sign, so amounts can be given as positive numbers.

## Pages
`c0d3rj03.github.io/fantasy-football/bad/`: `index.html` redirects to `pulse.html`; `ledger.html` is the money ledger (linked from the Pulse nav). Pages load `../common/theme.js` (light/dark) and keep the viewer's team in `localStorage` `bad_focused_team` (the pulse page has its own picker).

## MFL: WEEKSCHED form
`csetup?L=57713&C=WEEKSCHED&W=<week>` (inspect 2026-11-17): selects `AWAY_<n>` / `HOME_<n>` for rows 0-5 (franchise IDs or `BYE`), checkbox `DEL_<n>`, select `ADD_GAMES`, submit `SUBMIT` ("Save Matchups"). Confirm by `export?TYPE=schedule&W=<week>`.

## Slack
Posts go to the league workspace's #general through an incoming webhook (repo secret `BAD_SLACK_WEBHOOK_URL`, added 2026-11-24; no bot token, no channel ID). The URL is a secret: never log it.

## Not built
No scores dashboard, no scores sync. Weeks 13/14 (owners pick opponents) are manual.
