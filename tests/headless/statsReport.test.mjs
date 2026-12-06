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
  assert(c.scoreLo <= c.scoreHi, `interval ordered for ${c.key}`);
  assert(c.scoreLo <= c.meanScore + 1e-9 && c.meanScore <= c.scoreHi + 1e-9, `mean inside interval for ${c.key}`);
  assert(c.win.lo <= c.win.p && c.win.p <= c.win.hi);
}
// Pairwise: A vs B, A out-places B in 16 games and ties in one (counts half) -> 16.5/17
const ab = stats.pairs.find(p => p.a === 'A' && p.b === 'B');
close(ab.p, 16.5 / 17, 1e-9, 'A vs B');
assert.equal(ab.n, 17);
assert(ab.lo <= ab.hi, 'pair interval ordered');
assert(ab.lo <= ab.p && ab.p <= ab.hi, 'pair estimate inside its interval');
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

// Pairwise interval must not collapse at 0/n or n/n (Wilson, not percentile bootstrap)
const sweep = [];
for (let i = 0; i < 18; i++) sweep.push(game('m', i, { A: 100, B: 50, C: 10 }, 'A'));
const sw = pooledStats(sweep, { resamples: 100 });
const pAB = sw.pairs.find(p => p.a === 'A' && p.b === 'B');
assert.equal(pAB.p, 1);
assert(pAB.lo > 0.80 && pAB.lo < 0.85, `18/18 lower bound near the rule of three, got ${pAB.lo}`);
close(pAB.hi, 1, 1e-12, '18/18 upper bound');
const lose = pooledStats(sweep.map(g => game('m', 0, { A: 50, B: 100 }, 'B')), { resamples: 100 }).pairs[0];
assert.equal(lose.p, 0);
close(lose.lo, 0, 1e-12, '0/18 lower bound');
assert(lose.hi > 0.15 && lose.hi < 0.20, `0/18 upper bound, got ${lose.hi}`);
// half-tie counts keep the interval valid with a fractional k
const tied = pooledStats([game('m', 1, { A: 5, B: 5 }, null), game('m', 2, { A: 6, B: 5 }, null)], { resamples: 20 }).pairs[0];
assert.equal(tied.p, 0.75);
assert(tied.lo < 0.75 && tied.hi > 0.75 && tied.lo >= 0 && tied.hi <= 1);

// Rendering
const md = renderPooledStats(games, { resamples: 100 }).join('\n');
assert(md.includes('## Pooled controller results'));
assert(md.includes('### Pairwise probability of out-placing'));
assert(/\| A \| 17 \| /.test(md), 'A row present');
assert(md.includes('All intervals are within-setting'), 'within-setting label');
assert(md.includes('Exploratory'), 'pairwise marked exploratory');
assert(md.includes('Rule wins'), 'wins column is labelled as rule wins');
assert(!md.includes('No game ended by a win condition'));
const noWin = renderPooledStats(sweep.map(g => game('m', 0, { A: 1, B: 2 }, null)), { resamples: 20 }).join('\n');
assert(noWin.includes('No game ended by a win condition'), 'zero rule wins note');
// distinct seeds are reported
const seeded = [1, 2, 3].map(sd => { const g = game('m', sd, { A: 10 + sd, B: 5 }, 'A'); g.metrics.run = { seed: sd * 11 }; return g; });
assert(renderPooledStats(seeded, { resamples: 20 }).join('\n').includes('3 finished games across 1 setting, 3 distinct seeds'));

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
// A missing score must not give the remaining player a 100% share
const missing = [{ cell: 's', metrics: { timeline: [{ round: 10, players: { 1: { controllerLabel: 'A', score: { total: 40 } }, 2: { controllerLabel: 'B', score: {} } } }] } }];
assert.equal(progressStats(missing, [10]).controllers.length, 0);
const pmd = renderProgress(pg, [10, 25, 50]).join('\n');
assert(pmd.includes('conditional on survival'), 'survivorship wording');
assert(pmd.includes('## Progress by round') && pmd.includes('R10') && !pmd.includes('R50'), 'unreached checkpoint is omitted');
assert.deepEqual(renderProgress([{ cell: 's', metrics: { timeline: [] } }], [10]), []);

// Report integration: renderSummary includes both sections and still renders with no metrics
assert.equal(settingStratum({ matrixSelection: [{ path: 'players', label: 'rot1' }, { path: 'settings.mapSize', label: '32' }], id: 'g' }), 'settings.mapSize=32');
assert.equal(settingStratum({ id: 'g1' }), 'g1');
// Games that differ only by seed (no matrix) share one stratum; a real settings difference does not
const base = { mapSize: 32, winCondition: { absoluteScore: 500, relativeScore: 2 } };
const sA = settingStratum({ id: 'seed-1', matrixSelection: null, seed: 1, settings: { ...base } });
const sB = settingStratum({ id: 'seed-2', matrixSelection: null, seed: 2, settings: { winCondition: { relativeScore: 2, absoluteScore: 500 }, mapSize: 32 } });
assert.equal(sA, sB, 'seed-only difference is one stratum, key order does not matter');
assert.notEqual(sA, settingStratum({ id: 'x', settings: { ...base, mapSize: 64 } }));
assert.equal(settingStratum({ id: 'x', settings: { ...base, players: [1] } }), sA, 'players is a rotation, not a setting');
// suite.resolved.json copies the seed into settings (tournament.mjs sets settings.seed per game)
assert.equal(settingStratum({ id: 'r1', seed: 1000, settings: { ...base, seed: 1000 } }), sA, 'settings.seed does not split strata');
assert.equal(settingStratum({ id: 'r2', seed: 1001, settings: { ...base, seed: 1001, players: [2] } }), sA);
// ... and the interval does not collapse for such a suite
const seedGames = [1, 2, 3, 4].map(sd => ({ cell: sA, metrics: game('', sd, { A: 100 + sd * 10, B: 50 }, 'A').metrics }));
const sg = pooledStats(seedGames, { resamples: 400 });
assert.equal(sg.strata, 1);
const sa = sg.controllers.find(c => c.key === 'A');
assert(sa.scoreHi - sa.scoreLo > 1, 'score interval is not collapsed with several games in one stratum');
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
