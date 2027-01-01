# CLAUDE.md: Premier Battle Royale League (`pbr/`)

Shared repo context, conventions, secrets, and run commands are in the root `CLAUDE.md`. This file covers only the PBR league.

Full league rules (VP scoring, quarters, promotion/relegation, postseason guillotine, tokens, prizes, commish calendar) are here:

@RULES.md

**League ID:** `63213` (fixed; defined in this folder's code, not in env vars or secrets).

---

## Project Purpose

Automation and a GitHub Pages dashboard for the 12-team **PBR Superflex dynasty league** on MFL. Teams are split into Upper/Middle/Lower divisions that change through quarterly Promotion & Relegation, followed by a postseason guillotine in each division.

* **Commissioner (`c0d3rj03` / Joe Sosa):** uses the scripts and GitHub Actions to tally weekly Victory Points, push VP adjustments to MFL, track Participation Tokens, and post weekly recaps to Slack.
* **12 owners:** use the dashboard (`c0d3rj03.github.io/fantasy-football/pbr`) for standings, recaps, tokens, and prizes, and read the AI-written recap ("Gemmy") in Slack.

---

## Module Responsibilities

The `pbr/` scripts are currently **CommonJS** (`require`), not ES Modules. See Known Issues.

### Scores, standings, MFL admin
* **`config.js`**: `LEAGUE_ID`, `YEAR` (env `MFL_YEAR`/`SEASON_YEAR`, default 2026), `MFL_HOST`, division names, and `Q1_SLOTS` (each division's scheduling slots #1-#4 for Q1, from the importer sheet). New code reads these from here.
* **`pbr_rules.js`**: League rules as pure functions, shared by the fetcher and the MFL script:
  * `inDivisionVPs`: top 2 per division; ties across a slot split the VP (a tie for 2nd is 0.5 each).
  * `promotionRelegation`: RULES.md §5 tiebreakers; an exact tie is reported as a coin flip.
  * `nextQuarterSlots`: staying teams keep standings order, a relegated team takes #1 of the lower division, a promoted team #4 of the higher one.
  * `quarterSchedule` / `scheduleLine`: the importer sheet's matrix. In quarter week k, Upper #i plays Middle #(i+k) and Lower #(i+k), and Middle #i plays Lower #(i+k), mod 4. Lines are `WW,FFFF,FFFF`.
  * `postseasonBonus`: §6. `postseasonBonusDetail(season, divisions, weeks)` is the same bonus with its working (per-week average, midpoint/top, difference) and takes the weeks covered, so the dashboard can project it from the season so far.
  * `postseasonGuillotine(teams, finalWeeks)`: one division's Weeks 13-17 running totals; the lowest is cut after final Weeks 14 (4th) and 15 (3rd), Week 17 decides 1st/2nd. In a week in progress the would-be cut is only flagged `on_block`. A tie at the cut is reported (the rules have no tiebreaker).
* **`mfl_scores_fetcher.js`**: Reads MFL exports (league, weekly results; no login). Computes per-week H2H VP, in-division VP, PF/PP, quarter and season standings, and P&R after Weeks 4/8/12. Writes `data.json`, including `quarter_slots` and `promotion_relegation`. Starts from `Q1_SLOTS`; later quarters' divisions come from its own P&R. Its old `TYPE=adjustScores` VP push was removed 2026-10-27.
  * **Week in progress (2026-11-07):** MFL `weeklyResults` has no scores until a week is final, so once the MFL live week's first NFL game kicks off the fetcher reads `liveScoring&DETAILS=1`, `nflSchedule` and `players` and writes that week as `played: false` with a `live` block and tentative scores, VP, PP and standings. Tentative PP is the best legal lineup from every rostered player's points so far (`pbr_rules.js` `optimalLineupPoints`, built from the `league` export's `starters` rules; it matched MFL `opt_pts` for all 12 teams in Week 8). Per team it adds `ytp` / `in_game` / `done` starter counts and `in_game_points` (starters' points from games still on; the rest of `starter_points` is banked); a bye starter is YTP until the week's last kickoff. MFL's `nflSchedule` servers disagree during a game: some answers leave `gameSecondsRemaining` off or still say 3600 long after kickoff (Week 13's Thursday game, 2026-12-03: no live week for ~20 minutes; back-to-back requests gave 3600, 3600, 3196). So once `kickoff` has passed, a missing or 3600 value counts as in progress for 4.5 h, and a missing value after that as final (same rule in Ultimate's fetcher).
  * **Postseason (2026-11-17):** writes `data.json` `postseason`. Until Week 12 is final it is `status: 'projected'`: divisions from P&R applied to the current Q3 standings, bonus from per-week averages through the latest scored week. After that it is `official` (`quarter_slots["4"]`, 12-week totals). It reads `weeklyResults` for Weeks 13-17, with franchises inside matchups or as a top-level `franchise` list (both handled, also in `liveScoring`; a week without matchups lists them on their own). From 2026-11-30 `commish_mfl_actions.js` uploads in-division postseason matchups, as in 2025; a `BYE` entry (Week 15 leader) is ignored. Weeks 14-17 carry each team's running total as an MFL score adjustment, so `score − adj_score` is still the week's own points. MFL's `score` includes `adj_score` (checked on 2025 Week 13), so week scores are `score − adj_score`, and once the bonus is on MFL its `adj_score` is the bonus used (`mfl_bonus`). A live postseason week uses the starters' points (`starter_points`).
  * **Failed MFL requests (2026-12-28):** each request is tried 4 times (network error, non-200, or not JSON). If it still fails, or MFL answers without a final week `data.json` already has (same `season`), the run exits 1 and leaves `data.json` alone. Before this, a failed Week 14 request was read as "not played yet", so the 2 AM run put the Postseason page and Owner Pulse back to Week 13.
  * The live week never feeds the running totals, so later weeks, P&R and every consumer that checks `played` (VP push, Gemmy recap, prizes) see only final weeks. A week with MFL results also stays in progress while any of its NFL games is not final.
* **`commish_mfl_actions.js`**: The commissioner's MFL steps for week W (RULES.md §10). Reads MFL, compares it with `data.json`, prints a checklist (also to the Actions run summary), writes only what MFL is missing, then re-reads MFL and fails if a written step isn't there. See "MFL commish automation" below. Replaced `mfl_updater.js` (removed 2026-10-27).

### Recaps ("Gemmy") and Slack
* **`generate_post.js`**: Builds the weekly recap (rewritten 2026-10-27; it had been a syntax error since 2026-10-07, so Weeks 5-6 got no recap).
  * Targets the latest played week (or `node generate_post.js <week>`).
  * Sends Gemini a compact week summary plus the last 7 days of Slack banter from the PBR channels and of MFL transactions (`recent_transactions.js`, added 2026-11-04 at an owner's request: trades with picks/FAAB spelled out, waiver claims with bids, free-agent adds/drops, IR moves; up to 30 lines, trades first). Gemmy is told to pick the 2-4 juiciest moves. `node pbr/recent_transactions.js [days]` prints the list.
  * Models (`gemini_models.js`, shared with `gemmy_custom_post.js` and `gemini_check.js`): `GEMINI_MODEL` (repo variable `PBR_GEMINI_MODEL`, comma-separated, optional) is tried first, then up to 3 of the newest stable flash models the key lists (`models.list`; flash before flash-lite, no preview/dated names). Each try has a `GEMINI_TIMEOUT_MS` timeout (90 s). Google retired `gemini-2.5-flash` and `-lite` for this key on 2026-10-28 (404), which is why the list is discovered instead of hardcoded. The prompt is about 8 KB.
  * `GEMMY_MODE`: `auto` posts to `#officialcomms` (bot token, falling back to the webhook) and saves to `data.json` `weekly_data[week].recap`. `draft` writes `gemmy_drafts/week_<N>.md` only. `publish` posts that file exactly as edited, saves it, and deletes the draft.
  * Skips a week that already has a recap (`GEMMY_FORCE=1` to redo). `GEMMY_SLACK=0` saves without posting. `GEMMY_NOTES` adds an instruction. Exits 1 on any failure.
* **`slack_mentions.js`** (2026-11-04): tags owners in the **Slack copy only**. Repo variable `PBR_SLACK_OWNERS` is JSON of franchise ID → Slack member ID (`{"0001":"U…"}`; profile ⋮ → Copy member ID); kept as a variable so member IDs stay out of this public repo. `addMentions` puts `(<@U…>)` after each team's first mention when posting; `data.json` keeps the plain recap. `sync_recaps.js` strips tags from text pulled back from Slack, and `pbr.js` hides any that slip through. Teams not in the map just aren't tagged.
* **Potential Points in prompts:** low PP (which decides relegation) means a shallow roster (injuries and byes lower it too), never bad lineup-setting. Lineup blunders are bench points (PP − score). The recap prompt says so explicitly (2026-11-04).
* **Weeks 9-11 stakes (2026-11-17):** Q3 decides postseason divisions, so the prompt adds per-division priorities and `final_quarter_stakes` data. Upper: relegation first (out of the only title race), then the week's score/PP rank in the division; bench points last. Middle: promotion race and VP; bench points matter when they cost a win (`wins_left_on_bench`: H2H loss or missed top-2 that PP would have won). Lower: the 1.01 race (who owns each Lower team's next-year 1st, from `futureDraftPicks`), trading for the future while staying competitive. Week 12 keeps the P&R headline.
* **Week 12 and the postseason (2026-11-30):** the Week 12 recap reads its P&R from `data.json` `promotion_relegation["3"]` (there is no Week 13 in `weekly_data` to compare with) and adds `postseason_divisions` with each team's Week 13 head start. Weeks 13-17 get a guillotine recap: the latest final week includes `postseason.final_weeks`, `buildPostseasonSummary` gives each division's week scores, running totals, this week's cut with the draft slot it costs, and (Lower) who owns next year's 1st. **Postseason posts revolve around two things per division (the commissioner's direction, 2026-12-07): who gained ground this week, and who is at risk of being cut in the upcoming week.** Ground: `ground_vs_division` (week score minus the other teams' average), `place_before_week` → `place`, `behind_leader_before_week` → `behind_leader`, and the division's `biggest_gainer` / `biggest_loser`. Risk: after Weeks 13-14, `cut_watch` (`on_the_block`, `gap_to_safety`, `in_danger` = teams whose cushion over the cut line is within this week's high-low swing in the division, `safe`); after Weeks 15-16, `final_race` (leader, trailer, gap, `per_week_needed`). The prompt swaps the H2H/VP rules for the postseason rules (RULES.md §6) and a per-week focus (13 opener, 14/15 cuts, 16 the chase, 17 the champions). The recap is saved to `data.json` `postseason.recaps[week]` (the fetcher keeps it), shown on `postseason.html`, and its Slack header links to `postseason.html`.
* **Gemmy vs Claudine (`claudine.js`, 2026-11-17):** when `ANTHROPIC_API_KEY` is set (repo secret `PBR_ANTHROPIC_API_KEY`), the recap is one brief two-voice post. Gemini writes 5 `TAKE: <emoji> <TOPIC> | <take>` lines (headline, Upper, Middle, Lower, transactions/banter); Claude (`claude-opus-5-5`, effort medium, JSON-schema output, server-side refusal fallbacks) writes Claudine's reply to each (agree/argue/add, fact-checking Gemmy against the data) plus a closer; `assembleDuet` interleaves them. Claudine shares Gemmy's `leagueContext` (rules, Weeks 9-11 stakes, data, transactions, banter). If Claude fails, Gemmy's takes post alone. No key, `GEMMY_SOLO=1`, or repo variable `PBR_RECAP_STYLE=solo` = the old full solo recap. `CLAUDINE_MODEL` overrides the model.
* **Slack header (2026-11-17):** every post to `#officialcomms` (the recap, `gemmy_custom_post.js` announcements, and `slack_post.js`) opens with `<!channel>` (notifies the channel) and a dashboard link line (`slack_mentions.js` `withChannelHeader`). Slack copy only; `data.json` keeps the plain recap, and `sync_recaps.js` strips the header (and skips "Claudine here" posts).
* **`slack_post.js`**: `postToOfficialComms` (bot first, webhook fallback), used by `generate_post.js`. Its CLI posts a file verbatim with the header and @mentions: `node slack_post.js posts/<file>.md [--as Claudine] [--icon :emoji:] [--link-label text] [--dry-run]`. Workflow `pbr_slack_post.yml` (dry run by default). `--as`/`--icon` need the bot scope `chat:write.customize`; without it the post goes out under the bot's name. Claudine (Claude) posts live in `pbr/posts/`.
* **`gemini_check.js`**: Lists the Gemini models the key can call, shows Gemmy's automatic fallback order, and times each candidate on the real recap prompt (workflow `pbr_gemini_check.yml`). Use it to pick `PBR_GEMINI_MODEL`.
* **`gemmy_custom_post.js`**: One-off Gemmy announcement from a free-text prompt (REST call to Gemini, posted to Slack).
* **`sync_recaps.js`**: Pulls posted recaps back from Slack `#officialcomms` into `data.json` and `gemmy_week_N.md`.
* **`save_recap.js`, `embed_recaps.js`**: Helpers that write or merge recap text into `data.json`.
* **`../notify_slack.js`** (repo root): Posts a markdown file to `SLACK_WEBHOOK_URL`. PBR-only in practice.

### Tokens (Participation Tokens, KTC trade values; rebuilt 2026-10-27)
Replaces the Token Tracker sheet's Apps Script (`grabDailyMFLTransactions`, `updateMonthlyTradeValues`; its copy in `reference/` was removed 2026-11-08) and the earlier half-built scripts (`mfl_tx_fetcher.js`, `process_*.js`, `rebuild_tokens.js`, `merge_ktc_history.js`, `mfl_ktc_mapper.js`, removed).
* **`token_tracker.js`** (daily, `pbr_tokens.yml`): Rebuilds `tokens_data.json` from scratch every run, so reruns and settings edits are safe.
  * Reads MFL `transactions` (`TRADE`, `BBID_WAIVER`), `players` and `nflSchedule` (those two only on `api.myfantasyleague.com`), `data.json` P&R, and `token_settings.json`.
  * Writes the balances and anything new to the Actions run summary.
  * Keeps `last_updated` when nothing changed, so quiet days commit nothing.
* **`token_rules.js`**: The rules as pure functions, matching the sheet's formulas:
  * Trade tokens each = 2 × (⌊total KTC / 7,500⌋ + 1).
  * Players use the KTC value for the trade's month (Eastern time).
  * Future pick `FP_<team>_<year>_<round>`: the average of KTC Early/Mid/Late for rounds 1-4. Round 5 = R4²/R3 and round 6 = R5²/R4.
  * Current-year pick `DP_<r>_<p>` (zero-based): picks 1-4 use Early, 5-8 Mid, 9-12 Late. x.13 = avg(x.12, (x+1).01) and x.14 = avg(x.13, (x+1).01).
  * FAAB `BB_<$>` = $ × 10. FAAB for FAAB counts only the net.
  * Waivers: 1 token per claim of at least `waiver_min_bid` (25, per the bylaws; the sheet had used >$9), max 5 per team per quarter.
  * Quarters end 8 h after the last kickoff of Weeks 4/8/12 (2026: Oct 6, Nov 3, Dec 1 UTC). The sheet's period dates were 2025's. Offseason trades and claims are paid with Q1.
  * Promotions: Middle→Upper 1/2/3, Lower→Middle 1/3/5 after Q1/Q2/Q3, from `data.json` `promotion_relegation`.
* **`token_settings.json`** (hand-edited):
  * `starting_balances` (sheet "Start of Year") and `waiver_min_bid`.
  * `voided_trades` / `voided_waivers`, matched by MFL timestamp. The 8/29/2026 BattleBots-Peaky conditional pick swap is voided, as in the sheet.
  * `adjustments`: tokens traded in trade comments, commish rulings, draw results.
  * `ktc_names`: MFL ID → KTC spelling, if an old snapshot name doesn't match.
  * `relegation_forfeits` (`Q2-00`, `Q2-01`, `Q3-00`, `Q3-01`): the exact pick each relegated team forfeits, recorded on token-draw day. The team comes from `data.json` P&R; `tokens_data.json` `relegation_penalties` also lists the matching next-year picks it owns now (MFL `futureDraftPicks`).
  * `token_draw`: `committed` tokens per team and `results` (`franchise`, `slot`, `award` id from `token_rules.js` `drawAwards`). Shown on the tokens page's "Draw & Penalties" tab (the sheet's TokenAwards tab).
* **`ktc_fetcher.js`** (first daily run each month): Saves `ktc-values/KTC-YYYY-MM.json` from the `keeptradecut.com/dynasty-rankings` page (has `mflid`), normalized to `{name, position, team, mflid, "sf-tep-value"}`, highest value first.
  * Since 2026-12-01 the page ships `playersArray = []` and loads players from `/dynasty-rankings/player-pool?v=<playersVersion>&sr=2`, which answers 403 without the page's cookie. The fetcher loads the page, sends its cookie and a Referer to the pool, and keeps the page's `filteredPlayersIds` (500 rows, 36 of them picks). The user approved this on 2026-12-01; the 12-01 run failed until then.
  * Kushan's feed (`173.230.138.125/ktc_values.json`, the sheet's source) is a fallback. It returned an empty list on 2026-10-27.
  * Does nothing if the month's file exists (`--force` to refetch).
* **`ktc_snapshots.js`**: Reads all three snapshot formats. Kushan's (through Sep 2026) has repeated rows (the first wins) and no MFL IDs, so players are matched by normalized name + position.
* **Verified 2026-10-27:** all 13 trades valued by hand in the sheet (March-August) reproduce every asset value exactly.

### Owner Pulse (inactive-owner "bruise", 2026-12-03)
The engine, points and page script are shared with BaD since 2026-12-06 (`common/owner_pulse.js`, `common/pulse_rules.js`, `common/pulse_view.js` + `.css`; see the root `CLAUDE.md`, Shared Code). PBR keeps only its wrapper and page shell.
* **Points** (`common/pulse_rules.js`): majors (4 each): a starter who scored 0 and was on bye or listed Out/Doubtful/IR/Suspended/Holdout/Retired (Questionable never counts), or an empty starting slot. Minors grow with the streak: same starters 3+ weeks (1, 2, then 4), weeks without a free-agent/waiver add (0.5 at 3 weeks up to 2), weeks without a trade (0.5 from week 5 up to 1.5). A lineup unchanged 3+ weeks plus no roster move of any kind that week multiplies the minors by 1.5. Score = average of the last 3 weekly totals; levels Healthy < 1 ≤ Tender < 2.5 ≤ Bruised < 4 ≤ Battered < 6 ≤ Black & Blue. A lone minor tops out at Tender on purpose: it takes stacking or a major to bruise (the user's design, 2026-12-03).
* **`owner_pulse.js`** (daily, `pbr_dailyscore.yml`): PBR's wrapper. Final weeks and postseason cuts come from `data.json` (a cut team stops being scored); Slack goes through `slack_post.js`. The engine rebuilds `pulse_data.json` from MFL `weeklyResults` (each final week's `starters` and player scores), `transactions` (offseason moves count in Week 1; a week's moves run to 8 h after its last kickoff), `nflSchedule&W=ALL` (one call for byes and week ends), `players` (one full-list call), and `injuries&W=N`.
  * **MFL keeps a weekly injury report:** `injuries&W=N` on the api host is a snapshot taken Monday evening of week N, game-day Outs included. That export rate-limits hard (HTTP 429 after a few dozen calls from one IP; test runs on 2026-12-03 were locked out for several minutes), so the engine asks for a week's report only when a starter scored 0 without a bye, and keeps the answers in `pulse_data.json` `injury_cache`. A 429 there is a warning and the week is retried next run.
  * **A snapshot can miss a player** (2026-12-06): Lamar Jackson is Out on the Week 7 report and IR on Week 9's but on no list for Week 8, where he scored 0. So a zero-point starter missing from his week's report counts as inactive when the reports the week before and after both list him inactive (today's report stands in for the week after the latest final week). That found The Wild Cards' Week 8 Lamar start, PBR's only major through Week 12.
  * **Lineup watch** for the week in progress: `liveScoring` starters (public) on bye, or Out/Doubtful/IR on the current injury report with their game not yet kicked off, and empty slots. `--post` posts it to `#officialcomms` (no `@channel`, no @mentions) when something is flagged, once per Eastern day; `--dry-run` prints the text. A failed post still writes the rebuilt board, then exits 1.
* **`pulse.html`**: a shell around `common/pulse_view.js`: the Bruise Board (bruise swatch, level, trend, last-8-weeks bars, each week's hits), the Week N Lineup Watch card, and "How the bruise works" built from `pulse_data.json` `rules`. Highlights the `pbr_focused_team`. Linked from every PBR page's nav.

### Frontend (GitHub Pages)
* **`index.html` + `pbr.js`**: Standings and weekly results dashboard (reads `data.json`). Opens on the week in progress if there is one: a blue banner (games final, last update), and in H2H and Battle Royale three numbered starter chips left of the score where "+1 VP" goes once the week is final: blue = yet to play, yellow = playing now, red = done (legend right of the H2H header). Standings that include the live week carry a "Tentative" note. While a week is in progress the page re-reads `data.json` every 2 minutes (and when the tab regains focus) and re-renders only if it changed.
* **`tokens.html` + `tokens.js`**: Token tracker (reads `tokens_data.json`; the values tab loads `ktc-values/KTC-<month>.json`). The Summary tab is one ledger table (2026-11-08): total, last season's rollover, tokens earned per period (hover for the trades/waivers/promotions/adjustments split) and #1 pick odds. Until 2026-10-27 the page loaded `pbr/tokens.js` (a 404), so it never rendered.
* **`postseason.html`** (2026-11-17): Postseason page (reads `data.json` `postseason`). Top: the status banner (live / projected / official) with a 🎯 Focus team picker on its right side (below the status text on phones; 2026-12-03; shares the dashboard's `localStorage` key `pbr_focused_team`, so a team picked on either page carries over) that moves the focused team's division first in the bonus tables and division cards and highlights the team in sky blue, like the dashboard. Then a collapsible Postseason Bonus section (closed by default since 2026-12-03; the data refresh leaves it as the viewer set it) with the bonus formulas and a per-division table (per-week PF/PP, vs midpoint/top, bonus), tagged Projected until Week 12 is final, plus the projected P&R moves. Below: one card per division with Ultimate-style stacked bars (bonus, then Weeks 13-17, one validated color each; a week in progress is striped), cut teams badged with place and week (no promotion/relegation arrows on this page, per the commissioner 2026-12-03), a dashed chop line above the team on the block in a live cut week, and a week-by-week table. A week in progress looks like Ultimate's live view (2026-12-01): the week's segment splits into banked points (striped) and points from games still on (same week color, darkened, pulsing purple outline; a 7th hue failed the palette check against Weeks 13/15), with the in-game points labeled past the bar (tracks leave 40 px), Ultimate's YTP / LIVE / DONE chips (gray / purple / red) under a column header, and a banner chip that glows `LIVE - WEEK N` only while an NFL game is on (`Week N In Progress` otherwise) plus "Scores as of <viewer's local time>" (`postseason.live.updated`, since 2026-12-03) and an "MFL Live Scoring ↗" link. Cut teams get no chips. Below those, the Weeks 13-17 Gemmy & Claudine recaps (`postseason.recaps`, newest open; hidden until there is one). Linked from every PBR page's nav, and the dashboard's "Post" quarter button opens it.
* **Light/dark theme (`common/theme.js`, 2026-11-23; moved from `pbr/` 2026-12-06 so BaD pages share it):** every PBR page loads `../common/theme.js` right after the Tailwind CDN (after any `tailwind.config` block). It points each Tailwind color at a CSS variable (`--c-<family>-<shade>`, `--c-white`) and swaps the values when the device is in light mode (`prefers-color-scheme`), so pages keep their dark classes. Hand-written CSS should use `rgb(var(--c-slate-900))` etc. instead of hex. `text-slate-950` stays dark in light mode (it sits on amber buttons); use `text-[#fff]` for white text that must stay white.
* **`ledger.html`** (2026-12-14): the league money ledger, replacing the "PBR League Ledger" Google Sheet (left as it was). Reads `ledger.json`, plus `data.json` for the current season's awards. A league-year picker (2021 to now), tiles (carryover, dues, MFL fee, awards, ending pool, future dues held), a season statement (a calculated table, like BaD: carryover + dues − MFL fee = prize pool, − season and dynasty awards = carryover to next year; dues and awards expand to per-team rows with the pool left after each prize; replaced the waterfall chart 2026-12-24), and tabs: Season (each team's dues for this year and next, prepaid years, awards, net), Awards, Teams (all-time, sortable), Transactions (filterable). A banner shows whether every LeagueSafe league reconciles. Linked from every PBR page's nav.
* **`prizes.html`**: Prize tracker. Quarter division winners are 1st place in `weekly_data[4/8/12].quarter_standings`, which the fetcher ranks with the P&R tiebreakers (`pbr_rules.js` `rankStandings`); the quarter high scorer is the top quarter PF (ties share). The bottom table, "Total Cash Payouts by Team" (2027-01-01, `renderPayouts`), groups every award by team: booked ledger awards once they exist, else `ledger_awards.js` earned ones, with open prizes under "Not decided yet". The Empire Pot is listed as open only while a team still alive in the Upper Division could win it.

### Data files
* **`data.json`**: Single source of truth for PBR league state.
  * `weekly_data["1".."12"]` → `{ week, quarter, played, live?, active_divisions, matchups[], battle_royale, quarter_standings, season_standings, recap }`. `live` = `{ games_total, games_final, games_in_progress, updated }` only on the week in progress (`updated` changes only when the numbers do).
  * `season` → the MFL year the file was built for.
  * `postseason` → `{ status: 'projected'|'official', as_of_week, as_of_live, weeks_counted, projected_moves, final_weeks, live_week, live?: { games_total, games_final, games_in_progress, updated } (`updated` changes only when the postseason numbers do), recaps?: { week: text }, divisions: { code: { name, stat, reference, ties, teams: [{ id, name, season_total, avg, diff, bonus, mfl_bonus?, came_from?, scores: {week}, cumulative: {week}, total, place, out_after, on_block, live?: { ytp, in_game, done, in_game_points } }] } } }`, teams in finish order.
  * Division codes: `"00"` = Upper, `"01"` = Middle, `"02"` = Lower.
* **`ledger.json`** (hand-maintained through `ledger.js`): every LeagueSafe cash movement since 2021. `entries[]` = `{ date, ls_year, season, type, fid, amount, via, award?, note? }`, amounts from the pot's side (+ in, − out). `ls_year` is the LeagueSafe league holding the money, `season` the season it funds. `leaguesafe[ls_year]` = `{ id, balance, payouts{fid: $} }` as LeagueSafe shows them; `teams[fid]` = names and owners (first names only) by year.
* **`pulse_data.json`**: Owner Pulse (`owner_pulse.js`): `through_week`, `rules` (points tables for the page), `teams` (score order: `score`, `prev_score`, `level`, `trend`, `out_after`, optional `out_note`, `last_pickup`/`last_trade`/`last_move` timestamps, `weeks[]` with `hits`), `watch` (week in progress: `items[]`, `injuries_checked`, `posted_on`), `injury_cache`. Generated.
* **`tokens_data.json`**: Token ledger (`version: 2`): `teams[fid]` balances with `by_period`, `trades` (each side's assets and values), `waivers` (claims of the minimum or more), `promotions`, `adjustments`, `periods`, `warnings`. Generated; edit `token_settings.json` instead.

---

## Automation (GitHub Actions)

| Workflow | Trigger | What it runs |
| --- | --- | --- |
| `pbr_endweek.yml` | `workflow_dispatch` (inputs `week`, `mfl_mode` auto/dry-run/apply/inspect/skip, `recap_mode` auto/draft/publish/skip, `recap_notes`, `post_to_slack`, `force_recap`), `repository_dispatch: pbr-endweek-trigger` (`client_payload.recap_mode`, default auto; MFL step runs in auto) | `mfl_scores_fetcher.js` → `commish_mfl_actions.js` → `generate_post.js`, then commits `data.json` and `gemmy_drafts/`. The recap and the commit run even if the MFL step failed; the job still fails. |
| `pbr_dailyscore.yml` | `workflow_dispatch` (input `pulse_post`), `repository_dispatch: pbr-dailyscore-trigger` (daily) and `pbr-livescore-trigger` (game windows) | `mfl_scores_fetcher.js` (read-only on MFL); on the daily run (not live ticks) also `owner_pulse.js` (`continue-on-error`), then commits `data.json` and `pulse_data.json` if they changed. The lineup watch posts on Saturday/Sunday daily runs (about 5 AM ET) only when repo variable `PBR_PULSE_SLACK` is `1`, or by hand with `pulse_post`. Shares the `pbr-data` concurrency group with `pbr_endweek.yml`. |
| `pbr_tokens.yml` | `workflow_dispatch` (input `refetch_ktc`), `repository_dispatch: pbr-tokens-trigger` | `ktc_fetcher.js` (only if this month's snapshot is missing) → `token_tracker.js` → `pick_dues.js`, then commits `tokens_data.json`, `ktc-values/` and `pick_dues.json` |
| `pbr_gemini_check.yml` | `workflow_dispatch` (inputs `models`, `timeout_seconds`) | `gemini_check.js`: read-only model list and timing |
| `pbr_slack_check.yml` | `workflow_dispatch` | `slack_check.js`: read-only check of the bot token's scopes, its membership in the four PBR channels, and the `PBR_SLACK_OWNERS` @mention map (names each mapped owner if the token has `users:read`) |
| `pbr_sync.yml` | `workflow_dispatch`, `repository_dispatch: pbr-sync-trigger` | Scores fetch → (`commish_watch.js`, which doesn't exist yet) → `gemmy_custom_post.js` with a prompt, then commits `pbr/` |
| `gemmy_alerts.yml` | `workflow_dispatch` (prompt input) | `gemmy_custom_post.js "<prompt>"` |
| `pbr_slack_post.yml` | `workflow_dispatch` (inputs `file`, `post_as`, `icon`, `link_label`, `dry_run` default true) | `slack_post.js`: posts a committed file to `#officialcomms` verbatim. Commits nothing. |

External dispatches come from Google Apps Script (same project and `GITHUB_PAT` / `GITHUB_OWNER` / `GITHUB_REPO` properties as Ultimate; see the root `CLAUDE.md`). The code is `apps_script_triggers.gs`:
* Every Tuesday about 6 AM Pacific it sends `pbr-endweek-trigger` with `recap_mode` from `PBR_RECAP_MODE`.
* Every day about 9 AM Pacific (`installPbrDailyTokenTrigger`) it sends `pbr-tokens-trigger`.
* Every day about 2 AM Pacific (`installPbrDailyScoreTrigger`, added 2026-11-07) it sends `pbr-dailyscore-trigger`, so the dashboard shows the previous day's games as tentative results.
* Every 10 minutes (`installPbrLiveTrigger`, added 2026-11-07) `pbrLiveTick` reads MFL's `nflSchedule` (cached 30 min) and sends `pbr-livescore-trigger` only while a game is between kickoff and kickoff + 4.5 h, like Ultimate's live tick. Every run whose numbers changed commits `data.json`, so a full Sunday is roughly 60-70 commits.
* Rollback point before live scoring: tag `pbr-2.0.0`; live scoring shipped as `pbr-2.1.0`.

**Reviewing a recap before it posts:** run `pbr_endweek.yml` with `recap_mode = draft`, edit the committed `pbr/gemmy_drafts/week_<N>.md` (or rerun draft with `recap_notes`), then run with `recap_mode = publish`. The second run's MFL step finds nothing missing, so it writes nothing.

**Weekly commish checklist** (from `reference/PBR Commish Actions.xlsx`): a normal week (not 4/5/8/9/12) is just confirm results, add In-Division Top 2 VPs (explanation "In-Division Top 2 Score"), and post the recap. Weeks 4/8 add P&R and the next-quarter schedule upload; weeks 5/9 add the W-L-T and VP resets and `DIVCONF` moves; week 12 adds final P&R, the postseason `DIVCONF` moves, the postseason schedule, and the Week 13 bonus; Weeks 13-16 add the running-total carryover and, after Weeks 14 and 15, the next matchups. See RULES.md §10. Nothing should dispatch `pbr-sync-trigger` (see Known Issues).

`pbr_endweek.yml` is rerun-safe: `commish_mfl_actions.js` pushes only the difference between `data.json` and MFL, and `generate_post.js` skips weeks that have a recap.

Secrets used by PBR: `MFL_USERNAME`, `MFL_PASSWORD`, `GEMINI_API_KEY`, `SLACK_PBR_BOT_TOKEN`, `SLACK_WEBHOOK_URL`, and the four `PBR_SLACK_CHANNEL_*` IDs. See the root `CLAUDE.md` for what each one is.

---

## Money ledger (`ledger.json`, `ledger.js`, 2026-12-14)

**Dues are paid a year ahead.** Each LeagueSafe league "NFL Y" collects the dues for season Y+1 (due about Feb 28 of Y) and pays out season Y's prizes from the pool rolled into it. The 2021 league took $205 (2021 and 2022 dues plus a $5 MFL share); 2022 and 2023 took $105 / $107 (next year's $100 plus that year's MFL share); since 2024 it is $110 and MFL is paid from the pot (2024's $70 MFL fee was paid by Joe and reimbursed in the payout). An owner who trades a pick in a year not yet paid must pay that year's dues (bylaws), which is why a team can show dues two years ahead.

LeagueSafe leagues: 2021 `3971105`, 2022 `4017450`, 2023 `4090916`, 2024 `4156200`, 2025 `4280360`, 2026 `4387103`, 2027 `4487428` (2028 dues). LeagueSafe sits behind a bot check: the built-in browser can't read it, Claude in Chrome (Joe signed in) can (`/League/<id>` event log; `/league/transactions/<id>`, `/league/downloadpaymentdetails/<id>` CSV). Gmail had no PBR payment emails on 2026-12-14, so payments are synced from LeagueSafe.

```bash
node pbr/ledger.js check                    # reconcile every LeagueSafe league; exits 1 on a mismatch
node pbr/ledger.js add --date 2027-02-05 --ls 2027 --season 2028 --type dues --fid 0001 --amount 110
node pbr/ledger.js balance --ls 2027 --amount 1320 --checked 2027-03-01   # what LeagueSafe shows
node pbr/ledger.js awards                   # prizes earned so far from data.json (ledger_awards.js)
node pbr/ledger.js book-awards 2026 --date 2027-01-05 --apply   # book them when LeagueSafe pays
```

* **Sync routine:** read the LeagueSafe event log for the current and next league, `add` each new payment / MFL fee / payout, record the balance, run `check`. `ledger.json` `collecting` (`ls_year`, `season`, `amount`, `due`) names the LeagueSafe league now taking dues; `ledger.html` shows it as the "Now collecting" card (who has paid, progress) and as the third Season-tab column of the live year. Move it on when a new LeagueSafe league opens. The header's league dropdown switches between `pbr/ledger.html` and `bad/ledger.html`. Payout lists go in `leaguesafe[y].payouts` so `check` compares per team.
* **`ledger_awards.js`** (browser + Node): weekly high score, quarter division winners and high scorer, regular-season high scorer, Upper Division postseason ($20 each) plus consecutive-years dynasty awards ($20 × (streak − 1), streaks from earlier seasons' participant awards), champion and runner-up from `postseason` places. Ties split the prize. The token-draw $50 and the Empire Pot are added by hand.
* **Pick-dues flag (`pick_dues.js`, daily in `pbr_tokens.yml`, `continue-on-error`):** the bylaws make a team that trades its own pick for an unpaid season pay that season's dues within 3 days. Reads MFL TRADE transactions (this MFL year and last; own picks are `FP_<same fid>_<year>_<round>` in what the team gave up) for seasons after `current_season`, compares the first trade date with the team's dues entry in `ledger.json`, and writes `pick_dues.json` (`unpaid` / `paid_late` / `paid_in_time` / `paid_before`). Shown as the Commish check card on `ledger.html`: only unpaid seasons are flagged; once dues are paid, the page does not point out that they came late (the commissioner, 2026-12-13). The JSON still keeps `days_after_trade`. First run (2026-12-14): nobody unpaid. The card sits at the bottom of the page. **Slack DM** (`--notify`, on in the workflow; added 2026-12-13 at the commissioner's request): when a team first owes dues for a traded pick, the bot DMs the commissioner (deadline = first trade + 3 days), and once more if it is still unpaid after the deadline. Sent keys live in `pick_dues.json` `notified`, so a message never repeats. The DM goes to repo variable `PBR_COMMISH_SLACK_ID`, or else `PBR_SLACK_OWNERS["0001"]`; it needs bot scope `chat:write` (`im:write` lets it open the DM). Checked once a day with the token run (about 9 AM Pacific).
* **Backfill (2026-12-14):** awards from the sheet's 2021-2025 tabs (2021 from Team Transactions), cash from the LeagueSafe event logs. Every league reconciles to the cent and every team's payouts match LeagueSafe. Two sheet fixes: the 2025 `#N/A` Upper Division participant is Shankly's Ghost (LeagueSafe paid them $907 = $887 + $20), and 2023's extra $14.15 to Shankly's Ghost is booked as "Empire Pot remainder".

---

## MFL commish automation (`commish_mfl_actions.js`, 2026-10-27)

```bash
node pbr/mfl_scores_fetcher.js                 # data.json (read-only MFL exports)
node pbr/commish_mfl_actions.js [week]         # dry run (latest played week by default)
node pbr/commish_mfl_actions.js [week] --apply # write every automated step
node pbr/commish_mfl_actions.js --inspect      # print the commish forms' fields (emails masked)
```

Without MFL credentials, a dry run still reads the public exports and prints the plan. With credentials it also logs in, loads each form, and logs the exact field changes. It fails if a field it would post is not on the live form.

**Write gates:**
* `--apply` (workflow `mfl_mode = apply`) writes every automated step.
* Repo variable `PBR_MFL_WRITES=1` (workflow `mfl_mode = auto`, used by the Tuesday dispatch) writes the weekly VP step and the Weeks 5/9 quarter start (W-L-T reset, VP reset, division moves; item scope `quarterStart`). The user approved that on 2026-11-10 after the Q2 and Q3 starts applied cleanly. It also writes every postseason step (scope `postseason`): the user chose on 2026-11-30 to automate the after-Week-12 setup and the Weeks 13-16 steps, set up on MFL the way 2025 was. The schedule uploads after Weeks 4 and 8 (scope `quarter`) stay dry runs until someone reads the dry run and runs `apply`.
* Anything else is a dry run.

**Steps by week** (✅ already done on MFL, 🤖 automated, ✋ manual with exact numbers listed, ❌ needs a person):

| Week | Step | How |
| --- | --- | --- |
| 1-12 (latest played) | In-division VP 🤖 | Compares MFL `leagueStandings` with the `data.json` quarter standings. W-L-T must match first. Then it adds `data.json VP − MFL VP` per team on `C=STANDADJ&VICTORY_POINTS=1` (`WEEK<fid>`, `ADJUST_VP<fid>`, `EXP<fid>` = "In-Division Top 2 Score"). In a normal week that difference must equal this week's in-division VP, or the step stops (`--sync-vp` pushes it anyway). A rerun finds no difference. Older weeks are skipped, since MFL only shows the current total. |
| 5, 9 | W-L-T reset 🤖 | Detected when MFL W-L-T is exactly this quarter plus last quarter. Subtracts each team's prior-quarter W-L-T on `C=STANDADJ` (`WEEK<fid>`, `W<fid>`, `L<fid>`, `T<fid>` as negatives, `EXP<fid>` = "Q2 Reset"). When the reset is written, the VP step (✋ until then) runs in a second pass of the same run. |
| 5, 9 | VP reset 🤖 | Part of the VP step once the W-L-T reset is done: the difference then also removes last quarter's in-division VP (explanation "Q2 Reset + In-Division Top 2 Score"). |
| 5, 9 | Division moves 🤖 | Compares MFL divisions with `data.json` `quarter_slots` and sets `FRANCHISE_DIVISION<fid>` (`00`/`01`/`02`) on `C=DIVCONF` for the teams that moved; re-reads the `league` export. |
| 4, 8, 12 | P&R ✅ | From `data.json` `promotion_relegation[q]` and `quarter_slots[q+1]` (`"4"` = postseason). Printed for the announcement. An exact tie is ❌ (coin flip). |
| 4, 8 | Next quarter schedule 🤖 | Builds the quarter's 48 games from the new slots and compares them with MFL's `schedule` export. If they differ, it takes the live `SCHEDULE` textarea on `options?O=168` (the whole season, 192 lines on 2026-10-27, Weeks 13-16 as `BYE,BYE` lines), replaces only that quarter's lines, posts it, and re-reads the export. |
| 12 | Postseason division moves 🤖 | Same as Weeks 5/9, to `quarter_slots["4"]`. Held (✋) with everything below while the Week 12 P&R needs a coin flip. |
| 12 | Weeks 13-14 matchups 🤖 | `pbr_rules.js` `postseasonSchedule`: in each division slot #1 vs #2 and #3 vs #4, both weeks, uploaded like the quarter schedule (only those weeks' lines replaced). The matchups only put the teams side by side on MFL; results there mean nothing. |
| 12 | Week 13 Postseason Bonus 🤖 | `postseasonBonus` from season standings and postseason divisions. Checks `weeklyResults W=13` `adj_score`, then uses `import?TYPE=franchiseScoreAdjustment` ("Postseason Bonus"). A different amount already on MFL is ❌ (never stacked). |
| 13-17 | Postseason results ✅ | Each division's running totals and cuts from `data.json` `postseason` (the fetcher's guillotine). A tie at a cut is ❌ and holds the steps below (✋). The run targets the latest final postseason week once Week 13 is final. |
| 13-16 | Score carryover 🤖 | Each live team's running total through Week W (bonus included) becomes its Week W+1 score adjustment ("Postseason total through Week W"), as MFL had in 2025, so MFL shows running totals. Same import and checks as the bonus. |
| 14, 15 | Next matchups 🤖 | After Week 14: Week 15 = leader vs `BYE`, 2nd vs 3rd. After Week 15: Weeks 16 and 17 = the final two. |

**STANDADJ forms have two submit buttons:** `ASUBMIT` (Adjust Standings) and `DSUBMIT` (Delete Selected Standings Adjustments, with `D_<week>_<fid>` checkboxes for existing adjustments). A browser sends only the clicked button, so `common/mfl_csetup_form.js` keeps only the first submit and the PBR script names `ASUBMIT` explicitly.

**Verified (2026-10-27):**
* Offline: Q1 → Q2 P&R and slots reproduce the importer sheet; the generated Q2 schedule matches MFL Weeks 5-8 exactly; the Week 7 dry run gives +1 VP to 0001, 0002, 0004, 0006, 0007 and 0009.
* Live `--inspect`: field names for STANDADJ (VP and W-L-T), DIVCONF and `options?O=168` as listed above.
* Live `apply`, Week 7 (2026-10-28): six +1 VP adjustments posted on STANDADJ, MFL re-read matched `data.json` for all 12 teams, and the commissioner checked MFL against the spreadsheet.

**Not yet verified live:**
* Whether STANDADJ accepts fractional VP (a tie for 2nd gives 0.5, a three-way tie 0.6667).
* The Week 13 Postseason Bonus import and the postseason carryover on PBR (the same import has run every Tuesday on Ultimate since 2026-11-03, including before the week is played). The W-L-T reset, DIVCONF and schedule writes have run live (Week 9 `apply` on 2026-11-10: reset, 4 moves, VP in pass 2, MFL re-read all ✅).
* A `BYE` line in the schedule box (first used for Week 15, after Week 14). 2025's Week 15 had BYE matchups and the 2026 box held `BYE` lines, but none has been posted by this script. If MFL drops it, the re-read fails the run.

### Lessons from Ultimate MFL automation

* **Commissioner mode:** after login, GET `logout?L=…&BECOME=0000` and keep the `MFL_IS_COMMISH` cookie (`common/mfl_commish_client.js`). Keep every login cookie too: MFL added `MFL_PW_SEQ` by 2026-11-03, and without it the Week 8 VP POST was silently ignored and later page loads said "Commissioner Access Required". The client now re-logs in once on such a page and fails a POST answered by one.
* **Post the whole form.** GET it fresh (it has an `input_expires` token), parse every field a browser would send, change only ours, and POST everything back (`common/mfl_csetup_form.js`).
* **Get field names from the live form** (`--inspect`). Never guess them.
* **Check before writing; verify after.** MFL answers 200 even when it ignores a form.
* **Score adjustments:** use `import?TYPE=franchiseScoreAdjustment` (`FRANCHISE`, `WEEK`, `POINTS`, `EXPLANATION`). `weeklyResults&W=N` shows an existing one as `adj_score`. `TYPE=adjustScores` is not in MFL's API docs.
* **`import?TYPE=accounting` is the league money ledger, not FAAB.** FAAB changes go through `C=BBIDWAIV`.

---

## Reference Material (`reference/`)

* `2026 PBR Bylaws.docx`: authoritative rules (condensed into `RULES.md`).
* `PBR Commish Actions.xlsx`: weekly, quarter-change, postseason, and end-of-year commish checklists. Includes worked examples of the Week 5 W-L-T and VP resets.
* `2026 PBR Results & Standings .xlsx`: the official standings spreadsheet the automation is replacing. Use it to check computed VP, PF, PP, and bonuses.
* `2026 PBR Token Tracker.xlsx`: the official token ledger. Use it to check `tokens_data.json`.
* `PBR Schedule MFL Importer.xlsx`: builds each quarter's MFL schedule text from division slots #1-#12.

---

## Known Issues (found during the 2026-10-25 handoff review)

1. ~~Slack bot can't post~~ (2026-11-03 `missing_scope`; the commissioner added `chat:write` and updated `SLACK_PBR_BOT_TOKEN` 2026-11-04, and `pbr_slack_check.yml` confirmed the scopes and that the bot is in all four channels). The log now names any missing scope. The token name mismatches (`gemmy_alerts.yml`, `sync_recaps.js`) were fixed 2026-11-04, and `gemmy_custom_post.js` now posts by bot first and webhook only as a fallback (it had posted by both).
2. **`pbr_sync.yml` references files that don't exist:** `pbr/commish_watch.js`, `pbr/fetcher.js`, and a root `pbr_data.json`. The steps skip silently. Its default prompt is hardcoded to Q1 events.
3. ~~`pbr_endweek.yml` also listened for `ultimate-sync-trigger`~~ (removed 2026-10-27).
4. **League ID and year are repeated** in every PBR workflow. `config.js` exists (2026-10-27) and `mfl_scores_fetcher.js`, `commish_mfl_actions.js` and `token_tracker.js` use it. Move the rest over.
5. **Module system:** PBR scripts use CommonJS while the repo convention (and `ultimate/`, `common/`) is ES Modules. `commish_mfl_actions.js` loads `common/` with a dynamic `import()` until `pbr/` is migrated.
6. ~~Gemini model set in two places~~ (one place since 2026-10-28: `gemini_models.js`).
7. **Q1 slots are hardcoded** in `config.js` (2026). Later quarters come from the fetcher's P&R. Next season's Q1 slots must be set from the postseason finish.
8. ~~Postseason schedule not automated~~ (2026-11-30: matchups, bonus and carryover are automated; cuts show on MFL only as the cut team dropping out of the matchups).
9. ~~`mfl_updater.js` VP push~~ (rebuilt as `commish_mfl_actions.js` 2026-10-27; see "Not yet verified live" above).
