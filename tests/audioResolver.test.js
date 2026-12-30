/**
 * Node-based unit tests for src/audioResolver.js — first-match rule
 * resolution, shuffle-bag variant picking, movement gate, spatial mix.
 * Run from the repo root with: node tests/audioResolver.test.js
 */
import { readFileSync } from 'node:fs';
import {
  matchRule,
  resolveEntitySfx,
  collectSoundFiles,
  ShuffleBag,
  MovementGate,
  scheduledStartOffsetMs,
  listenerPoint,
  spatialMix,
  cellPosition,
  actorCueVisibility,
  movementCueEndpoint,
  waitForOutstandingEnded,
} from '../src/audioResolver.js';

let passed = 0, failed = 0;
const pending = [];
function test(name, fn) {
  pending.push(Promise.resolve().then(fn)
    .then(() => { passed++; console.log(`  \u2713 ${name}`); })
    .catch((e) => { failed++; console.log(`  \u2717 ${name}: ${e.message}`); }));
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function assertEq(a, b, msg) {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw new Error(`${msg}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
  }
}

const rules = [
  { entity: ['swordsman', 'pikeman'], event: 'action', action: 'attack', target: ['knight'], sfx: 'shield.mp3' },
  { entity: ['swordsman'], event: 'action', action: 'attack', sfx: ['sword.mp3'] },
  { entity: ['medic'], event: 'action', action: 'repair', sfx: null },
  { kind: 'unit', event: 'action', action: 'move', terrain: ['Swamp'], sfx: ['swamp.mp3'] },
  { kind: 'unit', event: 'select', sfx: 'select_unit.mp3' },
  { kind: 'construct', event: 'destroy', sfx: ['crumble.mp3'] },
  { event: 'action', sfx: null },
];
const unit = (name) => ({ name, data: { name, movement: {} } });
const construct = (name) => ({ name, data: { name } });

test('first matching rule wins; entity/target lists group', () => {
  const r = resolveEntitySfx(unit('pikeman'), 'action', { action: 'Attack', targetName: 'knight' }, rules);
  assertEq(r, { sfx: 'shield.mp3', ruleIndex: 0 }, 'grouped rule');
  const r2 = resolveEntitySfx(unit('swordsman'), 'action', { action: 'Attack', targetName: 'scout' }, rules);
  assertEq(r2, { sfx: ['sword.mp3'], ruleIndex: 1 }, 'entity default after target rule');
});

test('null sfx matches and stops (intentional silence)', () => {
  const r = resolveEntitySfx(unit('medic'), 'action', { action: 'Repair', targetName: 'scout' }, rules);
  assertEq(r, { sfx: null, ruleIndex: 2 }, 'medic heal silent');
});

test('kind defaults: unit select/move terrain, construct destroy', () => {
  assertEq(resolveEntitySfx(unit('scout'), 'select', {}, rules).sfx, 'select_unit.mp3', 'select');
  assertEq(resolveEntitySfx(unit('scout'), 'action', { action: 'Move', terrain: 'Swamp' }, rules).sfx,
    ['swamp.mp3'], 'swamp steps');
  assertEq(resolveEntitySfx(construct('farm'), 'destroy', {}, rules).sfx, ['crumble.mp3'], 'crumble');
  assertEq(resolveEntitySfx(unit('scout'), 'action', { action: 'Face Direction' }, rules),
    { sfx: null, ruleIndex: 6 }, 'catch-all silent');
  assertEq(matchRule(rules, { entityName: 'x', kind: 'unit', event: 'damage' }),
    { sfx: null, ruleIndex: -1 }, 'no match is silence');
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

test('real rules: names cross-check, no shadowed rules, catapult/knight movement', () => {
  // Rule name lists are deliberately not schema enums: canonical lists
  // live in terrains.json/entities.json. This catches misspellings,
  // and the exhaustive enumeration flags rules shadowed by earlier ones.
  const load = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
  const realRules = load('../definitions/audio.json').sfx.rules;
  const entities = load('../definitions/entities.json');
  const terrains = load('../definitions/terrains.json');
  const entityNames = new Set(entities.map((e) => e.name));
  const terrainNames = new Set(terrains.map((t) => t.name));
  const bad = [];
  realRules.forEach((rule, i) => {
    for (const n of rule.entity || []) if (!entityNames.has(n)) bad.push(`rule ${i} entity ${n}`);
    for (const n of rule.target || []) if (!entityNames.has(n)) bad.push(`rule ${i} target ${n}`);
    for (const n of rule.terrain || []) if (!terrainNames.has(n)) bad.push(`rule ${i} terrain ${n}`);
  });
  assertEq(bad, [], 'unknown names in rules');

  // Enumerate only reachable combinations: an entity attacks only if
  // it has damage, repairs only its repairables, builds only its
  // buildables, and moves / faces only with movement. Attack, repair
  // and build also probe targetName null — the fog-hidden endpoint
  // case in entity.js, where the generic actor cue must resolve.
  // Self Destruct is available to every player-owned entity.
  const used = new Set();
  const probe = (ent, ev, ctx) => used.add(resolveEntitySfx(ent, ev, ctx, realRules).ruleIndex);
  for (const e of entities) {
    const ent = { name: e.name, data: e };
    for (const ev of ['select', 'damage', 'destroy']) probe(ent, ev, {});
    if (e.movement) {
      for (const t of terrains) probe(ent, 'action', { action: 'Move', terrain: t.name });
      probe(ent, 'action', { action: 'Face Direction' });
    }
    if (e.damage) {
      for (const tg of entities) probe(ent, 'action', { action: 'Attack', targetName: tg.name });
      probe(ent, 'action', { action: 'Attack', targetName: null });
    }
    for (const tg of e.repairables || []) probe(ent, 'action', { action: 'Repair', targetName: tg });
    if (e.repairables?.length) probe(ent, 'action', { action: 'Repair', targetName: null });
    for (const tg of e.buildables || []) probe(ent, 'action', { action: `Build ${tg}`, targetName: tg });
    if (e.buildables?.length) probe(ent, 'action', { action: 'Build Village', targetName: null });
    probe(ent, 'action', { action: 'Self Destruct' });
  }
  const unused = realRules.map((_, i) => i).filter((i) => !used.has(i));
  // Exactly the known unreachable rules, by index — inserting rules
  // shifts indices, so update this list (and say why) when adding any:
  //   7  worker repair -> catapult: catapult is not in worker
  //      repairables, so this can never fire (design call pending).
  //   55 kind unit repair default (null): medic/worker have their own
  //      repair rules now; future-entity guard.
  //   56 kind unit build default: worker/settler covered; guard.
  //   60 kind construct attack default: tower covered; guard.
  //   61 kind construct build default: village/temple/barracks
  //      covered; guard.
  assertEq(unused, [7, 55, 56, 60, 61], 'unreachable rules');

  const byName = Object.fromEntries(entities.map((e) => [e.name, { name: e.name, data: e }]));
  for (const t of terrains) {
    assertEq(resolveEntitySfx(byName.catapult, 'action', { action: 'Move', terrain: t.name }, realRules).sfx,
      'movement/catapult.mp3', `catapult on ${t.name}`);
  }
  // Knight is unmounted: foot steps, not horse.
  const knightGrass = resolveEntitySfx(byName.knight, 'action', { action: 'Move', terrain: 'Grasslands' }, realRules).sfx;
  assert(JSON.stringify(knightGrass).includes('grass-step'), `knight grass: ${knightGrass}`);

  // Slice 1 coverage: medic heal is audible (also fog-generic, with a
  // hidden target), worker wood repair is explicit, and the light
  // melee units no longer fall through to the kind attack default
  // against buildings/catapult; pikeman has shield vs knight and its
  // own default vs other units.
  const sfxOf = (name, ctx) => resolveEntitySfx(byName[name], 'action', ctx, realRules).sfx;
  assert(sfxOf('medic', { action: 'Repair', targetName: 'knight' }), 'medic heal audible');
  assert(sfxOf('medic', { action: 'Repair', targetName: null }), 'medic heal fog-generic audible');
  assertEq(sfxOf('worker', { action: 'Repair', targetName: 'farm' }),
    ['build.mp3', 'combat/wood-impact1.mp3', 'combat/wood-impact2.mp3'], 'worker wood repair');
  for (const name of ['pikeman', 'assassin', 'scout', 'medic']) {
    assertEq(sfxOf(name, { action: 'Attack', targetName: 'village' }),
      ['combat/melee-hit-wood.mp3', 'combat/wood-impact1.mp3'], `${name} vs building`);
    assertEq(sfxOf(name, { action: 'Attack', targetName: 'catapult' }),
      ['combat/melee-hit-wood.mp3', 'combat/wood-impact1.mp3'], `${name} vs catapult`);
  }
  assertEq(sfxOf('pikeman', { action: 'Attack', targetName: 'knight' }),
    'combat/melee-impact-shield.mp3', 'pikeman vs knight');
  assertEq(sfxOf('pikeman', { action: 'Attack', targetName: 'scout' }),
    ['combat/melee-impact-light.mp3', 'combat/dagger1.mp3'], 'pikeman default');
  assertEq(sfxOf('assassin', { action: 'Attack', targetName: 'knight' }),
    'combat/melee-impact-shield.mp3', 'assassin vs knight unchanged');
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

test('fog: actor cue needs a visible actor, other endpoint only if visible', () => {
  // Both visible: full cue, target shapes the choice.
  assertEq(actorCueVisibility({ actorVisible: true, otherVisible: true }),
    { play: true, includeOther: true }, 'both visible');
  // Actor visible, target/site hidden: generic actor cue only - the
  // hidden endpoint must not pick a target-specific clip.
  assertEq(actorCueVisibility({ actorVisible: true, otherVisible: false }),
    { play: true, includeOther: false }, 'only actor visible');
  // Only target visible (hidden barbarian attacks a visible unit):
  // no attacker cue at all; the target's damage cue is the feedback.
  assertEq(actorCueVisibility({ actorVisible: false, otherVisible: true }),
    { play: false, includeOther: true }, 'only target visible');
  assertEq(actorCueVisibility({ actorVisible: false, otherVisible: false }),
    { play: false, includeOther: false }, 'neither visible');
  assertEq(actorCueVisibility({ showAll: true }),
    { play: true, includeOther: true }, 'SHOW_ALL sees everything');
  assertEq(actorCueVisibility({}), { play: false, includeOther: false }, 'defaults silent');
});

test('fog: movement step anchored at a visible endpoint only', () => {
  assertEq(movementCueEndpoint({ fromVisible: true, toVisible: true }), 'to', 'both visible');
  assertEq(movementCueEndpoint({ fromVisible: false, toVisible: true }), 'to', 'entering sight');
  // Leaving sight: source terrain/position, never the hidden destination.
  assertEq(movementCueEndpoint({ fromVisible: true, toVisible: false }), 'from', 'leaving sight');
  assertEq(movementCueEndpoint({ fromVisible: false, toVisible: false }), null, 'neither visible');
  assertEq(movementCueEndpoint({ showAll: true }), 'to', 'SHOW_ALL');
});

test('waitForOutstandingEnded: all steps, incl. earlier still decoding', async () => {
  await waitForOutstandingEnded(() => null); // no accepted step: immediate
  await waitForOutstandingEnded(() => new Set()); // empty set: immediate

  const deferred = () => {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    return { promise, resolve };
  };
  const tick = async () => { await Promise.resolve(); await Promise.resolve(); };

  // Kestrel's case: an earlier step is still decoding when a cached
  // final step is accepted and finishes. Waiting only on the latest
  // handle let treasure start before the earlier step even started;
  // the waiter must hold until the earlier step finishes too.
  const earlier = deferred(), final = deferred();
  const outstanding = new Set([earlier.promise, final.promise]);
  let done = false;
  const waiting = waitForOutstandingEnded(() => outstanding).then(() => { done = true; });
  final.resolve();
  await tick();
  assert(!done, 'waiter finished while the earlier step was still decoding');
  earlier.resolve();
  await waiting;
  assert(done, 'waiter finished after every outstanding step');

  // A step accepted while waiting extends the wait.
  const first = deferred(), second = deferred();
  const outstanding2 = new Set([first.promise]);
  let done2 = false;
  const waiting2 = waitForOutstandingEnded(() => outstanding2).then(() => { done2 = true; });
  outstanding2.add(second.promise);
  first.resolve();
  await tick();
  assert(!done2, 'waiter ignored the step accepted while waiting');
  second.resolve();
  await waiting2;
  assert(done2, 'waiter finished after the later step');
});

await Promise.all(pending);
console.log(`\naudioResolver: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
