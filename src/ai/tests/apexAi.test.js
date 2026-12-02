/**
 * Node-based tests for the ApexAi threat delta (beginTurn).
 * Run from the repo root with:
 *   node --import=./tests/headless/preload.mjs --input-type=module -e "import('./src/ai/tests/apexAi.test.js')"
 *
 * Covers: with nothing configured, barbarians on reproduces today's threat
 * values exactly (0.5 / 0.3 / 1.5) and barbarians off the base defaults
 * (0.35 / 0.7 / 2.0); an explicitly-set base value is shifted by the threat
 * delta under barbarians, not replaced (the D-probe pair 1 vs 4 becomes
 * 0.5 vs 3.5 instead of both running at 1.5); an explicitly-set Threat
 * variant redefines its own delta; beginTurn is idempotent across turns
 * (the delta is applied to the snapshotted base, never accumulated).
 *
 * The AI is constructed with small mocks: beginTurn only reads the
 * controller config, the gameState settings/players, the player score and
 * history, and helper.aiLog. `ai.types` is pre-set so beginTurn skips the
 * catalog load, which is not under test here.
 */
import ApexAi from '../tactical/apexAi.js';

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
function assert(cond, msg) {
    if (!cond) throw new Error(msg);
}
function assertClose(a, b, msg) {
    if (Math.abs(a - b) > 1e-9) throw new Error(`${msg} (got ${a}, want ${b})`);
}

function makeAi(config, barbarians) {
    const player = {
        id: 1,
        controller: { config },
        score: { total: 100, military: 10, economic: 10, exploration: 10 },
        orders: 5, maxOrders: 6, ordersPerTurn: 5,
        getHistoryRange: () => [],
        addHistoryEntry: () => {},
    };
    const gs = {
        currentRound: 1,
        players: [player, { id: 2, score: { total: 50, military: 5, economic: 5, exploration: 5 } }],
        settings: barbarians ? { barbarians: { maxNumber: 20 } } : {},
        getEntityById: () => null,
    };
    const helper = { getGameState: () => gs, aiLog: () => {} };
    const ai = new ApexAi(player, helper);
    ai.types = {}; // skip the catalog load in beginTurn; not under test
    return ai;
}

console.log('\n## apex threat delta — defaults');

// With nothing configured, barbarians on reproduces today's threat values exactly.
test('unset keys under barbarians give exactly the old threat values', () => {
    const ai = makeAi({}, true);
    ai.beginTurn();
    assertClose(ai.cfg.guardShare, 0.5, 'guardShare');
    assertClose(ai.cfg.guardExploreFactor, 0.3, 'guardExploreFactor');
    assertClose(ai.cfg.militaryBalanceBias, 1.5, 'militaryBalanceBias');
});

// With nothing configured and no barbarians, the base defaults apply.
test('unset keys without barbarians give the base defaults', () => {
    const ai = makeAi({}, false);
    ai.beginTurn();
    assertClose(ai.cfg.guardShare, 0.35, 'guardShare');
    assertClose(ai.cfg.guardExploreFactor, 0.7, 'guardExploreFactor');
    assertClose(ai.cfg.militaryBalanceBias, 2.0, 'militaryBalanceBias');
});

console.log('\n## apex threat delta — explicit base values');

// An explicitly-set base value is shifted by the delta, not replaced.
test('explicit base values are shifted by the delta under barbarians', () => {
    const ai = makeAi({ militaryBalanceBias: 4, guardShare: 0.6, guardExploreFactor: 0.9 }, true);
    ai.beginTurn();
    assertClose(ai.cfg.militaryBalanceBias, 3.5, 'militaryBalanceBias 4 + (1.5 - 2.0)');
    assertClose(ai.cfg.guardShare, 0.75, 'guardShare 0.6 + (0.5 - 0.35)');
    assertClose(ai.cfg.guardExploreFactor, 0.5, 'guardExploreFactor 0.9 + (0.3 - 0.7)');
});

// The D-probe pair (1 vs 4) now differs under barbarians; the old code ran both at 1.5.
test('D-probe pair 1 vs 4 differs under barbarians', () => {
    const low = makeAi({ militaryBalanceBias: 1 }, true);
    const high = makeAi({ militaryBalanceBias: 4 }, true);
    low.beginTurn();
    high.beginTurn();
    assertClose(low.cfg.militaryBalanceBias, 0.5, 'bias 1 under barbarians');
    assertClose(high.cfg.militaryBalanceBias, 3.5, 'bias 4 under barbarians');
    assert(low.cfg.militaryBalanceBias !== high.cfg.militaryBalanceBias, '1 and 4 must differ');
});

// Without barbarians an explicit base value is used as-is.
test('explicit base values are unchanged without barbarians', () => {
    const ai = makeAi({ militaryBalanceBias: 4, guardShare: 0.6, guardExploreFactor: 0.9 }, false);
    ai.beginTurn();
    assertClose(ai.cfg.militaryBalanceBias, 4, 'militaryBalanceBias');
    assertClose(ai.cfg.guardShare, 0.6, 'guardShare');
    assertClose(ai.cfg.guardExploreFactor, 0.9, 'guardExploreFactor');
});

console.log('\n## apex threat delta — clamping');

// An explicit 0 base must not go negative under barbarians: the delta is
// clamped to the valid range (share/factor in [0, 1], bias >= 0).
test('explicit 0 bases stay in range under barbarians', () => {
    const ai = makeAi({ militaryBalanceBias: 0, guardShare: 0, guardExploreFactor: 0 }, true);
    ai.beginTurn();
    assertClose(ai.cfg.militaryBalanceBias, 0, 'bias 0 + (1.5 - 2.0), clamped at 0');
    assertClose(ai.cfg.guardShare, 0.15, 'guardShare 0 + (0.5 - 0.35)');
    assertClose(ai.cfg.guardExploreFactor, 0, 'guardExploreFactor 0 + (0.3 - 0.7), clamped at 0');
});

// A full guard share stays a share under barbarians, not 1.15.
test('guardShare 1.0 is capped at 1 under barbarians', () => {
    const ai = makeAi({ guardShare: 1.0 }, true);
    ai.beginTurn();
    assertClose(ai.cfg.guardShare, 1.0, 'guardShare 1.0 + (0.5 - 0.35), capped at 1');
});

console.log('\n## apex threat delta — explicit Threat variants');

// An explicitly-set Threat variant redefines its own delta.
test('explicit Threat variant redefines its delta', () => {
    const ai = makeAi({ militaryBalanceBiasThreat: 1.0 }, true);
    ai.beginTurn();
    assertClose(ai.cfg.militaryBalanceBias, 1.0, 'base 2.0 + (explicit threat 1.0 - base default 2.0)');
});

// Both settings are honoured: explicit base plus explicit threat delta.
test('explicit base and explicit threat variant combine', () => {
    const ai = makeAi({ militaryBalanceBias: 4, militaryBalanceBiasThreat: 1.0 }, true);
    ai.beginTurn();
    assertClose(ai.cfg.militaryBalanceBias, 3.0, 'base 4 + (explicit threat 1.0 - base default 2.0)');
});

console.log('\n## apex threat delta — idempotence');

// beginTurn recomputes from the snapshots every turn; the delta never accumulates.
test('beginTurn is idempotent across turns', () => {
    const ai = makeAi({ militaryBalanceBias: 4 }, true);
    ai.beginTurn();
    ai.beginTurn();
    ai.beginTurn();
    assertClose(ai.cfg.militaryBalanceBias, 3.5, 'militaryBalanceBias after three turns');
    assertClose(ai.cfg.guardShare, 0.5, 'guardShare after three turns');
});

console.log(`\napexAi.test.js: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
