/**
 * Seat rotation for suite configs.
 *
 * Seat = index in the `players` array (ring placement in GameState, turn order in
 * endTurn). A suite that lists players in one fixed order gives every controller
 * the same seat in every game, so seat advantage and controller strength are
 * confounded. This adds a `players` axis to the suite matrix holding the cyclic
 * Latin square of the player list: in the N rotations each controller sits in each
 * seat exactly once.
 *
 * CLI:  node rotateSeats.mjs suite.tactical-matrix.json [out.json] [--iterations N]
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

/** Returns a new suite with matrix.players added. Throws if the suite cannot be rotated safely. */
export function rotateSuite(suite, { iterations } = {}) {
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
  out.matrix = { ...(out.matrix || {}), players: cyclicRotations(suite.players) };
  if (iterations !== undefined) out.iterations = iterations;
  const n = suite.players.length;
  out.description = `${suite.description || suite.name || 'Suite'} Seats rotated: ${n} cyclic rotations so each controller plays every seat once per setting.`;
  out.name = `${suite.name || 'Suite'} (seat-rotated)`;
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const itIdx = args.indexOf('--iterations');
  const iterations = itIdx >= 0 ? Number(args.splice(itIdx, 2)[1]) : undefined;
  const [inPath, outPath] = args;
  if (!inPath) { console.error('usage: node rotateSeats.mjs suite.json [out.json] [--iterations N]'); process.exit(2); }
  const out = rotateSuite(JSON.parse(readFileSync(inPath, 'utf8')), { iterations });
  const text = JSON.stringify(out, null, 2) + '\n';
  if (outPath) writeFileSync(outPath, text); else process.stdout.write(text);
}
