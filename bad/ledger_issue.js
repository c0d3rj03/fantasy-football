#!/usr/bin/env node
// Turns a "BaD ledger entry" GitHub issue (form .github/ISSUE_TEMPLATE/bad_ledger.yml) into ledger.json rows.
// Run by .github/workflows/bad_ledger.yml with the issue body in ISSUE_BODY. Writes the reply for the
// issue comment to ledger_issue_reply.md (in the working directory). Exits 1 (and writes nothing to
// ledger.json) if the form can't be read.
//
//   ISSUE_BODY="$(cat body.md)" node bad/ledger_issue.js [--dry-run]
import fs from 'fs';
import { load, save, addEntry, chargeDues, check, seasonAt, currentSeason } from './ledger.js';

const acct = e => e.fid && !['mfl_fee', 'gift', 'applied'].includes(e.type) ? e.amount : 0;

const r2 = n => Math.round(n * 100) / 100;
const money = n => (n < 0 ? '-' : '') + '$' + Math.abs(n).toFixed(2);

// GitHub issue forms render as "### Label\n\nvalue" blocks; empty answers are "_No response_".
export function parseForm(body) {
  const out = {};
  const parts = String(body || '').replace(/\r/g, '').split(/^### /m).slice(1);
  for (const p of parts) {
    const nl = p.indexOf('\n');
    const label = p.slice(0, nl).trim().toLowerCase();
    let v = p.slice(nl + 1).trim();
    if (v === '_No response_' || v === 'None') v = '';
    out[label] = v;
  }
  return out;
}

// Accepts 2027-02-10, 2/10/2027, 2/10/27, 2/10 (this year). Blank = today (Pacific).
export function parseDate(s, today) {
  s = (s || '').trim();
  if (!s) return today;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (m) {
    const y = m[3] ? (m[3].length === 2 ? '20' + m[3] : m[3]) : today.slice(0, 4);
    return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  }
  throw new Error(`can't read the date "${s}" (use 2/10/2027 or 2027-02-10)`);
}

const money2 = s => { const t = String(s || '').replace(/[$,\s]/g, ''); const v = t === '' ? NaN : +t; return Number.isFinite(v) ? v : NaN; };

const teamLabel = (l, f) => Object.entries(l.teams[f]?.names || {}).sort().pop()?.[1] || f;

// Oldest season a team still owes dues for (credits applied oldest season first), or null.
function owedSeason(l, fid) {
  const es = l.entries.filter(e => e.fid === fid);
  const isCharge = e => ['dues', 'mfl_share'].includes(e.type);
  let credits = es.filter(e => !isCharge(e)).reduce((a, e) => a + acct(e), 0);
  const bySeason = {};
  for (const e of es.filter(isCharge)) bySeason[e.season] = (bySeason[e.season] || 0) - e.amount;
  for (const s of Object.keys(bySeason).map(Number).sort((a, b) => a - b)) {
    if (credits + 0.005 < bySeason[s]) return s;
    credits -= bySeason[s];
  }
  return null;
}

export function apply(l, form, today) {
  const what = (form['what happened'] || '').toLowerCase();
  const fid = (form['team'] || '').match(/^(\d{4})/)?.[1];
  const date = parseDate(form['date'], today);
  const via = form['how'] && !/^n\/a|none/i.test(form['how']) ? form['how'] : undefined;
  const note = form['note'] || undefined;
  const seasonIn = form['season'] ? +form['season'] : undefined;
  const amount = money2(form['amount']);
  const name = fid ? teamLabel(l, fid) : '';
  const lines = [];

  // Dues are never entered by hand: everyone owes next season's dues once February comes (after last
  // season's prizes are paid). Each calendar year Y collects the dues for season Y + 1, charged Feb 1.
  const year = +date.slice(0, 4);
  if (date >= `${year}-02-01` || /payment received|applied/.test(what)) {
    const add = chargeDues(l, year + 1, `${year}-02-01`);
    if (add.length) lines.push(`(${year + 1} dues of ${money(-add[0].amount)} were charged to all ${add.length} teams, dated ${year}-02-01.)`);
  }

  if (what.startsWith('payment received')) {
    if (!fid) throw new Error('pick the team that paid');
    const season = seasonIn || owedSeason(l, fid) || Math.max(seasonAt(date), ...l.entries.filter(e => e.fid === fid && ['dues', 'payment'].includes(e.type)).map(e => e.season)) + 1;
    const e = addEntry(l, { date, type: 'payment', fid, amount: Number.isNaN(amount) ? l.dues[season] || 110 : amount, season, via, note: note || `${season} dues` });
    lines.unshift(`Recorded: **${name}** paid ${money(e.amount)}${via ? ` by ${via}` : ''} on ${date}, for the ${season} dues.`);
  } else if (what.startsWith('payment sent')) {
    if (!fid) throw new Error('pick the team you paid');
    if (Number.isNaN(amount)) throw new Error('enter the amount you sent');
    const lastPrize = l.entries.filter(e => e.type === 'award' && e.fid === fid).map(e => e.season).sort().pop();
    const season = seasonIn || lastPrize || seasonAt(date);
    const e = addEntry(l, { date, type: 'payout', fid, amount, season, via, note });
    lines.unshift(`Recorded: sent **${name}** ${money(-e.amount)}${via ? ` by ${via}` : ''} on ${date} (${season} prizes).`);
  } else if (what.startsWith('prize applied')) {
    if (!fid) throw new Error('pick the team');
    const lastPrize = l.entries.filter(e => e.type === 'award' && e.fid === fid).map(e => e.season).sort().pop();
    if (!lastPrize) throw new Error('that team has no prize on the ledger');
    const season = seasonIn || lastPrize;
    const won = l.entries.filter(e => e.type === 'award' && e.fid === fid && e.season === season).reduce((a, e) => a + e.amount, 0);
    const out = -l.entries.filter(e => e.type === 'payout' && e.fid === fid && e.season === season).reduce((a, e) => a + e.amount, 0);
    const done = l.entries.filter(e => e.type === 'applied' && e.fid === fid && e.season === season).reduce((a, e) => a + e.amount, 0);
    const left = r2(won - out - done);
    const amt = Number.isNaN(amount) ? left : amount;
    if (amt <= 0) throw new Error(`nothing left of ${season} prizes to apply (won ${money(won)}, sent ${money(out)}, applied ${money(done)})`);
    addEntry(l, { date, type: 'applied', fid, amount: amt, season, note: note || 'Prize kept toward future dues' });
    lines.unshift(`Recorded: ${money(amt)} of **${name}**'s ${season} prizes kept toward future dues. It already counts as paid on their account.`);
  } else if (what.startsWith('mfl fee')) {
    if (Number.isNaN(amount)) throw new Error('enter the MFL fee');
    const season = seasonIn || seasonAt(date);
    addEntry(l, { date, type: 'mfl_fee', amount, season, via, note: note || 'MFL hosting, paid from the pool' });
    lines.unshift(`Recorded: MFL fee ${money(amount)} for ${season}, paid ${date}.`);
  } else {
    throw new Error(`unknown choice "${form['what happened']}"`);
  }
  return lines;
}

async function main() {
  const dry = process.argv.includes('--dry-run');
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  const l = load();
  let reply;
  try {
    const lines = apply(l, parseForm(process.env.ISSUE_BODY), today);
    const s = check(l);
    if (!s.ok) throw new Error('the ledger would no longer add up, so nothing was saved');
    lines.push('', `League balance in savings is now **${money(s.cash)}** (${currentSeason(l, today)} prize pool ${money(s.pools[currentSeason(l, today)])}).`);
    const owes = Object.entries(s.bal).filter(([, v]) => v < -0.004);
    if (owes.length) lines.push(`Still owe dues: ${owes.map(([f, v]) => `${teamLabel(l, f)} ${money(-v)}`).join(', ')}.`);
    if (!dry) save(l);
    reply = lines.join('\n');
    fs.writeFileSync('ledger_issue_reply.md', reply + '\n');
    console.log(reply);
  } catch (err) {
    reply = `Couldn't record this: ${err.message}. Nothing was changed. Edit the issue (or open a new one) and it will run again.`;
    fs.writeFileSync('ledger_issue_reply.md', reply + '\n');
    console.error(reply);
    process.exit(1);
  }
}

main();
