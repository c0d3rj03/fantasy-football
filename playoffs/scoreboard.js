/**
 * Builds the playoff scoreboard snapshot (playoffs/index.html reads it).
 *
 *   node playoffs/scoreboard.js --out <dir>                    one snapshot
 *   node playoffs/scoreboard.js --out <dir> --loop 11 --push   one a minute for up to 11 minutes while
 *                                                              games are on, committing and pushing <dir>
 *
 * Read-only on MFL (public exports, no login). Browsers can't call MFL from our pages (MFL only allows
 * its own domain), so the workflow fetches and publishes, and the page polls the published file.
 *
 * <dir> gets latest.json plus snap/<minute>.json (minutes since 1970). GitHub's raw host caches a path
 * for 5 minutes, so the page asks for a new path each minute instead of re-reading latest.json.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { API_HOST, HOST, LEAGUES, SEASON, WEEKS } from './config.js';

const FULL_GAME = 3600;
const KEEP_MINUTES = 60;
const list = x => (x == null ? [] : Array.isArray(x) ? x : [x]);
const round2 = n => Math.round(n * 100) / 100;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function mfl(host, params) {
  const url = `https://${host}/${SEASON}/export?${new URLSearchParams({ ...params, JSON: '1' })}`;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'PlayoffScoreboard' }, signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (body.error) throw new Error(body.error.$t || 'MFL error');
      return body;
    } catch (err) {
      if (attempt === 3) throw new Error(`${params.TYPE} ${params.L || ''}: ${err.message}`);
      await sleep(attempt * 3000);
    }
  }
}

/** Names, brackets and players: they don't change during a run, so they are read once. */
async function loadStatic() {
  const players = new Map(list((await mfl(API_HOST, { TYPE: 'players' })).players?.player).map(p => [p.id, p]));
  const leagues = [];
  for (const cfg of LEAGUES) {
    const { league } = await mfl(HOST, { TYPE: 'league', L: cfg.id });
    const teams = new Map(list(league.franchises.franchise).map(f => [f.id, f.name]));
    const brackets = [];
    if (!cfg.cumulative) {
      const index = await mfl(HOST, { TYPE: 'playoffBrackets', L: cfg.id });
      for (const b of list(index.playoffBrackets?.playoffBracket)) {
        const { playoffBracket } = await mfl(HOST, { TYPE: 'playoffBracket', L: cfg.id, BRACKET_ID: b.id });
        brackets.push({ name: b.name, prize: b.bracketWinnerTitle, rounds: list(playoffBracket.playoffRound) });
      }
    }
    leagues.push({ cfg, teams, brackets });
  }
  return { players, leagues };
}

/** Where a team plays this week: its bracket, round name, opponent and the round's other games. */
export function findBracketGame(brackets, week, fid) {
  for (const b of brackets) {
    const at = b.rounds.findIndex(r => Number(r.week) === week);
    if (at < 0) continue;
    const games = list(b.rounds[at].playoffGame)
      .map(g => [g.home?.franchise_id, g.away?.franchise_id])
      .filter(g => g[0] && g[1]);
    const mine = games.find(g => g.includes(fid));
    if (!mine) continue;
    const left = b.rounds.length - 1 - at;
    return {
      stage: `${b.name}, ${['final', 'semifinal'][left] || 'first round'}`,
      prize: b.prize,
      opponent: mine.find(id => id !== fid),
      others: games.filter(g => g !== mine)
    };
  }
  return null;
}

/**
 * One team's side. MFL's score includes any score adjustment (PBR's running total), so
 * carry = score minus what the starters have scored this week.
 */
export function buildSide(franchise, name, players) {
  const starters = list(franchise.players?.player)
    .filter(p => p.status === 'starter')
    .map(p => {
      const info = players.get(p.id) || {};
      return {
        id: p.id, name: info.name || `Player ${p.id}`, pos: info.position || '', team: info.team || '',
        pts: Number(p.score) || 0, sec: p.gameSecondsRemaining === '' ? null : Number(p.gameSecondsRemaining)
      };
    });
  const score = Number(franchise.score) || 0;
  const week = round2(starters.reduce((sum, p) => sum + p.pts, 0));
  return { id: franchise.id, name, score, week, carry: round2(score - week), starters };
}

export function buildLeague({ cfg, teams, brackets }, liveScoring, week, players) {
  const matchups = list(liveScoring.matchup).map(m => list(m.franchise));
  const all = new Map([...matchups.flat(), ...list(liveScoring.franchise)].map(f => [f.id, f]));
  const game = cfg.cumulative ? null : findBracketGame(brackets, week, cfg.fid);
  const base = { key: cfg.key, name: cfg.name, url: `https://${HOST}/${SEASON}/home/${cfg.id}` };
  const opponent = game?.opponent
    ?? (cfg.cumulative ? matchups.find(m => m.some(f => f.id === cfg.fid))?.find(f => f.id !== cfg.fid)?.id : null);
  if (!opponent || !all.has(opponent) || !all.has(cfg.fid)) return { ...base, me: null };

  const side = id => buildSide(all.get(id), teams.get(id) || id, players);
  return {
    ...base,
    cumulative: !!cfg.cumulative,
    stage: cfg.cumulative
      ? (week === 17 ? 'Division final, last week' : week === 16 ? 'Division final, week 1 of 2' : 'Division guillotine')
      : game.stage,
    prize: game?.prize || '',
    me: side(cfg.fid),
    opp: side(opponent),
    others: (game?.others || []).map(g => g.map(id => ({ name: teams.get(id) || id, score: Number(all.get(id)?.score) || 0 })))
  };
}

/**
 * NFL games. MFL's nflSchedule servers disagree during a game (some still say 3600 long after kickoff),
 * so the clock is the lowest one seen here, on any player's row, or in the previous snapshot.
 */
export function buildGames(nflSchedule, leagues, previous = []) {
  const clock = new Map();
  const see = (team, sec) => {
    if (team && Number.isFinite(sec)) clock.set(team, Math.min(sec, clock.get(team) ?? FULL_GAME));
  };
  for (const l of leagues) for (const s of [l.me, l.opp]) for (const p of s?.starters || []) see(p.team, p.sec);

  return list(nflSchedule?.matchup).map(m => {
    const teams = list(m.team);
    const away = teams.find(t => t.isHome === '0') || teams[0];
    const home = teams.find(t => t !== away);
    const before = previous.find(g => g.away === away.id && g.home === home.id);
    see(away.id, m.gameSecondsRemaining ? Number(m.gameSecondsRemaining) : before?.sec);
    see(home.id, before?.sec);
    const pts = (t, old) => (t.score === '' || t.score == null ? old ?? null : Number(t.score));
    return {
      away: away.id, home: home.id, kick: Number(m.kickoff) * 1000,
      sec: Math.min(clock.get(away.id) ?? FULL_GAME, clock.get(home.id) ?? FULL_GAME),
      awayPts: pts(away, before?.awayPts), homePts: pts(home, before?.homePts)
    };
  }).sort((a, b) => a.kick - b.kick);
}

async function takeSnapshot(fixed, previous) {
  const live = [];
  for (const { cfg } of fixed.leagues) live.push((await mfl(HOST, { TYPE: 'liveScoring', L: cfg.id, DETAILS: '1' })).liveScoring);
  const week = Number(live[0].week);
  const { nflSchedule } = await mfl(API_HOST, { TYPE: 'nflSchedule', W: String(week) });
  const leagues = fixed.leagues.map((l, i) => buildLeague(l, live[i], week, fixed.players));
  const games = buildGames(nflSchedule, leagues, previous?.week === week ? previous.games : []);
  return { updated: Date.now(), week, leagues, games };
}

/** A game is on, or kicks off before the next scheduled run would start. */
export const gamesOn = (games, now) =>
  games.some(g => g.sec > 0 && g.kick - 12 * 60000 <= now && now <= g.kick + 5 * 3600000);

function publish(dir, snap, push) {
  const minute = Math.floor(Date.now() / 60000);
  const snapDir = join(dir, 'snap');
  mkdirSync(snapDir, { recursive: true });
  for (const f of readdirSync(snapDir)) if (parseInt(f, 10) < minute - KEEP_MINUTES) rmSync(join(snapDir, f));
  const text = JSON.stringify(snap);
  writeFileSync(join(snapDir, `${minute}.json`), text);
  writeFileSync(join(dir, 'latest.json'), text);
  if (!push) return;
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'inherit' });
  git('add', '-A');
  git('commit', '-qm', `live scores, week ${snap.week} [skip ci]`);
  git('push', '-q', 'origin', 'HEAD:live-scores');
}

async function main() {
  const arg = name => { const i = process.argv.indexOf(name); return i < 0 ? null : process.argv[i + 1]; };
  const out = arg('--out');
  if (!out) throw new Error('Usage: node playoffs/scoreboard.js --out <dir> [--loop <minutes>] [--push]');
  const push = process.argv.includes('--push');
  const until = Date.now() + (Number(arg('--loop')) || 0) * 60000;

  const fixed = await loadStatic();
  let snap = null;
  let failures = 0;
  for (;;) {
    const started = Date.now();
    try {
      snap = await takeSnapshot(fixed, snap);
      if (!WEEKS.includes(snap.week)) return console.log(`Week ${snap.week} is not a playoff week. Nothing to do.`);
      publish(out, snap, push);
      failures = 0;
      console.log(new Date().toISOString(), snap.leagues.map(l => (l.me ? `${l.key} ${l.me.score}-${l.opp.score}` : `${l.key} no game`)).join(' | '));
    } catch (err) {
      // One bad minute (MFL or git) shouldn't end the run; three in a row should.
      console.error(err.message);
      if (++failures === 3 || Date.now() >= until) throw err;
    }
    if (snap && !gamesOn(snap.games, Date.now())) return;
    const next = started + 60000;
    if (next > until) return;
    await sleep(Math.max(0, next - Date.now()));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => { console.error(err); process.exit(1); });
}
