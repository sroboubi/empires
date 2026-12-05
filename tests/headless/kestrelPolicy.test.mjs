/**
 * Focused test for Kestrel's R1/R8 policy derivation log.
 *
 * Runs two short child games with the Kestrel controller and asserts that the
 * AI reads the setup at game start and logs every derived value and config
 * override with its source:
 *  - default config on a map-24 game: the map-size army scale is derived from
 *    the radius and logged as such ((48/24)^2.5 = 5.657, capped at 6);
 *  - a controllerConfig override: the override wins and is logged as
 *    "config override", not as a derived or default value.
 *
 * Run with: node --import ./preload.mjs ./kestrelPolicy.test.mjs
 */
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let failed = 0;
function assert(cond, msg) {
  if (cond) {
    console.log(`  ✓ ${msg}`);
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

function runGame(cfg) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'kestrel-policy-'));
  try {
    const cfgPath = path.join(tmp, 'config.json');
    writeFileSync(cfgPath, JSON.stringify(cfg));
    const out = execFileSync(process.execPath, [
      '--import', './preload.mjs',
      './headless.mjs', '2',
      '--config', cfgPath,
      '--seed', '3400',
    ], {
      cwd: __dirname,
      encoding: 'utf-8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return out;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function baseConfig(controllerConfig) {
  return {
    turns: 2,
    mapSize: 24,
    initialization: {
      orders: { max: 6, perTurn: 5 },
      startingResources: { food: 300, gems: 5, gold: 200, iron: 300, wood: 300 },
      startingUnits: { settler: 1, swordsman: 1, worker: 1 },
    },
    barbarians: null,
    players: [
      { id: 1, name: 'Kestrel', color: '#e15759', controller: 'kestrel', ...(controllerConfig ? { controllerConfig } : {}) },
      { id: 2, name: 'Standard', color: '#b07aa1', controller: 'standard' },
    ],
  };
}

// Game A: default config. The army scale must come from the map radius.
const outA = runGame(baseConfig(null));
assert(outA.includes('setup: map radius 24 | orders 5/turn (max 6)'), 'setup line logs map radius and order limits');
assert(outA.includes('barbarians off'), 'setup line logs barbarian settings (off)');
assert(outA.includes('units settler, swordsman, worker'), 'setup line logs starting units');
assert(outA.includes('policy: armyMapScale = 5.657 (derived: map radius 24)'), 'army scale derived from map radius and logged with its source');
assert(!outA.includes('(config override)'), 'no config override logged when none is set');

// Game B: controllerConfig overrides. The override wins and is attributed.
const outB = runGame(baseConfig({ armyMapPower: 1, minCharges: 7 }));
assert(outB.includes('policy: armyMapScale = 2 (config override)'), 'overridden armyMapPower drives the derived scale and is attributed to config');
assert(outB.includes('policy: minCharges = 7 (config override)'), 'unrelated override is logged with its source');

if (failed) {
  console.error(`\n${failed} assertion(s) failed`);
  process.exit(1);
}
console.log('\nkestrelPolicy: all assertions passed');
