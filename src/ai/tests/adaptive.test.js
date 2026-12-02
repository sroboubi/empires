/**
 * Node-based tests for the Adaptive tactical AI (src/ai/tactical/adaptiveManager.js).
 * Run from the repo root with:
 *   node --import ./tests/headless/preload.mjs --input-type=module -e "import('./src/ai/tests/adaptive.test.js')"
 *
 * Covers: offensivePowerRatio is consulted on the defensive-engagement path
 * in attemptCombat (fix (a) for #72 D/D2). With no directive the ratio was
 * only read behind an 'offensive' stance that never occurs, so 0.8 vs 1.5
 * produced identical results; the defensive branch now gates on
 * hasOffensiveAdvantage, so the same setup with different ratios changes
 * the allow/deny outcome. Retaliation and the range gate are unchanged.
 */
import { AdaptiveManager } from '../tactical/adaptiveManager.js';

let passed = 0, failed = 0;
function test(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  ✓ ${name}`);
    } catch (e) {
        failed++;
        console.log(`  ✗ ${name}: ${e.message}`);
    }
}
async function asyncTest(name, fn) {
    try {
        await fn();
        passed++;
        console.log(`  ✓ ${name}`);
    } catch (e) {
        failed++;
        console.log(`  ✗ ${name}: ${e.message}`);
    }
}
function assert(cond, msg) {
    if (!cond) throw new Error(msg);
}

// Axial hex distance, as the game grid measures it.
function hexDistance(a, b) {
    const dq = a.q - b.q, dr = a.r - b.r;
    return (Math.abs(dq) + Math.abs(dq + dr) + Math.abs(dr)) / 2;
}

/**
 * An Adaptive manager with everything attemptCombat needs stubbed except
 * the real branch logic and the real hasOffensiveAdvantage /
 * isFavorableEngagement. One own swordsman (power 100) at (0,0); one
 * defensive-stance opponent swordsman (power 100) at (targetQ, 0).
 * attemptCombat's engageCombatTargets is stubbed to capture the targets
 * it was offered, so the test asserts on the allow/deny decision itself.
 */
function makeManager({ ratio, targetQ = 4, attackerDamage = 0 }) {
    const manager = Object.create(AdaptiveManager.prototype);
    const foreignPlayer = { id: 2, name: 'Red' };
    const ownUnit = { id: 'own1', name: 'swordsman', q: 0, r: 0, actionPoints: 2, combat: true, power: 100 };
    const target = {
        id: 't1', name: 'swordsman', q: targetQ, r: 0, actionPoints: 2,
        power: 100, isConstruct: false, owner: foreignPlayer, range: { maxCells: 1 },
    };
    const foreign = [{ entity: target, ownerId: 2, ownerName: 'Red', group: { score: { total: 0 } } }];
    const history = new Map();
    if (attackerDamage > 0) history.set(target.id, attackerDamage);
    let captured = null;
    manager.config = {
        threatRadius: 3, opportunisticRange: 10, opportunisticEnemyRadius: 5,
        offensivePowerRatio: ratio,
    };
    manager.player = { id: 1, name: 'Blue' };
    manager.helper = {
        distance: hexDistance,
        isCombatCapable: (entity) => entity.combat === true,
        isBuilder: () => false,
        isRepairer: () => false,
        isDedicatedMilitary: () => false,
        isMobile: () => true,
        getCombatPower: (entity) => entity.power || 0,
        aiLog: () => {},
    };
    manager.actions = {};
    manager.turnState = {
        directive: {
            focus: 'balanced',
            focusBias: { economy: 1, military: 1, exploration: 1 },
            stance: { '2': 'defensive' },
            goals: [],
        },
    };
    manager.getActiveEntities = () => [ownUnit];
    manager.getVisibleForeignEntities = () => foreign;
    manager.getAttackerHistory = () => history;
    manager.getThreatSummary = () => ({ hasThreats: false });
    manager.getEntityMeta = () => ({});
    manager.engageCombatTargets = async (targets) => { captured = targets; return false; };
    return { manager, getCaptured: () => captured };
}

console.log('\n## offensivePowerRatio on the defensive path');

await asyncTest('defensive stance, ratio 0.8: in-range target is engaged', async () => {
    const { manager, getCaptured } = makeManager({ ratio: 0.8 });
    await manager.attemptCombat({}, []);
    const captured = getCaptured();
    assert(captured !== null, 'engageCombatTargets was called');
    assert(captured.length === 1, `one target offered (got ${captured.length})`);
    assert(captured[0].reason === 'defensive engagement range', `reason is defensive (got ${captured[0].reason})`);
});

await asyncTest('defensive stance, ratio 1.5: same target is NOT engaged', async () => {
    const { manager, getCaptured } = makeManager({ ratio: 1.5 });
    await manager.attemptCombat({}, []);
    const captured = getCaptured();
    assert(captured !== null, 'engageCombatTargets was called');
    assert(captured.length === 0, `no target offered (got ${captured.length})`);
});

await asyncTest('defensive stance, target out of range: not engaged at either ratio', async () => {
    for (const ratio of [0.8, 1.5]) {
        const { manager, getCaptured } = makeManager({ ratio, targetQ: 6 });
        await manager.attemptCombat({}, []);
        const captured = getCaptured();
        assert(captured !== null, `engageCombatTargets was called (ratio ${ratio})`);
        assert(captured.length === 0, `no target offered at distance 6 (ratio ${ratio}, got ${captured.length})`);
    }
});

await asyncTest('retaliation still ignores the ratio', async () => {
    const { manager, getCaptured } = makeManager({ ratio: 1.5, attackerDamage: 10 });
    await manager.attemptCombat({}, []);
    const captured = getCaptured();
    assert(captured !== null, 'engageCombatTargets was called');
    assert(captured.length === 1, `retaliation target offered (got ${captured.length})`);
    assert(captured[0].reason === 'retaliation', `reason is retaliation (got ${captured[0].reason})`);
});

console.log(`\nadaptive.test.js: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
