// PBR prize awards earned in a season, derived from data.json (RULES.md §9).
// Shared by ledger.html (browser, window.LedgerAwards) and ledger.js (Node, require).
//
// earnedAwards(data, ledger) returns { awards, pending }:
//   awards:  [{ award, fid, amount, when }] prizes already decided by final weeks.
//            Ties split the prize (amounts in cents, rounded so the parts add up).
//   pending: [{ award, amount, note }] prizes not decided yet (amount null = depends on the pool).
// Prize history for the dynasty prizes (consecutive Upper Division postseasons, titles)
// comes from ledger.entries award rows of earlier seasons.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LedgerAwards = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const PARTICIPANT = 'Upper Division Postseason Participant';
  const CONSECUTIVE = 'Consecutive Upper Div Postseason Award';
  const CHAMPION = 'League Season Champion';
  const DIVS = ['Upper Division', 'Middle Division', 'Lower Division'];

  function split(award, amount, fids, when) {
    const cents = Math.round(amount * 100);
    const base = Math.floor(cents / fids.length);
    return fids.map((fid, i) => ({
      award: fids.length > 1 ? `${award} (tie, split ${fids.length} ways)` : award,
      fid,
      amount: (base + (i < cents - base * fids.length ? 1 : 0)) / 100,
      when
    }));
  }

  function topBy(list, key) {
    if (!list.length) return [];
    const top = Math.max(...list.map(t => t[key]));
    return list.filter(t => Math.abs(t[key] - top) < 0.005).map(t => t.id);
  }

  // Seasons in which each franchise was an Upper Division postseason participant (from paid awards).
  function participantHistory(ledger) {
    const seasons = {};
    for (const e of ledger.entries || []) {
      if (e.type === 'award' && e.award === PARTICIPANT && e.fid) {
        (seasons[e.fid] = seasons[e.fid] || new Set()).add(e.season);
      }
    }
    return seasons;
  }

  function titles(ledger) {
    const t = {};
    for (const e of ledger.entries || []) {
      if (e.type === 'award' && e.award === CHAMPION && e.fid) t[e.season] = e.fid;
    }
    return t;
  }

  function earnedAwards(data, ledger, season) {
    const weeks = (data && data.weekly_data) || {};
    const awards = [];
    const pending = [];
    const played = w => weeks[w] && weeks[w].played;

    // Weekly high score, Weeks 1-12 ($10)
    for (let w = 1; w <= 12; w++) {
      const label = `W${w} League High Scorer`;
      if (!played(w) || !weeks[w].battle_royale) { pending.push({ award: label, amount: 10 }); continue; }
      const teams = Object.values(weeks[w].battle_royale).flat().map(t => ({ id: t.id, score: t.score }));
      awards.push(...split(label, 10, topBy(teams, 'score'), `Week ${w}`));
    }

    // Quarter prizes after Weeks 4/8/12 ($20 each)
    for (let q = 1; q <= 3; q++) {
      const w = q * 4;
      const qs = played(w) && weeks[w].quarter_standings;
      for (const div of DIVS) {
        const label = `Q${q} ${div} Winner`;
        const first = qs && qs[div] && qs[div][0];
        if (first) awards.push({ award: label, fid: first.id, amount: 20, when: `Week ${w}` });
        else pending.push({ award: label, amount: 20 });
      }
      const label = `Q${q} League High Scorer`;
      if (qs) awards.push(...split(label, 20, topBy(Object.values(qs).flat(), 'pf'), `Week ${w}`));
      else pending.push({ award: label, amount: 20 });
    }

    // Regular-season high scorer, Weeks 1-12 ($50)
    const ss = played(12) && weeks[12].season_standings;
    if (ss) awards.push(...split('Regular Season League High Scorer', 50, topBy(Object.values(ss).flat(), 'pf'), 'Week 12'));
    else pending.push({ award: 'Regular Season League High Scorer', amount: 50 });

    // Upper Division postseason ($20 each), champion ($200), runner-up ($50)
    const ps = data && data.postseason;
    const upper = ps && ps.status === 'official' && ps.divisions && ps.divisions['00'];
    const hist = participantHistory(ledger);
    if (upper) {
      for (const t of upper.teams) {
        awards.push({ award: PARTICIPANT, fid: t.id, amount: 20, when: 'Week 12' });
        // Dynasty: $20 x consecutive years including this one; the first $20 is the prize above.
        let streak = 1;
        while (hist[t.id] && hist[t.id].has(season - streak)) streak++;
        if (streak > 1) awards.push({ award: CONSECUTIVE, fid: t.id, amount: 20 * (streak - 1), when: `Week 12 (${streak} straight years)` });
      }
      const champ = upper.teams.find(t => t.place === 1);
      const runner = upper.teams.find(t => t.place === 2);
      if (champ) awards.push({ award: CHAMPION, fid: champ.id, amount: 200, when: 'Week 17' });
      else pending.push({ award: CHAMPION, amount: 200 });
      if (runner) awards.push({ award: 'League Season Runner-Up', fid: runner.id, amount: 50, when: 'Week 17' });
      else pending.push({ award: 'League Season Runner-Up', amount: 50 });
      // Empire Pot: champion with 2 titles in the last 3 seasons takes what is left of the pool.
      if (champ) {
        const t = titles(ledger);
        if (t[season - 1] === champ.id || t[season - 2] === champ.id) {
          pending.push({ award: 'Empire Pot Award', amount: null, fid: champ.id, note: 'Champion has 2 titles in 3 seasons: the rest of the pool, paid last' });
        }
      } else if (upper.teams.some(t => t.place == null && [titles(ledger)[season - 1], titles(ledger)[season - 2]].includes(t.id))) {
        pending.push({ award: 'Empire Pot Award', amount: null, note: 'Only if the champion also won one of the last 2 titles' });
      }
    } else {
      pending.push({ award: `${PARTICIPANT} (x4)`, amount: 80 });
      pending.push({ award: `${CONSECUTIVE}s`, amount: null, note: '$20 x consecutive years, after the Upper Division is set' });
      pending.push({ award: CHAMPION, amount: 200 }, { award: 'League Season Runner-Up', amount: 50 });
    }
    pending.push({ award: 'Token Pool Free Fees Award', amount: 50, note: 'Postseason token draw (entered by hand)' });
    return { awards, pending };
  }

  return { earnedAwards, PARTICIPANT, CONSECUTIVE, CHAMPION };
});
