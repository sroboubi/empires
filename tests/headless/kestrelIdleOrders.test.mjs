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
import KestrelAI from '../../src/ai/tactical/kestrelAi.js';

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

if (failed) {
  console.error(`\n${failed} assertion(s) failed`);
  process.exit(1);
}
console.log('\nkestrelIdleOrders: all assertions passed');
