// Owner Pulse page, shared by the leagues' pulse.html (PBR, BaD). Each page has the same
// placeholders (#status, #watch, #legend, #board, #rules) and calls:
//   OwnerPulse.render({ focusKey: 'pbr_focused_team', picker: false })
// focusKey: localStorage key of the viewer's team, highlighted in sky blue.
// picker:   show a "Focus" team picker in the status banner (for leagues with no other page to set it).
(function () {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = n => (Math.round(n * 100) / 100).toFixed(2).replace(/\.?0+$/, '') || '0';
  const ago = ts => {
    if (!ts) return 'none this year';
    const days = Math.floor((Date.now() / 1000 - ts) / 86400);
    return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
  };
  const when = iso => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const TREND = { healing: { icon: '↘', text: 'healing', cls: 'text-lime-400' }, worsening: { icon: '↗', text: 'worsening', cls: 'text-rose-400' }, steady: { icon: '→', text: 'steady', cls: 'text-slate-500' } };
  const MAJOR = new Set(['bye', 'inactive', 'empty']);
  let focused = '';
  let focusKey = '';

  const bruise = (level, trend, size = '') => `<span class="bruise ${level} ${trend === 'healing' ? 'healing' : ''} ${size}" aria-hidden="true"></span>`;

  // [0,0,1,2,4,4] for streaks of 1,2,3… weeks → "1-2 weeks: 0 · 3 weeks: 1 · …"
  function ranges(points) {
    const out = [];
    points.forEach((p, i) => {
      const last = out[out.length - 1];
      if (last && last.p === p) last.to = i + 1; else out.push({ from: i + 1, to: i + 1, p });
    });
    return out.map((r, i) => {
      const span = i === out.length - 1 ? `${r.from}+` : r.from === r.to ? `${r.from}` : `${r.from}-${r.to}`;
      return `<span class="whitespace-nowrap"><span class="text-slate-100 font-semibold">${span} wk</span>: ${fmt(r.p)}</span>`;
    }).join(' · ');
  }

  function renderStatus(d, picker) {
    const el = document.getElementById('status');
    const text = d.through_week
      ? `Scored through <span class="font-bold text-slate-100">Week ${d.through_week}</span>.
        Each score averages a team's last ${d.rules.rolling_weeks} weekly totals.`
      : 'No week is final yet.';
    const pick = picker ? `<label class="flex items-center gap-2 text-xs font-semibold text-slate-400 shrink-0">🎯 Focus
        <select id="focus" class="bg-slate-800 border border-slate-700 rounded-lg px-2 py-1 text-sm text-slate-100">
          <option value="">No team</option>
          ${d.teams.slice().sort((a, b) => a.name.localeCompare(b.name)).map(t => `<option value="${esc(t.id)}" ${t.id === focused ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}
        </select></label>` : '';
    el.innerHTML = `<div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>${text} <span class="text-slate-500">Updated ${esc(when(d.updated))}.</span></div>${pick}</div>`;
    const sel = document.getElementById('focus');
    if (sel) sel.addEventListener('change', () => {
      focused = sel.value;
      try { if (focused) localStorage.setItem(focusKey, focused); else localStorage.removeItem(focusKey); } catch (e) { /* storage blocked */ }
      renderWatch(d.watch);
      renderBoard(d);
    });
  }

  function renderWatch(w) {
    const el = document.getElementById('watch');
    if (!w) return;
    el.classList.remove('hidden');
    const flagged = w.items.length > 0;
    el.className = `bg-slate-900 border rounded-2xl p-4 sm:p-5 shadow-xl ${flagged ? 'border-rose-500/50' : 'border-emerald-500/40'}`;
    const head = `<div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-base font-black ${flagged ? 'text-rose-400' : 'text-emerald-400'} flex items-center gap-2"><span>${flagged ? '🚨' : '✅'}</span> Week ${w.week} Lineup Watch</h2>
        <span class="text-[11px] text-slate-500">Checked ${esc(when(w.checked))}${w.injuries_checked === false ? ' · injury report unavailable, byes only' : ''}</span>
      </div>`;
    if (!flagged) {
      el.innerHTML = `${head}<p class="mt-2 text-sm text-slate-300">No starter is on bye or listed out for a game that hasn't kicked off yet.</p>`;
      return;
    }
    const rows = w.items.map(t => `<li class="py-2 ${t.id === focused ? 'text-sky-300' : ''}">
        <div class="font-bold">${esc(t.name)}</div>
        <ul class="mt-1 space-y-0.5 text-sm text-slate-300">${t.flags.map(f => `<li>• ${f.player ? `${esc(f.player)} <span class="font-semibold ${f.kind === 'bye' ? 'text-amber-300' : 'text-rose-300'}">${esc(f.label)}</span>` : `<span class="font-semibold text-rose-300">${esc(f.label)}</span>`}${f.kickoff ? ` <span class="text-slate-500">· kicks off ${esc(new Date(f.kickoff * 1000).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }))}</span>` : ''}</li>`).join('')}</ul>
      </li>`).join('');
    el.innerHTML = `${head}<p class="mt-2 text-sm text-slate-300">These starters look unlikely to play. Give the owner a nudge before kickoff.</p>
      <ul class="mt-2 divide-y divide-slate-800">${rows}</ul>`;
  }

  function renderLegend(rules) {
    document.getElementById('legend').innerHTML = rules.levels.map(l => `<span class="flex items-center gap-1">${bruise(l.key, '', 'sm')} ${esc(l.label)}</span>`).join('')
      + `<span class="flex items-center gap-1">${bruise('bruised', 'healing', 'sm')} healing</span>`;
  }

  function renderBoard(d) {
    const board = document.getElementById('board');
    board.innerHTML = d.teams.map((t, i) => {
      const tr = TREND[t.trend] || TREND.steady;
      const recent = t.weeks.slice(-8);
      const max = Math.max(4, ...recent.map(w => w.total));
      const spark = recent.map(w => `<span class="${w.total === 0 ? 'zero' : w.major ? 'major' : ''}" style="height:${Math.max(2, Math.round(w.total / max * 26))}px" title="Week ${w.week}: ${fmt(w.total)}"></span>`).join('');
      const last = t.weeks[t.weeks.length - 1];
      const why = !last ? 'Not scored yet' : `Wk ${last.week}: ${last.hits.length ? last.hits.map(h => esc(h.label)).join(' · ') : 'clean'}`;
      const done = t.out_after ? `${t.out_note || `cut after Wk ${t.out_after}`} · frozen` : '';
      const weeks = t.weeks.slice().reverse().map(w => `<tr class="border-t border-slate-800 align-top">
          <td class="py-1.5 pr-3 font-semibold whitespace-nowrap">Wk ${w.week}</td>
          <td class="py-1.5 pr-3">${w.hits.length ? w.hits.map(h => `<div class="${MAJOR.has(h.kind) ? 'text-rose-300 font-semibold' : h.kind === 'combo' ? 'text-amber-300' : ''}">${esc(h.label)} <span class="text-slate-500">+${fmt(h.points)}</span></div>`).join('') : '<span class="text-slate-500">Clean</span>'}</td>
          <td class="py-1.5 pr-3 n">${fmt(w.total)}</td>
          <td class="py-1.5 n text-slate-400">${fmt(w.score)}</td>
        </tr>`).join('');
      const isFocus = t.id === focused;
      return `<details class="group ${isFocus ? 'bg-sky-500/10' : ''}">
        <summary class="cursor-pointer select-none px-4 sm:px-5 py-3 flex items-center gap-3 hover:bg-slate-800/40">
          <span class="w-5 text-right text-xs font-bold text-slate-500">${i + 1}</span>
          ${bruise(t.level, t.trend)}
          <div class="flex-1 min-w-0">
            <div class="flex flex-wrap items-baseline gap-x-2">
              <span class="font-bold truncate ${isFocus ? 'text-sky-300' : ''}">${esc(t.name)}</span>
              <span class="text-xs font-semibold text-slate-300">${esc(t.level_label)}</span>
              <span class="text-xs ${tr.cls}">${tr.icon} ${tr.text}</span>
              ${done ? `<span class="text-[10px] font-bold uppercase tracking-wide text-slate-500">${esc(done)}</span>` : ''}
            </div>
            <div class="text-[11px] text-slate-400 truncate">${why}</div>
          </div>
          <div class="hidden sm:flex spark" aria-hidden="true">${spark}</div>
          <div class="w-12 text-right">
            <div class="text-lg font-black tabular-nums">${fmt(t.score)}</div>
            <div class="text-[10px] text-slate-500 -mt-1">score</div>
          </div>
        </summary>
        <div class="px-4 sm:px-5 pb-4 pt-1 sm:pl-[3.75rem] space-y-3">
          <div class="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-400">
            <span>Last pickup: <span class="text-slate-200 font-semibold">${ago(t.last_pickup)}</span></span>
            <span>Last trade: <span class="text-slate-200 font-semibold">${ago(t.last_trade)}</span></span>
            <span>Last roster move: <span class="text-slate-200 font-semibold">${ago(t.last_move)}</span></span>
          </div>
          <div class="overflow-x-auto">
            <table class="num w-full text-xs">
              <thead class="text-slate-500 text-[10px] uppercase tracking-wider">
                <tr><th class="text-left py-1 pr-3">Week</th><th class="text-left py-1 pr-3">Hits</th><th class="n py-1 pr-3">Week total</th><th class="n py-1">Score</th></tr>
              </thead>
              <tbody>${weeks}</tbody>
            </table>
          </div>
        </div>
      </details>`;
    }).join('');
  }

  function renderRules(r) {
    const lv = r.levels.map((l, i) => {
      const from = i === 0 ? 0 : r.levels[i - 1].below;
      const span = l.below == null ? `${fmt(from)}+` : `${fmt(from)} to under ${fmt(l.below)}`;
      return `<li class="flex items-center gap-2">${bruise(l.key, '', 'sm')} <span class="font-semibold text-slate-100">${esc(l.label)}</span> <span class="text-slate-400">${span}</span></li>`;
    }).join('');
    document.getElementById('rules').innerHTML = `
      <p>Each final week every team takes "hits" for signs that nobody is minding the roster. The score is the average of the last
        ${r.rolling_weeks} weekly totals, so one bad week fades, and the bruise gets darker as hits stack up.</p>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div class="bg-slate-950/60 border border-slate-800 rounded-xl p-3 space-y-1.5">
          <div class="text-xs font-black uppercase tracking-wider text-rose-300">Majors · ${r.major_points} points each</div>
          <ul class="space-y-1">
            <li>Starting a player on a bye.</li>
            <li>Starting a player listed Out, Doubtful, on IR or suspended who didn't play. (Questionable is a game-time call and never counts.)</li>
            <li>Leaving a starting slot empty.</li>
          </ul>
        </div>
        <div class="bg-slate-950/60 border border-slate-800 rounded-xl p-3 space-y-1.5">
          <div class="text-xs font-black uppercase tracking-wider text-violet-300">Minors · grow the longer they last</div>
          <ul class="space-y-1.5">
            <li><span class="font-semibold text-slate-100">Same starting lineup</span> week after week: ${ranges(r.lineup)}</li>
            <li><span class="font-semibold text-slate-100">No free-agent or waiver pickups</span>: ${ranges(r.pickups)}</li>
            <li><span class="font-semibold text-slate-100">No trades</span>: ${ranges(r.trades)}</li>
            <li><span class="font-semibold text-amber-300">Combo</span>: a lineup unchanged 3+ weeks plus no roster move at all that week multiplies the minors by ${r.combo_multiplier}.</li>
          </ul>
        </div>
      </div>
      <ul class="space-y-1">${lv}</ul>
      <p class="text-slate-400">A <span class="text-lime-400 font-semibold">yellow-green rim</span> means the score dropped since last week: the bruise is healing.
        A team whose season is over (cut, or out of the playoffs) stops being scored. During the week, the Lineup Watch flags starters on bye or listed out
        whose game hasn't kicked off, so the league can nudge the owner. Injury statuses come from MFL's weekly injury report.</p>`;
  }

  function render({ focusKey: key, picker = false, dataUrl = 'pulse_data.json' } = {}) {
    focusKey = key;
    try { focused = localStorage.getItem(focusKey) || ''; } catch (e) { /* storage blocked */ }
    fetch(`${dataUrl}?t=${Date.now()}`)
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then(d => { renderStatus(d, picker); renderWatch(d.watch); renderLegend(d.rules); renderBoard(d); renderRules(d.rules); })
      .catch(e => { document.getElementById('status').textContent = `Couldn't load ${dataUrl} (${e.message}).`; });
  }

  window.OwnerPulse = { render, renderWatch };
})();
