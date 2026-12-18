/**
 * Unit tests for Kestrel's pure valuation and tactics helpers, which only
 * ran inside full games before: power, hitDamage, resFrac, scorePts,
 * desiredArmyPower, armyBonus, saveReserveBlocks, runwayOk,
 * criticalResources, targetPts, threatNear, localPower, walkable, view.
 *
 * Run with: node --import ./preload.mjs ./kestrelValuation.test.mjs
 */
import KestrelAI from '../../src/ai/tactical/kestrelAi.js';

let failed = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ✓ ${msg}`);
  else { failed++; console.error(`  FAIL: ${msg}`); }
}
const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

const player = { id: 1, controller: { config: {} }, name: 'K' };
const helper = { getGameState: () => null, aiLog: () => {}, camelToTitle: (s) => s };

const SWORD = { movement: 3, damage: { value: 20, type: 'slash' }, health: 100, score: { military: 10 } };
const ARCHER = { movement: 3, damage: { value: 10, type: 'pierce' }, health: 50, range: { maxCells: 3 }, score: { military: 6 } };
const WORKER = { movement: 3, buildables: ['farm'], health: 30 };

function makeAi(over = {}) {
  const ai = new KestrelAI(player, helper);
  ai.defs = { sword: SWORD, archer: ARCHER, worker: WORKER, farm: { spawnCost: { wood: 20 }, yields: { food: 3 } } };
  ai.gameState = { currentRound: 10 };
  ai.resNames = ['wood', 'food'];
  ai.eco = { stock: { wood: 100, food: 100 }, net: { wood: 2, food: 2 }, S: { wood: 100, food: 100 } };
  ai.T = 300; ai.M = 100; ai.E = 100;
  ai.army = []; ai.foreign = []; ai.mine = []; ai.structs = [];
  ai.mapArmyScale = () => 1;
  Object.assign(ai, over);
  return ai;
}

// --- power ---
{
  const ai = makeAi();
  assert(close(ai.power({ damage: { value: 10 }, health: 50 }, undefined), 10 * 50), 'power: damage x health with no armor and no range');
  assert(close(ai.power({ damage: { value: 10 }, health: 50 }, 20), 10 * 20), 'power: explicit hp overrides def health');
  assert(close(ai.power({ damage: { value: 10 }, health: 50, range: { maxCells: 2 } }, 50), 10 * 50 * 1.15), 'power: ranged units get x1.15');
  assert(close(ai.power({ damage: { value: 10 }, health: 50, armor: { slash: 3, pierce: 1 } }, 50), 10 * 50 * (1 + 0.25 * (2 - 1))), 'power: mean armor above 1 adds 25% per point');
  assert(ai.power({ health: 50 }, 50) === 0, 'power: no damage means no power');
  assert(ai.power(SWORD, 50) < ai.power(SWORD, 100), 'power: wounded unit is weaker');
}
// --- hitDamage ---
{
  const ai = makeAi();
  assert(close(ai.hitDamage({ def: { damage: { value: 20, type: 'slash' } } }, { def: { armor: { slash: 2 } }, hp: 100 }), 10), 'hitDamage: flat damage divided by matching armor');
  assert(close(ai.hitDamage({ def: { damage: { value: 20, type: 'slash' } } }, { def: { armor: { pierce: 4 } }, hp: 100 }), 20), 'hitDamage: other armor types do not apply');
  assert(close(ai.hitDamage({ def: { damage: { value: 10, lifeFraction: 0.1, type: 'x' } } }, { def: {}, hp: 80 }), 18), 'hitDamage: lifeFraction scales with target hp');
  assert(ai.hitDamage({ def: {} }, { def: {}, hp: 50 }) === 0, 'hitDamage: no damage block gives 0');
}
// --- resFrac / scorePts ---
{
  const ai = makeAi();
  assert(close(ai.resFrac({ wood: 50, food: 25 }), 0.75), 'resFrac: sums amounts over each resource scale');
  assert(close(ai.resFrac({ gold: 500 }), 0), 'resFrac: unknown resources are ignored');
  assert(ai.resFrac(null) === 0 && ai.resFrac({}) === 0, 'resFrac: empty bundle is 0');
  assert(close(ai.scorePts(50, 100), (300 / 3) * (0.5 + 1)), 'scorePts: (T/3) x (military/M + economic/E)');
  assert(ai.scorePts(undefined, undefined) === 0, 'scorePts: missing scores count as 0');
}
// --- directive focus ---
{
  const ai = makeAi();
  // Read focus through the turn entry point without executing actions.
  ai.player = { ...player, orders: 1, controller: { config: {} }, exploredCells: new Set() };
  ai.cfg.reserveOrders = 1;
  ai.opt = 5; ai.budgetPts = 100;
  ai.derivePolicy = () => {};
  ai.observeAttacks = () => {};
  ai.unexploredFrac = () => 1;
  ai.defs = { military: { score: { military: 10 } }, economy: { score: { economic: 10 } } };
  const values = () => [ai.typeGain('military').value, ai.typeGain('economy').value, ai.exploreMovePts(6, 5)];
  await ai.processTurn();
  const [military, economy, exploration] = values();
  assert(military === economy, 'equivalent military and economy builds tie without focus');
  ai.player.controller.config.directive = { focus: 'military', stance: { 2: 'neutral' } };
  await ai.processTurn();
  const [militaryFocused, militaryEconomy, militaryExplore] = values();
  assert(militaryFocused > military && militaryEconomy === economy && militaryExplore === exploration,
    'military focus prefers the military build without changing economy or exploration');
  assert(ai.stanceOf(2) === 'neutral' && ai.scorePts(10, 0) === 10,
    'focus leaves stance and shared score valuation unchanged');
  ai.player.controller.directive = { focus: 'economy', stance: { 2: 'neutral' } };
  await ai.processTurn();
  const [economyMilitary, economyFocused, economyExplore] = values();
  assert(economyFocused > economy && economyMilitary === military && economyExplore === exploration,
    'director economy focus takes precedence and prefers the economy build');
  ai.player.controller.directive.focus = 'exploration';
  await ai.processTurn();
  const [exploreMilitary, exploreEconomy, exploreFocused] = values();
  assert(exploreFocused > exploration && exploreMilitary === military && exploreEconomy === economy,
    'exploration focus increases the value of revealing new cells only');
  for (const focus of ['balanced', 'unknown', undefined]) {
    ai.player.controller.directive = { focus };
    await ai.processTurn();
    assert(values().every((value, i) => value === [military, economy, exploration][i]),
      `focus ${focus}: valuations use the default weights`);
  }
  ai.player.controller = { config: {} };
  await ai.processTurn();
  assert(values().every((value, i) => value === [military, economy, exploration][i]),
    'removing a directive restores default weights on the next turn');
}
// --- desiredArmyPower / armyBonus ---
{
  const ai = makeAi();
  const ref = ai.power(SWORD, 100);
  assert(close(ai.desiredArmyPower(), Math.max(ref * 1.5, ref * ai.cfg.armyPerRound * 10)), 'desired army: floor of 1.5x the strongest unit when no rivals are visible');
  const ai2 = makeAi({ gameState: { currentRound: 100 } });
  assert(close(ai2.desiredArmyPower(), ref * ai2.cfg.armyPerRound * 100), 'desired army: grows with the round (armyPerRound)');
  const ai3 = makeAi();
  ai3.foreign = [{ mobile: true, def: SWORD, hp: 100 }, { mobile: true, def: SWORD, hp: 100 }, { mobile: false, def: SWORD, hp: 100 }, { mobile: true, def: WORKER, hp: 30 }];
  assert(close(ai3.desiredArmyPower(), Math.max(ref * 1.5, 1.3 * 2 * ref)), 'desired army: 1.3x visible rival attackers; structures and builders ignored');
  const ai4 = makeAi();
  ai4.foreign = [{ mobile: true, def: { movement: 2, damage: { value: 20 }, health: 60 }, hp: 60 }];
  assert(close(ai4.desiredArmyPower(), Math.max(ref * 1.5, 1.3 * ai4.power({ damage: { value: 20 }, health: 60 }, 60))), 'desired army: score-less marauders count as a threat');
  ai.army = [{ def: SWORD, hp: 100 }];
  ai.armyBonus('sword');
  const want = ai.desiredArmyPower();
  const have = ai.power(SWORD, 100);
  const expect = ai.cfg.armyWeight * 1 * (1 - have / want) * 300 * (0.1 + Math.min(1, have / want));
  assert(close(ai.armyBonus('sword'), expect), 'armyBonus: armyWeight x scale x shortfall x T x (0.1 + unit share)');
  ai.army = [{ def: SWORD, hp: 100 }, { def: SWORD, hp: 100 }, { def: SWORD, hp: 100 }];
  assert(ai.armyBonus('sword') === 0, 'armyBonus: zero once the army meets the target');
  const ai5 = makeAi(); const b0 = ai5.armyBonus('sword'); ai5.cfg.armyWeight *= 2;
  assert(close(ai5.armyBonus('sword'), 2 * b0) && b0 > 0, 'armyBonus: linear in armyWeight');
  const ai6 = makeAi(); ai6.army = [{ def: SWORD, hp: 70 }];
  assert(ai6.armyBonus('sword') < makeAi().armyBonus('sword'), 'armyBonus: smaller shortfall means smaller bonus');
}
// --- saveReserveBlocks ---
{
  const ai = makeAi();
  ai.defs.mill = { spawnCost: { wood: 80 } };
  ai.defs.hut = { spawnCost: { wood: 50 } };
  ai.eco.stock = { wood: 100, food: 100 };
  ai.saving = { type: 'mill', val: 100 };
  assert(ai.saveReserveBlocks('hut', 100) === true, 'saveReserve: a cheap build that would dip under the saved-for cost is blocked');
  assert(ai.saveReserveBlocks('hut', 150) === false, 'saveReserve: unless its value is at least 1.5x the saved-for build');
  assert(ai.saveReserveBlocks('hut', 149.9) === true, 'saveReserve: 1.5x is the exact line');
  assert(ai.saveReserveBlocks('mill', 1) === false, 'saveReserve: the saved-for type itself is never blocked');
  ai.defs.cheap = { spawnCost: { wood: 10 } };
  assert(ai.saveReserveBlocks('cheap', 1) === false, 'saveReserve: a build that leaves enough stock is not blocked');
  ai.defs.woodMaker = { spawnCost: { wood: 50 }, yields: { wood: 2 } };
  assert(ai.saveReserveBlocks('woodMaker', 1) === false, 'saveReserve: a build that yields the contested resource is not blocked');
  ai._relaxSaving = true;
  assert(ai.saveReserveBlocks('hut', 1) === false, 'saveReserve: relaxed saving blocks nothing');
  ai._relaxSaving = false; ai.saving = null;
  assert(ai.saveReserveBlocks('hut', 1) === false, 'saveReserve: no saved-for build blocks nothing');
}
// --- runwayOk / criticalResources ---
{
  const ai = makeAi();
  ai.eco.net = { wood: -5, food: 2 };
  ai.eco.stock = { wood: 100, food: 100 };
  const hut = { spawnCost: { wood: 20 } };
  // expectations derive from cfg so a defaults change does not break them
  const R = ai.cfg.safetyRunway, B = ai.cfg.builderRunway;
  assert(R > B && B >= 0, 'runway: safetyRunway is longer than builderRunway');
  const at = (left) => { ai.eco.stock.wood = 20 + left; }; // cost 20, net after = -5
  at(R * 5 + 10);
  assert(ai.runwayOk(hut) === true, 'runway: enough stock for the safety runway is fine');
  at(R * 5 - 10); // runs out inside the safety runway
  assert(ai.runwayOk(hut) === false, 'runway: stock that runs out inside the safety runway fails');
  assert(ai.runwayOk({ spawnCost: { food: 5 } }) === true, 'runway: an unrelated shortage does not freeze the build');
  const builder = { movement: 3, buildables: ['farm'], spawnCost: { wood: 20 } };
  at(B * 5 + 10); // enough for the builder runway
  assert(ai.runwayOk(builder) === true, 'runway: builders only need the short builderRunway');
  at(B * 5); // exactly the builder runway: passes a builder, fails a hut
  assert(ai.runwayOk(hut) === false && ai.runwayOk(builder) === true, 'runway: the same stock fails a hut but passes a builder');
  assert(ai.runwayOk({ spawnCost: { wood: 20 }, yields: { wood: 5 } }) === true, 'runway: yield that restores net >= 0 passes');
  assert(ai.runwayOk({ spawnCost: { wood: 20 }, maintenance: { wood: 1 } }) === false, 'runway: maintenance counts against the net rate');
  ai.eco = { stock: { wood: 5, food: 100 }, net: { wood: 0, food: -5 }, S: {} };
  const crit = ai.criticalResources();
  assert(crit.has('wood') && crit.has('food') === false, 'critical: low stock with net <= 0 is critical, only when it is low or running out');
  ai.eco = { stock: { wood: 100, food: 10 }, net: { wood: -20, food: 2 }, S: {} };
  assert(ai.criticalResources().has('wood') && !ai.criticalResources().has('food'), 'critical: stock that runs out within 6 turns is critical');
  ai.eco = { stock: { wood: 100, food: 100 }, net: { wood: -1, food: 0 }, S: {} };
  assert(ai.criticalResources().size === 0, 'critical: healthy stock is not critical');
}
// --- targetPts / threatNear / localPower ---
{
  const ai = makeAi({ leaderId: 7, opt: 4, budgetPts: 50 });
  ai.structs = [{ q: 0, r: 0 }];
  const fo = (over) => ({ def: { score: { military: 30, economic: 0 }, movement: 0 }, mobile: false, dmg: 0, hp: 100, maxAp: 0, q: 20, r: 20, ...over });
  const base = ai.scorePts(30, 0);
  assert(close(ai.targetPts(fo({ ownerId: null })), base * 0.3), 'targetPts: ownerless units are worth 0.3x');
  assert(close(ai.targetPts(fo({ ownerId: 7 })), base * ai.cfg.leaderWeight), 'targetPts: the leader is worth leaderWeight');
  assert(close(ai.targetPts(fo({ ownerId: 3 })), base * ai.cfg.otherWeight), 'targetPts: other rivals are worth otherWeight');
  const armed = fo({ ownerId: 3, mobile: true, dmg: 30, hp: 100, maxAp: 3, def: { score: { military: 30 }, movement: 3 }, q: 2, r: 0 });
  const withThreat = ai.targetPts(armed);
  assert(withThreat > base * 0.5, 'targetPts: an armed unit near our structures gets a threat bonus');
  const farArmed = { ...armed, q: 30, r: 0 };
  assert(ai.targetPts(farArmed) < withThreat, 'targetPts: the same unit far away is worth less');
  assert(close(ai.targetPts(fo({ ownerId: 3, def: { score: { military: 30 }, ordersPerTurn: 2 } })), base * 0.5 + 2 * ai.cfg.growth * 300 / ai.opt * 0.5), 'targetPts: order-producing structures add their orders value');
  assert(close(ai.targetPts(fo({ ownerId: 3, def: { score: { military: 30 }, yields: { wood: 1 } } })), base * 0.5 + ai.budgetPts * 4 * 0.2), 'targetPts: yield structures add their yield value');
  const f = { mobile: true, maxAp: 3, def: { movement: 3, range: { maxCells: 2 } }, q: 0, r: 0 };
  // reach = 3 + 2 = 5
  assert(ai.threatNear({ ...f, q: 6, r: 0 }) === 2, 'threatNear: within reach + 1 is 2');
  assert(ai.threatNear({ ...f, q: 7, r: 0 }) === 1, 'threatNear: within 2x reach is 1');
  assert(ai.threatNear({ ...f, q: 11, r: 0 }) === 0.3, 'threatNear: farther is 0.3');
  ai.structs = [];
  assert(ai.threatNear(f) === 1, 'threatNear: no structures is neutral');
  const ai2 = makeAi();
  ai2.mine = [{ id: 'a', q: 0, r: 0, dmg: 5, def: SWORD, hp: 100 }, { id: 'b', q: 1, r: 0, dmg: 5, def: SWORD, hp: 100 }, { id: 'c', q: 1, r: 0, dmg: 0, def: WORKER, hp: 30 }];
  ai2.armyIds = new Set(['a']);
  ai2.foreign = [{ id: 'x', q: 2, r: 0, dmg: 5, def: ARCHER, hp: 50 }, { id: 'y', q: 9, r: 0, dmg: 5, def: ARCHER, hp: 50 }];
  assert(close(ai2.localPower(0, 0, 2, 'mine'), ai2.power(SWORD, 100)), 'localPower: counts only army units inside the radius');
  assert(close(ai2.localPower(0, 0, 2, 'foreign'), ai2.power(ARCHER, 50)), 'localPower: foreign counts every armed unit inside the radius');
  assert(close(ai2.localPower(0, 0, 20, 'foreign'), 2 * ai2.power(ARCHER, 50)), 'localPower: a larger radius picks up more');
  assert(ai2.localPower(30, 30, 2, 'mine') === 0, 'localPower: empty area is 0');
}
// --- walkable ---
{
  const ai = makeAi();
  let calls = 0;
  ai.helper = { ...helper, getCell: (q, r) => (q < 100 ? { q, r } : null), movementCostTo: (from, to) => { calls++; return { path: to.q === 3 ? [{ q: 1, r: 0 }, { q: 3, r: 0 }] : [{ q: 1, r: 0 }] }; } };
  const u = { name: 'sword', q: 0, r: 0, e: { cell: {}, getMovementCost() {} } };
  assert(ai.walkable(u, 3, 0) === true, 'walkable: path that ends on the target is reachable');
  assert(ai.walkable(u, 4, 0) === false, 'walkable: path that stops short is not');
  assert(ai.walkable(u, 100, 0) === false, 'walkable: missing cell is not');
  ai.walkable(u, 3, 0); ai.walkable(u, 3, 0);
  assert(calls === 2, 'walkable: results are cached per route (pathfinder called once per route)');
  ai.helper.movementCostTo = () => { throw new Error('boom'); };
  assert(ai.walkable({ ...u, name: 'other' }, 3, 0) === false, 'walkable: a pathfinder error means not reachable');
}
// --- view ---
{
  const ai = makeAi({ rawDefs: { sword: SWORD } });
  const e = { id: 'u1', name: 'sword', q: 2, r: 3, health: 80, maxHealth: 100, active: true, actionPoints: 2, maxActionPoints: 4, owner: { id: 5 }, data: {}, getActions: () => [{ name: 'Move' }, { name: 'Attack' }, { name: 'Repair' }, { name: 'Build Farm' }] };
  const v = ai.view(e, true);
  assert(v.hp === 80 && v.maxHp === 100 && v.ap === 2 && v.maxAp === 4 && v.ownerId === 5, 'view: copies hp, ap and owner');
  assert(v.mobile === true && v.dmg === 20 && v.range === 1, 'view: mobile, damage, default range 1');
  assert(v.move && v.attack && v.repair && v.builds.has('build farm'), 'view: own units expose their actions (build keys lowercased)');
  const rv = ai.view({ ...e, name: 'archer', owner: null, actionPoints: undefined, data: ARCHER }, false);
  assert(rv.builds === undefined && rv.ownerId === null && rv.ap === 0 && rv.range === 3, 'view: rival view has no actions, null owner, ap 0, ranged range');
  const sv = ai.view({ ...e, name: 'wall', data: { health: 10 } }, false);
  assert(sv.mobile === false && sv.dmg === 0, 'view: a structure def is immobile and harmless');
}

if (failed) {
  console.error(`\n${failed} assertion(s) failed`);
  process.exit(1);
}
console.log('\nkestrelValuation: all assertions passed');
