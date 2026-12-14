#!/usr/bin/env node
// BaD money ledger CLI (ledger.json). See bad/CLAUDE.md "Money ledger".
//
//   node bad/ledger.js check
//       Prints the league balance held in savings (cash = opening + payments + payouts + MFL fees), checks it equals
//       pool + later dues + team balances, compares it with the savings balance entered, and lists who owes.
//       Exits 1 if the ledger doesn't add up or savings is short.
//   node bad/ledger.js add --date 2027-02-05 --season 2028 --type payment --fid 0002 --amount 110 [--via Venmo] [--note "..."] [--award "..."]
//       Appends one entry. Team rows are signed from the team's account:
//         dues / mfl_share  -  (charged)        payment  +   award  +   payout  -   opening  +   adjustment  +/-
//       applied: a note that a prize (or part) was kept toward future dues. No money moves and no
//       balance changes (the prize credit already covers the next dues); it only marks the prize settled.
//       mfl_fee is cash paid to MFL (-), with no --fid. gift is the commissioner's own money put into the pool (+, no --fid).
//   node bad/ledger.js charge-dues --season 2028 --date 2027-02-01 [--amount 110] [--apply]
//       Charges every team that season's dues (dry run unless --apply).
//   node bad/ledger.js balance --amount 2215.43 [--checked 2026-12-13]
//       Records the savings balance (interest-bearing: at or above the ledger is a pass).
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ledger.json');
const TYPES = ['opening', 'dues', 'mfl_share', 'payment', 'award', 'payout', 'mfl_fee', 'gift', 'applied', 'adjustment'];
const SIGN = { dues: -1, mfl_share: -1, payment: 1, award: 1, payout: -1, mfl_fee: -1, gift: 1, applied: 1, opening: 1 };
const load = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
const save = l => fs.writeFileSync(FILE, JSON.stringify(l, null, 1) + '\n');
const r2 = n => Math.round(n * 100) / 100;
const money = n => (n < 0 ? '-' : '') + '$' + Math.abs(n).toFixed(2);

const cashOf = e => ['opening', 'payment', 'payout', 'mfl_fee', 'gift'].includes(e.type) ? e.amount : 0;
const acctOf = e => e.fid && !['mfl_fee', 'gift', 'applied'].includes(e.type) ? e.amount : 0;
const poolOf = e => ['dues', 'mfl_share', 'award', 'adjustment'].includes(e.type) ? -e.amount : ['mfl_fee', 'gift'].includes(e.type) ? e.amount : 0;

function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) { const k = argv[i].slice(2); const v = argv[i + 1]; if (v === undefined || v.startsWith('--')) o[k] = true; else { o[k] = v; i++; } }
    else o._.push(argv[i]);
  }
  return o;
}

export function summarize(l) {
  const cur = currentSeason(l);
  const cash = r2(l.entries.reduce((a, e) => a + cashOf(e), 0));
  const pools = {};
  let carry = 0;
  for (let y = 2021; y <= cur; y++) {
    const delta = l.entries.filter(e => e.season === y).reduce((a, e) => a + poolOf(e), 0);
    carry = r2(carry + delta);
    pools[y] = carry;
  }
  const future = r2(l.entries.filter(e => e.season > cur).reduce((a, e) => a + poolOf(e), 0));
  const bal = {};
  for (const f of Object.keys(l.teams)) bal[f] = 0;
  for (const e of l.entries) if (e.fid) bal[e.fid] = r2(bal[e.fid] + acctOf(e));
  const balSum = r2(Object.values(bal).reduce((a, v) => a + v, 0));
  const parts = r2(pools[cur] + future + balSum);
  return { cash, pools, future, bal, balSum, parts, ok: Math.abs(parts - cash) < 0.005 };
}

// Season "now": the season rolls over on March 1 (prizes are paid by January, next dues by end of February).
export function seasonAt(date) {
  const [y, m] = date.split('-').map(Number);
  return m >= 3 ? y : y - 1;
}

export function currentSeason(l, today = new Date().toISOString().slice(0, 10)) {
  return Math.max(l.current_season || 0, seasonAt(today));
}

// Adds one entry (a = { date, type, fid?, amount, season?, via?, award?, note? }). Returns the entry.
export function addEntry(l, a) {
  for (const k of ['date', 'type', 'amount']) if (a[k] === undefined || a[k] === '') throw new Error(`${k} required`);
  if (!TYPES.includes(a.type)) throw new Error('type must be one of ' + TYPES.join(', '));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.date)) throw new Error('date must be YYYY-MM-DD');
  const fid = a.fid ? String(a.fid).padStart(4, '0') : undefined;
  if (!['mfl_fee', 'gift'].includes(a.type) && !fid) throw new Error('a team is required for ' + a.type);
  if (fid && !l.teams[fid]) throw new Error('unknown team ' + fid);
  let amount = r2(+a.amount);
  if (!Number.isFinite(amount) || amount === 0) throw new Error('amount must be a number');
  // Accept a plain amount and apply the type's sign (adjustment keeps the sign given).
  if (SIGN[a.type]) amount = SIGN[a.type] * Math.abs(amount);
  const e = { date: a.date, season: +(a.season || seasonAt(a.date)), type: a.type };
  if (fid) e.fid = fid;
  e.amount = amount;
  if (a.via) e.via = a.via;
  if (a.award) e.award = a.award;
  if (a.note) e.note = a.note;
  l.entries.push(e);
  l.entries.sort((x, y) => x.date.localeCompare(y.date));
  return e;
}

// Charges every team that season's dues once. Returns the entries added.
export function chargeDues(l, season, date, amt) {
  const amount = +(amt || l.dues[season] || l.dues[Object.keys(l.dues).sort().pop()]);
  const have = new Set(l.entries.filter(e => e.type === 'dues' && e.season === season).map(e => e.fid));
  const add = Object.keys(l.teams).filter(f => !have.has(f)).map(f => ({ date, season, type: 'dues', fid: f, amount: -amount, note: `${season} dues` }));
  l.entries.push(...add);
  l.entries.sort((x, y) => x.date.localeCompare(y.date));
  l.dues[season] = amount;
  return add;
}

export { load, save };

export function check(l) {
  const s = summarize(l);
  console.log('Season pools (end):', Object.entries(s.pools).map(([y, v]) => `${y} ${money(v)}`).join(' | '));
  console.log(`League balance (in savings): ${money(s.cash)}`);
  console.log(`  = pool ${money(s.pools[currentSeason(l)])} + later dues ${money(s.future)} + team balances ${money(s.balSum)} = ${money(s.parts)} ${s.ok ? 'OK' : 'MISMATCH'}`);
  for (const [f, v] of Object.entries(s.bal)) if (Math.abs(v) >= 0.005) console.log(`  ${f} ${v < 0 ? 'owes' : 'ahead'} ${money(Math.abs(v))}`);
  const sv = l.savings || {};
  let short = false;
  if (sv.balance == null) console.log('Savings balance: not entered.');
  else {
    const d = r2(sv.balance - s.cash);
    short = d < 0;
    console.log(`Savings ${money(sv.balance)} (${sv.checked || 'no date'}): ${short ? 'SHORT ' + money(-d) : 'covered, extra ' + money(d)}`);
  }
  return { ...s, short };
}

function main() {
  const a = args(process.argv.slice(2));
  const cmd = a._[0] || 'check';
  const l = load();
  if (cmd === 'check') { const r = check(l); if (!r.ok || r.short) process.exit(1); return; }
  if (cmd === 'balance') {
    if (a.amount === undefined) throw new Error('--amount required');
    l.savings = { ...(l.savings || {}), balance: r2(+a.amount), checked: a.checked || new Date().toISOString().slice(0, 10) };
    save(l);
    return check(l);
  }
  if (cmd === 'add') {
    const e = addEntry(l, a);
    save(l);
    console.log('Added', JSON.stringify(e));
    return check(l);
  }
  if (cmd === 'charge-dues') {
    if (!a.season || !a.date) throw new Error('--season and --date required');
    if (!a.apply) return console.log(`Dry run: would charge every team not yet charged for ${a.season}. Add --apply to write.`);
    const add = chargeDues(l, +a.season, a.date, a.amount);
    save(l);
    console.log(`Charged ${add.length} teams for ${a.season}.`);
    return check(l);
  }
  throw new Error('unknown command ' + cmd);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (err) { console.error(err.message); process.exit(2); }
}
