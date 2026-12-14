#!/usr/bin/env node
// Commish flag: a team that trades away its own draft pick for a season it has not paid
// must pay that season's dues within 3 days, or the trade is voided (bylaws, RULES.md §7).
// Reads MFL TRADE transactions (this MFL year and last) and ledger.json dues;
// writes pick_dues.json for ledger.html. Read-only on MFL; no login.
//
//   node pbr/pick_dues.js            # writes pick_dues.json and prints the flags
//   node pbr/pick_dues.js --notify   # also DMs the commissioner on Slack about unpaid trades
//   node pbr/pick_dues.js --dry-run  # prints only (with --notify: prints the DM text, sends nothing)
//
// Slack DM (--notify): once when a team first owes dues for a traded pick, and once more if
// it is still unpaid after the grace days. Sent state is kept in pick_dues.json `notified`.
// Env: SLACK_BOT_TOKEN (bot scope chat:write; im:write lets it open the DM itself),
// PBR_COMMISH_SLACK_ID (Slack member ID) or else PBR_SLACK_OWNERS["0001"].
const fs = require('fs');
const path = require('path');
const { LEAGUE_ID, YEAR, MFL_HOST } = require('./config.js');

const GRACE_DAYS = 3;
const OUT = path.join(__dirname, 'pick_dues.json');
const DAY = 86400000;

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'pbr-pick-dues' }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return res.json();
}

// Own future picks each franchise gave up, from MFL trade transactions.
// Asset ids: FP_<original franchise>_<year>_<round>.
function ownPicksTraded(transactions) {
  const out = [];
  for (const t of transactions) {
    const date = new Date(Number(t.timestamp) * 1000).toISOString().slice(0, 10);
    for (const [fid, gave] of [[t.franchise, t.franchise1_gave_up], [t.franchise2, t.franchise2_gave_up]]) {
      for (const a of String(gave || '').split(',')) {
        const m = a.match(/^FP_(\d{4})_(\d{4})_(\d+)$/);
        if (m && m[1] === fid) out.push({ fid, season: +m[2], round: +m[3], date });
      }
    }
  }
  return out;
}

// One row per team and pick season (seasons after the current one).
function buildFlags(picks, ledger) {
  const groups = {};
  for (const p of picks) {
    if (p.season <= ledger.current_season) continue;
    const k = `${p.fid}_${p.season}`;
    (groups[k] = groups[k] || { fid: p.fid, season: p.season, trades: [] }).trades.push({ date: p.date, round: p.round });
  }
  const rows = Object.values(groups).map(g => {
    g.trades.sort((a, b) => a.date.localeCompare(b.date) || a.round - b.round);
    const first = g.trades[0].date;
    const paid = ledger.entries.filter(e => e.type === 'dues' && e.fid === g.fid && e.season === g.season).map(e => e.date).sort()[0] || null;
    let status, days = null;
    if (!paid) status = 'unpaid';
    else {
      days = Math.round((Date.parse(paid) - Date.parse(first)) / DAY);
      status = days <= 0 ? 'paid_before' : days <= GRACE_DAYS ? 'paid_in_time' : 'paid_late';
    }
    return { fid: g.fid, season: g.season, first_trade: first, rounds: [...new Set(g.trades.map(t => t.round))].sort((a, b) => a - b), trades: g.trades, dues_paid: paid, days_after_trade: days, status };
  });
  const order = { unpaid: 0, paid_late: 1, paid_in_time: 2, paid_before: 3 };
  return rows.sort((a, b) => order[a.status] - order[b.status] || a.season - b.season || a.fid.localeCompare(b.fid));
}

const PAGE = 'https://c0d3rj03.github.io/fantasy-football/pbr/ledger.html';
const addDays = (d, n) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);

function commishSlackId() {
  if (process.env.PBR_COMMISH_SLACK_ID) return process.env.PBR_COMMISH_SLACK_ID.trim();
  try { return JSON.parse(process.env.PBR_SLACK_OWNERS || '{}')['0001'] || null; } catch { return null; }
}

async function slack(method, token, body) {
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body)
  });
  return res.json();
}

/** DMs the commissioner. Returns true when Slack accepted the message. */
async function dmCommish(text) {
  const token = process.env.SLACK_BOT_TOKEN;
  const user = commishSlackId();
  if (!token || !user) {
    console.warn('⚠️ No Slack DM: needs SLACK_BOT_TOKEN and PBR_COMMISH_SLACK_ID (or PBR_SLACK_OWNERS["0001"]).');
    return false;
  }
  let channel = user;
  const open = await slack('conversations.open', token, { users: user });
  if (open.ok) channel = open.channel.id;
  else console.warn(`conversations.open: ${open.error}${open.needed ? ` (needs ${open.needed})` : ''}; posting to the member ID instead.`);
  const data = await slack('chat.postMessage', token, { channel, text, mrkdwn: true, unfurl_links: false });
  if (!data.ok) console.warn(`⚠️ Slack DM failed: ${data.error}${data.needed ? ` (needs scope ${data.needed})` : ''}`);
  return !!data.ok;
}

// Messages owed now: new unpaid team-seasons, and unpaid ones whose grace days have run out.
function dueMessages(flags, notified, names, today) {
  const out = [];
  for (const f of flags.filter(x => x.status === 'unpaid')) {
    const key = `${f.fid}_${f.season}`;
    const deadline = addDays(f.first_trade, GRACE_DAYS);
    const picks = f.rounds.map(r => `${f.season} R${r}`).join(', ');
    const team = names[f.fid] || f.fid;
    if (!notified[key]) {
      out.push({ key, text: `:rotating_light: *PBR dues check:* *${team}* traded its ${picks} on ${f.first_trade} but hasn't paid ${f.season} dues. Bylaws: pay within ${GRACE_DAYS} days (by ${deadline}) or the trade is voided. (Already paid on LeagueSafe? The ledger just needs a sync.)\n<${PAGE}|Ledger · Commish check>` });
    } else if (today > deadline && !notified[`${key}_deadline`]) {
      out.push({ key: `${key}_deadline`, text: `:alarm_clock: *PBR dues check:* *${team}* still hasn't paid ${f.season} dues; the ${GRACE_DAYS}-day window for its ${picks} trade ended ${deadline}.\n<${PAGE}|Ledger · Commish check>` });
    }
  }
  return out;
}

async function main() {
  const dry = process.argv.includes('--dry-run');
  const notify = process.argv.includes('--notify');
  const ledger = JSON.parse(fs.readFileSync(path.join(__dirname, 'ledger.json'), 'utf8'));
  const tx = [];
  for (const y of [Number(YEAR) - 1, Number(YEAR)]) {
    const j = await getJson(`https://${MFL_HOST}/${y}/export?TYPE=transactions&L=${LEAGUE_ID}&TRANS_TYPE=TRADE&JSON=1`);
    tx.push(...[].concat((j.transactions && j.transactions.transaction) || []));
  }
  const flags = buildFlags(ownPicksTraded(tx), ledger);
  for (const f of flags) {
    console.log(`${f.status.padEnd(13)} ${f.fid} ${f.season} R${f.rounds.join('/')} first traded ${f.first_trade}, dues ${f.dues_paid || 'NOT PAID'}${f.days_after_trade !== null ? ` (${f.days_after_trade} days after)` : ''}`);
  }
  const open = flags.filter(f => f.status === 'unpaid');
  console.log(open.length ? `\n${open.length} team-season(s) traded picks without paying dues.` : '\nNo unpaid pick trades.');
  const prev = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
  const notified = { ...((prev && prev.notified) || {}) };
  if (notify) {
    const names = {};
    for (const [fid, t] of Object.entries(ledger.teams)) names[fid] = Object.entries(t.names).sort()[Object.keys(t.names).length - 1][1];
    const today = new Date().toISOString().slice(0, 10);
    for (const m of dueMessages(flags, notified, names, today)) {
      if (dry) { console.log(`\n[DM, dry run] ${m.text}`); continue; }
      if (await dmCommish(m.text)) { notified[m.key] = today; console.log(`DM sent: ${m.key}`); }
      else process.exitCode = 1;
    }
  }
  if (dry) return;
  const body = { grace_days: GRACE_DAYS, flags, notified };
  const same = prev && JSON.stringify({ grace_days: prev.grace_days, flags: prev.flags, notified: prev.notified || {} }) === JSON.stringify(body);
  if (same) return console.log('pick_dues.json unchanged.');
  fs.writeFileSync(OUT, JSON.stringify({ updated: new Date().toISOString(), ...body }, null, 1) + '\n');
}

if (require.main === module) main().catch(err => { console.error(err.message); process.exit(1); });
module.exports = { ownPicksTraded, buildFlags, dueMessages };
