/**
 * src/audioResolver.js — pure sound-config resolution for Empires.
 *
 * A sound leaf ("SoundRef") is a file name, a list of variant file names,
 * or null for intentionally silent. Entity sfx deep-merges over the
 * game-level defaultEntity / defaultConstruct blocks: objects merge per
 * key, leaves replace (lists are never concatenated), and null blocks
 * inheritance.
 */

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function mergeSfx(defaults, overrides) {
  if (!isPlainObject(defaults)) return isPlainObject(overrides) ? { ...overrides } : overrides;
  if (!isPlainObject(overrides)) return { ...defaults };
  const merged = { ...defaults };
  for (const [key, value] of Object.entries(overrides)) {
    // A byTerrain/byTarget override containing '*' means "this sound for
    // every terrain/target" (e.g. the catapult's movement), so it
    // replaces the inherited map instead of merging into it. Merging
    // would keep the default's exact-terrain entries, and exact keys
    // outrank '*' at resolve time — the catapult then played the
    // default grass/swamp steps on those terrains despite its own
    // definition naming catapult.mp3 for '*'.
    if ((key === 'byTerrain' || key === 'byTarget')
      && isPlainObject(value)
      && Object.prototype.hasOwnProperty.call(value, '*')) {
      merged[key] = { ...value };
      continue;
    }
    merged[key] = isPlainObject(value) && isPlainObject(defaults[key])
      ? mergeSfx(defaults[key], value)
      : value;
  }
  return merged;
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

function resolveActionSound(actionConfig, context = {}) {
  if (isSoundRef(actionConfig)) return actionConfig;
  if (!isPlainObject(actionConfig)) return null;

  const { family, targetName } = normalizeAction(context.action, context);
  const entry = family ? actionConfig[family] : undefined;
  if (isSoundRef(entry)) return entry;
  if (isPlainObject(entry)) {
    const terrain = context.terrain || context.terrainName || context.cell?.terrain?.name;
    if (isPlainObject(entry.byTerrain)) {
      if (terrain && Object.prototype.hasOwnProperty.call(entry.byTerrain, terrain)) {
        return entry.byTerrain[terrain];
      }
      if (Object.prototype.hasOwnProperty.call(entry.byTerrain, '*')) {
        return entry.byTerrain['*'];
      }
    }
    if (isPlainObject(entry.byTarget)) {
      if (targetName && Object.prototype.hasOwnProperty.call(entry.byTarget, targetName)) {
        return entry.byTarget[targetName];
      }
      if (Object.prototype.hasOwnProperty.call(entry.byTarget, '*')) {
        return entry.byTarget['*'];
      }
    }
    if (Object.prototype.hasOwnProperty.call(entry, 'default')) return entry.default;
  }
  if (Object.prototype.hasOwnProperty.call(actionConfig, 'default')) {
    return actionConfig.default;
  }
  return null;
}

/** Resolve one event on an already-merged entity sfx block. */
export function resolveSfx(sfx, eventName, context = {}) {
  if (!isPlainObject(sfx)) return null;
  if (eventName === 'action') return resolveActionSound(sfx.action, context);
  const ref = sfx[eventName];
  return isSoundRef(ref) ? ref : null;
}

/**
 * Resolve an entity event against entity overrides + game defaults.
 * Constructs (no movement) use defaultConstruct, units defaultEntity.
 */
export function resolveEntitySfx(entity, eventName, context = {}, defaults = {}) {
  const data = entity?.data || entity || {};
  const isConstruct = entity?.isConstruct ?? !data.movement;
  const base = isConstruct ? defaults.defaultConstruct : defaults.defaultEntity;
  const merged = mergeSfx(base || {}, data.sfx || {});
  return resolveSfx(merged, eventName, context);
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

  clear(entityId) {
    this.state.delete(entityId);
  }
}
