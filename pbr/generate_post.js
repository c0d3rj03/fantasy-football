// Gemmy weekly recap: builds a recap of the latest played week with Gemini,
// saves it to data.json (weekly_data[week].recap, shown on the dashboard) and posts it to Slack #officialcomms.
//
// Usage: node generate_post.js [week] ["extra directive"]
// GEMMY_MODE:
//   auto     (default) generate, post to Slack, save to data.json
//   draft    generate into gemmy_drafts/week_<N>.md only. Edit that file, then publish.
//   publish  post gemmy_drafts/week_<N>.md exactly as written, save to data.json, delete the draft
// Env:
//   GEMINI_API_KEY (required to generate)
//   GEMINI_MODEL   comma-separated models to try first; then the newest flash models the key lists
//                  (gemini_models.js). GEMINI_TIMEOUT_MS per try
//   SLACK_BOT_TOKEN + PBR_SLACK_CHANNEL_OFFICIALCOMMS, falling back to SLACK_WEBHOOK_URL
//   PBR_SLACK_CHANNEL_GENERAL / _RANDOM / _TRADE_TALK  read for banter
//   GEMMY_SLACK=0   auto/publish save to data.json without posting to Slack
//   GEMMY_FORCE=1   auto/publish even if this week already has a recap
//   GEMMY_NOTES     extra instruction for Gemmy (same as the second argument)
const fs = require('fs');
const path = require('path');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { modelCandidates } = require('./gemini_models.js');
const { recentTransactions, nextYearFirstRoundOwners } = require('./recent_transactions.js');
const { addMentions, withChannelHeader, teamNamesFrom, DASHBOARD_URL } = require('./slack_mentions.js');
const { postToOfficialComms } = require('./slack_post.js');
const { parseTakes, writeClaudineReplies, assembleDuet } = require('./claudine.js');

const dataPath = path.join(__dirname, 'data.json');
const draftsDir = path.join(__dirname, 'gemmy_drafts');

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS || 90000);
const SLACK_BOT_TOKEN = process.env.SLACK_BOT_TOKEN;
const MODE = process.env.GEMMY_MODE || 'auto';
const POST_TO_SLACK = process.env.GEMMY_SLACK !== '0';
const FORCE = process.env.GEMMY_FORCE === '1';
// Gemmy + Claudine back-and-forth when a Claude key is set (claudine.js); GEMMY_SOLO=1 forces Gemmy's full solo recap.
const DUET = Boolean(process.env.ANTHROPIC_API_KEY) && process.env.GEMMY_SOLO !== '1';
// Channel ID → the secret it came from, so a log names the channel without printing its ID.
const BANTER_CHANNELS = new Map(
  ['PBR_SLACK_CHANNEL_OFFICIALCOMMS', 'PBR_SLACK_CHANNEL_GENERAL', 'PBR_SLACK_CHANNEL_RANDOM', 'PBR_SLACK_CHANNEL_TRADE_TALK']
    .filter(name => process.env[name])
    .map(name => [process.env[name], name])
);
const BANTER_DAYS = 7;

const DIVISION_NAMES = { '00': 'Upper Division', '01': 'Middle Division', '02': 'Lower Division' };

// Gemini writes Markdown; Slack (and the dashboard's parser) use single-asterisk bold and no headings.
function toSlackMrkdwn(text) {
  return (text || '')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/^#{1,6}\s*(.+)$/gm, '*$1*')
    .replace(/^\s*[-*_]{3,}\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function slackApi(method, params) {
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(params)
  });
  return res.json();
}

async function fetchSlackBanter() {
  if (!SLACK_BOT_TOKEN || BANTER_CHANNELS.size === 0) return [];
  const oldest = String(Math.floor(Date.now() / 1000) - BANTER_DAYS * 86400);
  const messages = [];
  for (const [channel, secret] of BANTER_CHANNELS) {
    try {
      const data = await slackApi('conversations.history', { channel, oldest, limit: 40 });
      if (!data.ok) {
        // channel_not_found / not_in_channel: wrong ID in the secret, or the bot isn't in that channel.
        console.warn(`⚠️ Slack history for ${secret} failed: ${data.error}`);
        continue;
      }
      data.messages
        .filter(m => !m.subtype && !m.bot_id && m.text)
        .forEach(m => messages.push({ user: m.user, text: m.text.slice(0, 300), ts: Number(m.ts) }));
    } catch (e) {
      console.warn(`⚠️ Slack history for ${secret} failed: ${e.message}`);
    }
  }
  // Swap user IDs for display names so Gemmy can roast people by name.
  const names = {};
  for (const id of new Set(messages.map(m => m.user).filter(Boolean))) {
    try {
      const info = await slackApi('users.info', { user: id });
      if (info.ok) names[id] = info.user.profile?.display_name || info.user.real_name || id;
    } catch (e) { /* keep the ID */ }
  }
  return messages
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 40)
    .map(m => `${names[m.user] || m.user || 'someone'}: ${m.text}`);
}

// Latest final week: Weeks 1-12 from weekly_data, Weeks 13-17 from postseason.final_weeks.
function latestPlayedWeek(pbrData) {
  const played = Object.values(pbrData.weekly_data || {}).filter(w => w.played).map(w => Number(w.week));
  played.push(...postseasonFinalWeeks(pbrData));
  return played.length ? Math.max(...played) : null;
}

const postseasonFinalWeeks = pbrData => (pbrData.postseason?.status === 'official' ? (pbrData.postseason.final_weeks || []).map(Number) : []);

const ORDINAL = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th' };
// RULES.md §6: who is cut after each postseason week, and what comes next.
const POSTSEASON_WEEK_NOTES = {
  13: 'Week 13: no cut. Next: after Week 14 the lowest running total in each division is eliminated (4th place).',
  14: 'Week 14: FIRST CUT, the lowest running total in each division is out (4th place). Next: after Week 15 the lowest of the last three is out (3rd).',
  15: 'Week 15: SECOND CUT, the lowest of the last three is out (3rd place). Two teams per division remain; Weeks 16 and 17 decide 1st and 2nd on running totals.',
  16: 'Week 16: no cut. One week left: after Week 17 the higher running total wins each division.',
  17: 'Week 17: FINAL. The higher running total wins each division; the other team is 2nd.'
};
// Next season's pick slot (every round) by postseason finish (RULES.md §6).
const DRAFT_SLOT = { '02': { 1: 'x.01', 2: 'x.02', 3: 'x.03', 4: 'x.04' }, '01': { 1: 'x.05', 2: 'x.06', 3: 'x.07', 4: 'x.08' }, '00': { 1: 'x.12', 2: 'x.11', 3: 'x.10', 4: 'x.09' } };

// The next cut after a postseason week (RULES.md §6): after Week 13 it is Week 14's, after 14 it is 15's.
const NEXT_CUT = { 13: 14, 14: 15 };

/**
 * Postseason week summary (Weeks 13-17) from data.json postseason (the fetcher's guillotine).
 * Built around the two stories of a guillotine week, per division:
 *  - ground: who gained or lost ground this week (week score against the rest of the division,
 *    place and gap to the leader before and after the week);
 *  - risk: who is in danger of the next cut (cushion over the lowest surviving total), or in
 *    Weeks 15-16 the gap in the two-team final.
 * Also this week's cut with the draft slot it costs, and (Lower) who owns next year's 1st.
 * firstRoundOwners (optional): { originalFid: ownerFid } for next year's 1st-round picks.
 */
function buildPostseasonSummary(pbrData, weekNum, firstRoundOwners = null) {
  const post = pbrData.postseason;
  const round = n => (n == null ? null : Math.round(n * 100) / 100);
  const nameOf = id => Object.values(post.divisions).flatMap(d => d.teams).find(t => t.id === id)?.name || id;
  const nextCut = NEXT_CUT[weekNum] || null;
  const weekScores = [];
  const divisions = {};
  for (const [code, d] of Object.entries(post.divisions)) {
    const live = d.teams.filter(t => t.cumulative?.[weekNum] != null);
    const now = t => t.cumulative[weekNum];
    const week = t => t.scores?.[weekNum] ?? 0;
    // Before this week: last week's running total (Week 13: the head-start bonus).
    const before = t => now(t) - week(t);
    const rank = (teams, val) => new Map([...teams].sort((a, b) => val(b) - val(a)).map((t, i) => [t.id, i + 1]));
    const placeNow = rank(live, now);
    const placeBefore = rank(live, before);
    const weekRank = rank(live, week);
    const leaderNow = Math.max(...live.map(now));
    const leaderBefore = Math.max(...live.map(before));
    // Still alive after this week's cut, and the lowest of them: the line for the next cut.
    const survivors = live.filter(t => !(t.out_after === weekNum));
    const cutLine = survivors.length ? Math.min(...survivors.map(now)) : 0;
    const weekValues = live.map(week);
    const swing = live.length > 1 ? Math.max(...weekValues) - Math.min(...weekValues) : 0;

    const teams = [...live].sort((a, b) => now(b) - now(a)).map(t => {
      weekScores.push({ team: t.name, division: DIVISION_NAMES[code], score: t.scores?.[weekNum] });
      const cut = t.out_after === weekNum;
      const won = weekNum === 17 && t.place === 1;
      const owner = code === '02' && firstRoundOwners ? firstRoundOwners[t.id] : null;
      const others = live.filter(o => o.id !== t.id);
      const othersAvg = others.length ? others.reduce((sum, o) => sum + week(o), 0) / others.length : 0;
      const cushion = now(t) - cutLine;
      return {
        team: t.name,
        week_score: round(t.scores?.[weekNum]),
        week_rank_in_division: weekRank.get(t.id),
        ground_vs_division: round(week(t) - othersAvg),
        running_total: round(now(t)),
        place: placeNow.get(t.id),
        place_before_week: placeBefore.get(t.id),
        behind_leader: round(leaderNow - now(t)),
        behind_leader_before_week: round(leaderBefore - before(t)),
        head_start_bonus: round(t.mfl_bonus ?? t.bonus),
        ...(nextCut && !cut ? {
          cushion_over_cut_line: round(cushion),
          ...(cushion === 0 ? { on_the_block: `lowest total: cut after Week ${nextCut} unless it outscores a team above` } : {}),
          ...(cushion > 0 && cushion <= swing ? { in_danger: true } : {})
        } : {}),
        ...(cut ? { result: `ELIMINATED this week: ${ORDINAL[t.place]} place (next year's picks: ${DRAFT_SLOT[code][t.place]})` } : {}),
        ...(won ? { result: `WINS THE DIVISION (next year's picks: ${DRAFT_SLOT[code][1]})${code === '00' ? ', SEASON CHAMPION' : ''}` } : {}),
        ...(owner ? { owns_own_next_year_1st: owner === t.id, ...(owner !== t.id ? { next_year_1st_owned_by: nameOf(owner) } : {}) } : {})
      };
    });

    const byGround = [...teams].sort((a, b) => b.ground_vs_division - a.ground_vs_division);
    const division = {
      biggest_gainer: byGround.length ? `${byGround[0].team} (${byGround[0].ground_vs_division >= 0 ? '+' : ''}${byGround[0].ground_vs_division} vs the rest of the division)` : null,
      biggest_loser: byGround.length > 1 ? `${byGround.at(-1).team} (${byGround.at(-1).ground_vs_division} vs the rest of the division)` : null,
      teams,
      already_out: d.teams.filter(t => t.out_after != null && t.out_after < weekNum).map(t => `${t.name}: ${ORDINAL[t.place]} (out after Week ${t.out_after})`)
    };
    if (nextCut && survivors.length > 1) {
      const order = [...survivors].sort((a, b) => now(a) - now(b));
      division.cut_watch = {
        next_cut_after_week: nextCut,
        on_the_block: order[0].name,
        gap_to_safety: round(now(order[1]) - now(order[0])),
        danger_margin: round(swing),
        in_danger: order.slice(1).filter(t => now(t) - cutLine <= swing).map(t => `${t.name} (${round(now(t) - cutLine)} ahead of the cut line)`),
        safe: order.slice(1).filter(t => now(t) - cutLine > swing).map(t => `${t.name} (${round(now(t) - cutLine)} ahead)`)
      };
    } else if ((weekNum === 15 || weekNum === 16) && survivors.length === 2) {
      const [lead, trail] = [...survivors].sort((a, b) => now(b) - now(a));
      division.final_race = {
        weeks_left: 17 - weekNum,
        leader: lead.name,
        trailer: trail.name,
        gap: round(now(lead) - now(trail)),
        per_week_needed: round((now(lead) - now(trail)) / (17 - weekNum))
      };
    }
    divisions[DIVISION_NAMES[code]] = division;
  }
  const scored = weekScores.filter(s => s.score != null);
  const high = scored.reduce((a, b) => (b.score > a.score ? b : a), scored[0]);
  const low = scored.reduce((a, b) => (b.score < a.score ? b : a), scored[0]);
  return {
    week: weekNum,
    postseason: true,
    this_week: POSTSEASON_WEEK_NOTES[weekNum],
    how_to_read: 'ground_vs_division = week score minus the average week score of the division\'s other teams (positive = gained ground on the pack). place_before_week and behind_leader_before_week are the standings before this week (Week 13: the head-start bonus alone). cushion_over_cut_line = running total minus the lowest surviving total; danger_margin = the gap between the division\'s best and worst week scores this week, so a team inside it could be cut by a week like this one.',
    week_high_score: high ? { team: high.team, division: high.division, score: round(high.score) } : null,
    week_low_score: low ? { team: low.team, division: low.division, score: round(low.score) } : null,
    divisions
  };
}

// Weeks 9-11: the last quarter before the postseason, where each division's stakes differ (see buildPrompt).
const isFinalQuarterStretch = (quarter, weekOfQuarter) => quarter === 3 && weekOfQuarter < 4;

// 1 = best in the division.
const rankIn = (values, v) => values.filter(x => x > v).length + 1;

// What the team's full Potential Points would have won that its actual score didn't:
// H2H losses where PP beat the opponent's score, and a missed top-2 where PP beat the division's 2nd-best other score.
function winsLeftOnBench(team, divisionTeams, matchups) {
  const missed = [];
  for (const m of matchups) {
    const [me, opp] = m.team1.id === team.id ? [m.team1, m.team2] : m.team2.id === team.id ? [m.team2, m.team1] : [];
    if (me && me.score < opp.score && team.pp > opp.score) missed.push(`H2H win vs ${opp.name}`);
  }
  const others = divisionTeams.filter(t => t.id !== team.id).map(t => t.score).sort((a, b) => b - a);
  if (!team.battle_vp && others.length >= 2 && team.pp > others[1]) missed.push('in-division top-2 VP');
  return missed;
}

// A compact summary of the week, so the prompt stays well inside free-tier token limits.
// firstRoundOwners (optional): { originalFid: ownerFid } for next year's 1st-round picks.
function buildWeekSummary(pbrData, weekNum, firstRoundOwners = null) {
  const w = pbrData.weekly_data[String(weekNum)];
  const next = pbrData.weekly_data[String(weekNum + 1)];
  const round = n => (n == null ? null : Math.round(n * 100) / 100);

  const allScores = Object.values(w.battle_royale).flat();
  const high = allScores.reduce((a, b) => (b.score > a.score ? b : a));
  const low = allScores.reduce((a, b) => (b.score < a.score ? b : a));
  const nameOf = id => allScores.find(t => t.id === id)?.name || id;
  const weekOfQuarter = ((weekNum - 1) % 4) + 1;

  const summary = {
    week: weekNum,
    quarter: w.quarter,
    week_of_quarter: weekOfQuarter,
    weekly_high_score: { team: high.name, score: high.score, prize: '$10' },
    weekly_low_score: { team: low.name, score: low.score },
    head_to_head: w.matchups.map(m => `${m.team1.name} ${m.team1.score} vs ${m.team2.name} ${m.team2.score}`),
    division_battle_royale: Object.fromEntries(Object.entries(w.battle_royale).map(([div, teams]) => {
      const scores = teams.map(t => t.score);
      const pps = teams.map(t => t.pp);
      return [div, teams.map(t => {
        const missed = winsLeftOnBench(t, teams, w.matchups);
        return {
          team: t.name,
          score: t.score,
          score_rank_in_division: rankIn(scores, t.score),
          potential: round(t.pp),
          potential_rank_in_division: rankIn(pps, t.pp),
          bench_points_left: round(t.pp - t.score),
          top2_vp: t.battle_vp,
          ...(missed.length ? { wins_left_on_bench: missed } : {})
        };
      })];
    })),
    quarter_standings: Object.fromEntries(Object.entries(w.quarter_standings).map(([div, teams]) => [
      div,
      teams.map(t => ({ team: t.name, vp: t.vp, record: `${t.wins}-${t.losses}-${t.ties}`, pf: round(t.pf), potential_points: round(t.pp) }))
    ]))
  };

  if (isFinalQuarterStretch(w.quarter, weekOfQuarter)) {
    const byDiv = code => Object.values(w.quarter_standings).find(teams => teams[0]?.division === code) || [];
    const weeksLeft = 12 - weekNum;
    // Each team's PP in every played week of this quarter, so "how far short" can be judged against real weekly swings.
    const quarterWeeks = [];
    for (let k = (w.quarter - 1) * 4 + 1; k <= weekNum; k++) quarterWeeks.push(k);
    const weeklyPp = id => quarterWeeks.map(k => round(Object.values(pbrData.weekly_data[String(k)]?.battle_royale || {}).flat().find(t => t.id === id)?.pp));
    // Relegation after Week 12 = lowest quarter PP in Upper and Middle (the Middle leader is being promoted, so is exempt).
    const relegationWatch = code => {
      const teams = byDiv(code);
      const leaderId = code === '01' ? [...teams].sort((a, b) => b.vp - a.vp || b.pf - a.pf)[0]?.id : null;
      const sorted = teams.filter(t => t.id !== leaderId).sort((a, b) => a.pp - b.pp);
      return sorted.map((t, i) => ({
        team: t.name,
        quarter_pp: round(t.pp),
        weekly_pp_this_quarter: weeklyPp(t.id),
        ...(i === 0 ? { status: 'IN THE RELEGATION SPOT', pp_short_of_safety: round(sorted[1] ? sorted[1].pp - t.pp : 0) } : { pp_cushion_over_relegation_spot: round(t.pp - sorted[0].pp) })
      }));
    };
    // Promotion = most quarter VP; ties go to the higher quarter PF. Up to 3 VP per remaining week.
    const promotionRace = code => {
      const teams = [...byDiv(code)].sort((a, b) => b.vp - a.vp || b.pf - a.pf);
      const leader = teams[0];
      return teams.map((t, i) => ({
        team: t.name,
        vp: t.vp,
        vp_behind_leader: leader.vp - t.vp,
        quarter_pf: round(t.pf),
        status: i === 0 ? 'LEADS (tiebreak: higher quarter PF)' : t.vp + 3 * weeksLeft < leader.vp ? 'ELIMINATED' : 'STILL ALIVE',
        // Positive = more quarter PF than the leader, so this team wins a VP tie with it.
        ...(i > 0 ? { quarter_pf_vs_leader: round(t.pf - leader.pf) } : {})
      }));
    };
    summary.final_quarter_stakes = {
      weeks_left_before_postseason_divisions_lock: weeksLeft,
      ...(weeksLeft === 1 ? { note: 'Week 12 is the LAST regular-season week. Up to 3 VP each (2 H2H wins + top-2 in division). P&R is decided after it.' } : {}),
      upper_relegation_watch: relegationWatch('00'),
      middle_promotion_race: promotionRace('01'),
      middle_relegation_watch: relegationWatch('01'),
      lower_promotion_race: promotionRace('02')
    };
    if (firstRoundOwners) {
      summary.final_quarter_stakes.lower_division_next_year_first = byDiv('02').map(t => {
        const owner = firstRoundOwners[t.id];
        return { team: t.name, owns_own_next_year_1st: owner === t.id, ...(owner && owner !== t.id ? { owned_by: nameOf(owner) } : {}) };
      });
    }
  }

  // Weeks 4/8/12: the fetcher's P&R for this quarter (Week 12 has no next week to compare with).
  const pr = pbrData.promotion_relegation?.[String(w.quarter)];
  if (weekNum % 4 === 0 && pr) {
    const up = { '01': '00', '02': '01' };
    const down = { '00': '01', '01': '02' };
    summary.promotion_relegation = [
      ...Object.entries(pr.promoted || {}).map(([div, id]) => `${nameOf(id)}: ${DIVISION_NAMES[div]} -> ${DIVISION_NAMES[up[div]]} (PROMOTED)`),
      ...Object.entries(pr.relegated || {}).map(([div, id]) => `${nameOf(id)}: ${DIVISION_NAMES[div]} -> ${DIVISION_NAMES[down[div]]} (RELEGATED)`)
    ];
  } else if (weekNum % 4 === 0 && next) {
    const moves = [];
    Object.entries(next.active_divisions).forEach(([id, div]) => {
      const before = w.active_divisions[id];
      if (before !== div) moves.push(`${nameOf(id)}: ${DIVISION_NAMES[before]} -> ${DIVISION_NAMES[div]} (${div < before ? 'PROMOTED' : 'RELEGATED'})`);
    });
    summary.promotion_relegation = moves;
  }

  // Week 12: the postseason divisions and each team's Week 13 head start.
  const post = pbrData.postseason;
  if (weekNum === 12 && post?.status === 'official') {
    summary.postseason_divisions = Object.fromEntries(Object.entries(post.divisions).map(([code, d]) => [
      DIVISION_NAMES[code],
      d.teams.map(t => ({ team: t.name, week_13_head_start_bonus: round(t.mfl_bonus ?? t.bonus), season_avg: t.avg }))
    ]));
  }
  return summary;
}

// Last BANTER_DAYS of MFL transactions (recent_transactions.js). A failed fetch only costs the section.
async function fetchTransactions() {
  try {
    return await recentTransactions(BANTER_DAYS);
  } catch (e) {
    console.warn(`⚠️ MFL transactions fetch failed: ${e.message}`);
    return [];
  }
}

// Weeks 9-11 only: who owns each team's next-year 1st (for the Lower Division's 1.01 race). A failed fetch only drops that field.
async function fetchFirstRoundOwners() {
  try {
    return await nextYearFirstRoundOwners();
  } catch (e) {
    console.warn(`⚠️ MFL futureDraftPicks fetch failed: ${e.message}`);
    return null;
  }
}

// What this week is about, for Gemmy's instructions.
function weekFocus(summary) {
  const { week, quarter, week_of_quarter } = summary;
  if (summary.postseason) {
    return {
      13: 'Week 13 opens the postseason guillotine. Nobody is cut yet. Each division\'s story: who gained ground on the head-start order this week (ground_vs_division, place_before_week to place, behind_leader_before_week to behind_leader) and who is at risk of the FIRST CUT after Week 14 (cut_watch: on_the_block, gap_to_safety, in_danger).',
      14: 'Week 14 is the FIRST CUT. Name the team eliminated in each division (4th place) and roast it. Then each division\'s story: who gained ground this week and who is at risk of the SECOND CUT after Week 15 (cut_watch: on_the_block, gap_to_safety, in_danger).',
      15: 'Week 15 is the SECOND CUT. Name the team eliminated in each division (3rd place). Then each division\'s story: who gained ground this week and the two-week final it sets up (final_race: who trails, the gap, per_week_needed).',
      16: 'Week 16: no cut, one week left. Each division\'s story: who gained ground in the final this week and what the trailing team must make up in Week 17 to avoid finishing 2nd (final_race).',
      17: 'Week 17 is the FINAL. Crown the Season Champion (Upper Division winner, $200; runner-up $50), the Middle and Lower Division winners (the Lower winner gets next year\'s 1.01 if it owns its own 1st), and console the runners-up.'
    }[week] || `Week ${week} of the postseason guillotine.`;
  }
  if (week === 12) return 'This is Week 12, the END of the regular season. Final Promotion & Relegation is the headline: celebrate the promoted division winners and roast the relegated teams (relegation is decided by lowest Potential Points, i.e. the shallowest, thinnest roster). These moves set the POSTSEASON divisions (postseason_divisions in the data): tease the Weeks 13-17 guillotine in each division, who got the biggest head start (week_13_head_start_bonus), and that the Upper Division plays for the Season Champion title.';
  if (week_of_quarter === 4) return `This is Week ${week}, the END of Quarter ${quarter}. Promotion & Relegation is the headline: celebrate the promoted division winners and roast the relegated teams (relegation is decided by lowest Potential Points, i.e. the shallowest, thinnest roster).`;
  if (isFinalQuarterStretch(quarter, week_of_quarter)) return `Week ${week} is in Quarter 3, the LAST quarter before the postseason${week_of_quarter === 1 ? ' (VP reset to 0 this week)' : ''}. The divisions teams finish in after Week 12 are the divisions they play the postseason in, so each division has different stakes. Build each division's part around ITS stakes (see FINAL-QUARTER STAKES), using final_quarter_stakes in the data.`;
  if (week_of_quarter >= 2) return `Week ${week} is past the halfway mark of Quarter ${quarter}. Turn up the heat on relegation candidates: the lowest Potential Points in the Upper and Middle divisions, and who is chasing promotion in Middle and Lower.`;
  return `Week ${week} opens Quarter ${quarter}. Everyone's VP was reset to 0, so set the tone for the new quarter's race.`;
}

// League rules, this stretch's stakes, the week's data, transactions and banter. Shared by Gemmy and Claudine.
function leagueContext(summary, banter, transactions = []) {
  const { week, quarter, week_of_quarter } = summary;
  // Weeks 9-11: what each division is actually playing for, and what matters most in each.
  const finalStakes = isFinalQuarterStretch(quarter, week_of_quarter) ? [
    '',
    'FINAL-QUARTER STAKES (Weeks 9-11; what each division is playing for, in priority order):',
    '- UPPER DIVISION: the only division that plays for the Season Champion title ($200) in the postseason, so staying up is everything. Headline: relegation. The team in the relegation spot (lowest quarter PP, see upper_relegation_watch) is about to get kicked out of the title race and forfeit next year\'s 3rd-round pick; name how far short of safety it is and who is barely hanging on. Next: this week\'s single-game showings against the division (score_rank_in_division, potential_rank_in_division), praising whoever topped the division and roasting whoever finished last, especially a bottom PP that drags them toward relegation. Points left on the bench rank BELOW all of that: mention them briefly at most, never as an Upper team\'s main story.',
    '- MIDDLE DIVISION: the last chance to climb into the Upper Division (and the title race) before the postseason. Only the VP leader goes up, so wins and VP are the story: the promotion race (middle_promotion_race, vp_behind_leader) and who gained or lost ground this week. Here bench points DO hurt when they cost a win: call out every wins_left_on_bench entry for a Middle team (an H2H loss or a missed top-2 VP the bench would have won) as VP thrown away in a promotion race. The relegation spot (middle_relegation_watch) is a secondary threat: it drops a team to the Lower Division and costs next year\'s 3rd-round pick.',
    '- LOWER DIVISION: these teams can\'t reach the title, so their trophy is the Lower Division postseason, whose winner gets next season\'s 1.01 pick (only worth it if they own their own 1st; see lower_division_next_year_first, and roast anyone fighting for a 1.01 another team owns). The smart play is to get better for the future (trading veterans for future picks and young talent) while staying strong enough to win the Lower postseason. Judge their trades and waiver moves on that: a smart sell-off for picks, or gutting the roster so far they can\'t compete for 1.01. Note that winning the Lower quarter promotes a team to the Middle Division (+5 tokens) but takes it out of the 1.01 race (Middle postseason picks are x.05-x.08). Bench points matter little here.',
    '- PROMOTION ALSO STARTS THE 2027 CLIMB: final divisions after Week 12 are next season\'s Q1 divisions, so a team promoted now opens 2027 one division higher (Lower to Middle, Middle to Upper).',
    week_of_quarter === 3
      ? '- ONE WEEK LEFT: Week 12 is the last regular-season week. For each race, spell out exactly what each team needs in Week 12: the PP a relegation-spot team must make up (compare to weekly_pp_this_quarter to say whether that has ever happened), the VP each STILL ALIVE team needs and who wins a VP tie (higher quarter PF), and who is ELIMINATED. Name who controls their own destiny.'
      : '- Week 12 decides it all, so frame this week as building toward that.'
  ] : [];

  // Weeks 12-17: how the postseason works (RULES.md §6).
  const postseasonRules = week >= 12 ? [
    '',
    'POSTSEASON (Weeks 13-17):',
    '- Every team plays on, inside its post-Week-12 division. No head-to-head games (MFL shows matchups only to put teams side by side; their W/L means nothing). Each team\'s weekly scores ADD UP into a running total.',
    '- Week 13 starts with a head-start bonus from the regular season: Upper Division teams above the division\'s average PF get 5x the difference (rewards the best teams); Middle and Lower Division teams get 5x how far their average PP was below the division\'s best (a catch-up for weaker rosters).',
    '- The guillotine: after Week 14 the lowest running total in each division is eliminated (4th place), after Week 15 the next lowest (3rd). Weeks 16 and 17 decide 1st and 2nd between the last two.',
    '- Upper Division winner = Season Champion ($200), runner-up $50.',
    '- Next season\'s draft slot in every round comes from the finish: Lower 1st-4th = x.01-x.04, Middle 1st-4th = x.05-x.08, Upper 1st-4th = x.12, x.11, x.10, x.09. So a Lower Division title is the 1.01 (worth it only if the team owns its own 1st).'
  ] : [];

  if (summary.postseason) {
    return [
      'LEAGUE RULES:',
      '- 12 teams in 3 divisions of 4 (Upper, Middle, Lower). Superflex, 10 starters. Dynasty league.',
      ...postseasonRules,
      '',
      `POSTSEASON WEEK ${week} DATA: ${JSON.stringify(summary)}`,
      '',
      `RECENT TRANSACTIONS (MFL, last ${BANTER_DAYS} days; trades first, then waiver claims with FAAB bids, free-agent moves, IR moves; newest first in each):`,
      transactions.length ? transactions.join('\n') : '(no transactions this week)',
      '',
      `SLACK BANTER (last ${BANTER_DAYS} days, newest first):`,
      banter.length ? banter.join('\n') : '(quiet week, nobody said anything)'
    ].join('\n');
  }

  return [
    'LEAGUE RULES:',
    '- 12 teams in 3 divisions of 4 (Upper, Middle, Lower). Superflex, 10 starters.',
    '- Each week a team earns up to 3 Victory Points (VP): 1 per win in its two head-to-head games against teams from the other divisions, plus 1 VP if it has a top-2 score in its own division (the "Battle Royale").',
    '- Quarters are Weeks 1-4, 5-8, 9-12. VP, PF, PP and W-L-T reset each quarter.',
    '- After Weeks 4, 8 and 12: the 1st-place (most VP) team in Middle and Lower is promoted; the lowest Potential Points team in Upper and Middle is relegated.',
    '- Potential Points (PP) is what the best possible lineup from the whole roster would have scored. Low PP means a shallow roster with no depth (injuries and bye weeks drag it down too). It has NOTHING to do with how well a manager set the lineup, so never blame low PP or relegation on bad lineup decisions. Lineup blunders are bench_points_left (potential minus actual score), a separate thing.',
    '- Weekly high score wins $10.',
    ...finalStakes,
    ...postseasonRules,
    '',
    `WEEK ${week} DATA: ${JSON.stringify(summary)}`,
    '',
    `RECENT TRANSACTIONS (MFL, last ${BANTER_DAYS} days; trades first, then waiver claims with FAAB bids, free-agent moves, IR moves; newest first in each):`,
    transactions.length ? transactions.join('\n') : '(no transactions this week)',
    '',
    `SLACK BANTER (last ${BANTER_DAYS} days, newest first):`,
    banter.length ? banter.join('\n') : '(quiet week, nobody said anything)'
  ].join('\n');
}

const POSTSEASON_HEADLINES = {
  13: 'the biggest move of the opener (who gained the most ground, or who fell onto the chopping block)',
  14: 'the three teams cut this week (4th place)',
  15: 'the three teams cut this week (3rd place) and the finals that are set',
  16: 'the closest final, and who gained ground in it',
  17: 'the Season Champion and the other division winners'
};

/**
 * Gemmy's prompt. duet: Gemmy writes 5 short takes for Claudine to answer (claudine.js), not a full recap.
 */
function buildPrompt(summary, banter, extraDirective, transactions = [], { duet = false } = {}) {
  const { week, quarter, week_of_quarter } = summary;
  const finalStretch = isFinalQuarterStretch(quarter, week_of_quarter);
  const common = [
    `- ${weekFocus(summary)}`,
    '- Weave in the Slack banter below and roast managers by name for their trash talk and excuses.',
    '- Use the recent transactions below for observations: who won or got fleeced in a trade, desperate or overpriced waiver bids, panic drops, a team hoarding QBs, a roster turning into an injury ward. Tie moves to this week\'s results or the standings race where they fit (a contender buying, a relegation candidate selling, a player cut right before he went off).',
    '- Use only the numbers, players and moves given. Do not invent scores, players or trades.',
    '- Slack formatting: *bold* with single asterisks, _italics_. No # headings, no tables. Write emojis as Unicode characters, not :shortcodes:.'
  ];

  const writing = duet ? [
    'WRITE YOUR HALF of a two-voice weekly recap for Slack. You co-host with Claudine, the commissioner\'s AI (a dry numbers nerd built on Claude). She will reply to each of your takes, agreeing or arguing, so be bold and opinionated: give her something to react to.',
    ...common,
    `- Write exactly 5 takes, in this order: (1) the week's headline: ${summary.postseason ? (POSTSEASON_HEADLINES[week] || 'the week\'s biggest postseason story') : 'the high and low scores'}; (2) Upper Division; (3) Middle Division; (4) Lower Division; (5) the juiciest transaction or banter roast.`,
    summary.postseason && week <= 16 ? `- Each division take is about two things: who gained ground this week, and ${week <= 14 ? `who is at risk of being cut after Week ${week + 1} (cut_watch)` : 'who is at risk of finishing 2nd in the final (final_race)'}. Use the exact gaps.` : null,
    '- Each take: 1-2 punchy sentences, under 260 characters, with a funny emoji on the punchline.',
    '- Output ONLY the takes, each on its own line in the form "TAKE: <emoji> <SHORT TOPIC> | <take>", e.g. "TAKE: 👑 UPPER | ...". No title, intro or sign-off.'
  ] : [
    'WRITE a hilarious, ruthless weekly recap for Slack:',
    ...common,
    summary.postseason
      ? '- Cover only the noteworthy stuff: the cuts, then in each division who gained ground this week and who is at risk of being cut next (or the gap in the final). The high and low scores only where they drive that. Skip filler.'
      : finalStretch
        ? '- Cover only the noteworthy stuff: blowouts, nail-biters, the high and low scores, the relegation and promotion races. Skip filler.'
        : '- Cover only the noteworthy stuff: blowouts, nail-biters, the high and low scores, big points left on the bench, the standings race. Skip filler.',
    '- Pick the 2-4 juiciest transactions; skip routine ones.',
    '- Short paragraphs and bullet lines starting with •. Keep it under 2,500 characters.',
    `- Layout: open with a title line like "🎙️ *GEMMY'S WEEKLY DISPATCH: WEEK ${week} RECAP* 🎙️". Each section header is a bold line with a fitting emoji at each end (e.g. "👑 *UPPER DIVISION: ...* 🔪"). Drop a funny emoji on most punchlines (🤑 🗑️ 🪦 🍿 👻 🍼), not just at the end.`
  ];

  return [
    'You are Gemmy, the official snarky AI mascot of the PBR (Premier Battle Royale) dynasty fantasy football league.',
    '',
    ...writing,
    extraDirective ? `- Extra instruction from the commissioner: ${extraDirective}` : null,
    '',
    leagueContext(summary, banter, transactions)
  ].filter(line => line !== null).join('\n');
}

// Tries each model in order, with a timeout per try, so one slow, overloaded or retired model doesn't sink the run.
async function generateWithGemini(prompt) {
  if (!GEMINI_API_KEY) throw new Error('GEMINI_API_KEY environment variable missing');
  const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
  const models = await modelCandidates(GEMINI_API_KEY);
  console.log(`Gemini models to try: ${models.join(', ')}.`);
  for (const name of models) {
    const started = Date.now();
    try {
      const model = genAI.getGenerativeModel({ model: name }, { timeout: GEMINI_TIMEOUT_MS });
      const result = await model.generateContent(prompt);
      const text = toSlackMrkdwn(result.response.text());
      if (!text) throw new Error('empty response');
      console.log(`Gemini ${name} answered in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
      return text;
    } catch (err) {
      console.warn(`⚠️ Gemini ${name} failed after ${((Date.now() - started) / 1000).toFixed(1)}s: ${err.message}`);
    }
  }
  throw new Error(`No Gemini model produced a recap (tried ${models.join(', ')})`);
}

// Gemmy's 5 takes, Claudine's reply to each, one post. If Claude fails, Gemmy's takes go out alone.
async function generateDuet(summary, banter, notes, transactions) {
  const takes = parseTakes(await generateWithGemini(buildPrompt(summary, banter, notes, transactions, { duet: true })));
  if (!takes.length) throw new Error('Gemmy wrote no takes');
  let claudine = null;
  try {
    claudine = await writeClaudineReplies(takes, leagueContext(summary, banter, transactions));
  } catch (err) {
    console.warn(`⚠️ Claudine failed (${err.message}); posting Gemmy's takes alone.`);
  }
  return assembleDuet(summary.week, takes, claudine);
}

// Where a week's recap lives: weekly_data[week].recap (Weeks 1-12) or postseason.recaps[week] (13-17).
function recapSlot(pbrData, weekNum) {
  if (weekNum > 12) {
    if (!postseasonFinalWeeks(pbrData).includes(weekNum)) return null;
    const post = pbrData.postseason;
    return {
      postseason: true,
      label: `postseason.recaps["${weekNum}"]`,
      get: () => post.recaps?.[weekNum],
      set: recap => { post.recaps = { ...(post.recaps || {}), [weekNum]: recap }; }
    };
  }
  const weekObj = pbrData.weekly_data?.[String(weekNum)];
  if (!weekObj?.played) return null;
  return { postseason: false, quarter: weekObj.quarter, label: `weekly_data["${weekNum}"].recap`, get: () => weekObj.recap, set: recap => { weekObj.recap = recap; } };
}

async function publish(pbrData, slot, weekNum, recap) {
  // Post first, save second: a failed post leaves no recap, so a rerun tries again.
  if (POST_TO_SLACK) {
    // @channel, the dashboard link and owner @mentions go only into the Slack copy; data.json (the dashboard) keeps the plain recap.
    const header = slot.postseason
      ? withChannelHeader(addMentions(recap, teamNamesFrom(pbrData)), `Week ${weekNum} postseason totals on the PBR dashboard`, `${DASHBOARD_URL}postseason.html`)
      : withChannelHeader(addMentions(recap, teamNamesFrom(pbrData)), `Week ${weekNum} results & standings on the PBR dashboard`);
    const via = await postToOfficialComms(header);
    if (!via) throw new Error('Could not post to Slack (no working bot token/channel or webhook)');
    console.log(`Posted to Slack via ${via}.`);
  } else {
    console.log('GEMMY_SLACK=0: not posting to Slack.');
  }
  slot.set(recap);
  fs.writeFileSync(dataPath, JSON.stringify(pbrData, null, 2));
  console.log(`Saved recap to data.json ${slot.label}.`);
}

async function generatePost() {
  if (!['auto', 'draft', 'publish'].includes(MODE)) throw new Error(`Unknown GEMMY_MODE "${MODE}" (auto, draft, publish)`);

  const pbrData = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  const [weekArg, ...rest] = process.argv.slice(2).filter(a => a.trim() !== '');
  const weekNum = weekArg ? Number(weekArg) : latestPlayedWeek(pbrData);
  const slot = recapSlot(pbrData, weekNum);
  if (!slot) throw new Error(`Week ${weekNum} has not been played (or is missing from data.json)`);
  const draftPath = path.join(draftsDir, `week_${weekNum}.md`);

  if (MODE !== 'draft' && slot.get() && !FORCE) {
    console.log(`Week ${weekNum} already has a recap. Skipping (set GEMMY_FORCE=1 to post it again).`);
    return;
  }

  if (MODE === 'publish') {
    if (!fs.existsSync(draftPath)) throw new Error(`No draft at gemmy_drafts/week_${weekNum}.md. Run with GEMMY_MODE=draft first.`);
    const recap = fs.readFileSync(draftPath, 'utf8').trim();
    if (!recap) throw new Error(`gemmy_drafts/week_${weekNum}.md is empty`);
    console.log(`Publishing gemmy_drafts/week_${weekNum}.md:\n\n${recap}\n`);
    await publish(pbrData, slot, weekNum, recap);
    fs.unlinkSync(draftPath);
    return;
  }

  const banter = await fetchSlackBanter();
  const transactions = await fetchTransactions();
  // Next year's 1st-round owners: the Weeks 9-11 Lower 1.01 race, and the postseason Lower Division.
  const wantsOwners = slot.postseason || isFinalQuarterStretch(slot.quarter, ((weekNum - 1) % 4) + 1);
  const firstRoundOwners = wantsOwners ? await fetchFirstRoundOwners() : null;
  console.log(`Week ${weekNum}: ${banter.length} Slack banter messages, ${transactions.length} MFL transactions.`);
  const summary = slot.postseason ? buildPostseasonSummary(pbrData, weekNum, firstRoundOwners) : buildWeekSummary(pbrData, weekNum, firstRoundOwners);
  const notes = rest.join(' ') || process.env.GEMMY_NOTES || '';
  const recap = DUET
    ? await generateDuet(summary, banter, notes, transactions)
    : await generateWithGemini(buildPrompt(summary, banter, notes, transactions));
  console.log(`\n${recap}\n`);

  if (MODE === 'draft') {
    fs.mkdirSync(draftsDir, { recursive: true });
    fs.writeFileSync(draftPath, recap + '\n');
    console.log(`Draft saved to gemmy_drafts/week_${weekNum}.md. Edit it, then run with GEMMY_MODE=publish.`);
    return;
  }
  await publish(pbrData, slot, weekNum, recap);
}

if (require.main === module) {
  generatePost().catch(err => {
    console.error('❌ Gemmy recap failed:', err.message);
    process.exit(1);
  });
}

module.exports = { buildWeekSummary, buildPostseasonSummary, buildPrompt, leagueContext, latestPlayedWeek };
