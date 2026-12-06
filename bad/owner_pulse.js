/**
 * BaD Owner Pulse: a "bruise" for owners who look absent → bad/pulse_data.json (pulse.html).
 *
 *   node owner_pulse.js           rebuild pulse_data.json and print the board
 *   node owner_pulse.js --post    also post this week's lineup warnings to #general (webhook
 *                                 BAD_SLACK_WEBHOOK_URL), at most once per Eastern day, only if there are any
 *   node owner_pulse.js --dry-run print that Slack text instead of posting it
 *
 * The scoring is shared with PBR: common/owner_pulse.js (engine), common/pulse_rules.js (points) and
 * common/pulse_view.js (the page). This file supplies BaD's facts:
 *   Final weeks: BaD has no data.json, so a week is final once its NFL games are over (8 h after its
 *     last kickoff, the same line the engine uses for transactions).
 *   Season over: after Week 14 only the top 6 play on, per MFL's playoff bracket. Teams outside it
 *     stop being scored after Week 14; a playoff team stops after the final week it lost. The two
 *     first-round byes aren't scored in Week 15 (their lineups don't count).
 */
import path from 'path';
import { fileURLToPath } from 'url';
import { LEAGUE_ID, SEASON_YEAR, MFL_HOST } from './config.js';
import { runOwnerPulse } from '../common/owner_pulse.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, 'pulse_data.json');
const PAGE_URL = 'https://c0d3rj03.github.io/fantasy-football/bad/pulse.html';
const LAST_WEEK = 17;
const LAST_REGULAR_WEEK = 14;

const asArray = x => (Array.isArray(x) ? x : x ? [x] : []);

// Who is still playing after the regular season, from MFL's playoff bracket. Until the bracket is
// seeded (after Week 14) everyone counts.
async function playoffSeason({ mfl, finalWeeks }) {
  const everyone = { activeIn: () => true };
  let bracket;
  try {
    const list = asArray((await mfl.league('playoffBrackets')).playoffBrackets?.playoffBracket);
    if (!list.length) return everyone;
    bracket = (await mfl.league('playoffBracket', `&BRACKET_ID=${list[0].id}`)).playoffBracket;
  } catch (e) {
    console.warn(`⚠️ Playoff bracket unavailable (${e.message}); everyone counts as still playing.`);
    return everyone;
  }
  const firstWeek = {}; // first playoff week each team plays (Week 16 for the byes)
  const lostIn = {};
  const final = new Set(finalWeeks);
  asArray(bracket?.playoffRound).forEach(round => {
    const week = parseInt(round.week, 10);
    asArray(round.playoffGame).forEach(g => {
      const sides = [g.home, g.away].filter(s => s?.franchise_id);
      sides.forEach(s => { firstWeek[s.franchise_id] = Math.min(firstWeek[s.franchise_id] || Infinity, week); });
      if (sides.length === 2 && final.has(week) && sides.every(s => s.points != null && s.points !== '')) {
        const [a, b] = sides.map(s => parseFloat(s.points));
        if (a !== b) lostIn[(a < b ? sides[0] : sides[1]).franchise_id] = week;
      }
    });
  });
  if (!Object.keys(firstWeek).length) return everyone;

  const league = (await mfl.league('league')).league;
  const outAfter = {};
  const outNote = {};
  asArray(league?.franchises?.franchise).forEach(f => {
    if (!firstWeek[f.id]) { outAfter[f.id] = LAST_REGULAR_WEEK; outNote[f.id] = 'missed the playoffs'; }
    else if (lostIn[f.id]) { outAfter[f.id] = lostIn[f.id]; outNote[f.id] = `out of the playoffs in Wk ${lostIn[f.id]}`; }
  });
  const activeIn = (fid, week) => week <= LAST_REGULAR_WEEK
    || (!!firstWeek[fid] && week >= firstWeek[fid] && !(lostIn[fid] && week > lostIn[fid]));
  return { activeIn, outAfter, outNote };
}

await runOwnerPulse({
  leagueId: LEAGUE_ID,
  year: SEASON_YEAR,
  host: MFL_HOST,
  userAgent: 'bad-owner-pulse',
  outPath: OUT_PATH,
  pageUrl: PAGE_URL,
  lastWeek: LAST_WEEK,
  finalWeeks: async ({ schedule, now }) => Object.keys(schedule).map(Number).filter(w => schedule[w].end && schedule[w].end <= now),
  season: playoffSeason,
  post: async text => {
    const { postToSlack } = await import('./themed_matchups.js');
    await postToSlack(text);
    return 'webhook';
  }
}).catch(err => { console.error(`❌ ${err.message}`); process.exit(1); });
