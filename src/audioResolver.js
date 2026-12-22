/**
 * src/audioResolver.js — pure sound-config resolution for Empires.
 *
 * Entity sounds live in definitions/audio.json as an ordered list of
 * rules; the first rule matching (entity/kind, event, action,
 * terrain, target) wins, and defaults are just catch-all rules at
 * the end of the list. A rule's sfx leaf ("SoundRef") is a file name,
 * a list of variant file names, or null for intentionally silent
 * (null matches and stops — it does not fall through).
 */

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}


/**
 * Milliseconds from `readyMs` until a sound requested at `requestedMs`
 * with a sequencing delay should start. The delay is anchored at the
 * request, not at buffer-load completion, so a slow first load of the
 * first layer cannot push the second layer ahead of it.
 */
export function scheduledStartOffsetMs(requestedMs, delayMs, readyMs) {
  const delay = Number.isFinite(delayMs) ? Math.max(0, delayMs) : 0;
  return Math.max(0, requestedMs + delay - readyMs);
}

export function soundVariants(ref) {
  if (typeof ref === 'string' && ref) return [ref];
  if (Array.isArray(ref)) return ref.filter((f) => typeof f === 'string' && f);
  return [];
}

function isSoundRef(ref) {
  return ref === null || typeof ref === 'string' || Array.isArray(ref);
}

/**
 * Normalise an action display name to the config family + target.
 * "Build Lumber Mill" -> { family: 'build', targetName: <context target> }
 * (the exact buildable name comes from context; titles are lossy).
 */
export function normalizeAction(actionName, context = {}) {
  const raw = String(actionName || context.action || '').trim();
  const lower = raw.toLowerCase();
  let family = lower.replace(/\s+/g, '');
  if (lower.startsWith('build ')) family = 'build';
  else if (lower === 'face direction') family = 'faceDirection';
  else if (lower === 'self destruct') family = 'selfDestruct';
  const targetName = context.targetName
    || context.target?.name
    || context.targetEntity?.name
    || null;
  return { family, targetName };
}

/**
 * First-match rule lookup. Query: { entityName, kind, event, action
 * (family), terrain, targetName }. A rule field that is omitted
 * matches anything; entity/terrain/target are name lists. Returns
 * { sfx, ruleIndex } — ruleIndex -1 when nothing matched (silence).
 */
export function matchRule(rules, query) {
  if (!Array.isArray(rules)) return { sfx: null, ruleIndex: -1 };
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (!rule || typeof rule !== 'object') continue;
    if (rule.entity && !rule.entity.includes(query.entityName)) continue;
    if (rule.kind && rule.kind !== query.kind) continue;
    if (rule.event && rule.event !== query.event) continue;
    if (rule.action && rule.action !== query.action) continue;
    if (rule.terrain && !rule.terrain.includes(query.terrain)) continue;
    if (rule.target && !rule.target.includes(query.targetName)) continue;
    return { sfx: isSoundRef(rule.sfx) ? rule.sfx : null, ruleIndex: i };
  }
  return { sfx: null, ruleIndex: -1 };
}

/**
 * Resolve an entity event against the rule list. Constructs (no
 * movement) match kind 'construct', units kind 'unit'.
 * context: { action, target/targetName, terrain }.
 */
export function resolveEntitySfx(entity, eventName, context = {}, rules = []) {
  const data = entity?.data || entity || {};
  const isConstruct = entity?.isConstruct ?? !data.movement;
  const { family, targetName } = normalizeAction(context.action, context);
  return matchRule(rules, {
    entityName: entity?.name || data.name,
    kind: isConstruct ? 'construct' : 'unit',
    event: eventName,
    action: family || null,
    terrain: context.terrain || context.terrainName || context.cell?.terrain?.name || null,
    targetName,
  });
}

/** Collect every file name referenced anywhere in a config tree. */
export function collectSoundFiles(node, out = new Set()) {
  if (typeof node === 'string') {
    if (/\.(mp3|ogg|wav)$/i.test(node)) out.add(node);
  } else if (Array.isArray(node)) {
    for (const item of node) collectSoundFiles(item, out);
  } else if (isPlainObject(node)) {
    for (const value of Object.values(node)) collectSoundFiles(value, out);
  }
  return out;
}

/**
 * Shuffle-bag variant picker: every variant plays once before any
 * repeats, and the first pick of a fresh bag never repeats the last
 * pick of the previous bag (when there is an alternative).
 */
export class ShuffleBag {
  constructor(random = Math.random) {
    this.random = random;
    this.bags = new Map(); // list key -> remaining variants
    this.last = new Map(); // list key -> last picked variant
  }

  pick(ref, { avoid = null } = {}) {
    const variants = soundVariants(ref);
    if (variants.length === 0) return null;
    if (variants.length === 1) return variants[0];
    const key = variants.join('\n');
    let bag = this.bags.get(key);
    if (!bag || bag.length === 0) {
      bag = [...variants];
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(this.random() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      const last = this.last.get(key);
      if (bag[bag.length - 1] === last) {
        [bag[0], bag[bag.length - 1]] = [bag[bag.length - 1], bag[0]];
      }
      this.bags.set(key, bag);
    }
    let picked = bag.pop();
    if (avoid && picked === avoid && bag.length > 0) {
      const other = bag.pop();
      bag.push(picked);
      picked = other;
    }
    this.last.set(key, picked);
    return picked;
  }
}

/**
 * Per-entity movement gate. A step sound plays only when the entity's
 * previous movement sound has finished plus a minimum gap; cells are
 * skipped, never queued. The final destination forces one sound when
 * its terrain differs from the last movement sound played, even if
 * that sound is still ringing.
 */
export class MovementGate {
  constructor({ minGapMs = 80 } = {}) {
    this.minGapMs = minGapMs;
    this.state = new Map(); // entityId -> { busyUntil, lastTerrain, lastFile }
  }

  shouldPlay(entityId, terrain, { now = 0, final = false } = {}) {
    const s = this.state.get(entityId);
    if (!s || s.lastTerrain == null) return true;
    if (final && terrain && terrain !== s.lastTerrain) return true;
    return now >= s.busyUntil + this.minGapMs;
  }

  record(entityId, terrain, file, { now = 0, durationMs = 400 } = {}) {
    this.state.set(entityId, {
      busyUntil: now + Math.max(0, durationMs),
      lastTerrain: terrain || null,
      lastFile: file || null,
    });
  }

  lastFile(entityId) {
    return this.state.get(entityId)?.lastFile || null;
  }

  busyUntil(entityId) {
    return this.state.get(entityId)?.busyUntil || 0;
  }

  clear(entityId) {
    this.state.delete(entityId);
  }
}

/**
 * Fog boundary for an actor's action cue (attack, build, ...). The
 * clip is chosen from the actor (and optionally the other endpoint:
 * target identity, buildable, site terrain) and positioned at the
 * actor, so it may play only when the actor is visible, and the
 * other endpoint may shape the choice only when it is visible too.
 * One visible endpoint therefore yields the actor's generic cue when
 * the actor is the visible one, and silence (the visible target's
 * own damage cue still plays) when only the target is.
 */
export function actorCueVisibility({ showAll = false, actorVisible = false, otherVisible = false } = {}) {
  return {
    play: !!(showAll || actorVisible),
    includeOther: !!(showAll || otherVisible),
  };
}

/**
 * Fog boundary for a movement leg's step cue. The destination
 * endpoint describes the step (its terrain, its position), so it is
 * used when visible; when only the source is visible the step is
 * anchored there instead (source terrain/position - what the watcher
 * already sees), never at the hidden destination. Neither visible:
 * no cue. Returns 'to', 'from', or null.
 */
export function movementCueEndpoint({ showAll = false, fromVisible = false, toVisible = false } = {}) {
  if (showAll || toVisible) return 'to';
  if (fromVisible) return 'from';
  return null;
}

/**
 * Wait until every outstanding `ended` promise from getOutstanding()
 * settles. The most recently accepted step is not necessarily the
 * last to finish: an earlier step still decoding can start after a
 * cached final step has ended, so waiting only on the latest handle
 * let a sequenced sound (treasure) play before that earlier step.
 * Steps accepted while waiting extend the wait. An empty/absent set
 * (no step played) resolves immediately.
 */
export async function waitForOutstandingEnded(getOutstanding) {
  const seen = new Set();
  for (;;) {
    const pending = [...(getOutstanding() || [])].filter((p) => p && !seen.has(p));
    if (!pending.length) return;
    for (const p of pending) seen.add(p);
    await Promise.all(pending);
  }
}

/**
 * Listener point for spatial audio: lerp between the camera position
 * and the ground point it looks at (controls target). Close to the
 * ground the camera position dominates (a low camera projecting to
 * the horizon should not make nearby sounds distant); high up, the
 * ground target dominates (units below a high camera should not
 * out-shout the ones actually being looked at).
 * t = dist / (dist + 25): ~0.29 at 10 units, 0.55 at 30, 0.71 at 60.
 */
export function listenerPoint(camera, target) {
  if (!camera || !target) return null;
  const dx = camera.x - target.x;
  const dy = (camera.y || 0) - (target.y || 0);
  const dz = camera.z - target.z;
  const dist = Math.hypot(dx, dy, dz);
  const t = dist / (dist + 25);
  return {
    x: camera.x + (target.x - camera.x) * t,
    z: camera.z + (target.z - camera.z) * t,
    cameraDistance: dist,
  };
}

/**
 * Distance attenuation + left/right pan for a sound at `source`
 * relative to `listener`, with `right` the camera's right vector in
 * the ground plane. Reference distance scales with camera distance so
 * zooming out does not mute the whole map. Inverse-square-ish
 * falloff: gain 1 at the listener, 0.5 at refDistance, 0.2 at
 * 2x ref, ~0.1 at 3x ref — below the cutoff gain the caller skips
 * the sound entirely, so distant AI activity is silent, not faint.
 * Pan is clamped to +-0.8 (never fully one ear).
 */
export function spatialMix(source, listener, right) {
  if (!source || !listener) return { gain: 1, pan: 0 };
  const dx = source.x - listener.x;
  const dz = source.z - listener.z;
  const dist = Math.hypot(dx, dz);
  const camDist = listener.cameraDistance || 30;
  const refDistance = Math.max(12, camDist * 0.6);
  const ratio = dist / refDistance;
  const gain = 1 / (1 + ratio * ratio);
  let pan = 0;
  if (right && (right.x || right.z)) {
    const len = Math.hypot(right.x, right.z) || 1;
    const panRange = Math.max(15, camDist * 0.6);
    pan = Math.max(-0.8, Math.min(0.8, ((dx * right.x + dz * right.z) / len) / panRange));
  }
  return { gain, pan };
}

/** Axial hex coords -> ground-plane position (mirrors HexGrid.axialToPixel). */
export function cellPosition(cell, hexSize = 1) {
  if (!cell || !Number.isFinite(cell.q) || !Number.isFinite(cell.r)) return null;
  return {
    x: hexSize * (Math.sqrt(3) * cell.q + (Math.sqrt(3) / 2) * cell.r),
    z: hexSize * (1.5 * cell.r),
  };
}
