/**
 * Per-round progress from metrics.timeline for the suite summary.
 *
 * Pure functions. Input is the same list as stats.mjs: [{ cell, metrics, winCondition }].
 * For each controller and each checkpoint round, reports its mean share of
 * the total score across all players in that game, and (when the game has a
 * winCondition) how close it is to the rules: mean total score as a fraction
 * of the absolute score target.
 */
import { controllerKey } from './stats.mjs';

export const DEFAULT_CHECKPOINTS = [10, 25, 50, 100, 150, 200, 300, 400, 500];

function totalOf(entry) {
  const n = Number(entry?.score?.total);
  return Number.isFinite(n) ? n : null;
}

/** The last timeline entry at or before `round`, or null. */
export function entryAtOrBefore(timeline, round) {
  let best = null;
  for (const entry of timeline || []) {
    if (entry.round <= round && (best === null || entry.round > best.round)) best = entry;
  }
  return best;
}

export function checkpointRounds(games, candidates = DEFAULT_CHECKPOINTS) {
  const maxRound = Math.max(0, ...games.map(g => Math.max(0, ...(g.metrics?.timeline || []).map(e => e.round || 0))));
  return candidates.filter(r => r <= maxRound);
}

/**
 * @returns { rounds, controllers: [{ key, byRound: { [round]: { n, share, proximity } } }] }
 * A game only contributes to a checkpoint it actually reached (its last recorded
 * round is >= the checkpoint), so games that ended early do not pad late rounds.
 */
export function progressStats(games, rounds = checkpointRounds(games)) {
  const acc = new Map();
  for (const game of games) {
    const timeline = game.metrics?.timeline || [];
    if (!timeline.length) continue;
    const lastRound = Math.max(...timeline.map(e => e.round));
    const target = Number(game.winCondition?.absoluteScore);
    for (const round of rounds) {
      if (lastRound < round) continue;
      const entry = entryAtOrBefore(timeline, round);
      if (!entry) continue;
      const players = Object.values(entry.players || {});
      const totals = players.map(totalOf).filter(v => v !== null);
      const sumAll = totals.reduce((a, b) => a + b, 0);
      // Count scored totals, not player entries: one missing score must not
      // hand the remaining player a 100% share.
      if (totals.length < 2 || sumAll <= 0) continue;
      for (const p of players) {
        const t = totalOf(p);
        if (t === null) continue;
        const key = controllerKey(p);
        if (!acc.has(key)) acc.set(key, new Map());
        const byRound = acc.get(key);
        if (!byRound.has(round)) byRound.set(round, { n: 0, share: 0, prox: 0, proxN: 0 });
        const cell = byRound.get(round);
        cell.n++;
        cell.share += t / sumAll;
        if (Number.isFinite(target) && target > 0) {
          cell.prox += t / target;
          cell.proxN++;
        }
      }
    }
  }
  const controllers = [...acc.entries()].map(([key, byRound]) => {
    const out = {};
    for (const [round, c] of byRound) {
      out[round] = { n: c.n, share: c.share / c.n, proximity: c.proxN ? c.prox / c.proxN : null };
    }
    return { key, byRound: out };
  }).sort((a, b) => a.key.localeCompare(b.key));
  return { rounds, controllers };
}

const pct0 = v => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(0)}%`);

/** Markdown lines. Empty when no game has a timeline reaching a checkpoint. */
export function renderProgress(games, rounds) {
  const stats = progressStats(games, rounds);
  const used = stats.rounds.filter(r => stats.controllers.some(c => c.byRound[r]));
  if (!stats.controllers.length || !used.length) return [];
  const head = (label) => `| ${[label, ...used.map(r => `R${r}`)].join(' | ')} |\n| ${['---', ...used.map(() => '---')].join(' | ')} |`;
  const lines = ['## Progress by round', ''];
  lines.push('Mean share of the total score held by each controller at checkpoint rounds. Late rounds are conditional on survival: only games that reached the round count, so a game that ended early drops out and `n` falls. Compare late rounds only with that in mind.');
  lines.push('');
  lines.push(head('Controller'));
  for (const c of stats.controllers) {
    lines.push(`| ${[c.key, ...used.map(r => (c.byRound[r] ? `${pct0(c.byRound[r].share)} (n=${c.byRound[r].n})` : '—'))].join(' | ')} |`);
  }
  lines.push('');
  if (stats.controllers.some(c => used.some(r => c.byRound[r]?.proximity !== null && c.byRound[r]?.proximity !== undefined))) {
    lines.push('Win-rule proximity: mean total score as a fraction of the absolute score target.');
    lines.push('');
    lines.push(head('Controller'));
    for (const c of stats.controllers) {
      lines.push(`| ${[c.key, ...used.map(r => pct0(c.byRound[r]?.proximity))].join(' | ')} |`);
    }
    lines.push('');
  }
  return lines;
}
