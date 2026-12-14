#!/usr/bin/env node
// Commish flag: a team that trades away its own draft pick for a season it has not paid
// must pay that season's dues within 3 days, or the trade is voided (bylaws, RULES.md §7).
// Reads MFL TRADE transactions (this MFL year and last) and ledger.json dues;
// writes pick_dues.json for ledger.html. Read-only on MFL; no login.
//
//   node pbr/pick_dues.js            # writes pick_dues.json and prints the flags
//   node pbr/pick_dues.js --dry-run  # prints only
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

async function main() {
  const dry = process.argv.includes('--dry-run');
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
  if (dry) return;
  const prev = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
  const body = { grace_days: GRACE_DAYS, flags };
  if (prev && JSON.stringify({ grace_days: prev.grace_days, flags: prev.flags }) === JSON.stringify(body)) return console.log('pick_dues.json unchanged.');
  fs.writeFileSync(OUT, JSON.stringify({ updated: new Date().toISOString(), ...body }, null, 1) + '\n');
}

if (require.main === module) main().catch(err => { console.error(err.message); process.exit(1); });
module.exports = { ownPicksTraded, buildFlags };
