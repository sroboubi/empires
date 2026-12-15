/**
 * Preload hook for buildSiteSearch.test.mjs (issue #128).
 *
 * Wraps AiHelper.prototype.findBuildCandidates so that, during a real
 * headless game, every call the AIs make is also answered by a reference
 * copy of the previous implementation (dev at efa1b2e: per-cell scan of
 * every minSeparation entity, no distance pruning). The AI always gets the
 * new result; the hook only compares the two and records the outcome.
 *
 * Loaded with `--import ./buildSiteSearchHook.mjs` after preload.mjs.
 * Writes a JSON summary to $BUILD_SITE_HOOK_OUT when the process exits.
 */
import { writeFileSync } from 'node:fs';
import { AiHelper } from '../../src/aiHelper.js';

const MAX_DIFFS = 3;
const stats = {
    calls: 0,
    callsWithMinSeparation: 0,
    candidatesCompared: 0,
    sepEntitiesSeen: 0,      // minSeparation entities scanned by the reference
    sepEntitiesFar: 0,       // of those, entities the new code may prune
    mismatches: 0,
    errors: 0,
    newMs: 0,                // time inside the new implementation
    referenceMs: 0,          // time inside the reference copy
    byRound: {},             // round -> { calls, newMs, referenceMs }
    diffs: [],
};

/** Previous implementation, verbatim apart from `this` -> `helper`. */
function referenceFindBuildCandidates(helper, gameState, sourceEntity, targetName,
    maxDistance = helper.getConfig().buildMaxDistance ?? 10) {
    const grid = gameState?.hexGrid;
    if (!grid || !sourceEntity || !targetName) return { candidates: [], canonicalName: targetName };
    const owner = sourceEntity.owner;
    const actions = sourceEntity.getActions ? sourceEntity.getActions() : [];
    const moveAction = actions.find(a => a.name === "Move");

    const manifestEntities = gameState.manifestData?.entities || {};
    const canonicalName = Object.keys(manifestEntities).find(k => k.toLowerCase() === String(targetName).toLowerCase()) || targetName;
    const meta = manifestEntities[canonicalName];
    const spawnConditions = meta?.spawnConditions;
    const baseYields = meta?.yields;

    const startCell = sourceEntity.cell || grid.getCell(sourceEntity.q, sourceEntity.r);
    const reachable = moveAction
        ? helper.findReachableCells(gameState, sourceEntity, maxDistance)
        : new Map([[`${sourceEntity.q},${sourceEntity.r}`, { cell: startCell, path: [] }]]);
    const canStageFrom = (cell) => {
        if (!reachable.has(`${cell.q},${cell.r}`)) return false;
        const occupant = gameState.getEntityAt(cell.q, cell.r);
        return !occupant || occupant.id === sourceEntity.id;
    };

    const isExplored = owner && typeof owner.isExplored === 'function'
        ? (q, r) => owner.isExplored(q, r)
        : () => true;

    const reqSep = (spawnConditions && typeof spawnConditions.minSeparation === 'number')
        ? spawnConditions.minSeparation : null;
    const sepEntities = [];
    if (reqSep !== null) {
        for (const e of gameState.entities || []) {
            const eSep = manifestEntities[e.name]?.spawnConditions?.minSeparation;
            if (typeof eSep === 'number') sepEntities.push({ e, eSep });
        }
        // Coverage only: how many of these the new code is allowed to drop.
        stats.sepEntitiesSeen += sepEntities.length;
        if (Number.isFinite(maxDistance) && maxDistance >= 0) {
            for (const { e, eSep } of sepEntities) {
                if (helper.distance(sourceEntity, e) >= maxDistance + Math.max(reqSep, eSep)) stats.sepEntitiesFar++;
            }
        }
    }

    const candidates = [];
    for (const cell of helper._diskCells(grid, sourceEntity, maxDistance)) {
        if (!cell || !cell.terrain) continue;
        if (!isExplored(cell.q, cell.r)) continue;
        if (gameState.getEntityAt(cell.q, cell.r)) continue;

        if (spawnConditions) {
            if (Array.isArray(spawnConditions.terrain) && spawnConditions.terrain.length > 0) {
                const tName = cell.terrain.name || '';
                if (!spawnConditions.terrain.some(t => t.toLowerCase() === tName.toLowerCase())) continue;
            }
            if (reqSep !== null) {
                let ok = true;
                for (const { e, eSep } of sepEntities) {
                    if (helper.distance(cell, e) < Math.max(reqSep, eSep)) {
                        ok = false;
                        break;
                    }
                }
                if (!ok) continue;
            }
        }

        let stage = null;
        for (const nb of helper.getNeighbors(cell.q, cell.r)) {
            if (!canStageFrom(nb)) continue;
            const entry = reachable.get(`${nb.q},${nb.r}`);
            if (!stage || entry.path.length < stage.path.length) stage = entry;
        }
        if (!stage) continue;

        candidates.push({
            cell,
            stage,
            dist: helper.distance(sourceEntity, cell),
            yield: helper._buildPotentialAt(gameState, cell, canonicalName, baseYields),
        });
    }

    const order = helper._cellOrder(grid);
    candidates.sort((a, b) =>
        (order.get(`${a.cell.q},${a.cell.r}`) ?? Number.MAX_SAFE_INTEGER) -
        (order.get(`${b.cell.q},${b.cell.r}`) ?? Number.MAX_SAFE_INTEGER));

    return { candidates, canonicalName };
}

function summarize(result) {
    return JSON.stringify({
        canonicalName: result.canonicalName,
        candidates: result.candidates.map(c => [
            c.cell.q, c.cell.r, c.dist, c.yield,
            c.stage.cell ? `${c.stage.cell.q},${c.stage.cell.r}` : null,
            c.stage.path.map(p => `${p.q},${p.r}`).join(' '),
        ]),
    });
}

const original = AiHelper.prototype.findBuildCandidates;
AiHelper.prototype.findBuildCandidates = function (gameState, sourceEntity, targetName, ...rest) {
    // Alternate which implementation runs first, so neither one always gets
    // the other's warm caches (reachable cells, site potentials) in the
    // timing totals. The AI always receives the new implementation's result.
    const refFirst = stats.calls % 2 === 1;
    stats.calls++;
    let want = null;
    let refError = null;
    let refMs = 0;
    const runRef = () => {
        const t = performance.now();
        try {
            want = referenceFindBuildCandidates(this, gameState, sourceEntity, targetName, ...rest);
        } catch (err) {
            refError = err;
        }
        refMs = performance.now() - t;
    };
    if (refFirst) runRef();
    const t = performance.now();
    const result = original.call(this, gameState, sourceEntity, targetName, ...rest);
    const newMs = performance.now() - t;
    if (!refFirst) runRef();
    stats.newMs += newMs;
    stats.referenceMs += refMs;
    const round = gameState?.currentRound ?? 0;
    const br = stats.byRound[round] ||= { calls: 0, newMs: 0, referenceMs: 0 };
    br.calls++;
    br.newMs += newMs;
    br.referenceMs += refMs;
    try {
        if (refError) throw refError;
        const manifestEntities = gameState?.manifestData?.entities || {};
        const name = Object.keys(manifestEntities).find(k => k.toLowerCase() === String(targetName).toLowerCase());
        if (typeof manifestEntities[name]?.spawnConditions?.minSeparation === 'number') stats.callsWithMinSeparation++;
        const got = summarize(result);
        const ref = summarize(want);
        stats.candidatesCompared += want.candidates.length;
        if (got !== ref) {
            stats.mismatches++;
            if (stats.diffs.length < MAX_DIFFS) {
                stats.diffs.push({
                    round: gameState.currentRound,
                    builder: sourceEntity?.id,
                    targetName,
                    args: rest,
                    got: got.slice(0, 400),
                    want: ref.slice(0, 400),
                });
            }
        }
    } catch (err) {
        stats.errors++;
        if (stats.diffs.length < MAX_DIFFS) stats.diffs.push({ error: String(err?.stack || err) });
    }
    return result;
};

process.on('exit', () => {
    const out = process.env.BUILD_SITE_HOOK_OUT;
    if (out) writeFileSync(out, JSON.stringify(stats, null, 2));
});
