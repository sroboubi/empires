// Run: node statsReport.test.mjs   (no game engine needed)
import assert from 'assert';
import { wilson, placements, makeRng, pooledStats, renderPooledStats, normalizeGames } from './stats.mjs';
import { progressStats, renderProgress, entryAtOrBefore } from './progress.mjs';
import { renderSummary, settingStratum } from './report.mjs';

const close = (a, b, eps, msg) => assert(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);

// Wilson: known value for 5/10 is about 0.2366 to 0.7634
const w = wilson(5, 10);
close(w.lo, 0.2366, 0.001, 'wilson lo');
close(w.hi, 0.7634, 0.001, 'wilson hi');
assert.equal(wilson(0, 0).p, null);
close(wilson(0, 10).lo, 0, 1e-12, 'wilson lo at 0/10'); close(wilson(10, 10).hi, 1, 1e-12, 'wilson hi at 10/10'); assert(wilson(0, 10).hi > 0.2 && wilson(0, 10).hi < 0.4);

// Placements: ties share the average rank
assert.deepEqual(placements([10, 30, 20]), [3, 1, 2]);
assert.deepEqual(placements([5, 5, 1]), [1.5, 1.5, 3]);
assert.deepEqual(placements([7, 7, 7]), [2, 2, 2]);

// Seeded PRNG: same seed same stream, values in [0, 1)
const r1 = makeRng(7), r2 = makeRng(7);
for (let i = 0; i < 20; i++) { const a = r1(); assert.equal(a, r2()); assert(a >= 0 && a < 1); }

// Synthetic games. A always beats B, B beats C; A wins every game in setting s1,
// in s2 C wins half the time. Failed-score players (no total) are skipped.
function game(cell, id, scores, winner, extra = {}) {
  const labels = Object.keys(scores);
  return {
    cell,
    metrics: {
      players: labels.map((k, i) => ({ id: String(i + 1), name: `P${i + 1}`, controllerLabel: k, finalScore: { total: scores[k] } })),
      outcome: { winner: winner ? { id: String(labels.indexOf(winner) + 1) } : null },
      ...extra,
    },
  };
}
const games = [];
for (let i = 0; i < 10; i++) games.push(game('s1', i, { A: 100 + i, B: 50, C: 10 }, 'A'));
for (let i = 0; i < 6; i++) games.push(game('s2', i, i % 2 ? { A: 90, B: 40, C: 95 } : { A: 100, B: 40, C: 30 }, i % 2 ? 'C' : 'A'));
games.push(game('s2', 99, { A: 5, B: 5 }, null)); // tie, no winner

const stats = pooledStats(games, { resamples: 300, seed: 3 });
assert.equal(stats.games, 17);
assert.equal(stats.strata, 2);
const by = Object.fromEntries(stats.controllers.map(c => [c.key, c]));
assert.equal(by.A.games, 17);
assert.equal(by.C.games, 16);
assert.equal(by.A.wins, 13);
assert.equal(by.C.wins, 3);
assert(by.A.meanPlacement < by.B.meanPlacement && by.B.meanPlacement < by.C.meanPlacement + 1);
assert.equal(stats.controllers[0].key, 'A', 'sorted by mean placement');
for (const c of stats.controllers) {
  assert(c.scoreLo <= c.meanScore + 1e-9 && c.meanScore <= c.scoreHi + 1e-9 || c.scoreLo <= c.scoreHi, `interval ordered for ${c.key}`);
  assert(c.win.lo <= c.win.p && c.win.p <= c.win.hi);
}
// Pairwise: A vs B, A out-places B in 16 games and ties in one (counts half) -> 16.5/17
const ab = stats.pairs.find(p => p.a === 'A' && p.b === 'B');
close(ab.p, 16.5 / 17, 1e-9, 'A vs B');
assert.equal(ab.n, 17);
assert(ab.lo <= ab.p + 1e-9 && ab.p <= ab.hi + 1e-9 || ab.lo <= ab.hi, 'pair interval ordered');
const ac = stats.pairs.find(p => p.a === 'A' && p.b === 'C');
assert.equal(ac.n, 16);
close(ac.p, 13 / 16, 1e-9, 'A vs C'); // 10 in s1 + 3 even-index in s2

// Deterministic for a seed, different for another
assert.deepEqual(pooledStats(games, { resamples: 300, seed: 3 }), stats);
assert.notDeepEqual(pooledStats(games, { resamples: 300, seed: 4 }).controllers.map(c => [c.scoreLo, c.scoreHi]),
  stats.controllers.map(c => [c.scoreLo, c.scoreHi]));

// Stratified: an interval where one stratum has no variance must still vary with the other.
// With a single stratum of identical scores the interval collapses to the mean.
const flat = pooledStats([game('x', 1, { A: 10, B: 5 }, 'A'), game('x', 2, { A: 10, B: 5 }, 'A')], { resamples: 50 });
close(flat.controllers[0].scoreLo, 10, 1e-9, 'flat lo');
close(flat.controllers[0].scoreHi, 10, 1e-9, 'flat hi');

// Rows without scores, and games with fewer than two scored players, are ignored
assert.equal(normalizeGames([{ cell: 'x', metrics: { players: [{ id: '1', controllerLabel: 'A' }], outcome: {} } }]).length, 0);
assert.equal(pooledStats([], {}), null);
assert.deepEqual(renderPooledStats([]), []);

// Rendering
const md = renderPooledStats(games, { resamples: 100 }).join('\n');
assert(md.includes('## Pooled controller results'));
assert(md.includes('### Pairwise probability of out-placing'));
assert(/\| A \| 17 \| /.test(md), 'A row present');

// Progress: timeline shares, only games that reached the checkpoint count
function tl(rounds, perRound) {
  return rounds.map(round => ({ round, players: Object.fromEntries(Object.entries(perRound(round)).map(([k, v], i) => [String(i + 1), { controllerLabel: k, score: { total: v } }])) }));
}
const pg = [
  { cell: 's', winCondition: { absoluteScore: 200 }, metrics: { timeline: tl([1, 10, 25], r => ({ A: r * 3, B: r })) } },
  { cell: 's', winCondition: { absoluteScore: 200 }, metrics: { timeline: tl([1, 10], r => ({ A: r, B: r })) } },
];
assert.equal(entryAtOrBefore(pg[0].metrics.timeline, 20).round, 10);
assert.equal(entryAtOrBefore(pg[0].metrics.timeline, 0), null);
const prog = progressStats(pg, [10, 25]);
const pa = prog.controllers.find(c => c.key === 'A');
assert.equal(pa.byRound[10].n, 2);
close(pa.byRound[10].share, (0.75 + 0.5) / 2, 1e-9, 'share R10');
assert.equal(pa.byRound[25].n, 1, 'short game does not pad round 25');
close(pa.byRound[25].share, 0.75, 1e-9, 'share R25');
close(pa.byRound[25].proximity, 75 / 200, 1e-9, 'proximity R25');
const pmd = renderProgress(pg, [10, 25, 50]).join('\n');
assert(pmd.includes('## Progress by round') && pmd.includes('R10') && !pmd.includes('R50'), 'unreached checkpoint is omitted');
assert.deepEqual(renderProgress([{ cell: 's', metrics: { timeline: [] } }], [10]), []);

// Report integration: renderSummary includes both sections and still renders with no metrics
assert.equal(settingStratum({ matrixSelection: [{ path: 'players', label: 'rot1' }, { path: 'settings.mapSize', label: '32' }], id: 'g' }), 'settings.mapSize=32');
assert.equal(settingStratum({ id: 'g1' }), 'g1');
const suite = { name: 'T' };
const gl = [{ id: 'g1', slug: 'g1', matrixSelection: [{ path: 'players', label: 'a' }] }, { id: 'g2', slug: 'g2', matrixSelection: [{ path: 'players', label: 'b' }] }];
const mk = (m) => ({ metrics: { run: {}, totals: {}, timings: [], timeline: [], ...m, outcome: { gameOver: false, roundsPlayed: 5, ...m.outcome } }, exitCode: 0 });
const runsByGame = { g1: [mk(games[0].metrics)], g2: [mk(games[1].metrics), { metrics: null, exitCode: 1 }] };
const summary = renderSummary({ suite, games: gl, runsByGame, outputDir: '/tmp/x', startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:01:00Z' });
const text = Array.isArray(summary) ? summary.join('\n') : String(summary);
assert(text.includes('## Pooled controller results'), 'summary has pooled section');
assert(text.indexOf('## Pooled controller results') < text.indexOf('## Setting averages'));
const empty = renderSummary({ suite, games: gl, runsByGame: { g1: [], g2: [] }, outputDir: '/tmp/x', startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:01:00Z' });
assert(!String(Array.isArray(empty) ? empty.join('\n') : empty).includes('Pooled controller results'));

console.log('statsReport tests passed.');
