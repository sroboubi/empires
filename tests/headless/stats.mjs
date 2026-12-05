/**
 * Pooled controller statistics for the suite summary.
 *
 * Pure functions, no game modules. Input is a list of finished games:
 *   { cell, metrics }
 * where `cell` is the stratum (the game setting, see settingStratum in
 * report.mjs) and `metrics` is the per-run metrics JSON. A controller is
 * identified by `controllerLabel || controller`, so seat rotations of the
 * same setting pool together.
 *
 * Reported per controller:
 *   - mean placement by final score (rank 1 = highest total, ties share the
 *     average rank) and mean final score with a stratified bootstrap interval
 *   - win rate (outcome.winner) with a Wilson interval
 * and per pair of controllers:
 *   - probability of out-placing (higher final score; a tie counts half) with
 *     a stratified bootstrap interval, over games where both took part.
 *
 * Bootstrap resamples games with replacement inside each stratum, so a
 * setting with many games cannot hide a setting with few. The generator is
 * seeded, so a report is reproducible.
 */

const Z95 = 1.959964;

export function controllerKey(player) {
  return String(player.controllerLabel || player.controller || player.name || 'unknown');
}

function scoreOf(player) {
  const n = Number(player?.finalScore?.total ?? player?.score?.total);
  return Number.isFinite(n) ? n : null;
}

/** mulberry32: small seeded PRNG, returns floats in [0, 1). */
export function makeRng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Wilson score interval for k successes in n trials. */
export function wilson(k, n, z = Z95) {
  if (!n) return { p: null, lo: null, hi: null, n: 0 };
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { p, lo: Math.max(0, centre - half), hi: Math.min(1, centre + half), n };
}

/** Rank by score, 1 = highest; tied players share the average rank. */
export function placements(scores) {
  const order = scores.map((s, i) => ({ s, i })).sort((a, b) => b.s - a.s);
  const out = new Array(scores.length);
  let pos = 0;
  while (pos < order.length) {
    let end = pos;
    while (end + 1 < order.length && order[end + 1].s === order[pos].s) end++;
    const rank = (pos + end) / 2 + 1;
    for (let k = pos; k <= end; k++) out[order[k].i] = rank;
    pos = end + 1;
  }
  return out;
}

/** Flatten games into per-game records: { cell, entries: [{key, score, placement, won}] }. */
export function normalizeGames(games) {
  const out = [];
  for (const game of games) {
    const metrics = game.metrics;
    const players = (metrics?.players || []).filter(p => scoreOf(p) !== null);
    if (players.length < 2) continue;
    const ranks = placements(players.map(scoreOf));
    const winnerId = metrics.outcome?.winner ? String(metrics.outcome.winner.id) : null;
    out.push({
      cell: String(game.cell ?? ''),
      entries: players.map((p, i) => ({
        key: controllerKey(p),
        score: scoreOf(p),
        placement: ranks[i],
        won: winnerId !== null && String(p.id) === winnerId,
      })),
    });
  }
  return out;
}

function mean(values) {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function percentileInterval(samples) {
  const sorted = samples.filter(Number.isFinite).sort((a, b) => a - b);
  return { lo: quantile(sorted, 0.025), hi: quantile(sorted, 0.975) };
}

function byCell(records) {
  const map = new Map();
  for (const r of records) {
    if (!map.has(r.cell)) map.set(r.cell, []);
    map.get(r.cell).push(r);
  }
  return [...map.values()];
}

function resample(strata, rng) {
  const out = [];
  for (const stratum of strata) {
    for (let i = 0; i < stratum.length; i++) out.push(stratum[Math.floor(rng() * stratum.length)]);
  }
  return out;
}

function meanScore(records, key) {
  const v = [];
  for (const r of records) for (const e of r.entries) if (e.key === key) v.push(e.score);
  return mean(v);
}

function outPlace(records, a, b) {
  let total = 0;
  let wins = 0;
  for (const r of records) {
    const ea = r.entries.find(e => e.key === a);
    const eb = r.entries.find(e => e.key === b);
    if (!ea || !eb) continue;
    total++;
    wins += ea.score > eb.score ? 1 : ea.score === eb.score ? 0.5 : 0;
  }
  return total ? { p: wins / total, n: total } : { p: null, n: 0 };
}

/**
 * @param games   [{ cell, metrics }]
 * @param opts    { resamples = 2000, seed = 1 }
 * @returns { games, controllers: [...], pairs: [...] } or null when nothing to pool
 */
export function pooledStats(games, { resamples = 2000, seed = 1 } = {}) {
  const records = normalizeGames(games);
  if (!records.length) return null;
  const keys = [...new Set(records.flatMap(r => r.entries.map(e => e.key)))].sort();
  const strata = byCell(records);
  const rng = makeRng(seed);

  const boots = [];
  for (let i = 0; i < resamples; i++) boots.push(resample(strata, rng));

  const controllers = keys.map(key => {
    const entries = records.flatMap(r => r.entries.filter(e => e.key === key));
    const wins = entries.filter(e => e.won).length;
    const scoreCi = percentileInterval(boots.map(b => meanScore(b, key)));
    return {
      key,
      games: entries.length,
      meanPlacement: mean(entries.map(e => e.placement)),
      meanScore: mean(entries.map(e => e.score)),
      scoreLo: scoreCi.lo,
      scoreHi: scoreCi.hi,
      wins,
      win: wilson(wins, entries.length),
    };
  }).sort((a, b) => a.meanPlacement - b.meanPlacement || a.key.localeCompare(b.key));

  const pairs = [];
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const base = outPlace(records, keys[i], keys[j]);
      if (!base.n) continue;
      const ci = percentileInterval(boots.map(b => outPlace(b, keys[i], keys[j]).p));
      pairs.push({ a: keys[i], b: keys[j], n: base.n, p: base.p, lo: ci.lo, hi: ci.hi });
    }
  }
  return { games: records.length, strata: strata.length, controllers, pairs };
}

const pct1 = v => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(1)}%`);
const num1 = v => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(1));
const num2 = v => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(2));

function mdTable(headers, rows) {
  return [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map(r => `| ${r.map(c => String(c).replace(/\|/g, '\\|')).join(' | ')} |`),
  ].join('\n');
}

/** Markdown lines for the suite summary. Empty when there is nothing to pool. */
export function renderPooledStats(games, opts) {
  const stats = pooledStats(games, opts);
  if (!stats) return [];
  const lines = [];
  lines.push('## Pooled controller results');
  lines.push('');
  lines.push(
    `${stats.games} finished games across ${stats.strata} setting${stats.strata === 1 ? '' : 's'}. ` +
    'Placement is by final total score (1 = best, ties share the rank). ' +
    'Score intervals are 95% bootstrap intervals resampling games inside each setting; ' +
    'win rates use Wilson 95% intervals. Controllers are pooled across seats.'
  );
  lines.push('');
  lines.push(mdTable(
    ['Controller', 'Games', 'Mean placement', 'Mean score (95% CI)', 'Wins', 'Win rate (95% CI)'],
    stats.controllers.map(c => [
      c.key,
      c.games,
      num2(c.meanPlacement),
      `${num1(c.meanScore)} (${num1(c.scoreLo)} to ${num1(c.scoreHi)})`,
      c.wins,
      `${pct1(c.win.p)} (${pct1(c.win.lo)} to ${pct1(c.win.hi)})`,
    ])
  ));
  lines.push('');
  if (stats.pairs.length) {
    lines.push('### Pairwise probability of out-placing');
    lines.push('');
    lines.push('P(row beats column) on final score in games where both played; a tie counts half. 95% bootstrap interval.');
    lines.push('');
    lines.push(mdTable(
      ['A', 'B', 'Games', 'P(A out-places B)', '95% CI'],
      stats.pairs.map(p => [p.a, p.b, p.n, pct1(p.p), `${pct1(p.lo)} to ${pct1(p.hi)}`])
    ));
    lines.push('');
  }
  return lines;
}
