/**
 * PBR Owner Pulse: a "bruise" for owners who look absent → pbr/pulse_data.json (pulse.html).
 *
 *   node owner_pulse.js           rebuild pulse_data.json and print the board
 *   node owner_pulse.js --post    also post this week's lineup warnings to #officialcomms
 *                                 (at most once per Eastern-time day, and only if there are any)
 *   node owner_pulse.js --dry-run print that Slack text instead of posting it
 *
 * The scoring is shared with BaD: common/owner_pulse.js (engine), common/pulse_rules.js (points) and
 * common/pulse_view.js (the page). This file supplies PBR's facts: final weeks and postseason cuts
 * from data.json, and Slack through slack_post.js.
 */
const path = require('path');
const { pathToFileURL } = require('url');

const { LEAGUE_ID, YEAR, MFL_HOST } = require('./config.js');

const OUT_PATH = path.join(__dirname, 'pulse_data.json');
const DATA_PATH = path.join(__dirname, 'data.json');
const PAGE_URL = 'https://c0d3rj03.github.io/fantasy-football/pbr/pulse.html';
const LAST_WEEK = 17;

async function main() {
  let pbrData;
  try { pbrData = JSON.parse(require('fs').readFileSync(DATA_PATH, 'utf8')); } catch { pbrData = null; }
  if (!pbrData) throw new Error('data.json is missing; run mfl_scores_fetcher.js first');

  // A team cut in the postseason isn't scored after its cut.
  const outAfter = {};
  Object.values(pbrData.postseason?.divisions || {}).forEach(d => d.teams.forEach(t => { if (t.out_after) outAfter[t.id] = t.out_after; }));

  const { runOwnerPulse } = await import(pathToFileURL(path.join(__dirname, '..', 'common', 'owner_pulse.js')).href);
  await runOwnerPulse({
    leagueId: LEAGUE_ID,
    year: YEAR,
    host: MFL_HOST,
    userAgent: 'pbr-owner-pulse',
    outPath: OUT_PATH,
    pageUrl: PAGE_URL,
    lastWeek: LAST_WEEK,
    // Final weeks: regular season from data.json, postseason weeks once final there too.
    finalWeeks: async () => [
      ...Object.values(pbrData.weekly_data || {}).filter(w => w.played).map(w => w.week),
      ...(Array.isArray(pbrData.postseason?.final_weeks) ? pbrData.postseason.final_weeks : [])
    ],
    season: async () => ({ outAfter, activeIn: (fid, week) => !(outAfter[fid] && week > outAfter[fid]) }),
    post: text => require('./slack_post.js').postToOfficialComms(text)
  });
}

main().catch(err => { console.error(`❌ ${err.message}`); process.exit(1); });
