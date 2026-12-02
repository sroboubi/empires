// Run: node rotateSeats.test.mjs   (no game engine needed)
// Besides unit checks it extracts the real matrix expander from tournament.mjs
// (by source text, since tournament.mjs is not importable without the engine) and
// checks the rotated suite expands into the games we expect.
import { readFileSync } from 'fs';
import assert from 'assert';
import { cyclicRotations, randomRotations, adjacencyReport, rotateSuite } from './rotateSeats.mjs';

const names = ['deepClone', 'isPlainObject', 'pathParts', 'isArrayIndex', 'setAtPath', 'matrixOptionLabel', 'slugify', 'expandMatrix'];
const src = readFileSync(new URL('./tournament.mjs', import.meta.url), 'utf8');
const body = names.map(n => {
  const m = src.match(new RegExp(`\\nfunction ${n}\\([\\s\\S]*?\\n}\\n`));
  assert(m, `could not find function ${n} in tournament.mjs`);
  return m[0];
}).join('\n');
const expandMatrix = new Function(`${body}\nreturn expandMatrix;`)();

const suite = JSON.parse(readFileSync(new URL('./suite.tactical-matrix.json', import.meta.url), 'utf8'));
const n = suite.players.length;

// 1. Latin square property
const rots = cyclicRotations(suite.players);
assert.equal(rots.length, n);
for (let seat = 0; seat < n; seat++) {
  assert.equal(new Set(rots.map(r => r[seat].id)).size, n, `seat ${seat} must see every player once`);
}
for (const r of rots) assert.deepEqual([...r.map(p => p.id)].sort(), suite.players.map(p => p.id).sort());
assert.deepEqual(rots[0].map(p => p.id), suite.players.map(p => p.id), 'rotation 0 is the original order');

// 1b. Random design: Latin square, deterministic per seed, and ordered neighbour pairs actually vary
const rnd = randomRotations(suite.players, 1);
assert.equal(rnd.length, n);
for (let seat = 0; seat < n; seat++) assert.equal(new Set(rnd.map(r => r[seat].id)).size, n, 'random: each player once per seat');
for (const r of rnd) assert.deepEqual([...r.map(p => p.id)].sort(), suite.players.map(p => p.id).sort());
assert.deepEqual(randomRotations(suite.players, 1), rnd, 'same seed, same square');
const cycRep = adjacencyReport(rots), rndRep = adjacencyReport(rnd);
assert.equal(cycRep.distinctPairs, n, 'cyclic keeps the same n neighbour pairs in every run (the known limit)');
assert.equal(cycRep.maxCount, n);
assert(rndRep.distinctPairs > cycRep.distinctPairs, 'random covers more ordered neighbour pairs than cyclic');
assert(rndRep.distinctPairs >= (n * (n - 1)) * 0.8, `random should cover most ordered pairs, got ${rndRep.distinctPairs}`);
assert(rndRep.maxCount < cycRep.maxCount, 'no ordered pair dominates');
assert.throws(() => rotateSuite(suite, { design: 'bogus' }), /design must be/);

// 2. Suite transform
const rotated = rotateSuite(suite, { iterations: 1 });
assert(/random/.test(rotated.description));
assert.equal(rotated.iterations, 1);
assert.deepEqual(Object.keys(rotated.matrix), [...Object.keys(suite.matrix), 'players']);
assert.deepEqual(suite.matrix.players, undefined, 'input suite not mutated');
assert.throws(() => rotateSuite(rotated), /already has a "players" axis/);
assert.throws(() => rotateSuite({ players: [{ id: 1 }, { id: 1 }] }), /unique/);
assert.throws(() => rotateSuite({ players: [{ id: 1 }] }), /at least two/);

// 3. Expands with the real expander
const base = { turns: suite.turns, players: suite.players };
const before = expandMatrix(suite, base);
const after = expandMatrix(rotated, base);
assert.equal(after.length, before.length * n);
const seatCount = new Map(); // controller -> seat -> games
for (const g of after) {
  g.settings.players.forEach((p, seat) => {
    const key = `${p.controller}|${seat}`;
    seatCount.set(key, (seatCount.get(key) || 0) + 1);
  });
}
const per = after.length / n;
for (const [k, v] of seatCount) assert.equal(v, per, `${k} should sit in each seat equally often`);
assert.equal(seatCount.size, n * n);
assert.equal(new Set(after.map(g => g.id)).size, after.length, 'game ids unique');

console.log(`adjacency: cyclic ${cycRep.distinctPairs}/${cycRep.possiblePairs} pairs, random ${rndRep.distinctPairs}/${rndRep.possiblePairs} pairs (max ${rndRep.maxCount}).`);
console.log(`rotateSeats tests passed. ${before.length} games -> ${after.length}; each controller in each seat ${per} times.`);
