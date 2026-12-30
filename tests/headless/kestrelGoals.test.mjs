/**
 * Focused unit test for Kestrel's directive goals (issue #129, remaining half:
 * focus landed in #131, goals were still unread).
 *
 * Asserts:
 *  - no directive / no goals: this.goal is null and every goal multiplier is 1
 *    (games without a director are unchanged);
 *  - priority: the first open goal wins; unknown types and goals whose target
 *    entity is gone are skipped, never blocking later goals;
 *  - buildEconomy/buildMilitary: kind boost for matching builds, site-aware
 *    (a structure outside the goal area gets no boost, unit production does),
 *    completion only when a matching structure appears in the area after the
 *    goal was first seen;
 *  - reinforce: candidates march army units outside the goal radius toward the
 *    anchor, units already there are left alone, completion needs at least
 *    half the army present and the visible threat covered; march/guard
 *    candidates stand down while a reinforce goal is open;
 *  - explore: value boost while the goal is open, completion when the target
 *    cell is explored or no unexplored cells remain in the direction.
 *
 * Run with: node --import ./preload.mjs ./kestrelGoals.test.mjs
 */
import KestrelAI from '../../src/ai/tactical/kestrelAi.js';

let failed = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ✓ ${msg}`);
  else { failed++; console.error(`  FAIL: ${msg}`); }
}

const SWORD = { movement: 3, damage: { value: 20, type: 'slash' }, health: 100, score: { military: 10 } };
const FARM = { spawnCost: { wood: 20 }, yields: { food: 3 }, score: { economic: 5 } };
const TOWER = { spawnCost: { wood: 40 }, damage: { value: 15, type: 'pierce' }, health: 120, score: { military: 8 } };

function makeAi({ directive = null, config = {} } = {}) {
  const helper = {
    getGameState: () => null,
    aiLog: () => {},
    camelToTitle: (s) => s,
    getCellCount: () => 100,
    directionTo: (from, to) => ({ fromSource: to.q > from.q ? 'E' : 'W' }),
    countUnexploredByDirection: () => ({ E: 0, NE: 4, NW: 0, W: 0, SW: 0, SE: 0 }),
  };
  const player = {
    id: 1, name: 'K', startCoord: { q: 0, r: 0 },
    controller: { config, directive },
    exploredCells: new Set(),
    isExplored: (q, r) => player._explored?.has(`${q},${r}`) || false,
  };
  const ai = new KestrelAI(player, helper);
  ai.defs = { sword: SWORD, farm: FARM, tower: TOWER };
  ai.gameState = { currentRound: 10, players: [{ id: 1, name: 'K' }], getEntityById: () => null };
  ai.T = 300; ai.M = 100; ai.E = 100; ai.X = 100;
  ai.army = []; ai.foreign = []; ai.mine = []; ai.structs = [];
  ai.unexploredFrac = () => 0.5;
  return ai;
}
const unit = (id, q, r, def = SWORD) => ({
  id, q, r, def, name: 'sword', active: true, mobile: true, move: {}, ap: 3, maxAp: 3,
  hp: def.health, maxHp: def.health, attack: true, builds: new Set(),
});

console.log('no goals: unchanged');
{
  const ai = makeAi();
  ai.resolveGoals();
  assert(ai.goal === null, 'no directive: no goal');
  assert(ai.goalKindBoost('farm') === 1 && ai.goalBuildBoost('farm', { q: 0, r: 0 }) === 1, 'multipliers are 1 without a goal');
  const out = []; ai.goalCands(out);
  assert(out.length === 0, 'no goal candidates without a goal');
  const ai2 = makeAi({ directive: { focus: 'economy', stance: { 2: 'neutral' }, goals: [] } });
  ai2.resolveGoals();
  assert(ai2.goal === null, 'empty goals list: no goal');
}

console.log('priority and skipping');
{
  const ai = makeAi({ directive: { goals: [
    { type: 'nonsense' },
    { type: 'reinforce', target: { entityId: 'gone_1' } },
    { type: 'buildEconomy', target: { q: 5, r: 0 } },
    { type: 'buildMilitary', target: { q: 5, r: 0 } },
  ] } });
  ai.resolveGoals();
  assert(ai.goal?.type === 'buildEconomy', 'unknown and dead-target goals skipped; first open goal wins');
}

console.log('build goals');
{
  const ai = makeAi({ directive: { goals: [{ type: 'buildEconomy', target: { q: 5, r: 0 } }] } });
  ai.resolveGoals();
  assert(ai.goalKindBoost('farm') === ai.cfg.goalBoost, 'economy goal boosts economy kind');
  assert(ai.goalKindBoost('tower') === 1 && ai.goalKindBoost('sword') === 1, 'economy goal does not boost military kinds');
  assert(ai.goalBuildBoost('farm', { q: 6, r: 0 }) === ai.cfg.goalBoost, 'farm site inside goal area boosted');
  assert(ai.goalBuildBoost('farm', { q: -6, r: 0 }) === 1, 'farm site outside goal area not boosted');

  const mil = makeAi({ directive: { goals: [{ type: 'buildMilitary', direction: 'E' }] } });
  mil.resolveGoals();
  assert(mil.goalBuildBoost('sword', { q: -9, r: 0 }) === mil.cfg.goalBoost, 'unit production takes the kind boost (no site)');
  assert(mil.goalBuildBoost('tower', { q: 9, r: 0 }) === mil.cfg.goalBoost, 'tower site in goal direction boosted');
  assert(mil.goalBuildBoost('tower', { q: -9, r: 0 }) === 1, 'tower site against goal direction not boosted');

  // Completion: a pre-existing farm in the area does not complete the goal;
  // one built after the goal was first seen does, handing over to the next goal.
  const done = makeAi({ directive: { goals: [
    { type: 'buildEconomy', target: { q: 5, r: 0 } },
    { type: 'explore', direction: 'NE' },
  ] } });
  done.mine = [{ id: 'farm_old', q: 5, r: 0, mobile: false, def: FARM }];
  done.resolveGoals();
  assert(done.goal?.type === 'buildEconomy', 'pre-existing structure does not complete the goal');
  done.mine.push({ id: 'farm_new', q: 6, r: 0, mobile: false, def: FARM });
  done.resolveGoals();
  assert(done.goal?.type === 'explore', 'new structure in area completes goal; next goal takes over');
}

console.log('reinforce goal');
{
  const ai = makeAi({ directive: { goals: [{ type: 'reinforce', target: { q: 10, r: 0 } }] } });
  ai.army = [unit('s1', 0, 0), unit('s2', 1, 0), unit('s3', 9, 0)];
  ai.resolveGoals();
  assert(ai.goal?.type === 'reinforce', 'reinforce goal open while army is away');
  const out = []; ai.goalCands(out);
  assert(out.length === 2 && out.every(c => c.kind === 'goal'), 'candidates only for units outside the goal radius');
  assert(out.every(c => c.value > 0), 'reinforce candidates have positive value');
  assert(ai.goalKindBoost('sword') === ai.cfg.goalBoost, 'reinforce goal boosts raising fighters');
  const march = []; ai.marchCands(march);
  const guard = []; ai.guardCands(guard);
  assert(march.length === 0 && guard.length === 0, 'own march/guard stand down under a reinforce goal');

  // Half the army present, no threat: done. A stronger visible threat: not done.
  ai.army = [unit('s1', 9, 0), unit('s2', 10, 1), unit('s3', 0, 0)];
  ai.resolveGoals();
  assert(ai.goal === null, 'reinforce complete with most of the army in position and no threat');
  ai.foreign = [unit('e1', 11, 0), unit('e2', 11, 1), unit('e3', 12, 0)];
  for (const f of ai.foreign) f.ownerId = 2;
  ai.resolveGoals();
  assert(ai.goal?.type === 'reinforce', 'visible threat stronger than the force present reopens the goal');
}

console.log('explore goal');
{
  const ai = makeAi({ directive: { goals: [{ type: 'explore', target: { q: 8, r: 0 } }] } });
  const base = ai.exploreMovePts(6, 5);
  ai.resolveGoals();
  assert(ai.goal?.type === 'explore', 'explore goal open while target unexplored');
  assert(ai.exploreMovePts(6, 5) === base * ai.cfg.goalBoost, 'explore value boosted while goal open');
  ai.player._explored = new Set(['8,0']);
  ai.resolveGoals();
  assert(ai.goal === null, 'explore complete once the target cell is explored');
  assert(ai.exploreMovePts(6, 5) === base, 'explore value back to base after completion');

  const dir = makeAi({ directive: { goals: [{ type: 'explore', direction: 'E' }] } });
  dir.resolveGoals();
  assert(dir.goal === null, 'direction explore complete when nothing unexplored that way');
  const dir2 = makeAi({ directive: { goals: [{ type: 'explore', direction: 'NE' }] } });
  dir2.resolveGoals();
  assert(dir2.goal?.type === 'explore' && dir2.goal.direction === 'NE', 'direction explore open while cells remain');
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nkestrelGoals tests passed');
