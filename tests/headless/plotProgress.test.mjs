// Run: node plotProgress.test.mjs   (no game engine needed)
import assert from 'assert';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { renderProgressSvg, loadGames } from './plotProgress.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
function tl(rounds, perRound) {
  return rounds.map(round => ({ round, players: Object.fromEntries(Object.entries(perRound(round)).map(([k, v], i) => [String(i + 1), { controllerLabel: k, score: { total: v } }])) }));
}
const rounds = [1, 10, 20, 30];
const games = [
  { cell: 'a', winCondition: { absoluteScore: 100 }, metrics: { timeline: tl(rounds, r => ({ Kestrel: r * 2, Opus: r * 3 })) } },
  { cell: 'a', winCondition: { absoluteScore: 100 }, metrics: { timeline: tl([1, 10], r => ({ Kestrel: r, Opus: r })) } },
  { cell: 'a', winCondition: { absoluteScore: 100 }, metrics: { timeline: tl([1, 10], r => ({ Kestrel: r, Opus: 2 * r })) } },
];

// Share chart: one line per controller, R-axis labels, survivorship strip text
const svg = renderProgressSvg(games, { metric: 'share', title: 'Test chart' });
assert(svg.startsWith('<svg') && svg.trimEnd().endsWith('</svg>'));
assert(svg.includes('Test chart'));
for (const name of ['Kestrel', 'Opus']) assert(svg.includes(`data-controller="${name}"`), `${name} line present`);
assert(svg.includes('Dashed: under 90%'), 'survivorship note');
assert(svg.includes('stroke-dasharray'), 'late rounds (1 of 3 games left) are dashed');
assert((svg.match(/<polyline/g) || []).length >= 2);
// Share values stay inside the plot: every y is between the top and bottom of the plot area
for (const m of svg.matchAll(/points="([^"]+)"/g)) for (const pt of m[1].split(' ')) { const yy = Number(pt.split(',')[1]); assert(yy >= 36 - 1e-6 && yy <= 420 - 78 + 1e-6, `y in plot: ${yy}`); }

// Two games, one ends early: the remaining half is already dashed (the mix of games changed)
const two = [
  { cell: 'a', metrics: { timeline: tl([1, 10, 20, 30], r => ({ A: r * 2, B: r })) } },
  { cell: 'a', metrics: { timeline: tl([1, 10], r => ({ A: r, B: r })) } },
];
assert(renderProgressSvg(two).includes('stroke-dasharray'), 'one of two games left is dashed');
// All games run the same length: nothing dashed
assert(!renderProgressSvg([two[0], two[0]]).includes('stroke-dasharray'), 'full survival is solid');

// Proximity needs a target; without one nothing is drawn
assert(renderProgressSvg(games, { metric: 'proximity' }) !== null);
assert.equal(renderProgressSvg(games.map(g => ({ ...g, winCondition: null })), { metric: 'proximity' }), null);
// Nothing to draw
assert.equal(renderProgressSvg([], {}), null);
assert.equal(renderProgressSvg([{ cell: 'a', metrics: { timeline: [] } }], {}), null);
assert.throws(() => renderProgressSvg(games, { metric: 'bogus' }));
// Names are escaped
const evil = [{ cell: 'a', metrics: { timeline: tl([1, 2], r => ({ 'A<b>&"': r, B: r })) } }];
assert(!renderProgressSvg(evil).includes('<b>'), 'controller names are escaped');
// Single round: still draws
assert(renderProgressSvg([{ cell: 'a', metrics: { timeline: tl([5], () => ({ A: 3, B: 1 })) } }]).includes('<circle'));

// CLI over a directory: metrics found recursively, win target read from the sibling config, --target as fallback
const dir = mkdtempSync(path.join(os.tmpdir(), 'plotprog-'));
try {
  mkdirSync(path.join(dir, 'runs', 'g1'), { recursive: true });
  writeFileSync(path.join(dir, 'runs', 'g1', 'iteration-1.metrics.json'), JSON.stringify({ timeline: tl(rounds, r => ({ A: r * 2, B: r })) }));
  writeFileSync(path.join(dir, 'runs', 'g1', 'iteration-1.config.json'), JSON.stringify({ winCondition: { absoluteScore: 200 } }));
  writeFileSync(path.join(dir, 'runs', 'g1', 'iteration-2.metrics.json'), JSON.stringify({ timeline: tl(rounds, r => ({ A: r, B: r })) }));
  writeFileSync(path.join(dir, 'runs', 'g1', 'iteration-3.metrics.json'), 'not json');
  const loaded = loadGames([1, 2, 3].map(i => path.join(dir, 'runs', 'g1', `iteration-${i}.metrics.json`)), { target: 500 });
  assert.equal(loaded.length, 2, 'unreadable metrics are skipped');
  assert.equal(loaded[0].winCondition.absoluteScore, 200, 'config beats --target');
  assert.equal(loaded[1].winCondition.absoluteScore, 500, '--target when no config');
  assert.equal(loaded[0].cell, 'g1');
  const out = path.join(dir, 'p.svg');
  const msg = execFileSync(process.execPath, [path.join(here, 'plotProgress.mjs'), dir, '--out', out], { encoding: 'utf8' });
  assert(msg.includes('wrote') && msg.includes('3 metrics file'));
  assert(readFileSync(out, 'utf8').includes('data-controller="A"'));
  let failed = false;
  try { execFileSync(process.execPath, [path.join(here, 'plotProgress.mjs'), path.join(dir, 'runs', 'g1', 'iteration-3.metrics.json'), '--out', out], { stdio: 'pipe' }); } catch (e) { failed = e.status === 1; }
  assert(failed, 'exit 1 with a clear message when nothing can be drawn');
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log('plotProgress tests passed');
