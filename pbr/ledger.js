#!/usr/bin/env node
// PBR money ledger CLI (ledger.json). See CLAUDE.md "Money ledger".
//
//   node pbr/ledger.js check
//       Reconciles every LeagueSafe league (sum of its entries = the balance LeagueSafe shows,
//       payouts per team = LeagueSafe's payout list) and prints each season's pool.
//   node pbr/ledger.js add --date 2027-02-05 --ls 2027 --season 2028 --type dues --fid 0001 --amount 110 [--via Venmo] [--note "..."] [--award "..."]
//       Appends one entry. Amounts are from the pot's side: + money in, - money out.
//       Types: dues, mfl_share, mfl_fee, award, transfer, refund, adjustment.
//   node pbr/ledger.js balance --ls 2026 --amount 2547.08 [--checked 2026-12-14]
//       Records the balance LeagueSafe shows for a league (what `check` compares against).
//   node pbr/ledger.js awards [season]
//       Prizes earned so far from data.json (ledger_awards.js), per team, plus what is still open.
//   node pbr/ledger.js book-awards <season> --date YYYY-MM-DD [--apply]
//       Writes those earned prizes as paid award entries once LeagueSafe pays them out.
//       Dry run unless --apply. Add the token-draw and Empire Pot prizes with `add`.
const fs = require('fs');
const path = require('path');
const { earnedAwards } = require('./ledger_awards.js');

const FILE = path.join(__dirname, 'ledger.json');
const TYPES = ['dues', 'mfl_share', 'mfl_fee', 'award', 'transfer', 'refund', 'adjustment'];
const load = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
const save = l => fs.writeFileSync(FILE, JSON.stringify(l, null, 1) + '\n');
const r2 = n => Math.round(n * 100) / 100;
const money = n => (n < 0 ? '-' : '') + '$' + Math.abs(n).toFixed(2);

function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const k = argv[i].slice(2);
      o[k] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    } else o._.push(argv[i]);
  }
  return o;
}

function teamName(l, fid, year) {
  const t = l.teams[fid];
  if (!t) return fid;
  let n = fid;
  for (const y of Object.keys(t.names).sort()) if (+y <= year) n = t.names[y];
  return n;
}

function seasonSummary(l) {
  const seasons = [...new Set(l.entries.map(e => e.season).filter(Boolean))].sort();
  let carry = 0;
  const rows = [];
  for (const s of seasons) {
    if (s > l.current_season) break;
    const sum = t => r2(l.entries.filter(e => e.season === s && t.includes(e.type)).reduce((a, e) => a + e.amount, 0));
    const row = { season: s, carry: r2(carry), dues: sum(['dues', 'mfl_share']), mfl: sum(['mfl_fee']), awards: sum(['award']), other: sum(['refund', 'adjustment']) };
    row.end = r2(row.carry + row.dues + row.mfl + row.awards + row.other);
    carry = row.end;
    rows.push(row);
  }
  return rows;
}

function check(l) {
  let ok = true;
  console.log('LeagueSafe reconciliation');
  for (const [y, ls] of Object.entries(l.leaguesafe)) {
    const es = l.entries.filter(e => e.ls_year === +y);
    const bal = r2(es.reduce((a, e) => a + e.amount, 0));
    const paid = {};
    for (const e of es) if (e.fid && e.amount < 0 && ['award', 'mfl_fee', 'refund'].includes(e.type)) paid[e.fid] = r2((paid[e.fid] || 0) - e.amount);
    const fids = new Set([...Object.keys(paid), ...Object.keys(ls.payouts || {})]);
    const bad = [...fids].filter(f => Math.abs((paid[f] || 0) - ((ls.payouts || {})[f] || 0)) > 0.005);
    const balOk = Math.abs(bal - ls.balance) < 0.005;
    if (!balOk || bad.length) ok = false;
    console.log(`  ${y} (#${ls.id}): ledger ${money(bal)} vs LeagueSafe ${money(ls.balance)} ${balOk ? 'OK' : 'MISMATCH'}` +
      (bad.length ? `; payout mismatch: ${bad.map(f => `${f} ledger ${money(paid[f] || 0)} vs LS ${money(ls.payouts[f] || 0)}`).join(', ')}` : ''));
  }
  console.log('\nSeason pools (carryover + dues + MFL + awards = end)');
  for (const r of seasonSummary(l)) {
    console.log(`  ${r.season}: ${money(r.carry)} + ${money(r.dues)} + ${money(r.mfl)} + ${money(r.awards)}${r.other ? ' + ' + money(r.other) : ''} = ${money(r.end)}`);
  }
  const future = l.entries.filter(e => e.type === 'dues' && e.season > l.current_season);
  const bySeason = {};
  for (const e of future) bySeason[e.season] = r2((bySeason[e.season] || 0) + e.amount);
  console.log('\nFuture dues held: ' + Object.entries(bySeason).map(([s, a]) => `${s} ${money(a)}`).join(', '));
  if (!ok) { console.error('\nLedger does not match LeagueSafe.'); process.exitCode = 1; }
}

function add(l, o) {
  const need = ['date', 'ls', 'type', 'amount'];
  for (const k of need) if (o[k] === undefined) throw new Error(`--${k} is required`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.date)) throw new Error('--date must be YYYY-MM-DD');
  if (!TYPES.includes(o.type)) throw new Error(`--type must be one of ${TYPES.join(', ')}`);
  if (o.fid && !l.teams[o.fid]) throw new Error(`unknown franchise ${o.fid} (use 0001-0012)`);
  const amount = Number(o.amount);
  if (!Number.isFinite(amount)) throw new Error('--amount must be a number');
  const e = { date: o.date, ls_year: +o.ls, season: o.season ? +o.season : null, type: o.type, fid: o.fid || null, amount: r2(amount), via: o.via || 'LeagueSafe' };
  if (o.award) e.award = o.award;
  if (o.note) e.note = o.note;
  if (e.type !== 'transfer' && !e.season) throw new Error('--season is required (the season the money is for)');
  if (!l.leaguesafe[e.ls_year]) console.warn(`Note: no leaguesafe entry for ${e.ls_year} yet; add it with "balance".`);
  l.entries.push(e);
  l.entries.sort((a, b) => a.date.localeCompare(b.date) || a.ls_year - b.ls_year);
  save(l);
  console.log('Added', JSON.stringify(e));
}

function awards(l, season) {
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'data.json'), 'utf8'));
  return earnedAwards(data, l, season);
}

function main() {
  const o = args(process.argv.slice(2));
  const cmd = o._[0];
  const l = load();
  if (cmd === 'check') return check(l);
  if (cmd === 'add') return add(l, o);
  if (cmd === 'balance') {
    const y = String(o.ls);
    l.leaguesafe[y] = l.leaguesafe[y] || { id: o.id ? +o.id : null, payouts: {} };
    l.leaguesafe[y].balance = r2(Number(o.amount));
    l.leaguesafe_checked = o.checked || new Date().toISOString().slice(0, 10);
    save(l);
    return check(l);
  }
  if (cmd === 'awards' || cmd === 'book-awards') {
    const season = +(o._[1] || l.current_season);
    const { awards: list, pending } = awards(l, season);
    const per = {};
    for (const a of list) per[a.fid] = r2((per[a.fid] || 0) + a.amount);
    for (const a of list) console.log(`  ${a.when.padEnd(26)} ${a.award.padEnd(48)} ${teamName(l, a.fid, season).padEnd(24)} ${money(a.amount)}`);
    console.log('\nPer team: ' + Object.entries(per).sort((a, b) => b[1] - a[1]).map(([f, a]) => `${teamName(l, f, season)} ${money(a)}`).join(', '));
    console.log(`Earned so far: ${money(list.reduce((s, a) => s + a.amount, 0))}`);
    if (pending.length) console.log('Still open: ' + pending.map(p => `${p.award}${p.amount ? ' ' + money(p.amount) : ''}`).join('; '));
    if (cmd === 'book-awards') {
      if (!o.date) throw new Error('--date (the LeagueSafe payout date) is required');
      if (l.entries.some(e => e.type === 'award' && e.season === season)) throw new Error(`season ${season} already has award entries`);
      if (!o.apply) return console.log('\nDry run. Add --apply to write these as paid awards.');
      for (const a of list) l.entries.push({ date: o.date, ls_year: season, season, type: 'award', fid: a.fid, amount: -a.amount, via: 'LeagueSafe', award: a.award });
      l.entries.sort((a, b) => a.date.localeCompare(b.date) || a.ls_year - b.ls_year);
      save(l);
      console.log(`\nBooked ${list.length} awards.`);
    }
    return;
  }
  console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 20).map(s => s.replace(/^\/\/ ?/, '')).join('\n'));
}

try { main(); } catch (err) { console.error(err.message); process.exit(1); }
