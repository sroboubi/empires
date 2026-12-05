/**
 * Seat rotation for suite configs.
 *
 * Seat = index in the `players` array (ring placement in GameState, turn order in
 * endTurn). A suite that lists players in one fixed order gives every controller
 * the same seat in every game, so seat advantage and controller strength are
 * confounded. This adds a `players` axis to the suite matrix holding a Latin square
 * of the player list (seeded random by default, cyclic as an option): in the N
 * rotations each controller sits in each seat exactly once.
 *
 * Designs (--design):
 *   random (default)  seeded random Latin square, searched for ordered-neighbour coverage.
 *   cyclic            seat i of rotation r holds player (i + r) mod n. Balances seats only: on
 *                     a ring every controller keeps the same two neighbours in all n runs.
 *
 * CLI:  node rotateSeats.mjs suite.tactical-matrix.json [out.json] [--iterations N] [--design random|cyclic] [--seed S]
 * Games after rotation = (old games) x players.length x (iterations / old iterations).
 * Pass --iterations 1 to keep the total game count equal to old games x players / 5.
 */
import { readFileSync, writeFileSync } from 'fs';

/** Cyclic Latin square: rotation r puts player (i + r) mod n at seat i. */
export function cyclicRotations(players) {
  const n = players.length;
  return Array.from({ length: n }, (_, r) =>
    Array.from({ length: n }, (_, i) => JSON.parse(JSON.stringify(players[(i + r) % n]))));
}

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Ordered ring-neighbour pairs (seat i, seat i+1 mod n) over all rotations, as counts keyed "a>b". Index rows are arrays of player indexes. */
export function adjacencyCounts(rows) {
  const counts = new Map();
  for (const row of rows) {
    for (let i = 0; i < row.length; i++) {
      const key = `${row[i]}>${row[(i + 1) % row.length]}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  return counts;
}

/** Random Latin square of player indexes (each index once per seat and once per row), best of `tries` for distinct ordered neighbour pairs, then lowest max count. */
export function randomLatinIndexes(n, seed = 1, tries = 3000) {
  const rnd = mulberry32(seed);
  const shuffled = a => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
  let best = null, bestScore = null;
  for (let t = 0; t < tries; t++) {
    const rows = [];
    let ok = true;
    for (let r = 0; r < n && ok; r++) {
      // pick a permutation avoiding every earlier row's value in each seat (backtracking, random order)
      const used = Array.from({ length: n }, () => new Set());
      rows.forEach(x => x.forEach((v, i) => used[i].add(v)));
      const row = new Array(n).fill(-1), taken = new Set();
      const place = seat => {
        if (seat === n) return true;
        for (const v of shuffled([...Array(n).keys()])) {
          if (taken.has(v) || used[seat].has(v)) continue;
          row[seat] = v; taken.add(v);
          if (place(seat + 1)) return true;
          taken.delete(v); row[seat] = -1;
        }
        return false;
      };
      if (place(0)) rows.push(row); else ok = false;
    }
    if (!ok) continue;
    const counts = adjacencyCounts(rows);
    const score = [counts.size, -Math.max(...counts.values())];
    if (!bestScore || score[0] > bestScore[0] || (score[0] === bestScore[0] && score[1] > bestScore[1])) { best = rows; bestScore = score; }
  }
  if (!best) throw new Error('could not build a Latin square');
  return best;
}

export function randomRotations(players, seed = 1) {
  return randomLatinIndexes(players.length, seed)
    .map(row => row.map(i => JSON.parse(JSON.stringify(players[i]))));
}

/** Adjacency report for a list of player rows (objects with id): distinct ordered pairs, max/min count, and the histogram. */
export function adjacencyReport(rows) {
  const counts = adjacencyCounts(rows.map(r => r.map(p => p.id)));
  const ids = rows[0].map(p => p.id);
  const possible = ids.length * (ids.length - 1);
  return { distinctPairs: counts.size, possiblePairs: possible, maxCount: Math.max(...counts.values()), histogram: Object.fromEntries([...counts].sort()) };
}

/** Returns a new suite with matrix.players added. Throws if the suite cannot be rotated safely. */
export function rotateSuite(suite, { iterations, design = 'random', seed = 1 } = {}) {
  if (design !== 'random' && design !== 'cyclic') throw new Error('design must be random or cyclic');
  if (!Array.isArray(suite.players) || suite.players.length < 2) {
    throw new Error('suite.players must list at least two players');
  }
  if (suite.matrix && 'players' in suite.matrix) throw new Error('suite.matrix already has a "players" axis');
  if (Array.isArray(suite.games) && suite.games.length) {
    throw new Error('rotateSeats needs a "matrix" suite (games[] cannot be combined with matrix)');
  }
  const ids = suite.players.map(p => p.id);
  if (new Set(ids).size !== ids.length) throw new Error('player ids must be unique');
  const out = JSON.parse(JSON.stringify(suite));
  out.matrix = { ...(out.matrix || {}), players: design === 'cyclic' ? cyclicRotations(suite.players) : randomRotations(suite.players, seed) };
  if (iterations !== undefined) out.iterations = iterations;
  const n = suite.players.length;
  out.description = `${suite.description || suite.name || 'Suite'} Seats rotated: ${n} ${design} Latin-square rotations${design === 'random' ? ` (seed ${seed})` : ''} so each controller plays every seat once per setting.`;
  out.name = `${suite.name || 'Suite'} (seat-rotated)`;
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const itIdx = args.indexOf('--iterations');
  const iterations = itIdx >= 0 ? Number(args.splice(itIdx, 2)[1]) : undefined;
  const dIdx = args.indexOf('--design');
  const design = dIdx >= 0 ? args.splice(dIdx, 2)[1] : 'random';
  const sIdx = args.indexOf('--seed');
  const seed = sIdx >= 0 ? Number(args.splice(sIdx, 2)[1]) : 1;
  if (!Number.isFinite(seed)) { console.error('--seed must be a number'); process.exit(2); }
  const [inPath, outPath] = args;
  if (!inPath) { console.error('usage: node rotateSeats.mjs suite.json [out.json] [--iterations N] [--design random|cyclic] [--seed S]'); process.exit(2); }
  const out = rotateSuite(JSON.parse(readFileSync(inPath, 'utf8')), { iterations, design, seed });
  const text = JSON.stringify(out, null, 2) + '\n';
  const rep = adjacencyReport(out.matrix.players);
  console.error(`adjacency: ${rep.distinctPairs}/${rep.possiblePairs} ordered neighbour pairs covered, max ${rep.maxCount} per pair`);
  console.error(JSON.stringify(rep.histogram));
  if (outPath) writeFileSync(outPath, text); else process.stdout.write(text);
}
