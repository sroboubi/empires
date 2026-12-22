/**
 * src/audio.js — Tiny Web Audio SFX manager for Empires.
 *
 * No dependencies, no build step: plain Web Audio API.
 *
 * Everything is config-driven (definitions/audio.json rules):
 *  - A sound leaf is a file name, a list of variant file names (picked
 *    by shuffle-bag), or null for intentionally silent.
 *  - Game level: sfx.ui / sfx.events / sfx.diplomacy, plus sfx.rules:
 *    an ordered first-match rule list for entity sounds (entity/kind,
 *    event, action family, terrain, target). Defaults are catch-all
 *    rules at the end of the list.
 *  - Movement sounds are gated per entity (see MovementGate): a step
 *    plays only after the previous one finished, cells are skipped
 *    rather than queued, and the final destination terrain is forced
 *    when it differs from the last sound played.
 *  - Master switch + volume + movement tuning come from CONFIG
 *    (src/config.js), query-param overridable like every CONFIG key.
 *
 * The AudioContext is created lazily and only unlocked on the first user
 * gesture (browser autoplay policy). play*() calls made before unlock, while
 * muted, or while disabled are silent no-ops — never throw.
 */

import { CONFIG } from './config.js';
import {
  ShuffleBag,
  MovementGate,
  collectSoundFiles,
  resolveEntitySfx,
  scheduledStartOffsetMs,
  soundVariants,
  listenerPoint,
  spatialMix,
  cellPosition,
  waitForOutstandingEnded,
} from './audioResolver.js';

const MAX_VOICES = 10;          // hard cap on overlapping sounds (AI turns get busy)
const RETRIGGER_MS = 70;        // min gap before the same file may play again

class AudioManager {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.buffers = new Map();   // filename -> AudioBuffer
    this.failed = new Set();    // filenames that failed to load (warn once)
    this.lastPlay = new Map();  // filename -> timestamp of last play
    this.activeVoices = 0;
    this.activeMovementVoices = 0;
    this.basePath = 'assets/audio/';
    this.uiSounds = {};
    this.eventSounds = {};
    this.diplomacySounds = {};
    this.rules = [];
    this.picker = new ShuffleBag();
    this.movementGate = new MovementGate({
      minGapMs: Number.isFinite(CONFIG.AUDIO_MOVE_MIN_GAP_MS) ? CONFIG.AUDIO_MOVE_MIN_GAP_MS : 80,
    });
    this._muted = false;
    this._unlocked = false;
    this._initDone = false;
    this._spatialProvider = null; // () -> { camera, target, right } | null
    this._pendingAfterMove = new Map(); // entityId -> [{ name, position }]
    this._movementEnded = new Map(); // entityId -> Set of outstanding accepted-step ended promises
  }

  /**
   * Renderer registers how to find the camera: () => ({ camera, target,
   * right }) with ground-plane vectors. Used for distance attenuation
   * and left/right pan of positioned sounds.
   */
  setSpatialProvider(provider) {
    this._spatialProvider = provider;
  }

  _spatialFor(position) {
    if (!position || CONFIG.AUDIO_SPATIAL_ENABLED === false || !this._spatialProvider) {
      return { gain: 1, pan: 0 };
    }
    try {
      const view = this._spatialProvider();
      if (!view) return { gain: 1, pan: 0 };
      return spatialMix(position, listenerPoint(view.camera, view.target), view.right);
    } catch {
      return { gain: 1, pan: 0 };
    }
  }

  /** Idempotent. Safe to call at startup; actual unlock happens on first gesture. */
  init() {
    if (this._initDone) return;
    this._initDone = true;
    const unlock = () => {
      this._ensureContext();
      this._preloadConfigured();
    };
    window.addEventListener('pointerdown', unlock, { once: false });
    window.addEventListener('keydown', unlock, { once: false });
    this._ensureContext();
  }

  /** Hand the manager the loaded manifest so it can resolve file names. */
  setManifest(manifest) {
    if (!manifest) return;
    const sfx = manifest.audio?.sfx || {};
    if (typeof sfx.basePath === 'string' && sfx.basePath) this.basePath = sfx.basePath;
    if (sfx.ui && typeof sfx.ui === 'object') this.uiSounds = sfx.ui;
    if (sfx.events && typeof sfx.events === 'object') this.eventSounds = sfx.events;
    if (sfx.diplomacy && typeof sfx.diplomacy === 'object') this.diplomacySounds = sfx.diplomacy;
    if (Array.isArray(sfx.rules)) this.rules = sfx.rules;
    // Entity-level overrides too: an uncached first layer (attack draw)
    // loading slower than a cached second layer (impact) could otherwise
    // reorder a sequenced pair. All referenced clips together are ~1.3 MB.
    this._preloadConfigured();
  }

  _preloadConfigured() {
    if (!this.ctx) return;
    const files = new Set();
    collectSoundFiles(this.uiSounds, files);
    collectSoundFiles(this.eventSounds, files);
    collectSoundFiles(this.diplomacySounds, files);
    collectSoundFiles(this.rules, files);
    this.preload([...files]);
  }

  get muted() {
    return this._muted;
  }

  setMuted(m) {
    this._muted = !!m;
  }

  toggleMute() {
    this.setMuted(!this._muted);
    return this._muted;
  }

  _ensureContext() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => { });
      return;
    }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this._volume();
      this.master.connect(this.ctx.destination);
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => { });
      } else {
        this._unlocked = true;
      }
      this.ctx.onstatechange = () => {
        this._unlocked = this.ctx.state === 'running';
      };
    } catch (e) {
      console.warn('[audio] AudioContext unavailable:', e);
      this.ctx = null;
    }
  }

  _volume() {
    const v = Number(CONFIG.AUDIO_VOLUME);
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.8;
  }

  _enabled() {
    return CONFIG.AUDIO_ENABLED !== false && !this._muted;
  }

  async _loadBuffer(filename) {
    if (this.buffers.has(filename)) return this.buffers.get(filename);
    if (this.failed.has(filename)) return null;
    this._ensureContext();
    if (!this.ctx) return null;
    try {
      const res = await fetch(this.basePath + filename);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.arrayBuffer();
      const buf = await this.ctx.decodeAudioData(data);
      this.buffers.set(filename, buf);
      return buf;
    } catch (e) {
      this.failed.add(filename);
      console.warn(`[audio] Could not load "${this.basePath + filename}":`, e.message || e);
      return null;
    }
  }

  /**
   * Play a raw file name (relative to basePath). Fire-and-forget.
   * onStart(durationMs) fires when the sound actually starts, which the
   * movement gate uses to know when the clip ends. Returns true when
   * the play was accepted (not gated out).
   */
  playFile(filename, { volume = 1, onStart = null, onEnd = null, force = false, delayMs = 0, after = null, position = null, ruleIndex = null } = {}) {
    if (!filename || !this._enabled()) return false;
    const now = performance.now();
    if (!force && now - (this.lastPlay.get(filename) || 0) < RETRIGGER_MS) return false;
    if (this.activeVoices >= MAX_VOICES) return false;
    // Far enough away = silent, not faint: distant AI activity should
    // not be heard while looking at your own units across the map.
    const spatial = this._spatialFor(position);
    const cutoff = Number.isFinite(CONFIG.AUDIO_SPATIAL_CUTOFF_GAIN)
      ? CONFIG.AUDIO_SPATIAL_CUTOFF_GAIN : 0.12;
    if (position && spatial.gain < cutoff) return false;
    this.lastPlay.set(filename, now);
    this._ensureContext();
    if (!this.ctx || this.ctx.state !== 'running') return false;
    // Handle whose `ended` resolves when this sound finishes (or fails
    // to play), so a paired sound can sequence after it via `after`
    // instead of overlapping on a fixed delay.
    let resolveEnded;
    const ended = new Promise((resolve) => { resolveEnded = resolve; });
    const finish = () => { if (onEnd) onEnd(); resolveEnded(); };
    const gapMs = Number.isFinite(CONFIG.AUDIO_SEQUENCE_GAP_MS)
      ? Math.max(0, CONFIG.AUDIO_SEQUENCE_GAP_MS) : 40;
    Promise.all([this._loadBuffer(filename), after || Promise.resolve()]).then(([buf]) => {
      if (!buf || !this._enabled() || this.ctx.state !== 'running') { resolveEnded(); return; }
      if (this.activeVoices >= MAX_VOICES) { resolveEnded(); return; }
      try {
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        const gain = this.ctx.createGain();
        // Volume may exceed 1 for quiet layers (movement steps use
        // AUDIO_MOVE_VOLUME); cap at 3 so a config typo cannot blast.
        gain.gain.value = Math.min(3, Math.max(0, volume * spatial.gain));
        src.connect(gain);
        if (spatial.pan && this.ctx.createStereoPanner) {
          const panner = this.ctx.createStereoPanner();
          panner.pan.value = spatial.pan;
          gain.connect(panner);
          panner.connect(this.master);
        } else {
          gain.connect(this.master);
        }
        this.activeVoices++;
        src.onended = () => {
          this.activeVoices = Math.max(0, this.activeVoices - 1);
          finish();
        };
        // Sequencing delay is anchored at the request time (`now`), so
        // paired layers keep their order and separation even when one
        // buffer was already cached and the other had to load. With
        // `after`, the previous sound's end dominates; add a small gap.
        const offsetMs = Math.max(
          scheduledStartOffsetMs(now, delayMs, performance.now()),
          after ? gapMs : 0,
        );
        src.start(this.ctx.currentTime + offsetMs / 1000);
        console.debug("[audio] playing", filename,
          ruleIndex !== null && ruleIndex >= 0 ? `(rule ${ruleIndex})` : '',
          offsetMs ? `(in ${Math.round(offsetMs)}ms)` : '');
        if (onStart) onStart(buf.duration * 1000 + offsetMs);
      } catch (e) {
        console.warn('[audio] playback failed:', e);
        resolveEnded();
      }
    });
    return { filename, ended };
  }

  /** Play a sound leaf (file name or variant list), picking a variant. */
  playSoundRef(ref, opts = {}) {
    const filename = this.picker.pick(ref, { avoid: opts.avoid || null });
    if (!filename) return false;
    return this.playFile(filename, opts);
  }

  /**
   * Play an entity's configured sound for an event.
   * eventName: 'select' | 'action' | 'damage' | 'destroy'
   * context: { action, target, targetName, terrain } — action is the
   * display name ("Move", "Attack", "Build Village", ...); target is
   * the entity acted on; terrain is the destination terrain for Move.
   * A plain string context is treated as the action name (legacy calls).
   */
  playEntitySfx(entity, eventName, context = {}) {
    const ctx = typeof context === 'string' ? { action: context } : (context || {});
    const { sfx: ref, ruleIndex } = resolveEntitySfx(entity, eventName, ctx, this.rules);
    ctx.ruleIndex = ruleIndex;
    // Select is UI feedback — always audible, never attenuated away.
    if (!ctx.position && eventName !== 'select') {
      ctx.position = cellPosition(entity?.cell, CONFIG.HEX_SIZE);
    }
    return this.playSoundRef(ref, ctx);
  }

  /**
   * Play one movement step for an entity entering a terrain cell.
   * Gated per entity; `final` forces the destination terrain sound when
   * it differs from the last one played. Returns true when played.
   */
  playMovement(entity, terrainName, { final = false, visible = true, position = null } = {}) {
    if (!entity || !visible || !this._enabled()) return false;
    const maxMovement = Number.isFinite(CONFIG.AUDIO_MOVE_MAX_VOICES)
      ? CONFIG.AUDIO_MOVE_MAX_VOICES : 4;
    if (!final && this.activeMovementVoices >= maxMovement) return false;

    const entityId = entity.id || entity.name;
    const now = performance.now();
    this.movementGate.minGapMs = Number.isFinite(CONFIG.AUDIO_MOVE_MIN_GAP_MS)
      ? CONFIG.AUDIO_MOVE_MIN_GAP_MS : 80;
    if (!this.movementGate.shouldPlay(entityId, terrainName, { now, final })) return false;

    const { sfx: ref, ruleIndex } = resolveEntitySfx(entity, 'action', { action: 'Move', terrain: terrainName }, this.rules);
    const filename = this.picker.pick(ref, { avoid: this.movementGate.lastFile(entityId) });
    if (!filename) return false;

    const cached = this.buffers.get(filename);
    this.movementGate.record(entityId, terrainName, filename, {
      now,
      durationMs: cached ? cached.duration * 1000 : 400,
    });
    const moveVolume = Number.isFinite(CONFIG.AUDIO_MOVE_VOLUME)
      ? CONFIG.AUDIO_MOVE_VOLUME : 1.5;
    const played = this.playFile(filename, {
      volume: moveVolume,
      force: final,
      ruleIndex,
      position: position || cellPosition(entity.cell, CONFIG.HEX_SIZE),
      onStart: (durationMs) => {
        this.activeMovementVoices++;
        this.movementGate.record(entityId, terrainName, filename, {
          now: performance.now(),
          durationMs,
        });
      },
      onEnd: () => {
        this.activeMovementVoices = Math.max(0, this.activeMovementVoices - 1);
      },
    });
    if (!played) {
      this.movementGate.clear(entityId);
    } else if (played.ended) {
      // Remember every accepted step's real end (decode + playback),
      // so a sequenced treasure waits on all of them instead of the
      // gate's estimated busyUntil - a slow decode could otherwise
      // let the treasure start before a step it follows. All, not
      // just the latest: an earlier step still decoding can start
      // after a cached final step has already ended.
      let outstanding = this._movementEnded.get(entityId);
      if (!outstanding) {
        outstanding = new Set();
        this._movementEnded.set(entityId, outstanding);
      }
      outstanding.add(played.ended);
      const forget = () => {
        outstanding.delete(played.ended);
        if (!outstanding.size && this._movementEnded.get(entityId) === outstanding) {
          this._movementEnded.delete(entityId);
        }
      };
      played.ended.then(forget, forget);
    }
    return played;
  }

  /**
   * Play an event sound after an entity's move animation ends and its
   * last movement step has finished ringing (treasure pickup). When
   * the entity is not animating, plays after the gate goes idle.
   */
  playEventAfterMove(entity, name, { moving = false, position = null } = {}) {
    const entityId = entity?.id || entity?.name;
    const pos = position || cellPosition(entity?.cell, CONFIG.HEX_SIZE);
    if (moving && entityId) {
      const queue = this._pendingAfterMove.get(entityId) || [];
      queue.push({ name, position: pos });
      this._pendingAfterMove.set(entityId, queue);
      return true;
    }
    return this._playEventWhenMovementIdle(entityId, name, pos);
  }

  _playEventWhenMovementIdle(entityId, name, position) {
    // Wait on every outstanding accepted step's `ended` handle, not
    // an estimated busy-until time: on a cold buffer the estimate
    // assumed 400 ms and a delayed decode let the treasure start
    // before the step. The latest step alone is not enough either -
    // an earlier step still decoding can start after a cached final
    // step ends. No accepted step (gated out / silent) resolves
    // immediately; a step accepted while waiting extends the wait.
    if (!entityId || !this._movementEnded.has(entityId)) {
      return this.playEvent(name, { position });
    }
    waitForOutstandingEnded(() => this._movementEnded.get(entityId))
      .then(() => this.playEvent(name, { position }));
    return true;
  }

  /** Renderer calls this when a move animation ends (or is cancelled). */
  movementEnded(entityId) {
    const queue = this._pendingAfterMove.get(entityId);
    if (!queue) return;
    this._pendingAfterMove.delete(entityId);
    for (const item of queue) {
      this._playEventWhenMovementIdle(entityId, item.name, item.position);
    }
  }

  /** Play a global UI sound from manifest sfx.ui (e.g. 'click', 'turn', 'invalid'). */
  playUi(name, opts) {
    return this.playSoundRef(this.uiSounds[name], opts);
  }

  /** Play a game-event sound from manifest sfx.events (e.g. 'trade', 'treasure'). */
  playEvent(name, opts) {
    return this.playSoundRef(this.eventSounds[name], opts);
  }

  /** Play a diplomacy sound from manifest sfx.diplomacy. */
  playDiplomacy(name, opts) {
    return this.playSoundRef(this.diplomacySounds[name], opts);
  }

  /** Preload a list of file names so first plays have no fetch lag. */
  preload(filenames) {
    for (const f of filenames || []) {
      if (soundVariants(f).length) this._loadBuffer(f);
    }
  }
}

export const audio = new AudioManager();
