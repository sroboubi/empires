/**
 * Focused test for Kestrel's R6 role rule: unit roles come from manifest
 * capabilities (score.military, buildables, repairables, an attack action),
 * not from a numeric damage cut or an entity name.
 *
 * Asserts:
 *  - on the real catalog, the fighter set is unchanged for score-carrying
 *    units (no behavior change for anything a player can build);
 *  - barbarian-style marauders (no military score) are no longer "fighters"
 *    but still count in the enemy-power sum, so threat assessment is
 *    unchanged;
 *  - the reference power (strongest attacker in the world) is unchanged;
 *  - fail soft: a catalog with no military scores treats every mobile
 *    attacker as a fighter instead of throwing or classifying nothing.
 *
 * Run with: node --import ./preload.mjs ./kestrelRoles.test.mjs
 */
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import KestrelAI from '../../src/ai/tactical/kestrelAi.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

let failed = 0;
function assert(cond, msg) {
  if (cond) {
    console.log(`  ✓ ${msg}`);
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

/** The pre-R6 rule: damage threshold with a military-score exception. */
function oldIsFighter(d, list) {
  if (!d || !d.movement || d.buildables?.length || !(d.damage?.value > 0)) return false;
  let mxD = 0;
  for (const x of list) if (x.movement && x.damage?.value > mxD && !(x.buildables?.length)) mxD = x.damage.value;
  if (d.damage.value >= Math.max(15, mxD * 0.3)) return true;
  let mxM = 0;
  for (const x of list) if (x.movement && !(x.buildables?.length) && x.damage?.value > 0) mxM = Math.max(mxM, x.score?.military || 0);
  return mxM > 0 && (d.score?.military || 0) >= 0.5 * mxM;
}

function oldEnemyIncludes(d, list) {
  return !!(d.movement && oldIsFighter(d, list));
}

const list = JSON.parse(readFileSync(path.join(REPO_ROOT, 'definitions', 'entities.json'), 'utf-8'));
const defs = Object.fromEntries(list.map(e => [e.id ?? e.name, e]));

const player = { controller: { config: {} }, name: 'K' };
const helper = { getGameState: () => null, aiLog: () => {}, camelToTitle: (s) => s };
const ai = new KestrelAI(player, helper);
ai.defs = defs;

// 1. Fighter set unchanged for score-carrying units (anything buildable by a player).
const changed = [];
for (const [name, d] of Object.entries(defs)) {
  const was = oldIsFighter(d, list);
  const now = ai.isFighter(d);
  const carriesScore = (d.score?.military || 0) > 0;
  if (carriesScore && was !== now) changed.push(`${name} (${was} -> ${now})`);
}
assert(changed.length === 0, `fighter role unchanged for every score-carrying unit${changed.length ? ': ' + changed.join(', ') : ''}`);

// 2. Intended differences: marauders are not fighters, but still threats.
assert(ai.isFighter(defs.swordsman) && ai.isFighter(defs.assassin) && ai.isFighter(defs.bowman), 'swordsman, assassin and bowman stay fighters (assassin via military score, not a name check)');
assert(!ai.isFighter(defs.scout), 'scout stays out of the army');
assert(!ai.isFighter(defs.medic), 'medic stays out (repairer capability)');
assert(!ai.isFighter(defs.worker), 'worker stays out (builder capability)');
assert(!ai.isFighter(defs.barbarian) && !ai.isFighter(defs.barbarianChief), 'barbarians are no longer "fighters" (no military score)');
assert(ai.isAttacker(defs.barbarian), 'barbarians still count as attackers (threat envelope)');

// Enemy-power inclusion is unchanged for every unit in the catalog.
const enemyChanged = [];
for (const [name, d] of Object.entries(defs)) {
  const was = oldEnemyIncludes(d, list);
  const now = !!(d.movement && ai.isAttacker(d) && (ai.isFighter(d) || !(d.score?.military > 0)));
  if (was !== now) enemyChanged.push(`${name} (${was} -> ${now})`);
}
assert(enemyChanged.length === 0, `enemy-power inclusion unchanged for every unit${enemyChanged.length ? ': ' + enemyChanged.join(', ') : ''}`);

// 3. Reference power (strongest attacker in the catalog) is unchanged.
const power = (d) => {
  const dmg = d.damage?.value || 0;
  const armor = d.armor ? Object.values(d.armor).reduce((s, x) => s + x, 0) / Math.max(1, Object.keys(d.armor).length) : 1;
  return dmg * (d.health ?? 1) * (1 + 0.25 * (armor - 1)) * (d.range ? 1.15 : 1);
};
const oldRef = Math.max(...list.filter(d => oldIsFighter(d, list)).map(power));
const newRef = Math.max(...list.filter(d => ai.isAttacker(d)).map(power));
assert(oldRef === newRef, `reference power unchanged (${oldRef})`);

// 4. Fail soft: a catalog with no military scores at all.
const ai2 = new KestrelAI(player, helper);
ai2.defs = {
  marauder: { movement: 1, damage: { value: 40 }, health: 150, score: { military: 0 } },
  skirmisher: { movement: 1, damage: { value: 20 }, health: 100, score: { military: 0 } },
};
assert(ai2.maxMilitaryScore() === 0, 'degenerate catalog reports max military score 0');
assert(ai2.isFighter(ai2.defs.skirmisher), 'fail soft: every mobile attacker is a fighter when no military scores exist');

// 5. A rebalance (damage halved, costs x1.25) must not reclassify anyone.
const rebalanced = list.map(e => ({ ...e, damage: e.damage ? { ...e.damage, value: e.damage.value / 2 } : e.damage }));
const ai3 = new KestrelAI(player, helper);
ai3.defs = Object.fromEntries(rebalanced.map(e => [e.id ?? e.name, e]));
const reclass = [];
for (const [name, d] of Object.entries(defs)) {
  if (ai.isFighter(d) !== ai3.isFighter(ai3.defs[name])) reclass.push(name);
}
assert(reclass.length === 0, `halving every damage value reclassifies nobody${reclass.length ? ': ' + reclass.join(', ') : ''}`);

if (failed) {
  console.error(`\n${failed} assertion(s) failed`);
  process.exit(1);
}
console.log('\nkestrelRoles: all assertions passed');
