/**
 * Owner Pulse rules: how much each sign of an inactive owner hurts, as pure functions.
 * Shared by every league that runs the pulse (PBR, BaD), so their bruises mean the same thing.
 * owner_pulse.js gathers the facts from MFL; this file turns them into weekly "hit" points,
 * a rolling score and a bruise level. Tune the numbers here.
 */

// Major: a starter who didn't play because he was on bye or listed out, or an empty starting slot.
const MAJOR_POINTS = 4;

// MFL injury statuses that mean the player wasn't going to play. Questionable is a game-time call, so it never counts.
const INACTIVE_STATUSES = new Set(['Out', 'Doubtful', 'IR', 'IR-R', 'IR-PUP', 'IR-NFI', 'Suspended', 'Holdout', 'RETIRED']);
const isInactiveStatus = s => INACTIVE_STATUSES.has(s) || /^IR\b/.test(s || '');

// Same starting lineup k weeks in a row (k = 1 means it changed this week). Two weeks is fine.
const lineupStalePoints = k => (k <= 2 ? 0 : k === 3 ? 1 : k === 4 ? 2 : 4);
// n weeks in a row without a free-agent or waiver pickup. Tops out at 2 so a lone minor
// never gets past Tender; it takes stacking (or a major) to bruise.
const pickupDroughtPoints = n => (n <= 2 ? 0 : n === 3 ? 0.5 : n === 4 ? 1 : n <= 6 ? 1.5 : 2);
// m weeks in a row without a completed trade; grows slower than pickups.
const tradeDroughtPoints = m => (m <= 4 ? 0 : m <= 8 ? 0.5 : m <= 12 ? 1 : 1.5);
// A stale lineup (3+ weeks) plus no roster move of any kind that week confirms nobody is home.
const COMBO_MULTIPLIER = 1.5;

const ROLLING_WEEKS = 3;

const LEVELS = [
  { key: 'healthy', label: 'Healthy', below: 1 },
  { key: 'tender', label: 'Tender', below: 2.5 },
  { key: 'bruised', label: 'Bruised', below: 4 },
  { key: 'battered', label: 'Battered', below: 6 },
  { key: 'black', label: 'Black & Blue', below: Infinity }
];

const round2 = x => Math.round(x * 100) / 100;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * One team's week.
 *   majors: [{ kind: 'bye' | 'inactive' | 'empty', label }]
 *   lineupStreak, pickupDrought, tradeDrought: counts as above
 *   anyMove: any roster move this week (pickup, drop, trade, IR or taxi move)
 * Returns { hits: [{ kind, label, points }], major, minor, combo, total }.
 */
function scoreWeek({ majors = [], lineupStreak, pickupDrought, tradeDrought, anyMove }) {
  const hits = majors.map(m => ({ kind: m.kind, label: m.label, points: MAJOR_POINTS }));
  const minors = [];
  const stale = lineupStalePoints(lineupStreak);
  if (stale) minors.push({ kind: 'lineup', label: `Same lineup ${lineupStreak} weeks running`, points: stale });
  const pickups = pickupDroughtPoints(pickupDrought);
  if (pickups) minors.push({ kind: 'pickups', label: `No pickups in ${plural(pickupDrought, 'week')}`, points: pickups });
  const trades = tradeDroughtPoints(tradeDrought);
  if (trades) minors.push({ kind: 'trades', label: `No trades in ${plural(tradeDrought, 'week')}`, points: trades });

  const major = majors.length * MAJOR_POINTS;
  let minor = minors.reduce((s, h) => s + h.points, 0);
  const combo = stale > 0 && !anyMove;
  if (combo) {
    const extra = round2(minor * (COMBO_MULTIPLIER - 1));
    minors.push({ kind: 'combo', label: `Stale lineup and no roster moves (×${COMBO_MULTIPLIER})`, points: extra });
    minor += extra;
  }
  return { hits: hits.concat(minors), major, minor: round2(minor), combo, total: round2(major + minor) };
}

/** Average of the last ROLLING_WEEKS weekly totals (fewer early in the season). */
function rollingScore(totals) {
  const last = totals.slice(-ROLLING_WEEKS);
  return last.length ? round2(last.reduce((s, t) => s + t, 0) / last.length) : 0;
}

const levelFor = score => LEVELS.find(l => score < l.below);

/** 'healing' when the score dropped since last week, 'worsening' when it rose. */
function trendFor(prev, score) {
  if (prev == null || Math.abs(score - prev) < 0.01) return 'steady';
  return score < prev ? 'healing' : 'worsening';
}

export {
  MAJOR_POINTS, INACTIVE_STATUSES, COMBO_MULTIPLIER, ROLLING_WEEKS, LEVELS,
  isInactiveStatus, lineupStalePoints, pickupDroughtPoints, tradeDroughtPoints,
  scoreWeek, rollingScore, levelFor, trendFor
};
