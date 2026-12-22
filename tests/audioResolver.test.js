/**
 * Node-based unit tests for src/audioResolver.js — sound-config
 * resolution, shuffle-bag variant picking, and the movement gate.
 * Run from the repo root with:
 *   node --import=./tests/headless/preload.mjs --input-type=module -e "import('./tests/audioResolver.test.js')"
 * (Plain `node tests/audioResolver.test.js` also works: the resolver
 * has no browser or CDN imports.)
 */
import { readFileSync } from 'node:fs';
import {
  mergeSfx,
  resolveSfx,
  resolveEntitySfx,
  collectSoundFiles,
  ShuffleBag,
  MovementGate,
  scheduledStartOffsetMs,
  listenerPoint,
  spatialMix,
  cellPosition,
} from '../src/audioResolver.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.log(`  ✗ ${name}: ${e.message}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function assertEq(a, b, msg) {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw new Error(`${msg}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
  }
}

const defaults = {
  defaultEntity: {
    select: 'select_unit.mp3',
    damage: ['damage_unit.mp3'],
    destroy: ['combat/fatal1.mp3', 'combat/fatal2.mp3'],
    action: {
      default: null,
      move: { default: 'move.mp3', byTerrain: { Grasslands: ['grass1.mp3'], Swamp: ['swamp1.mp3'] } },
      attack: { default: 'sword.mp3', byTarget: {} },
      repair: { default: null, byTarget: {} },
      build: { default: 'build.mp3', byTarget: {} },
    },
  },
  defaultConstruct: {
    select: 'select_unit.mp3',
    destroy: ['combat/building-crumble.mp3'],
    action: { default: null, build: { default: 'build.mp3', byTarget: {} } },
  },
};

test('mergeSfx deep-merges objects, replaces leaves, null blocks inheritance', () => {
  const merged = mergeSfx(
    { select: 'a.mp3', action: { move: { default: 'm.mp3', byTerrain: { Swamp: ['s.mp3'] } } } },
    { select: null, action: { move: { default: 'horse.mp3' } } },
  );
  assertEq(merged.select, null, 'null replaces');
  assertEq(merged.action.move.default, 'horse.mp3', 'leaf replaced');
  assertEq(merged.action.move.byTerrain.Swamp, ['s.mp3'], 'terrain map inherited');
});

test('entity with no sfx resolves through defaultEntity (pikeman case)', () => {
  const pikeman = { name: 'pikeman', data: { name: 'pikeman', movement: {} } };
  assertEq(resolveEntitySfx(pikeman, 'select', {}, defaults), 'select_unit.mp3', 'select');
  assertEq(
    resolveEntitySfx(pikeman, 'action', { action: 'Move', terrain: 'Swamp' }, defaults),
    ['swamp1.mp3'], 'swamp steps');
});

test('construct uses defaultConstruct, light-building destroy override wins', () => {
  const farm = {
    name: 'farm', isConstruct: true,
    data: { name: 'farm', sfx: { destroy: ['combat/shatter-light.mp3'] } },
  };
  assertEq(resolveEntitySfx(farm, 'destroy', {}, defaults), ['combat/shatter-light.mp3'], 'override');
  const mine = { name: 'mine', isConstruct: true, data: { name: 'mine' } };
  assertEq(resolveEntitySfx(mine, 'destroy', {}, defaults), ['combat/building-crumble.mp3'], 'default');
});

test('byTarget resolves attack/repair/build; build family from display name', () => {
  const sfx = {
    action: {
      attack: { default: 'sword.mp3', byTarget: { knight: 'shield.mp3' } },
      build: { default: 'build.mp3', byTarget: { forge: ['anvil1.mp3'] } },
    },
  };
  assertEq(resolveSfx(sfx, 'action', { action: 'Attack', target: { name: 'knight' } }), 'shield.mp3', 'vs knight');
  assertEq(resolveSfx(sfx, 'action', { action: 'Attack', target: { name: 'scout' } }), 'sword.mp3', 'default');
  assertEq(
    resolveSfx(sfx, 'action', { action: 'Build Forge', targetName: 'forge' }),
    ['anvil1.mp3'], 'build forge');
});

test('byTerrain wildcard covers every terrain (catapult)', () => {
  const sfx = { action: { move: { default: 'move.mp3', byTerrain: { '*': 'catapult.mp3' } } } };
  assertEq(resolveSfx(sfx, 'action', { action: 'Move', terrain: 'Swamp' }), 'catapult.mp3', 'swamp');
  assertEq(resolveSfx(sfx, 'action', { action: 'Move', terrain: 'Mountains' }), 'catapult.mp3', 'mountains');
});

test('unspecified action is silent, legacy string action leaf still works', () => {
  assertEq(resolveSfx(defaults.defaultEntity, 'action', { action: 'Face Direction' }), null, 'face silent');
  assertEq(resolveSfx({ action: { move: 'move.mp3' } }, 'action', { action: 'Move' }), 'move.mp3', 'legacy');
});

test('collectSoundFiles finds referenced audio only', () => {
  const files = collectSoundFiles({ a: 'x.mp3', b: ['y.ogg', 'not-audio'], c: { d: null } });
  assertEq([...files].sort(), ['x.mp3', 'y.ogg'], 'files');
});

test('ShuffleBag cycles every variant before repeating, no immediate repeat', () => {
  let seed = 42;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const bag = new ShuffleBag(random);
  const picks = Array.from({ length: 24 }, () => bag.pick(['a.mp3', 'b.mp3', 'c.mp3', 'd.mp3']));
  for (let i = 0; i < picks.length; i += 4) {
    assertEq([...picks.slice(i, i + 4)].sort(), ['a.mp3', 'b.mp3', 'c.mp3', 'd.mp3'], `bag ${i / 4}`);
  }
  for (let i = 1; i < picks.length; i++) assert(picks[i] !== picks[i - 1], `repeat at ${i}`);
  assertEq(bag.pick('only.mp3'), 'only.mp3', 'single');
  assertEq(bag.pick(null), null, 'null');
});

test('MovementGate skips cells while previous step rings, forces final terrain', () => {
  const gate = new MovementGate({ minGapMs: 80 });
  assert(gate.shouldPlay('u1', 'Grasslands', { now: 0 }), 'first step plays');
  gate.record('u1', 'Grasslands', 'grass1.mp3', { now: 0, durationMs: 500 });
  assert(!gate.shouldPlay('u1', 'Grasslands', { now: 200 }), 'same terrain skipped while ringing');
  assert(!gate.shouldPlay('u1', 'Grasslands', { now: 550 }), 'gap not yet passed');
  assert(gate.shouldPlay('u1', 'Grasslands', { now: 600 }), 'plays after end + gap');
  assert(gate.shouldPlay('u1', 'Swamp', { now: 200, final: true }), 'final swamp forced');
  assert(!gate.shouldPlay('u1', 'Grasslands', { now: 200, final: true }), 'final same terrain not forced');
  assert(gate.shouldPlay('u2', 'Grasslands', { now: 200 }), 'gate is per entity');
});

test('byTerrain/byTarget keys match terrains.json/entities.json (typo check)', () => {
  // The schemas deliberately do not enum these keys: the canonical lists
  // live in terrains.json/entities.json, so adding a terrain or entity
  // must not require a schema edit. This cross-check catches misspellings.
  const load = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
  const terrains = new Set(load('../definitions/terrains.json').map((t) => t.name));
  const entities = new Set(load('../definitions/entities.json').map((e) => e.name));
  const bad = [];
  const walk = (node, where) => {
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if ((key === 'byTerrain' || key === 'byTarget') && value && typeof value === 'object') {
        const known = key === 'byTerrain' ? terrains : entities;
        for (const name of Object.keys(value)) {
          if (name !== '*' && !known.has(name)) bad.push(`${where}.${key}.${name}`);
        }
      }
      walk(value, `${where}.${key}`);
    }
  };
  walk(load('../definitions/audio.json'), 'audio.json');
  walk(load('../definitions/entities.json'), 'entities.json');
  assertEq(bad, [], 'unknown byTerrain/byTarget keys');
});

test('wildcard byTerrain override replaces inherited terrain map (catapult regression)', () => {
  // The catapult defines move byTerrain {'*': catapult.mp3} over a
  // defaultEntity with exact Grasslands/Swamp steps. Exact keys outrank
  // '*', so merging the maps played the default steps on those terrains.
  const catapult = {
    name: 'catapult',
    data: {
      name: 'catapult', movement: {},
      sfx: { action: { move: { default: 'movement/catapult.mp3', byTerrain: { '*': 'movement/catapult.mp3' } } } },
    },
  };
  for (const terrain of ['Grasslands', 'Swamp', 'Mountains', 'Desert']) {
    assertEq(
      resolveEntitySfx(catapult, 'action', { action: 'Move', terrain }, defaults),
      'movement/catapult.mp3', `catapult on ${terrain}`);
  }
  // Same rule for byTarget, and a specific override without '*' still
  // merges over the inherited map.
  const merged = mergeSfx(
    { action: { attack: { byTarget: { knight: 'a.mp3', scout: 'b.mp3' } } } },
    { action: { attack: { byTarget: { '*': 'all.mp3' } } } },
  );
  assertEq(merged.action.attack.byTarget, { '*': 'all.mp3' }, 'wildcard byTarget replaces');
  const knight = {
    name: 'knight',
    data: { name: 'knight', movement: {}, sfx: { action: { move: { byTerrain: { Grasslands: ['horse.mp3'] } } } } },
  };
  assertEq(resolveEntitySfx(knight, 'action', { action: 'Move', terrain: 'Grasslands' }, defaults),
    ['horse.mp3'], 'specific override wins');
  assertEq(resolveEntitySfx(knight, 'action', { action: 'Move', terrain: 'Swamp' }, defaults),
    ['swamp1.mp3'], 'inherited terrain still applies');
});

test('real definitions: catapult movement is catapult.mp3 on every terrain', () => {
  const load = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
  const audio = load('../definitions/audio.json');
  const entities = load('../definitions/entities.json');
  const terrains = load('../definitions/terrains.json');
  const catapultData = entities.find((e) => e.name === 'catapult');
  const catapult = { name: 'catapult', data: catapultData };
  const realDefaults = {
    defaultEntity: audio.sfx.defaultEntity,
    defaultConstruct: audio.sfx.defaultConstruct,
  };
  for (const terrain of terrains) {
    assertEq(
      resolveEntitySfx(catapult, 'action', { action: 'Move', terrain: terrain.name }, realDefaults),
      'movement/catapult.mp3', `catapult on ${terrain.name}`);
  }
});

test('scheduledStartOffsetMs anchors sequencing delay at request time', () => {
  assertEq(scheduledStartOffsetMs(1000, 400, 1000), 400, 'cached buffer waits full delay');
  assertEq(scheduledStartOffsetMs(1000, 400, 1250), 150, 'load time counts toward delay');
  assertEq(scheduledStartOffsetMs(1000, 400, 2000), 0, 'slow load starts immediately, never negative');
  assertEq(scheduledStartOffsetMs(1000, 0, 1000), 0, 'zero delay');
  assertEq(scheduledStartOffsetMs(1000, -50, 1000), 0, 'negative delay clamped');
  assertEq(scheduledStartOffsetMs(1000, NaN, 1000), 0, 'non-finite delay ignored');
});

test('config defaults: movement boosted, sequence gap set, spatial on', () => {
  const config = readFileSync(new URL('../src/config.js', import.meta.url), 'utf8');
  const moveVolume = Number(config.match(/AUDIO_MOVE_VOLUME:\s*([0-9.]+)/)?.[1]);
  const gap = Number(config.match(/AUDIO_SEQUENCE_GAP_MS:\s*([0-9.]+)/)?.[1]);
  assert(moveVolume > 1, `AUDIO_MOVE_VOLUME should boost movement, got ${moveVolume}`);
  assert(gap >= 0, `AUDIO_SEQUENCE_GAP_MS should be set, got ${gap}`);
  assert(/AUDIO_SPATIAL_ENABLED:\s*true/.test(config), 'spatial audio on by default');
});

test('listenerPoint lerps camera->target, target wins when high', () => {
  const low = listenerPoint({ x: 0, y: 2, z: 10 }, { x: 0, y: 0, z: 0 });
  const high = listenerPoint({ x: 0, y: 60, z: 10 }, { x: 0, y: 0, z: 0 });
  assert(low.z > 5, `low camera: listener nearer camera, z=${low.z}`);
  assert(high.z < 4, `high camera: listener nearer target, z=${high.z}`);
  assertEq(listenerPoint(null, { x: 0, z: 0 }), null, 'missing camera');
});

test('spatialMix attenuates with distance and pans left/right', () => {
  const listener = { x: 0, z: 0, cameraDistance: 40 };
  const right = { x: 1, z: 0 };
  const centre = spatialMix({ x: 0, z: 0 }, listener, right);
  assertEq(centre, { gain: 1, pan: 0 }, 'at listener');
  const east = spatialMix({ x: 24, z: 0 }, listener, right);
  assert(east.gain === 0.5, `at refDistance gain is 0.5, got ${east.gain}`);
  assert(east.pan > 0.5, `east pans right, pan=${east.pan}`);
  const far = spatialMix({ x: 72, z: 0 }, listener, right);
  assert(far.gain < 0.12, `3x refDistance below cutoff, gain=${far.gain}`);
  const west = spatialMix({ x: -1000, z: 0 }, listener, right);
  assertEq(west.pan, -0.8, 'pan clamped');
  assert(west.gain < 0.01, `very far is effectively silent, gain=${west.gain}`);
  assertEq(spatialMix(null, listener, right), { gain: 1, pan: 0 }, 'unpositioned is centred');
});

test('cellPosition mirrors axialToPixel', () => {
  assertEq(cellPosition({ q: 0, r: 0 }), { x: 0, z: 0 }, 'origin');
  const p = cellPosition({ q: 1, r: 0 });
  assert(Math.abs(p.x - Math.sqrt(3)) < 1e-9 && p.z === 0, `east cell ${JSON.stringify(p)}`);
  assertEq(cellPosition(null), null, 'no cell');
});

console.log(`\naudioResolver: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
