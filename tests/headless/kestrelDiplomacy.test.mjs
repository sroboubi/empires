/**
 * Focused unit test for Kestrel's stance and hostility rules, plus the pure
 * helpers around them. No game is run.
 *
 * Asserts:
 *  - stance: ownerless units are always 'defensive'; with no directive the
 *    configured default applies; a directive stance is read by numeric or
 *    string id; an unlisted player is 'neutral';
 *  - peaceful = friendly or ally only; mayInitiate = offensive only, never
 *    for ownerless units;
 *  - isHostile: ownerless is always hostile; a negotiated peace is never
 *    broken, even by a player that attacked us a turn ago; an offensive stance
 *    makes the chosen target or the leader hostile, but not a third player;
 *    a neutral player becomes hostile for 6 rounds after it damaged us, then
 *    stops being hostile;
 *  - mapArmyScale: (48/radius)^power, clamped to [0.5, armyMapMax], 1 when
 *    the radius is unknown, cached;
 *  - threatNear: 2 inside reach, 1 inside twice the reach, 0.3 beyond, and 1
 *    when we own no structures;
 *  - config overrides: a wrong type or a non-finite number falls back to the
 *    default and is recorded as such.
 *
 * Run with: node --import ./preload.mjs ./kestrelDiplomacy.test.mjs
 */
import KestrelAI from '../../src/ai/tactical/kestrelAi.js';

let failed = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ✓ ${msg}`);
  else { failed++; console.error(`  FAIL: ${msg}`); }
}

const helper = { getGameState: () => null, aiLog: () => {}, camelToTitle: (s) => s, getCellCount: () => 100 };

function makeAi({ config = {}, directive = null, round = 20, radius = 48, attackedBy = [] } = {}) {
  const player = { id: 1, name: 'K', controller: { config, directive } };
  const ai = new KestrelAI(player, helper);
  ai.gameState = { currentRound: round, hexGrid: { radius }, players: [{ id: 1, name: 'K' }, { id: 2, name: 'Two' }, { id: 3, name: 'Three' }] };
  for (const [owner, r] of attackedBy) ai.mem.attackedBy.set(owner, r);
  ai.structs = [];
  return ai;
}

console.log('stance');
{
  const ai = makeAi({});
  assert(ai.stanceOf(null) === 'defensive' && ai.stanceOf(undefined) === 'defensive', 'ownerless units are defensive');
  assert(ai.stanceOf(2) === ai.cfg.noDirectiveStance, 'no directive: the configured default stance');
  const d = makeAi({ directive: { stance: { 2: 'ally', '3': 'offensive' } } });
  assert(d.stanceOf(2) === 'ally', 'numeric id read');
  assert(d.stanceOf(3) === 'offensive', 'string id read');
  assert(d.stanceOf(4) === 'neutral', 'unlisted player is neutral under a directive');
  assert(d.stanceOf(null) === 'defensive', 'ownerless stays defensive under a directive');
  const c = makeAi({ config: { directive: { stance: { 2: 'friendly' } } } });
  assert(c.stanceOf(2) === 'friendly', 'directive in config is read');
}

console.log('peaceful / mayInitiate');
{
  const ai = makeAi({ directive: { stance: { 2: 'friendly', 3: 'ally', 4: 'offensive', 5: 'caution', 6: 'neutral' } } });
  assert(ai.peaceful(2) && ai.peaceful(3), 'friendly and ally are peaceful');
  assert(!ai.peaceful(4) && !ai.peaceful(5) && !ai.peaceful(6), 'offensive, caution, neutral are not peaceful');
  assert(ai.mayInitiate(4), 'offensive may initiate');
  assert(!ai.mayInitiate(2) && !ai.mayInitiate(5) && !ai.mayInitiate(6), 'only offensive may initiate');
  assert(!ai.mayInitiate(null), 'ownerless never "initiated against" as a player');
}

console.log('isHostile');
{
  const ai = makeAi({ directive: { stance: { 2: 'friendly', 3: 'neutral', 4: 'offensive', 5: 'offensive' } }, attackedBy: [[2, 19], [3, 18], [5, 10]] });
  ai.targetId = 4; ai.leaderId = 4;
  assert(ai.isHostile({ ownerId: null }), 'ownerless is always hostile');
  assert(!ai.isHostile({ ownerId: 2 }), 'a friendly player that attacked us last round is still not hostile (peace is never broken)');
  assert(ai.isHostile({ ownerId: 4 }), 'offensive stance and chosen target: hostile');
  assert(!ai.isHostile({ ownerId: 5 }), 'offensive stance but not the target or leader, and its attack was long ago: not hostile');
  assert(ai.isHostile({ ownerId: 3 }), 'neutral player that damaged us 2 rounds ago: hostile');
  ai.gameState.currentRound = 24; // 6 rounds after round 18
  assert(ai.isHostile({ ownerId: 3 }), 'still hostile exactly 6 rounds later');
  ai.gameState.currentRound = 25;
  assert(!ai.isHostile({ ownerId: 3 }), 'no longer hostile after 7 rounds');
  ai.targetId = null; ai.leaderId = 5;
  assert(ai.isHostile({ ownerId: 5 }), 'offensive stance and the leader: hostile');
}

console.log('mapArmyScale');
{
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  const p = makeAi({}).cfg.armyMapPower, mx = makeAi({}).cfg.armyMapMax;
  assert(near(makeAi({ radius: 48 }).mapArmyScale(), 1), 'radius 48 gives 1');
  assert(near(makeAi({ radius: 24 }).mapArmyScale(), Math.min(mx, Math.pow(2, p))), 'radius 24 follows the power law, capped');
  assert(near(makeAi({ radius: 1 }).mapArmyScale(), mx), 'a tiny map is capped at armyMapMax');
  assert(near(makeAi({ radius: 100000 }).mapArmyScale(), 0.5), 'a huge map is floored at 0.5');
  assert(near(makeAi({ radius: 0 }).mapArmyScale(), 1), 'unknown radius gives 1');
  const ai = makeAi({ radius: 24 }); const first = ai.mapArmyScale(); ai.gameState.hexGrid.radius = 96;
  assert(ai.mapArmyScale() === first, 'the scale is cached after first use');
}

console.log('threatNear');
{
  const ai = makeAi({});
  const foe = (q, r) => ({ q, r, mobile: true, maxAp: 3, def: { movement: 3, range: { maxCells: 1 } } });
  assert(ai.threatNear(foe(5, 5)) === 1, 'no structures: 1');
  ai.structs = [{ q: 0, r: 0 }];
  // reach = 3 + 1 = 4; inside reach+1 = 5 -> 2; inside 2*reach = 8 -> 1; beyond -> 0.3
  assert(ai.threatNear(foe(3, 0)) === 2, 'close: 2');
  assert(ai.threatNear(foe(5, 0)) === 2, 'at reach + 1: 2');
  assert(ai.threatNear(foe(7, 0)) === 1, 'inside twice the reach: 1');
  assert(ai.threatNear(foe(12, 0)) === 0.3, 'far: 0.3');
}

console.log('config overrides');
{
  const base = makeAi({}).cfg;
  const ai = makeAi({ config: { leaderWeight: 'big', otherWeight: NaN, threatWeight: Infinity, growth: base.growth + 1 } });
  assert(ai.cfg.leaderWeight === base.leaderWeight && ai._cfgSrc.leaderWeight === 'default', 'string for a number falls back to default');
  assert(ai.cfg.otherWeight === base.otherWeight && ai._cfgSrc.otherWeight === 'default', 'NaN falls back to default');
  assert(ai.cfg.threatWeight === base.threatWeight && ai._cfgSrc.threatWeight === 'default', 'Infinity falls back to default');
  assert(ai.cfg.growth === base.growth + 1 && ai._cfgSrc.growth === 'config', 'a valid number is used and recorded as config');
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nkestrelDiplomacy tests passed');
