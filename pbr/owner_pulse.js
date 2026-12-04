/**
 * Owner Pulse: a "bruise" for owners who look absent → pbr/pulse_data.json (pulse.html).
 *
 *   node owner_pulse.js           rebuild pulse_data.json and print the board
 *   node owner_pulse.js --post    also post this week's lineup warnings to #officialcomms
 *                                 (at most once per Eastern-time day, and only if there are any)
 *   node owner_pulse.js --dry-run print that Slack text instead of posting it
 *
 * Each final week, per team (pulse_rules.js has the points):
 *   Majors: a starter who scored 0 because he was on bye or listed Out/Doubtful/IR/Suspended in MFL's
 *           injury report for that week (injuries&W=N, a snapshot taken Monday evening), or an empty slot.
 *   Minors: the same starting lineup 3+ weeks running, weeks without a pickup, weeks without a trade,
 *           and a multiplier when a stale lineup comes with no roster move at all.
 * Score = average of the last 3 weekly totals; the level (Healthy … Black & Blue) comes from it.
 * Teams cut in the postseason stop being scored after their cut.
 *
 * The week in progress isn't scored. Its "watch" list names starters who look unable to play (on bye, or
 * Out/Doubtful/IR now) before their kickoff, so leaguemates can nudge the owner.
 *
 * Reads (no login): MFL league, weeklyResults, liveScoring, transactions, and on the api host
 * nflSchedule, injuries, players. Also data.json (final weeks, postseason cuts).
 */
const fs = require('fs');
const path = require('path');

const { LEAGUE_ID, YEAR, MFL_HOST } = require('./config.js');
const R = require('./pulse_rules.js');

const OUT_PATH = path.join(__dirname, 'pulse_data.json');
const DATA_PATH = path.join(__dirname, 'data.json');
const PAGE_URL = 'https://c0d3rj03.github.io/fantasy-football/pbr/pulse.html';
const LAST_WEEK = 17;
// A week's transactions run until 8 hours after its last kickoff (after Monday Night Football).
const WEEK_END_SECONDS = 8 * 3600;
const STREAK_WEEKS = Array.from({ length: LAST_WEEK }, (_, i) => i + 1);

const asArray = x => (Array.isArray(x) ? x : x ? [x] : []);
const ids = s => (s || '').split(',').map(x => x.trim()).filter(Boolean);
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const etDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);
const etKickoff = ts => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(ts * 1000));

const sleep = ms => new Promise(r => setTimeout(r, ms));
// MFL answers 429 to bursts (the injuries export most of all), so requests go one at a time with a short
// gap. A 429 is retried once after 20 s; callers that can do without the answer catch the error.
async function getJson(url) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    await sleep(300);
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'pbr-owner-pulse' }, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      const json = await res.json();
      if (json.error) throw new Error(`MFL error: ${json.error.$t || JSON.stringify(json.error)}`);
      return json;
    } catch (e) {
      lastErr = e;
      if (e.status === 429 && attempt >= 2) break;
      if (attempt < 3) await sleep(e.status === 429 ? 20000 : 2000 * attempt);
    }
  }
  throw new Error(`${lastErr.message} from ${url}`);
}
const leagueExport = (type, params = '') => getJson(`https://${MFL_HOST}/${YEAR}/export?TYPE=${type}&L=${LEAGUE_ID}&JSON=1${params}`);
// nflSchedule, injuries and players are only served by the api host.
const apiExport = (type, params = '') => getJson(`https://api.myfantasyleague.com/${YEAR}/export?TYPE=${type}&JSON=1${params}`);

// Franchise entries of a weeklyResults or liveScoring answer: inside matchups, or listed on their own (postseason).
const franchiseEntries = res => [...asArray(res?.matchup).flatMap(m => asArray(m.franchise)), ...asArray(res?.franchise)].filter(f => f?.id);

// One call for MFL's whole player list (a few hundred starters would take several PLAYERS= calls).
async function fetchPlayers(playerIds) {
  const players = {};
  const data = await apiExport('players');
  asArray(data.players?.player).forEach(p => {
    if (playerIds.has(p.id)) players[p.id] = { name: p.name, position: p.position, team: p.team };
  });
  return players;
}

// "Allen, Josh" (QB, BUF) → "Josh Allen (QB, BUF)"
function playerLabel(id, players) {
  const p = players[id];
  if (!p) return `player ${id}`;
  const [last, first] = p.name.split(',').map(s => s.trim());
  return `${first ? `${first} ${last}` : last} (${p.position}${p.team && p.team !== 'FA' ? `, ${p.team}` : ''})`;
}

const injuryMap = res => Object.fromEntries(asArray(res?.injuries?.injury).map(i => [i.id, i.status]));

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const post = process.argv.includes('--post') && !dryRun;
  const previous = readJson(OUT_PATH, {});
  const pbrData = readJson(DATA_PATH, null);
  if (!pbrData) throw new Error('data.json is missing; run mfl_scores_fetcher.js first');

  const league = (await leagueExport('league')).league;
  const names = Object.fromEntries(asArray(league?.franchises?.franchise).map(f => [f.id, f.name]));
  const teamIds = Object.keys(names).sort();
  const startersRequired = parseInt(league?.starters?.count, 10) || 10;

  // Final weeks: regular season from data.json, postseason weeks once final there too.
  const finalWeeks = [
    ...Object.values(pbrData.weekly_data || {}).filter(w => w.played).map(w => w.week),
    ...asArray(pbrData.postseason?.final_weeks)
  ].map(Number).filter((w, i, a) => w >= 1 && w <= LAST_WEEK && a.indexOf(w) === i).sort((a, b) => a - b);
  const lastFinal = finalWeeks.length ? finalWeeks[finalWeeks.length - 1] : 0;
  // A team cut in the postseason isn't scored after its cut.
  const outAfter = {};
  Object.values(pbrData.postseason?.divisions || {}).forEach(d => d.teams.forEach(t => { if (t.out_after) outAfter[t.id] = t.out_after; }));
  const activeIn = (fid, week) => !(outAfter[fid] && week > outAfter[fid]);

  // NFL schedule: who plays each week (byes) and when each week ends (transaction windows).
  const fullSchedule = asArray((await apiExport('nflSchedule', '&W=ALL')).fullNflSchedule?.nflSchedule);
  const schedule = {};
  for (let w = 1; w <= LAST_WEEK; w++) {
    const games = asArray(fullSchedule.find(s => parseInt(s.week, 10) === w)?.matchup);
    const kickoffByTeam = {};
    games.forEach(g => asArray(g.team).forEach(t => { kickoffByTeam[t.id] = parseInt(g.kickoff, 10); }));
    const kickoffs = Object.values(kickoffByTeam).filter(Boolean);
    schedule[w] = { kickoffByTeam, end: kickoffs.length ? Math.max(...kickoffs) + WEEK_END_SECONDS : null };
  }
  const weekOf = ts => {
    for (let w = 1; w <= LAST_WEEK; w++) if (schedule[w].end && ts <= schedule[w].end) return w;
    return LAST_WEEK + 1;
  };

  // Roster moves per team per week. Offseason moves count in Week 1.
  const tx = asArray((await leagueExport('transactions', '&DAYS=400')).transactions?.transaction);
  const moves = {}; // moves[fid][week] = { pickup, trade, any }
  const lastSeen = {}; // lastSeen[fid] = { pickup, trade, move } timestamps
  const mark = (fid, week, kind, ts) => {
    if (!names[fid]) return;
    const m = ((moves[fid] = moves[fid] || {})[week] = moves[fid][week] || { pickup: false, trade: false, any: false });
    m.any = true;
    if (kind) m[kind] = true;
    const seen = (lastSeen[fid] = lastSeen[fid] || {});
    seen.move = Math.max(seen.move || 0, ts);
    if (kind) seen[kind] = Math.max(seen[kind] || 0, ts);
  };
  tx.forEach(t => {
    const ts = parseInt(t.timestamp, 10);
    const week = weekOf(ts);
    if (t.type === 'TRADE') {
      mark(t.franchise, week, 'trade', ts);
      mark(t.franchise2, week, 'trade', ts);
    } else if (t.type === 'FREE_AGENT' || t.type === 'BBID_WAIVER') {
      const added = ids((t.transaction || '').split('|')[0]);
      mark(t.franchise, week, added.length ? 'pickup' : null, ts);
    } else if (t.type === 'IR' || t.type === 'TAXI') {
      mark(t.franchise, week, null, ts);
    }
  });

  // Each final week's lineups and scores.
  const weeks = {};
  for (const w of finalWeeks) {
    const results = await leagueExport('weeklyResults', `&W=${w}`);
    const lineups = {};
    franchiseEntries(results.weeklyResults).forEach(f => {
      const scores = Object.fromEntries(asArray(f.player).map(p => [p.id, parseFloat(p.score)]));
      lineups[f.id] = { starters: ids(f.starters), scores };
    });
    weeks[w] = { lineups, injuries: {} };
  }

  // The week in progress: current lineups (public on liveScoring) and today's injury report.
  let current = null;
  try {
    const live = (await leagueExport('liveScoring', '&DETAILS=1')).liveScoring;
    const week = parseInt(live?.week, 10);
    if (week && week > lastFinal && week <= LAST_WEEK) {
      const lineups = {};
      franchiseEntries(live).forEach(f => {
        const starters = asArray(f.players?.player).filter(p => (p.status || '').toLowerCase() === 'starter');
        lineups[f.id] = { starters: starters.map(p => p.id), scores: Object.fromEntries(starters.map(p => [p.id, parseFloat(p.score)])) };
      });
      current = { week, lineups, injuries: {}, injuriesChecked: true };
      try {
        current.injuries = injuryMap(await apiExport('injuries'));
      } catch (e) {
        current.injuriesChecked = false;
        console.warn(`⚠️ Current injury report unavailable (${e.message}); the lineup watch checks byes and empty slots only.`);
      }
    }
  } catch (e) {
    console.warn(`⚠️ No week in progress checked (${e.message}).`);
  }

  const allStarters = new Set([
    ...Object.values(weeks).flatMap(wk => Object.values(wk.lineups).flatMap(l => l.starters)),
    ...Object.values(current?.lineups || {}).flatMap(l => l.starters)
  ]);
  const players = await fetchPlayers(allStarters);

  // A final week's injury report (injuries&W=N) only matters for starters who scored 0 without a bye.
  // MFL rate-limits that export, so look a week up only when needed and keep the answers: a past
  // week's report doesn't change.
  const injuryCache = previous.injury_cache || {};
  const byeIn = (pid, w) => { const team = players[pid]?.team; return !!team && team !== 'FA' && !schedule[w].kickoffByTeam[team]; };
  for (const w of finalWeeks) {
    const zeros = [...new Set(Object.values(weeks[w].lineups).flatMap(l => l.starters.filter(pid => l.scores[pid] === 0 && !byeIn(pid, w))))];
    const cached = (injuryCache[w] = injuryCache[w] || {});
    if (zeros.some(pid => !(pid in cached))) {
      try {
        const report = injuryMap(await apiExport('injuries', `&W=${w}`));
        zeros.forEach(pid => { cached[pid] = report[pid] || null; });
      } catch (e) {
        console.warn(`⚠️ Week ${w} injury report unavailable (${e.message}); its Out/IR starters wait for the next run.`);
      }
    }
    zeros.forEach(pid => { if (cached[pid]) weeks[w].injuries[pid] = cached[pid]; });
  }

  // Score every team, week by week.
  const teams = teamIds.map(fid => {
    let lineupStreak = 0, pickupDrought = 0, tradeDrought = 0, prevKey = null;
    const history = [];
    const totals = [];
    let prevScore = null, score = 0;
    for (let w = 1; w <= lastFinal; w++) {
      const m = moves[fid]?.[w] || {};
      pickupDrought = m.pickup ? 0 : pickupDrought + 1;
      tradeDrought = m.trade ? 0 : tradeDrought + 1;
      const lineup = weeks[w]?.lineups[fid];
      if (!weeks[w] || !lineup || !activeIn(fid, w)) continue;
      const key = [...lineup.starters].sort().join(',');
      lineupStreak = key && key === prevKey ? lineupStreak + 1 : 1;
      prevKey = key;

      const majors = [];
      lineup.starters.forEach(pid => {
        if (lineup.scores[pid] !== 0) return; // he played (or scored something)
        const status = weeks[w].injuries[pid];
        if (byeIn(pid, w)) majors.push({ kind: 'bye', label: `Started ${playerLabel(pid, players)} on a bye` });
        else if (R.isInactiveStatus(status)) majors.push({ kind: 'inactive', label: `Started ${playerLabel(pid, players)} while ${status}` });
      });
      const empty = startersRequired - lineup.starters.length;
      for (let i = 0; i < empty; i++) majors.push({ kind: 'empty', label: 'Empty starting slot' });

      const result = R.scoreWeek({ majors, lineupStreak, pickupDrought, tradeDrought, anyMove: !!m.any });
      totals.push(result.total);
      prevScore = history.length ? score : null;
      score = R.rollingScore(totals);
      history.push({ week: w, ...result, score });
    }
    const level = R.levelFor(score);
    const seen = lastSeen[fid] || {};
    return {
      id: fid,
      name: names[fid],
      score,
      prev_score: prevScore,
      level: level.key,
      level_label: level.label,
      trend: R.trendFor(prevScore, score),
      out_after: outAfter[fid] || null,
      last_pickup: seen.pickup || null,
      last_trade: seen.trade || null,
      last_move: seen.move || null,
      weeks: history
    };
  }).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

  // Watch list for the week in progress: starters on bye, or listed out, whose game hasn't started.
  let watch = null;
  if (current) {
    const now = Date.now() / 1000;
    const playing = schedule[current.week].kickoffByTeam;
    const items = [];
    teamIds.forEach(fid => {
      const lineup = current.lineups[fid];
      if (!lineup || !activeIn(fid, current.week)) return;
      const flags = [];
      lineup.starters.forEach(pid => {
        const team = players[pid]?.team;
        const status = current.injuries[pid];
        if (team && team !== 'FA' && !playing[team]) {
          flags.push({ kind: 'bye', player: playerLabel(pid, players), label: 'on bye' });
        } else if (R.isInactiveStatus(status)) {
          const kickoff = playing[team] || null;
          if (kickoff && kickoff <= now) return; // locked in already
          flags.push({ kind: 'inactive', player: playerLabel(pid, players), label: status, kickoff });
        }
      });
      const empty = startersRequired - lineup.starters.length;
      if (empty > 0) flags.push({ kind: 'empty', label: `${empty} empty starting slot${empty === 1 ? '' : 's'}` });
      if (flags.length) items.push({ id: fid, name: names[fid], flags });
    });
    const sameWeek = previous.watch?.week === current.week;
    watch = {
      week: current.week,
      checked: new Date().toISOString(),
      injuries_checked: current.injuriesChecked,
      items,
      posted_on: sameWeek ? previous.watch.posted_on || null : null
    };
  }

  const out = {
    version: 1,
    updated: new Date().toISOString(),
    season: YEAR,
    through_week: lastFinal,
    rules: {
      major_points: R.MAJOR_POINTS,
      rolling_weeks: R.ROLLING_WEEKS,
      combo_multiplier: R.COMBO_MULTIPLIER,
      levels: R.LEVELS.map(l => ({ key: l.key, label: l.label, below: Number.isFinite(l.below) ? l.below : null })),
      // Points for a streak of 1, 2, 3 … weeks (the page shows them as ranges).
      lineup: STREAK_WEEKS.map(R.lineupStalePoints),
      pickups: STREAK_WEEKS.map(R.pickupDroughtPoints),
      trades: STREAK_WEEKS.map(R.tradeDroughtPoints)
    },
    teams,
    watch,
    // Injury statuses of final weeks' zero-point starters (null = not listed), so reruns skip MFL.
    injury_cache: injuryCache
  };

  // Post the watch list (the workflow passes --post on weekend mornings).
  if (dryRun && watch) console.log(`\nSlack text (dry run, not posted):\n${slackText(watch)}\n`);
  if (post && watch && watch.items.length && watch.posted_on !== etDay()) {
    const text = slackText(watch);
    console.log(`\n${text}\n`);
    const { postToOfficialComms } = require('./slack_post.js');
    const via = await postToOfficialComms(text);
    if (!via) throw new Error('Could not post the lineup watch to Slack');
    console.log(`Posted the Week ${watch.week} lineup watch via ${via}.`);
    watch.posted_on = etDay();
  } else if (post) {
    console.log(watch?.items.length ? `Lineup watch already posted today (${watch.posted_on}).` : 'Nothing on the lineup watch; no post.');
  }

  // Keep the old 'updated' (and skip the commit) when nothing else changed.
  const strip = o => JSON.stringify({ ...o, updated: null, watch: o.watch ? { ...o.watch, checked: null } : o.watch });
  if (previous.updated && strip(previous) === strip(out)) {
    out.updated = previous.updated;
    if (out.watch && previous.watch) out.watch.checked = previous.watch.checked;
  }
  fs.writeFileSync(OUT_PATH, JSON.stringify(out, null, 2) + '\n');

  printBoard(out);
}

function slackText(watch) {
  const lines = watch.items.map(t => {
    const parts = t.flags.map(f => (f.player ? `${f.player} ${f.label}${f.kickoff ? ` (kicks off ${etKickoff(f.kickoff)} ET)` : ''}` : f.label));
    return `• *${t.name}*: ${parts.join('; ')}`;
  });
  return [
    `🩹 *Lineup watch, Week ${watch.week}*`,
    'These starters look unlikely to play:',
    ...lines,
    `_Give them a nudge before kickoff._ <${PAGE_URL}|Owner Pulse>`
  ].join('\n');
}

function printBoard(out) {
  console.log(`Owner Pulse through Week ${out.through_week}:`);
  out.teams.forEach(t => {
    const last = t.weeks[t.weeks.length - 1];
    const why = last ? last.hits.map(h => `${h.label} (${h.points})`).join('; ') : '';
    console.log(`  ${t.score.toFixed(2).padStart(5)}  ${t.level_label.padEnd(12)} ${t.trend.padEnd(9)} ${t.name}${why ? `: ${why}` : ''}`);
  });
  if (out.watch) {
    console.log(`Week ${out.watch.week} lineup watch: ${out.watch.items.length ? '' : 'nothing flagged.'}`);
    out.watch.items.forEach(t => console.log(`  ${t.name}: ${t.flags.map(f => (f.player ? `${f.player} ${f.label}` : f.label)).join('; ')}`));
  }
}

main().catch(err => { console.error(`❌ ${err.message}`); process.exit(1); });
