/**
 * Focused test for Kestrel's idle-order fallback: the saving reserve must
 * never leave a turn with unspent orders while something affordable exists.
 *
 * Asserts the saveReserveBlocks gate directly:
 *  - a cheap build whose cost overlaps the saved-for build is blocked;
 *  - a valuable enough build still beats the reserve (the 1.5x escape);
 *  - a build that produces what the saved-for build needs is not blocked;
 *  - a build that touches none of the reserved resources is not blocked;
 *  - with the per-turn fallback flag set, the reserve blocks nothing.
 *
 * Run with: node --import ./preload.mjs ./kestrelIdleOrders.test.mjs
 */
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import KestrelAI from '../../src/ai/tactical/kestrelAi.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let failed = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ✓ ${msg}`);
  else { failed++; console.error(`  FAIL: ${msg}`); }
}

const player = { controller: { config: {} }, name: 'K' };
const helper = { getGameState: () => null, aiLog: () => {}, camelToTitle: (s) => s };

function makeAi(stock) {
  const ai = new KestrelAI(player, helper);
  ai.defs = {
    temple: { spawnCost: { gold: 150, food: 50, iron: 50 } },
    worker: { spawnCost: { food: 50, gold: 10, gems: 2 } },
    scout: { spawnCost: { food: 30, gold: 15, wood: 20 } },
    mine: { spawnCost: { wood: 30, gold: 20 }, yields: { gold: 8 } },
    tower: { spawnCost: { wood: 40, gems: 5 } },
  };
  ai.eco = { stock };
  ai.saving = { type: 'temple', val: 20 };
  ai._relaxSaving = false;
  return ai;
}

// Mid-save stock: temple short on gold only (the B4 stall situation).
const ai = makeAi({ food: 97, gold: 54, iron: 240, wood: 40, gems: 12 });

assert(ai.saveReserveBlocks('worker', 5), 'cheap overlapping build (worker) is blocked by the reserve');
assert(ai.saveReserveBlocks('scout', 6.5), 'cheap overlapping build (scout) is blocked by the reserve');
assert(!ai.saveReserveBlocks('worker', 31), 'valuable build (>= 1.5x saved value) beats the reserve');
assert(!ai.saveReserveBlocks('mine', 5), 'a producer of a reserved resource (mine yields gold) is not blocked');
assert(!ai.saveReserveBlocks('tower', 5), 'a build touching no reserved resource is not blocked');
assert(!ai.saveReserveBlocks('temple', 1), 'the saved-for build itself is never blocked by its own reserve');

ai._relaxSaving = true;
assert(!ai.saveReserveBlocks('worker', 5), 'fallback flag: reserve blocks nothing');
assert(!ai.saveReserveBlocks('scout', 6.5), 'fallback flag: scout spends too');

ai.saving = null;
ai._relaxSaving = false;
assert(!ai.saveReserveBlocks('worker', 5), 'no saving target: nothing is blocked');

// Turn-loop invariant: at most one relaxation per turn, and only on turns
// that would otherwise spend nothing. Runs a short 2-settler game (the start
// that produced the stall) against the standard controller and scans the log.
function runGame(cfg, seed) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'kestrel-idle-'));
  try {
    const cfgPath = path.join(tmp, 'config.json');
    writeFileSync(cfgPath, JSON.stringify(cfg));
    return execFileSync(process.execPath, [
      '--import', './preload.mjs',
      './headless.mjs', '8',
      '--config', cfgPath,
      '--seed', seed,
    ], {
      cwd: __dirname,
      encoding: 'utf-8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const stallConfig = {
  turns: 8,
  mapSize: 48,
  initialization: {
    orders: { max: 6, perTurn: 5 },
    startingResources: { food: 300, gems: 5, gold: 200, iron: 300, wood: 300 },
    startingUnits: { settler: 2, worker: 1 },
  },
  barbarians: null,
  players: [
    { id: 1, name: 'Kestrel', color: '#e15759', controller: 'kestrel', controllerConfig: { logLevel: 3 } },
    { id: 2, name: 'Standard', color: '#b07aa1', controller: 'standard' },
  ],
};

const out = runGame(stallConfig, '3400');
const relaxRounds = [...out.matchAll(/\[Kestrel Kestrel R(\d+)\] saving for .* nothing else fits the reserve/g)].map(m => Number(m[1]));
assert(relaxRounds.length > 0, `fallback fires at least once in the 2-settler opening (fired rounds: ${relaxRounds.join(', ') || 'none'})`);
assert(new Set(relaxRounds).size === relaxRounds.length, `at most one relaxation per turn (rounds: ${relaxRounds.join(', ')})`);
for (const r of relaxRounds) {
  const m = out.match(new RegExp(`\\[Kestrel Kestrel R${r}\\] turn end: used (\\d+) of`));
  assert(m && Number(m[1]) > 0, `relaxed turn R${r} still spends orders`);
}
assert(/ALL CHECKS PASSED/.test(out), 'game completes');

// Poor start (B1-style: settler + worker, thin resources): idle builders must
// not park. The settler cannot afford a village for several turns; it should
// explore, and no early turn should end with zero orders spent.
const poorConfig = {
  turns: 6,
  mapSize: 48,
  initialization: {
    orders: { max: 6, perTurn: 5 },
    startingResources: { food: 150, gems: 2, gold: 100, iron: 150, wood: 150 },
    startingUnits: { settler: 1, worker: 1 },
  },
  barbarians: null,
  players: [
    { id: 1, name: 'Kestrel', color: '#e15759', controller: 'kestrel', controllerConfig: { logLevel: 3 } },
    { id: 2, name: 'Standard', color: '#b07aa1', controller: 'standard' },
  ],
};
const poor = runGame(poorConfig, '3400');
assert(/EXPLORE settler/.test(poor), 'poor start: idle settler explores instead of parking');
const earlyZero = [...poor.matchAll(/\[Kestrel Kestrel R([1-6])\] turn end: used 0 of/g)];
assert(earlyZero.length === 0, `poor start: no zero-order turn in rounds 1-6${earlyZero.length ? ' (rounds: ' + earlyZero.map(m => m[1]).join(', ') + ')' : ''}`);
assert(/ALL CHECKS PASSED/.test(poor), 'poor-start game completes');

if (failed) {
  console.error(`\n${failed} assertion(s) failed`);
  process.exit(1);
}
console.log('\nkestrelIdleOrders: all assertions passed');
