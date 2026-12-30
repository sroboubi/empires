/**
 * Node-based tests for EntityCentricAI stance gating
 * (src/ai/tactical/entityCentricAi.js).
 * Run from the repo root with:
 *   node --import ./tests/headless/preload.mjs --input-type=module -e "import('./src/ai/tests/entityCentric.test.js')"
 *
 * Covers the stance matrix from the 2026-12-30 tactical audit:
 * - friendly/ally/caution (peace) are never attack or guard targets and
 *   never enter the enemy-reach/threat model (no flee/support/military
 *   need from an ally standing near a worker);
 * - neutral never initiates without hostile-owner or support-request
 *   evidence; unknown stance strings fail safe to neutral;
 * - defensive (including ownerless barbarians) engages only a
 *   threatening enemy or a hostile owner — no marching turns to start
 *   a fight;
 * - offensive initiates opportunistically.
 * Stub pattern follows adaptive.test.js: real candidate/gate logic, the
 * expensive reach searches (canStrike/turnsToReach) stubbed.
 */
import { EntityCentricAI } from '../tactical/entityCentricAi.js';

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}: ${e.message}`); }
}
async function asyncTest(name, fn) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}: ${e.message}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

function hexDistance(a, b) {
    const ac = a.cell || a, bc = b.cell || b;
    const dq = ac.q - bc.q, dr = ac.r - bc.r;
    return (Math.abs(dq) + Math.abs(dq + dr) + Math.abs(dr)) / 2;
}
const HEX_DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];

/**
 * One own swordsman (power 100) at (0,0), one worker at (1,0), one enemy
 * swordsman (power 10) two turns away at (6,0) — not striking us.
 * Options flip the evidence: hostile owner, support request naming the
 * enemy, enemy reach covering our worker (threatening).
 */
function makeAI({ stance, ownerId = 2, hostile = false, supportThreat = false,
                  enemyThreatens = false, turns = 2 } = {}) {
    const ai = Object.create(EntityCentricAI.prototype);
    const own = { id: 'own1', name: 'swordsman', ownerId: 1, cell: { q: 0, r: 0 },
                  actionPoints: 4, maxActionPoints: 4, combat: true, power: 100 };
    const worker = { id: 'w1', name: 'worker', ownerId: 1, cell: { q: 1, r: 0 },
                     actionPoints: 2, maxActionPoints: 2, combat: false, power: 1 };
    const enemy = { id: 'e1', name: 'swordsman', ownerId, cell: { q: 6, r: 0 },
                    actionPoints: 4, maxActionPoints: 4, combat: true, power: 10,
                    range: { minCells: 1, maxCells: 1 } };
    const logs = [];
    ai.config = {
        attackReachTurns: 2, attackShortlistSize: 6, neutralPowerRatio: 1.5,
        easyPowerRatio: 2.0, attackImmediate: 8, attackEasy: 7,
        attackFavorable: 6, attackRisky: 4, retaliationBoost: 1,
        guardImportance: 8, fleeImportance: 9, fleeThreatTurns: 2,
        reachStepMargin: 2, maxAttackersPerTarget: 3, claimDamageFraction: 1,
        militaryNeedFloor: 0.5, militaryNeedThreatFloor: 0.8,
        militaryNeedMin: 0, militaryNeedMinSurplus: 0.2,
        neutralStandingNeed: 0.1, surplusStockMultiple: 3,
    };
    ai.focusMultipliers = { balanced: { economy: 1, military: 1, exploration: 1 } };
    ai.player = { id: 1, orders: 5,
        controller: stance === undefined ? {} : { directive: { stance: { [ownerId]: stance } } } };
    ai.helper = {
        distance: hexDistance,
        getNeighbors: (q, r) => HEX_DIRS.map(([dq, dr]) => ({ q: q + dq, r: r + dr })),
        isCombatCapable: (e) => e.combat === true,
        isDedicatedMilitary: () => false,
        isBuilder: () => false,
        isMobile: () => true,
        getCombatPower: (e) => e.power || 0,
        findReachableCells: () => new Map([['6,0', { dist: 0 }]]),
        findPathTowardsUnexplored: () => null,
        aiLog: (player, tag, msg) => logs.push(`${tag}: ${msg}`),
    };
    ai.gameState = { entities: [own, worker], manifestData: { entities: {} } };
    ai.turnState = {
        supportRequests: supportThreat
            ? new Map([[worker.id, { entity: worker, threat: { enemy }, urgency: 1 }]])
            : new Map(),
        hostileOwners: hostile ? new Set([ownerId]) : new Set(),
        claims: new Map(),
        cellsWithinCache: new Map(),
        enemyReach: new Map([[enemy.id, {
            enemy,
            reachable: enemyThreatens ? new Set(['0,0', '1,0', '2,0']) : new Set(['6,0']),
            strikeReachable: new Set(['6,0']),
            range: { min: 1, max: 1 }, maxSteps: 6, power: 10,
        }]]),
        deficit: null,
    };
    ai.getVisibleEnemies = () => [enemy];
    ai.canStrikeCached = () => false;
    ai.turnsToReachCached = () => turns;
    return { ai, own, worker, enemy, logs, directive: ai.getDirective() };
}

console.log('\n## stance matrix: attack candidates (no evidence)');
for (const stance of ['friendly', 'ally', 'caution', 'neutral', 'defensive', 'offensive', 'bogus-value']) {
    test(`${stance}: attack candidates = ${stance === 'offensive' ? 1 : 0}`, () => {
        const { ai, own, enemy, directive } = makeAI({ stance });
        const got = ai.getAttackCandidates(own, directive, [enemy]).length;
        assert(got === (stance === 'offensive' ? 1 : 0), `got ${got}`);
    });
}
test('no directive: stance defaults neutral, no initiation', () => {
    const { ai, own, enemy, directive } = makeAI({});
    assert(ai.getStance(2) === 'neutral', 'default stance neutral');
    assert(ai.getAttackCandidates(own, directive, [enemy]).length === 0, 'no attack candidate');
});

console.log('\n## stance matrix: guard candidates (support request names the enemy)');
for (const stance of ['friendly', 'ally', 'caution', 'neutral', 'defensive', 'offensive', 'bogus-value']) {
    const peace = ['friendly', 'ally', 'caution'].includes(stance);
    test(`${stance}: guard candidates = ${peace ? 0 : 1}`, () => {
        const { ai, own, directive } = makeAI({ stance, supportThreat: true });
        const got = ai.getGuardCandidates(own, directive).length;
        assert(got === (peace ? 0 : 1), `got ${got}`);
    });
}

console.log('\n## evidence unlocks neutral/defensive, never peace');
test('defensive + enemy threatening our worker: attack candidate', () => {
    const { ai, own, enemy, directive } = makeAI({ stance: 'defensive', enemyThreatens: true });
    assert(ai.getAttackCandidates(own, directive, [enemy]).length === 1, 'one candidate');
});
test('defensive + hostile owner: attack candidate', () => {
    const { ai, own, enemy, directive } = makeAI({ stance: 'defensive', hostile: true });
    assert(ai.getAttackCandidates(own, directive, [enemy]).length === 1, 'one candidate');
});
test('neutral + hostile owner, 1 turn away, favorable: attack candidate', () => {
    const { ai, own, enemy, directive } = makeAI({ stance: 'neutral', hostile: true, turns: 1 });
    assert(ai.getAttackCandidates(own, directive, [enemy]).length === 1, 'one candidate');
});
test('friendly + hostile owner: still no attack candidate (peace means peace)', () => {
    const { ai, own, enemy, directive } = makeAI({ stance: 'friendly', hostile: true, enemyThreatens: true });
    assert(ai.getAttackCandidates(own, directive, [enemy]).length === 0, 'no candidate');
});
test('barbarian (ownerless) distant: no attack candidate', () => {
    const { ai, own, enemy, directive } = makeAI({ ownerId: null });
    assert(ai.getStance(null) === 'defensive', 'barbarian stance defensive');
    assert(ai.getAttackCandidates(own, directive, [enemy]).length === 0, 'no candidate');
});
test('barbarian threatening our worker: attack candidate', () => {
    const { ai, own, enemy, directive } = makeAI({ ownerId: null, enemyThreatens: true });
    assert(ai.getAttackCandidates(own, directive, [enemy]).length === 1, 'one candidate');
});

console.log('\n## threat model inherits the gate (computeEnemyReach)');
for (const stance of ['friendly', 'ally', 'caution']) {
    test(`${stance} near worker: excluded from enemy reach (no flee/support/need)`, () => {
        const { ai } = makeAI({ stance });
        assert(ai.computeEnemyReach().size === 0, 'reach empty');
    });
}
for (const stance of ['neutral', 'defensive', 'offensive', 'bogus-value']) {
    test(`${stance}: included in enemy reach`, () => {
        const { ai } = makeAI({ stance });
        assert(ai.computeEnemyReach().size === 1, 'reach has the enemy');
    });
}
test('military need: ally power does not raise need, offensive power does', () => {
    const ally = makeAI({ stance: 'ally' });
    ally.ai.turnState.enemyReach = ally.ai.computeEnemyReach();
    const allyNeed = ally.ai.computeMilitaryNeed(ally.directive);
    const off = makeAI({ stance: 'offensive' });
    off.ai.turnState.enemyReach = off.ai.computeEnemyReach();
    const offNeed = off.ai.computeMilitaryNeed(off.directive);
    assert(allyNeed <= 0.1, `ally need at standing floor (got ${allyNeed})`);
    assert(offNeed > allyNeed, `offensive need ${offNeed} > ally need ${allyNeed}`);
});

console.log('\n## unknown stance fails safe');
test('unknown stance reads as neutral and logs once', () => {
    const { ai, logs } = makeAI({ stance: 'bogus-value' });
    assert(ai.getStance(2) === 'neutral', 'neutral');
    assert(ai.getStance(2) === 'neutral', 'neutral again');
    assert(logs.length === 1, `logged once (got ${logs.length})`);
});

console.log('\n## executeGuard never strikes a peace-stance threat');
await asyncTest('friendly threat in strike range: no attack issued', async () => {
    const { ai, own, worker, enemy } = makeAI({ stance: 'friendly', supportThreat: true });
    let attacks = 0;
    ai.canStrike = () => true;
    ai.actions = { attack: async () => { attacks++; } };
    own.getActions = () => [{ name: 'Move' }];
    await ai.executeGuard(own, worker, enemy);
    assert(attacks === 0, `no attack (got ${attacks})`);
});
await asyncTest('offensive threat in strike range: attack issued', async () => {
    const { ai, own, worker, enemy } = makeAI({ stance: 'offensive', supportThreat: true });
    let attacks = 0;
    ai.canStrike = () => true;
    ai.actions = { attack: async () => { attacks++; return { ordersUsed: 1 }; } };
    await ai.executeGuard(own, worker, enemy);
    assert(attacks === 1, `one attack (got ${attacks})`);
});

console.log(`\nentityCentric.test.js: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
