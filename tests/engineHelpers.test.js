/**
 * Node-based unit tests for small pure engine helpers that had no direct test:
 *   src/random.js     createSeededRandom (reproducible maps)
 *   src/resources.js  rollQuantity, scatterItems, getSpawnDefs, findTerrainGroup, findSpawnDef
 *   src/utils.js      displayNum, camelToTitle, formatResourceBundle, calculateAttackMultiplier
 *                     (direction and elevation factors; the leader-twist factor is in leaderAttributes.test.js)
 * Run from the repo root with:
 *   node --import=./tests/headless/preload.mjs --input-type=module -e "import('./tests/engineHelpers.test.js')"
 */
const PINNED_SEED_1 = '0.831717,0.123009,0.826257';
import { createSeededRandom } from '../src/random.js';
import { rollQuantity, scatterItems, getSpawnDefs, findTerrainGroup, findSpawnDef } from '../src/resources.js';
import { displayNum, camelToTitle, formatResourceBundle, calculateAttackMultiplier, DIRECTIONS_LIST } from '../src/utils.js';

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}: ${e.message}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function assertEq(a, b, msg) { if (a !== b) throw new Error(`${msg}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); }
function assertClose(a, b, msg, eps = 1e-9) { if (!(Math.abs(a - b) <= eps)) throw new Error(`${msg}: got ${a}, want ${b}`); }

// --- random.js --------------------------------------------------------------

test('seeded random: same seed, same stream; values in [0, 1)', () => {
    const a = createSeededRandom(42), b = createSeededRandom(42);
    for (let i = 0; i < 1000; i++) {
        const x = a();
        assertEq(x, b(), `value ${i}`);
        assert(x >= 0 && x < 1, `in range: ${x}`);
    }
});
test('seeded random: a number seed and its string give the same stream', () => {
    const a = createSeededRandom(7), b = createSeededRandom('7');
    for (let i = 0; i < 20; i++) assertEq(a(), b(), `value ${i}`);
});
test('seeded random: different seeds give different streams', () => {
    const a = createSeededRandom(1), b = createSeededRandom(2);
    let same = 0;
    for (let i = 0; i < 50; i++) if (a() === b()) same++;
    assert(same < 3, `streams should differ, ${same}/50 equal`);
});
test('seeded random: stream is pinned (a change would silently change every seeded map)', () => {
    const r = createSeededRandom(1);
    const got = [r(), r(), r()].map(v => v.toFixed(6));
    assertEq(got.join(','), PINNED_SEED_1, 'first three values for seed 1');
});
test('seeded random: roughly uniform', () => {
    const r = createSeededRandom('uniform'); const bins = new Array(10).fill(0);
    for (let i = 0; i < 20000; i++) bins[Math.floor(r() * 10)]++;
    for (const n of bins) assert(n > 1700 && n < 2300, `bin count ${n} out of range`);
});

// --- resources.js -----------------------------------------------------------

test('rollQuantity: min=max returns that value, no random call needed', () => {
    let calls = 0; const rnd = () => { calls++; return 0; };
    assertEq(rollQuantity(3, 3, rnd), 3, 'value'); assertEq(calls, 0, 'random calls');
});
test('rollQuantity: skewed toward the minimum (1..4 gives 50/25/12.5/12.5)', () => {
    const r = createSeededRandom('qty'); const c = { 1: 0, 2: 0, 3: 0, 4: 0 }; const N = 40000;
    for (let i = 0; i < N; i++) c[rollQuantity(1, 4, r)]++;
    assertClose(c[1] / N, 0.5, 'P(1)', 0.015); assertClose(c[2] / N, 0.25, 'P(2)', 0.015);
    assertClose(c[3] / N, 0.125, 'P(3)', 0.01); assertClose(c[4] / N, 0.125, 'P(4)', 0.01);
});
test('rollQuantity: always inside [min, max]; bad inputs are clamped', () => {
    const r = createSeededRandom(5);
    for (let i = 0; i < 500; i++) { const q = rollQuantity(2, 5, r); assert(q >= 2 && q <= 5, `q ${q}`); }
    assertEq(rollQuantity(0, 0, () => 0), 1, 'min below 1 becomes 1');
    assertEq(rollQuantity(undefined, undefined, () => 0), 1, 'undefined becomes 1');
    assertEq(rollQuantity(4, 2, () => 0), 4, 'max below min becomes min');
    assertEq(rollQuantity(1.9, 3.9, () => 0.9), 1, 'fractions are floored (and 0.9 stops at once)');
    assertEq(rollQuantity(1, 3, () => 0), 3, 'always-continue random reaches the cap');
});
test('scatterItems: count, angular separation, ring radius, scale variance', () => {
    const group = { modelUrls: ['a.glb', 'b.glb'], sizeVariance: 0.2 }; const hex = 2;
    const items = scatterItems(group, 3, hex, createSeededRandom('scatter'));
    assertEq(items.length, 3, 'count');
    const angles = items.map(it => Math.atan2(it.dz, it.dx));
    for (let i = 0; i < 3; i++) {
        const d = Math.abs(((angles[(i + 1) % 3] - angles[i]) * 180 / Math.PI + 540) % 360 - 180);
        assertClose(d, 120, `gap ${i} in degrees`, 1e-6);
    }
    for (const it of items) {
        const dist = Math.hypot(it.dx, it.dz);
        assert(dist >= hex * 0.2 - 1e-9 && dist <= hex * 0.6 + 1e-9, `radius ${dist}`);
        assert(it.scale >= 0.8 - 1e-9 && it.scale <= 1.2 + 1e-9, `scale ${it.scale}`);
        assert(['a.glb', 'b.glb'].includes(it.modelUrl), 'model from the list');
    }
});
test('scatterItems: nothing to place gives an empty list; default variance is 0.1', () => {
    assertEq(scatterItems({ modelUrls: [] }, 3).length, 0, 'no models');
    assertEq(scatterItems({}, 3).length, 0, 'no model list');
    assertEq(scatterItems({ modelUrls: ['a'] }, 0).length, 0, 'quantity 0');
    assertEq(scatterItems({ modelUrls: ['a'] }, -2).length, 0, 'negative quantity');
    const r = createSeededRandom(9);
    for (const it of scatterItems({ modelUrls: ['a'] }, 200, 1, r)) assert(it.scale >= 0.9 - 1e-9 && it.scale <= 1.1 + 1e-9, `scale ${it.scale}`);
});
test('scatterItems: same seed, same placement', () => {
    const g = { modelUrls: ['a', 'b', 'c'] };
    assertEq(JSON.stringify(scatterItems(g, 4, 1, createSeededRandom(3))), JSON.stringify(scatterItems(g, 4, 1, createSeededRandom(3))), 'placement');
});
const manifest = {
    naturalResources: [{ name: 'iron', terrains: [{ types: ['hills', 'mountain'] }, { types: ['plains'] }] }],
    treasures: [{ name: 'chest', terrains: [{ types: ['plains'] }] }, { name: 'iron', terrains: [] }],
};
test('getSpawnDefs: naturals first, then treasures, tagged by kind; tolerates missing sections', () => {
    const d = getSpawnDefs(manifest);
    assertEq(d.map(x => `${x.kind}:${x.def.name}`).join(','), 'natural:iron,treasure:chest,treasure:iron', 'order');
    assertEq(getSpawnDefs({}).length, 0, 'empty manifest'); assertEq(getSpawnDefs(null).length, 0, 'null manifest');
});
test('findTerrainGroup: first group listing the terrain; null for unknown or missing input', () => {
    const def = manifest.naturalResources[0];
    assertEq(findTerrainGroup(def, 'mountain'), def.terrains[0], 'mountain'); assertEq(findTerrainGroup(def, 'plains'), def.terrains[1], 'plains');
    assertEq(findTerrainGroup(def, 'sea'), null, 'unknown'); assertEq(findTerrainGroup(null, 'plains'), null, 'no def');
    assertEq(findTerrainGroup(def, ''), null, 'empty name'); assertEq(findTerrainGroup({ terrains: [{}] }, 'x'), null, 'group without types');
});
test('findSpawnDef: looks in the section for the kind; same name in both sections is told apart', () => {
    assertEq(findSpawnDef(manifest, 'natural', 'iron'), manifest.naturalResources[0], 'natural iron');
    assertEq(findSpawnDef(manifest, 'treasure', 'iron'), manifest.treasures[1], 'treasure iron');
    assertEq(findSpawnDef(manifest, 'treasure', 'nope'), null, 'unknown'); assertEq(findSpawnDef(null, 'natural', 'iron'), null, 'null manifest');
});

// --- utils.js ---------------------------------------------------------------

test('displayNum: one decimal, strings for non-numbers, no change to the input', () => {
    assertEq(displayNum(3.14159), '3.1', 'rounds'); assertEq(displayNum(2), '2', 'integer has no decimal'); assertEq(displayNum(2.04), '2', 'rounds down to integer text');
    assertEq(displayNum(-0.26), '-0.3', 'negative'); assertEq(displayNum(Infinity), 'Infinity', 'infinite'); assertEq(displayNum(NaN), 'NaN', 'NaN');
    assertEq(displayNum('x'), 'x', 'string passes through'); assertEq(displayNum(undefined), 'undefined', 'undefined');
});
test('camelToTitle: splits camel case and capitalizes', () => {
    assertEq(camelToTitle('barbarianChief'), 'Barbarian Chief', 'two words'); assertEq(camelToTitle('sword'), 'Sword', 'one word'); assertEq(camelToTitle('a'), 'A', 'single letter');
    assertEq(camelToTitle(''), '', 'empty'); assertEq(camelToTitle('lumberMillLevelTwo'), 'Lumber Mill Level Two', 'four words');
});
test('formatResourceBundle: positive amounts only, "nothing" when empty or missing', () => {
    assertEq(formatResourceBundle({ iron: 50, gold: 10 }), '50 iron, 10 gold', 'two');
    assertEq(formatResourceBundle({ iron: 0, gold: 10, wood: -3 }), '10 gold', 'zero and negative skipped');
    assertEq(formatResourceBundle({}), 'nothing', 'empty'); assertEq(formatResourceBundle(null), 'nothing', 'null'); assertEq(formatResourceBundle({ iron: 0 }), 'nothing', 'all zero');
});

function attackFixture(direction) {
    const sourceCell = { terrain: { height: 1 } };
    const gameState = { hexGrid: { directionTo: () => ({ fromSource: direction }) } };
    return { sourceCell, gameState };
}
test('attack multiplier: front 1.0, side 1.5, behind 2.0 for every facing and attack direction', () => {
    for (const facing of DIRECTIONS_LIST) {
        for (const dir of DIRECTIONS_LIST) {
            const { sourceCell, gameState } = attackFixture(dir);
            const m = calculateAttackMultiplier(gameState, sourceCell, 0, { facing, cell: { terrain: { height: 1 } } }, null);
            const diff = Math.min(Math.abs(DIRECTIONS_LIST.indexOf(facing) - DIRECTIONS_LIST.indexOf(dir)), 6 - Math.abs(DIRECTIONS_LIST.indexOf(facing) - DIRECTIONS_LIST.indexOf(dir)));
            assertClose(m.direction, [1, 1.5, 1.5, 2][diff], `${facing} hit from ${dir}`); assertClose(m.total, m.direction, 'total with no elevation/twist');
        }
    }
});
test('attack multiplier: constructs and facing-less targets take no directional bonus; no gameState is fine', () => {
    const { sourceCell, gameState } = attackFixture('E');
    assertEq(calculateAttackMultiplier(gameState, sourceCell, 0, { facing: 'W', isConstruct: true, cell: {} }, null).direction, 1, 'construct');
    assertEq(calculateAttackMultiplier(gameState, sourceCell, 0, { cell: {} }, null).direction, 1, 'no facing');
    assertEq(calculateAttackMultiplier(null, sourceCell, 0, { facing: 'W', cell: {} }, null).total, 1, 'no game state');
    assertEq(calculateAttackMultiplier(gameState, sourceCell, 0, { facing: 'ZZ', cell: {} }, null).direction, 1, 'unknown facing is ignored');
});
test('attack multiplier: elevation, high ground multiplies, low ground divides, similar height is neutral, off when adjustment is 0', () => {
    const t = (src, tgt, adj) => calculateAttackMultiplier(null, { terrain: { height: src } }, adj, { cell: { terrain: { height: tgt } } }, null).elevation;
    assertClose(t(2, 1, 1.5), 3, 'ratio 2 x 1.5'); assertClose(t(1, 2, 1.5), 0.5 / 1.5, 'ratio 0.5 / 1.5');
    assertClose(t(1, 1.005, 1.5), 1, 'inside the 1% band'); assertClose(t(3, 1, 0), 1, 'adjustment 0 disables it'); assertClose(t(3, 1, undefined), 1, 'non-number adjustment disables it');
    assertClose(t(1, 0, 2), 20, 'target height floored at 0.1 (ratio 10)'); assertClose(t(0, 1, 2), 0.1 / 2, 'attacker height floored at 0.1');
    const noTerrain = calculateAttackMultiplier(null, {}, 2, { cell: {} }, null).elevation; assertClose(noTerrain, 1, 'missing terrain counts as equal height');
    const viaElevation = calculateAttackMultiplier(null, { terrain: { elevation: 2 } }, 1.5, { cell: { terrain: { elevation: 1 } } }, null).elevation; assertClose(viaElevation, 3, 'falls back to terrain.elevation');
});
test('attack multiplier: direction and elevation multiply together', () => {
    const { gameState } = attackFixture('E');
    const m = calculateAttackMultiplier(gameState, { terrain: { height: 2 } }, 1.5, { facing: 'W', cell: { terrain: { height: 1 } } }, null);
    assertClose(m.direction, 2, 'behind'); assertClose(m.elevation, 3, 'high ground'); assertClose(m.total, 6, 'product');
});

console.log(`\nengineHelpers: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
