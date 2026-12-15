/**
 * Real-game equivalence test for the build-site search speedup (issue #128).
 *
 * Run from tests/headless:
 *   node ./buildSiteSearch.test.mjs
 *
 * Plays short headless games with the real AIs and the real proxy, with
 * buildSiteSearchHook.mjs preloaded. The hook answers every
 * findBuildCandidates call with the new code and also runs a reference copy
 * of the previous implementation on the same arguments, comparing cells,
 * order, dist, yield and staging path. Any difference fails the test.
 *
 * Two games: a crowded 4-AI map (many minSeparation entities near each
 * builder) and a larger map with default barbarians (many entities far
 * enough away that the new code prunes them).
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));

const initialization = {
  orders: { max: 6, perTurn: 5 },
  startingResources: { food: 300, gems: 5, gold: 200, iron: 300, wood: 300 },
  startingUnits: { settler: 1, swordsman: 1, worker: 1 },
};
const players = [
  { id: 1, name: 'Kestrel', color: '#e15759', controller: 'kestrel' },
  { id: 2, name: 'Apex', color: '#f28e2b', controller: 'apex' },
  { id: 3, name: 'Adaptive', color: '#4e79a7', controller: 'adaptive' },
  { id: 4, name: 'Opus', color: '#b07aa1', controller: 'opus' },
];
const games = [
  {
    label: 'crowded map 16',
    turns: 30, seed: 3000,
    config: { mapSize: 16, winCondition: null, barbarians: null, initialization, players },
  },
  {
    // barbarians omitted: defaultSettings.json barbarians apply
    label: 'map 24 with barbarians',
    turns: 40, seed: 3001,
    config: { mapSize: 24, winCondition: null, initialization, players },
  },
];

const dir = mkdtempSync(path.join(tmpdir(), 'build-site-search-'));
let failures = 0;
try {
  for (const g of games) {
    const cfg = path.join(dir, `${g.seed}.json`);
    const out = path.join(dir, `${g.seed}.out.json`);
    writeFileSync(cfg, JSON.stringify(g.config));
    const started = Date.now();
    try {
      await run(process.execPath, [
        '--import', './preload.mjs', '--import', './buildSiteSearchHook.mjs',
        './headless.mjs', String(g.turns), '--seed', String(g.seed), '--config', cfg,
      ], { cwd: here, env: { ...process.env, BUILD_SITE_HOOK_OUT: out }, maxBuffer: 256 * 1024 * 1024 });
    } catch (err) {
      failures++;
      console.error(`  ✗ ${g.label}: headless game failed (exit ${err.code})`);
      console.error(String(err.stderr || '').slice(-2000));
      continue;
    }
    const s = JSON.parse(readFileSync(out, 'utf8'));
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    try {
      assert.equal(s.errors, 0, `reference threw: ${JSON.stringify(s.diffs)}`);
      assert.equal(s.mismatches, 0, `results differ from the previous implementation: ${JSON.stringify(s.diffs, null, 2)}`);
      assert.ok(s.calls >= 200, `expected the AIs to search for build sites often, got ${s.calls} calls`);
      assert.ok(s.callsWithMinSeparation > 0, 'expected searches for minSeparation types');
      assert.ok(s.candidatesCompared > 1000, `expected many candidates compared, got ${s.candidatesCompared}`);
      assert.ok(s.sepEntitiesFar > 0, 'expected some separating entities far enough to be pruned');
      console.log(`  ✓ ${g.label}: ${s.calls} calls, ${s.candidatesCompared} candidates, ` +
        `${s.sepEntitiesFar}/${s.sepEntitiesSeen} separating entities prunable, identical; ` +
        `search ${s.newMs.toFixed(0)} ms new vs ${s.referenceMs.toFixed(0)} ms previous (${secs}s)`);
    } catch (err) {
      failures++;
      console.error(`  ✗ ${g.label}: ${err.message}`);
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\nbuildSiteSearch: ${games.length - failures} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
