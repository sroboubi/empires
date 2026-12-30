import { camelToTitle, calculateAttackMultiplier, showToast, displayNum } from './utils.js';
import { HexGrid } from './hexGrid.js';
import { spawnDamageText, spawnParticleBurst, queueEntityMoveAnimation } from './renderer.js';
import { audio } from './audio.js';
import { actorCueVisibility } from './audioResolver.js';
import { applyResourceYieldBonus, checkTreasurePickup } from './resources.js';
import { CONFIG } from './config.js';

/**
 * Entity - Single statically loaded, data-driven class for all game entities
 * (units, stationary constructs, buildings, etc.).
 *
 * Behavior is determined by data attributes:
 * - isConstruct: true if it has no movement object in its definition
 * - Move / Face Direction actions: added if movement is defined
 * - Attack action: added if positive damage is defined
 * - Repair action: added if repairables is defined
 * - Build actions: added for each entry in buildables
 * - Self Destruct action: added for every player-owned entity, so the
 *   owner can stop paying its maintenance (0 AP, 1 order)
 */
export default class Entity {
  /**
   * @param {Object} entityData - Static metadata from definitions/entities.json
   * @param {Player|null} ownerPlayer - Owning Player instance
   * @param {GameState} gameState - GameState reference
   * @param {Object} [cell] - The hex cell object this entity stands on
   * @param {Object} [initialState] - Optional state override (e.g. deserialization)
   */
  constructor(entityData, ownerPlayer, gameState, cell = null, initialState = null) {
    // L10: deep-clone the manifest entry — a shallow spread shared nested
    // objects (damage, armor, movement, spawnCost, score) across every
    // entity of the type, so mutating one would mutate all of them.
    this.data = structuredClone(entityData || {});
    this.owner = ownerPlayer || null;
    this.gameState = gameState;
    this.cell = cell;
    this.q = cell ? cell.q : (initialState ? initialState.q : 0);
    this.r = cell ? cell.r : (initialState ? initialState.r : 0);

    // Counter-based IDs (<name>_<owner>_<n>) so LLMs get short, readable
    // identifiers. A supplied id (load/replay) is kept as-is and consumes
    // nothing; a fresh entity increments its owner's counter, or the
    // gameState unowned counter when it has no owner. No counter holder
    // (bare test harness) falls back to the old random suffix.
    if (initialState && initialState.id) {
      this.id = initialState.id;
    } else if (this.owner) {
      this.owner.entityCounter = (this.owner.entityCounter ?? 0) + 1;
      this.id = `${this.data.name || 'entity'}_${this.owner.id}_${this.owner.entityCounter}`;
    } else if (this.gameState) {
      this.gameState.unownedEntityCounter = (this.gameState.unownedEntityCounter ?? 0) + 1;
      this.id = `${this.data.name || 'entity'}_neutral_${this.gameState.unownedEntityCounter}`;
    } else {
      this.id = `${this.data.name || 'entity'}_neutral_${Math.random().toString(36).substr(2, 9)}`;
    }
    this.name = this.data.name || 'entity';
    this.age = 0; // turns

    // Dynamic state via JS spread notation: defaults -> entityData -> initialState
    // Uses the cloned this.data so nested objects aren't shared with the manifest.
    this.state = {
      ...this.getDefaults(),
      ...this.data,
      ...(initialState || {})
    };

    // JSON cannot represent Infinity: a save round-trip turns the water
    // scales (1e1000 in the manifest, i.e. Infinity) into null, and null
    // made getMovementCost return 0 — loaded units could walk on water.
    // Restore Infinity here so every consumer (getMovementCost, aiHelper)
    // sees the real value. This also heals saves already written with null.
    // data.movement and state.movement may be the same object (fresh
    // entity) or different ones (loaded: state comes from initialState),
    // so normalize both.
    for (const tcs of [this.data.movement?.terrainCostScale, this.state.movement?.terrainCostScale]) {
      if (!tcs) continue;
      for (const k of Object.keys(tcs)) if (tcs[k] === null) tcs[k] = Infinity;
    }

    // Actions list defined on Entity instance
    this.actions = [];
    this.setupActions();

    // Visible cells set tracked by entity
    this.visibleCells = new Set();

    // Initial vision update
    if (this.gameState && this.gameState.hexGrid) {
      this.updateVisibility();
    }
  }

  /**
   * Class level default attributes overrideable by manifest and initialState via spread.
   * @returns {Object}
   */
  getDefaults() {
    return {
      health: 100,
      maxHealth: 100,
      active: true,
      maxActionPoints: 0,
      actionPoints: 0,
      facing: 'E',
      sightRange: 2,
      zoneOfControlRadius: 0,
      rotationOffset: 0,
      armor: {},
      maintenance: {},
      spawnCost: {},
      yields: {},
      attackCostScale: 1.0,
      damage: { value: 0, type: 'blunt' },
      range: null,
      battleExhaustion: 1,
    };
  }

  get health() {
    return this.state.health;
  }

  set health(val) {
    this.state.health = val;
  }

  get maxHealth() {
    return this.state.maxHealth || 100;
  }

  get active() {
    return this.state.active !== false;
  }

  set active(val) {
    this.state.active = !!val;
  }

  get actionPoints() {
    return this.state.actionPoints;
  }

  set actionPoints(val) {
    this.state.actionPoints = val;
  }

  get maxActionPoints() {
    return this.state.maxActionPoints;
  }

  get facing() {
    return this.state.facing || 'E';
  }

  set facing(val) {
    this.state.facing = val;
  }

  get sightRange() {
    return this.state.sightRange !== undefined ? this.state.sightRange : 2;
  }

  // Zone of Control radius (Phase 24): cells within this distance of the
  // entity are controlled by it. Defaults to 0 (no ZoC); set per entity
  // definition (e.g. swordsman and knight have radius 1).
  get zoneOfControlRadius() {
    return this.state.zoneOfControlRadius ?? this.data.zoneOfControlRadius ?? 0;
  }

  get armor() {
    return this.state.armor || {};
  }

  get rotationOffset() {
    return this.state.rotationOffset || 0;
  }

  get attackCostScale() {
    return this.state.attackCostScale !== undefined ? this.state.attackCostScale : 1.0;
  }

  get damage() {
    return this.state.damage || { value: 0, type: 'blunt' };
  }

  get range() {
    return this.state.range || null;
  }

  /**
   * Data-driven construct property:
   * isConstruct if it can't move (has no movement object in the entity definition).
   * @returns {boolean}
   */
  get isConstruct() {
    return !this.state.movement;
  }

  /**
   * Returns the entity's per-terrain movement cost scale map, or null if none.
   * e.g. { Desert: 1.5, Tundra: 0.8, ShallowWater: 1e1000 }
   * @returns {Object|null}
   */
  get terrainCostScale() {
    return this.state.movement?.terrainCostScale;
  }

  /**
   * Returns object e.g. {food: 2, wood: 3} with maintenance cost deducted on each step().
   * Leader twist (Phase 25): the owner's maintenanceCost multiplier for
   * this entity type scales each resource (default 1).
   * @returns {Object}
   */
  getCostToMaintain() {
    // Leader twists (Phase 25): the owner's Player function. Ownerless
    // entities (barbarians) pay the manifest cost.
    return this.owner ? this.owner.getMaintenanceCost(this.name) : { ...(this.state.maintenance || {}) };
  }

  /**
   * Returns object e.g. {food: 20, gold: 10} with cost to create the entity.
   * Leader twist (Phase 25): the owner's spawnCost multiplier for this
   * entity type scales each resource (default 1). This is the cost the
   * owner actually pays; the Build action applies the same multiplier to
   * the target's manifest cost.
   * @returns {Object}
   */
  getCostToSpawn() {
    // Leader twists (Phase 25): the owner's Player function. Ownerless
    // entities pay the manifest cost.
    return this.owner ? this.owner.getSpawnCost(this.name) : { ...(this.state.spawnCost || {}) };
  }

  /**
   * Orders consumed per action.
   * @returns {number}
   */
  getOrdersRequired() {
    return 1;
  }

  get baseYields() {
    return { ...(this.state.yields || {}) };
  }

  get yields() {
    // Leader twist (Phase 25): the owner's Player function gives the
    // twist-adjusted base yields; the natural-resource bonus for the cell
    // is layered on top by the engine (both are plain multiplications, so
    // the order does not matter). Ownerless entities use the manifest base.
    const base = this.owner ? this.owner.getYields(this.name) : this.baseYields;
    return applyResourceYieldBonus(this, base, this.gameState);
  }

  /** Owner-adjusted AP cost factor for this entity's attack. */
  getAttackCost() {
    return this.owner ? this.owner.getAttackCost(this.name) : (this.attackCostScale ?? 1);
  }

  /** Owner-adjusted attack value for this entity (visible entity info). */
  getAttackValue(conditions = {}) {
    return this.owner
      ? this.owner.getAttackValue(this.name, conditions)
      : { value: this.damage?.value ?? 0, type: this.damage?.type ?? 'blunt' };
  }

  /** Owner-adjusted armor map for this entity (visible entity info). */
  getArmorValue(conditions = {}) {
    return this.owner ? this.owner.getArmorValue(this.name, conditions) : { ...(this.armor || {}) };
  }

  /**
   * Checks whether the entity can afford an action, including orders.
   * @param {number} [apCost=0] - Action points required; skipped when entity has no AP.
   * @returns {{possible: boolean, reason?: string, ordersRequired?: number}}
   */
  checkActionAffordability(apCost = 0) {
    if (apCost > 0 && this.state.actionPoints !== undefined) {
      const currentAP = this.state.actionPoints;
      if (currentAP < apCost) {
        return { possible: false, reason: `Insufficient Action Points (${displayNum(currentAP)}/${displayNum(apCost)} AP required).` };
      }
    }

    const ordersRequired = this.getOrdersRequired();
    if (!this.owner) {
      return { possible: true, ordersRequired: 0 };
    }
    if (!this.owner.hasOrders(ordersRequired)) {
      return { possible: false, reason: `Insufficient Orders (${displayNum(this.owner.orders)}/${displayNum(ordersRequired)} required).` };
    }

    return { possible: true, ordersRequired };
  }

  /**
   * Spends action points and orders for a completed action.
   * @param {number} [apCost=0]
   * @param {number} [ordersRequired=1]
   */
  spendActionCost(apCost = 0, ordersRequired = 1) {
    if (apCost > 0 && this.state.actionPoints !== undefined) {
      this.state.actionPoints -= apCost;
    }
    if (ordersRequired > 0 && this.owner) {
      this.owner.consumeOrders(ordersRequired);
    }
    // Any entity action can change entity positions/health/occupancy. Bump
    // the game-state generation so AI proxy views invalidate at the action
    // boundary (includes human and AI actions).
    if (this.gameState) {
      this.gameState.stateVersion = (this.gameState.stateVersion || 0) + 1;
    }
  }

  /**
   * Whether this entity can be SPAWNED on a given terrain or cell.
   * Spawn-only (Phase 24) — movement must use movement cost
   * (getMovementCost), not this. 
   * @param {Object} target - Cell object or Terrain object
   * @returns {boolean}
   */
  canSpawnOn(target) {
    if (!target) return false;
    const terrain = target.terrain ? target.terrain : target;
    if (!terrain) return false;
    // if no conditions defined, can be placed anywhere
    if (!this.state.spawnConditions?.terrain) return true;
    return this.state.spawnConditions.terrain.some(t => t.toLowerCase() === terrain.name?.toLowerCase());
  }

  /**
   * Resolves a caller-supplied cell against the real grid. AIs (and the UI)
   * pass cell objects around; the engine must not trust them — a fabricated
   * cell could carry fake terrain, and a stale one could point off-grid.
   * Returns the real grid cell, or null if there is none.
   */
  _resolveCell(cell) {
    if (!cell || typeof cell.q !== 'number' || typeof cell.r !== 'number') return null;
    return this.gameState?.hexGrid?.getCell(cell.q, cell.r) ?? null;
  }

  /**
   * Validates a target entity for Attack/Repair: it must be alive and a
   * member of the live gameState.entities list (not destroyed, not stale,
   * not fabricated).
   */
  _isLiveTarget(target) {
    return !!target && !target.destroyed && (this.gameState?.entities?.includes(target) ?? false);
  }

  /**
   * Gets the movement cost for a given cell. This is an own-entity
   * calculation; the AI interface hides it on foreign/ownerless entities.
   * @param {Object} target - Cell object or Terrain object
   * @returns {number}
   */
  getMovementCost(target) {
    if (!target || this.isConstruct) return Infinity;
    // Visibility (Shahin, 2026-11-09): a cell the owner cannot currently
    // see is impassable — you can't move where you can't see. Visible
    // implies explored, and unexplored implies invisible, so this subsumes
    // the old fog (unexplored) check. Only cells carry coordinates — a
    // terrain argument (e.g. the minEdge sampling in movementCostTo, or
    // canSpawnOn) skips the check and just returns its cost. Ownerless
    // entities (barbarians) pass vacuously.
    if (typeof target.q === 'number' && typeof target.r === 'number') {
      const owner = this.owner;
      if (owner && typeof owner.isVisible === 'function' && !owner.isVisible(target.q, target.r)) return Infinity;
    }
    const terrain = target.terrain ? target.terrain : target;
    let scale = (this.terrainCostScale && terrain.name in this.terrainCostScale) ? this.terrainCostScale[terrain.name] : 1;
    // A null scale is a JSON-corrupted Infinity (see constructor): fail
    // closed — impassable, never free (null would multiply to a cost of 0).
    if (scale === null) scale = Infinity;
    // Leader twist (Phase 25): the owner's movementCostMultiplier for this
    // terrain scales the cost. Ownerless entities (barbarians) get 1.
    const moveMult = this.owner ? this.owner.getMovementCostMultiplier(terrain.name) : 1;
    return (terrain.movementCost || 1) * scale * moveMult;
  }

  /**
   * Calculates visible cells from current cell and updates owner's visibility list.
   */
  updateVisibility() {
    this.visibleCells.clear();
    const currentCell = this.cell || (this.gameState && this.gameState.hexGrid ? this.gameState.hexGrid.getCell(this.q, this.r) : null);

    if (currentCell && this.gameState && this.gameState.hexGrid) {
      const visList = this.gameState.hexGrid.visibleCells(currentCell, this.sightRange);
      visList.forEach(c => this.visibleCells.add(`${c.q},${c.r}`));
    }

    if (this.owner) {
      this.owner.updateVisibility(this.gameState);
    }
  }

  /**
   * Lifecycle Hook called at turn start / game loop step.
   * Split into phases so Player.step() can run them as passes: yields from
   * all entities first (a building's yield can cover a unit's upkeep),
   * then upkeep, then age/regen/AP. A single interleaved pass starved
   * units that spawn before their producers (M3).
   */
  step() {
    this.collectYield();
    this.payUpkeep();
    this.finishStep();
  }

  /**
   * Whether this entity yields this turn: active and healthy enough.
   * The 95% health threshold lives here, not as a magic number at each
   * call site (Shahin, 2026-11-05).
   */
  canYield() {
    return this.active && this.health > this.maxHealth * 0.95;
  }

  /** Yields from this entity, based on last turn's active state. */
  collectYield() {
    // only give yields if not damaged
    if (this.canYield() && this.owner && this.baseYields) {
      this.owner.addResources(this.yields);
    }
  }

  /** Deducts maintenance costs. Sets active to false if resources not met. */
  payUpkeep() {
    const cost = this.getCostToMaintain();
    const hasCost = Object.keys(cost).length > 0;

    if (hasCost && this.owner) {
      if (this.owner.hasResources(cost)) {
        this.owner.consumeResources(cost);
        this.active = true;
      } else {
        console.debug(this.owner.name, this.id, "Insufficient resources to maintain entity.", this.owner.resources, cost);
        this.active = false;
        this.owner.addHistoryEntry(this.gameState.currentRound, {
          category: 'inactivated',
          details: `${this.name} at (${this.q}, ${this.r}) inactivated due to lack of resources to maintain`,
          extra: {
            entityName: this.name,
            entityId: this.id,
            resources: { ...this.owner.resources },
            cost: cost
          }
        });
      }
    } else {
      this.active = true;
    }
  }

  /** Age, regen from unused AP, AP refill, battle-exhaustion reset. */
  finishStep() {
    this.age++;

    if (this.active) {
      const unusedAP = Math.max(0, this.state.actionPoints);
      if (unusedAP > 0 && this.state.healthRegenScale > 0) {
        this.health = Math.min(this.maxHealth, this.health + this.state.healthRegenScale * unusedAP);
      }
      this.state.actionPoints = this.maxActionPoints;
    }

    this.state.battleExhaustion = 1;
  }

  /**
   * Destroys the entity and cleans up all references.
   */
  destroy(silent = false, { delayMs = 0, after = null } = {}) {
    this.destroyed = true;
    // M7: only play the destroy sound if a human can see the cell — the
    // old code played combat/build/destroy SFX for fog-hidden actions,
    // leaking that something happened out of sight. SHOW_ALL means the
    // watcher sees everything, so sound is fine there too.
    if (!silent && (CONFIG.SHOW_ALL || this.gameState?.isVisibleToHuman(this.cell))) {
      audio.playEntitySfx(this, 'destroy', { delayMs, after });
    }
    this.visibleCells.clear();
    if (this.owner && this.gameState) {
      this.owner.updateVisibility(this.gameState);
    }
    if (this.gameState) {
      this.gameState.removeEntity(this.id);
    }
  }

  /**
   * Processes incoming damage to this entity.
   * @param {Object|number} damage - Damage payload { value, type } or raw amount
   * @param {Entity} [attacker] - Attacking entity reference
   * @returns {Object} { damageDealt, destroyed }
   */
  receiveDamage(damage, attacker = null, { soundAfter = null } = {}) {
    let rawValue = 0;
    let damageType = 'blunt';

    if (typeof damage === 'number') {
      rawValue = damage;
    } else if (damage && typeof damage === 'object') {
      rawValue = damage.value || 0;
      damageType = damage.type || 'blunt';
    }

    // if lifeFraction is set, apply additional damage as a fraction of current health
    if (damage.lifeFraction) {
      rawValue += this.health * damage.lifeFraction;
    }

    // Leader twists (Phase 25): the defender's armor for this damage type,
    // from the owning player's getArmorValue (terrain multiplier included
    // when the defender's terrain is known). Ownerless entities use the
    // manifest armor.
    const armorMap = this.owner ? this.owner.getArmorValue(this.name, { terrainType: this.cell?.terrain?.name }) : null;
    const armor = armorMap ? (armorMap[damageType] ?? 1) : (this.armor[damageType] || 1);
    let effectiveDamage = rawValue / armor;

    // Round to 1 decimal place for clean stats
    effectiveDamage = Math.round(effectiveDamage * 10) / 10;

    this.state.health -= effectiveDamage;

    const wasDestroyed = this.state.health <= 0;

    // Add history entry for damage received
    if (this.owner && this.gameState) {
      const attackerName = attacker ? attacker.name : 'Unknown';
      const attackerId = attacker ? attacker.id : null;
      this.owner.addHistoryEntry(this.gameState.currentRound, {
        category: 'damaged',
        details: `${this.name} at (${this.q}, ${this.r}) received ${effectiveDamage} ${damageType} damage from ${attackerName}${wasDestroyed ? ' (DESTROYED)' : ''}`,
        extra: {
          entityName: this.name,
          entityId: this.id,
          damage: effectiveDamage,
          damageType: damageType,
          attackerName: attackerName,
          attackerId: attackerId,
          destroyed: wasDestroyed
        }
      });
    }

    if (wasDestroyed) {
      this.destroy(false, { after: soundAfter });
    } else if (effectiveDamage > 0) {
      // M7: gate on human visibility (see destroy()).
      if (CONFIG.SHOW_ALL || this.gameState?.isVisibleToHuman(this.cell)) {
        audio.playEntitySfx(this, 'damage', { after: soundAfter });
      }
    }

    const { x, z } = HexGrid.axialToPixel(this.cell.q, this.cell.r);
    spawnDamageText(x, this.cell.terrain.height, z, effectiveDamage);
    spawnParticleBurst(x, this.cell.terrain.height, z, 0xff3300);

    return { damageDealt: effectiveDamage, destroyed: wasDestroyed };
  }

  /**
   * Returns list of available action objects for this entity.
   * Parameterless — returns this.actions array defined on Entity.
   * @returns {Array<Object>} List of candidate action objects
   */
  getActions() {
    return this.actions;
  }

  /**
   * Sets up data-driven actions on this entity based on its definition:
   * - Move and Face Direction actions if movement is defined
   * - Attack action if positive damage value is defined
   * - Repair action if repairables array is present
   * - Build actions if buildables array is present
   * - Self Destruct action for every player-owned entity
   */
  setupActions() {
    const hasMovement = !!(this.state.movement || this.data.movement);
    const hasDamage = this.damage && typeof this.damage.value === 'number' && this.damage.value > 0;

    // 1. Move Action (if movement is defined)
    if (hasMovement) {
      this.actions.push({
        name: "Move",
        description: "Move unit to target hex cell.",
        canDo: (cell, entity) => {
          if (!this.active) return { possible: false, reason: "Unit is inactive (maintenance unpaid)." };
          if (!cell) return { possible: false, reason: "No target cell selected." };
          // Engine-side validation: resolve against the real grid and check
          // occupancy ourselves — never trust the caller's cell/entity args.
          const realCell = this._resolveCell(cell);
          if (!realCell) return { possible: false, reason: "Target cell does not exist." };
          // Visibility enforcement (Shahin, 2026-11-09): the target must be
          // visible to the unit's owner — you can't move where you can't
          // see. Checked first, before occupancy / terrain / path / cost,
          // so a canDo probe on an invisible cell reveals nothing about
          // it — not even whether an enemy is there (an invisible cell is
          // blocked by invisibility regardless of enemy presence, which
          // closes the ZoC/occupancy reason leak). Visible implies
          // explored, so this subsumes the old unexplored check.
          // Ownerless entities (barbarians) pass vacuously: "visible" is
          // meaningless without an owner.
          const owner = this.owner;
          const isVisibleToOwner = (c) => !owner || typeof owner.isVisible !== 'function' || owner.isVisible(c.q, c.r);
          if (!isVisibleToOwner(realCell)) return { possible: false, reason: "Target cell is not visible." };
          const occupant = this.gameState?.getEntityAt?.(realCell.q, realCell.r);
          if (occupant && occupant !== this) return { possible: false, reason: "Target cell is occupied." };

          // The pathfinder routes around invisible cells: getMovementCost
          // returns Infinity for cells the owner cannot see, so this finds
          // the cheapest visible path, or null if none exists.
          const pathRes = this.gameState && this.gameState.hexGrid ? this.gameState.hexGrid.movementCostTo(this.cell, realCell, this.getMovementCost.bind(this)) : null;
          if (!pathRes) return { possible: false, reason: "No valid path to target cell." };

          // Zone of Control (Phase 24): a move cannot pass through or into
          // a cell occupied by an enemy, and cannot pass THROUGH (but can
          // move INTO) a cell controlled by an enemy. Same owner — including
          // two ownerless entities (null === null) — does not block.
          // Checked after the path is computed and before revealing a cost,
          // so a blocked move returns possible:false with no cost.
          const zocMap = this.gameState?.zoneControlMap;
          if (zocMap) {
            const myOwnerId = this.ownerId ?? this.owner?.id ?? null;
            const isSameOwner = (other) => {
              if (!other) return true;
              const otherOwnerId = other.ownerId ?? other.owner?.id ?? null;
              return myOwnerId === otherOwnerId;
            };
            const path = pathRes.path;
            for (let i = 1; i < path.length; i++) {
              const pathCell = path[i];
              const isLast = (i === path.length - 1);
              const entry = zocMap.get(`${pathCell.q},${pathCell.r}`);
              if (!entry) continue;
              // Occupied: block if any occupier is an enemy. Applies to
              // every path cell including the last — cannot move into an
              // occupied cell.
              if (entry.occupiedBy && entry.occupiedBy.length > 0) {
                for (const id of entry.occupiedBy) {
                  const e = this.gameState.getEntityById(id);
                  if (e && !isSameOwner(e)) return { possible: false, reason: "Path is blocked by an enemy unit." };
                }
              }
              // Controlled (not the last cell): block if any controller is
              // an enemy. Moving INTO a controlled cell is allowed.
              if (!isLast && entry.controlledBy && entry.controlledBy.length > 0) {
                for (const id of entry.controlledBy) {
                  const e = this.gameState.getEntityById(id);
                  if (e && !isSameOwner(e)) return { possible: false, reason: "Path crosses an enemy zone of control." };
                }
              }
            }
          }

          const cost = pathRes.cost;
          const affordability = this.checkActionAffordability(cost);
          if (!affordability.possible) {
            return affordability;
          }

          return {
            possible: true,
            reason: `Move to (${realCell.q}, ${realCell.r}) for ${displayNum(cost)} AP and 1 order.`,
            cost: cost,
            ordersRequired: affordability.ordersRequired,
            path: pathRes.path
          };
        },
        do: (cell, entity) => {
          const actionObj = this.actions.find(a => a.name === "Move");
          const check = actionObj.canDo(cell, entity);
          if (!check.possible) return false;
          // Use the real grid cell, not the caller's object.
          cell = this._resolveCell(cell);
          if (!cell) return false;

          const oldCell = this.cell;
          const oldQ = this.q;
          const oldR = this.r;

          // Whether this move is observable to a human (starting or ending
          // cell visible). Captured before vision updates so a unit moving
          // out of sight still animates the visible part of its move.
          const startVisible = !!(this.gameState && oldCell && this.gameState.isVisibleToHuman?.(oldCell));
          const endVisible = !!(this.gameState && this.gameState.isVisibleToHuman?.(cell));
          // Per-cell movement cost drives the animation duration (mountains
          // take longer than grassland, leader/terrain modifiers included).
          const pathCellCosts = Array.isArray(check.path)
            ? check.path.slice(1).map(c => this.getMovementCost(c))
            : [];

          if (this.gameState && this.gameState.hexGrid) {
            const dirInfo = this.gameState.hexGrid.directionTo(this, cell);
            this.facing = dirInfo.fromSource;
          }

          this.spendActionCost(check.cost, check.ordersRequired);
          this.cell = cell;
          this.q = cell.q;
          this.r = cell.r;

          // Zone of Control (Phase 24): refresh the occupancy/control map
          // for the new position.
          if (this.gameState) this.gameState.updateZoneControl(this);

          // Update entity vision & player visibility on move
          this.updateVisibility();

          // Animate the unit walking the path. The renderer spawns the mesh
          // at the path start if needed, then walks it through each cell.
          let moveAnimating = false;
          if (this.gameState && check.path && check.path.length > 1) {
            moveAnimating = queueEntityMoveAnimation(this, check.path, pathCellCosts, startVisible, endVisible);
          }

          // Collect treasure if the destination cell holds one. The
          // sound waits for the walk to finish and the last step to
          // ring out, instead of overlapping the movement sounds.
          const pickup = checkTreasurePickup(this);
          if (pickup && pickup.rewarded && this.owner && !this.owner.isAI) {
            audio.playEventAfterMove(this, 'treasure', { moving: moveAnimating });
            const rewards = Object.entries(pickup.granted || {}).map(([t, q]) => `+${q} ${t}`).join(', ');
            showToast(`${this.name} discovered ${pickup.treasureName} (${rewards})`, false, 5000);
          }

          // Add history entry for move action
          if (this.owner && this.gameState) {
            this.owner.addHistoryEntry(this.gameState.currentRound, {
              category: 'action',
              details: `${this.name} moved from (${oldQ}, ${oldR}) to (${cell.q}, ${cell.r})`,
              extra: {
                entityName: this.name,
                entityId: this.id,
                actionName: 'Move',
                fromCell: { q: oldQ, r: oldR },
                toCell: { q: cell.q, r: cell.r },
                apCost: check.cost,
                ordersCost: check.ordersRequired,
                pathLength: check.path ? check.path.length - 1 : 0
              }
            });
          }

          return true;
        }
      });

      // 2. Face Direction Action (Costs AP equal to half movement cost of current cell)
      this.actions.push({
        name: "Face Direction",
        description: "Rotate unit facing direction towards selected hex.",
        canDo: (cell, entity) => {
          if (!this.active) return { possible: false, reason: "Unit is inactive." };
          if (!cell) return { possible: false, reason: "No target cell selected." };
          // L2: half the movement cost, as the spec says — no ceil. AP is
          // fractional elsewhere (logs show 0.7 AP), so 0.5 is fine.
          const cost = this.getMovementCost(this.cell) / 2;
          const affordability = this.checkActionAffordability(cost);
          if (!affordability.possible) {
            return affordability;
          }

          const dirToTarget = this.gameState && this.gameState.hexGrid ? this.gameState.hexGrid.directionTo(this, cell).fromSource : 'E';
          return {
            possible: true,
            reason: `Face direction ${dirToTarget} costing ${displayNum(cost)} AP and 1 order`,
            cost: cost,
            ordersRequired: affordability.ordersRequired,
            facingDir: dirToTarget
          };
        },
        do: (cell, entity) => {
          const actionObj = this.actions.find(a => a.name === "Face Direction");
          const check = actionObj.canDo(cell, entity);
          if (!check.possible) return false;

          const oldFacing = this.facing;
          this.spendActionCost(check.cost, check.ordersRequired);
          this.facing = check.facingDir;

          // Add history entry for face action
          if (this.owner && this.gameState) {
            this.owner.addHistoryEntry(this.gameState.currentRound, {
              category: 'action',
              details: `${this.name} at (${this.q}, ${this.r}) faced direction ${check.facingDir} (was ${oldFacing})`,
              extra: {
                entityName: this.name,
                entityId: this.id,
                actionName: 'Face Direction',
                oldFacing: oldFacing,
                newFacing: check.facingDir,
                apCost: check.cost,
                ordersCost: check.ordersRequired
              }
            });
          }

          return true;
        }
      });
    }

    // 3. Attack Action (if damage is defined and positive)
    if (hasDamage) {
      this.actions.push({
        name: "Attack",
        description: "Attack target enemy entity.",
        canDo: (cell, entity) => {
          if (!this.active) return { possible: false, reason: "Unit is inactive (maintenance unpaid)." };
          if (!entity) return { possible: false, reason: "No target entity specified." };
          if (!this._isLiveTarget(entity)) return { possible: false, reason: "Target is destroyed or no longer in the game." };
          if (!CONFIG.FRIENDLY_FIRE && entity.owner && this.owner && entity.owner.id === this.owner.id) {
            return { possible: false, reason: "Cannot attack friendly entities." };
          }

          // Range is measured from the target's actual cell, never from a
          // caller-supplied cell — a passed cell could be anywhere.
          const targetCell = entity.cell;
          const dist = HexGrid.distance(this, targetCell);
          let cost = 0;

          // Ranged vs Melee evaluation
          // Leader twist (Phase 25): the attacker's adjusted attack-cost
          // scale, from the owning player's getAttackCost. Ownerless
          // attackers (barbarians) use the manifest scale.
          const attackCostScale = this.getAttackCost();
          if (this.range && typeof this.range === 'object') {
            const minD = this.range.minCells || 1;
            const maxD = this.range.maxCells || 1;
            if (dist < minD || dist > maxD) {
              return { possible: false, reason: `Target out of range (${dist} cells away, range ${minD}-${maxD}).` };
            }

            if (this.gameState && this.gameState.hexGrid) {
              const sight = this.gameState.hexGrid.getSightAndTrajectory(this, targetCell);
              const isTrajectoryValid = sight.visible || (sight.maxObstructionDelta < (this.range.arcHeight || 0));
              if (!isTrajectoryValid) {
                return { possible: false, reason: "Ranged trajectory blocked by terrain height." };
              }
            }
            cost = Math.ceil(attackCostScale * this.state.battleExhaustion * dist);
          } else {
            // Melee attack
            const pathRes = this.gameState && this.gameState.hexGrid ? this.gameState.hexGrid.movementCostTo(this.cell, targetCell, this.getMovementCost.bind(this)) : null;
            if (!pathRes) {
              return { possible: false, reason: "No valid path to target for melee attack." };
            } else if (pathRes.path.length > 2) {
              return { possible: false, reason: "Can only melee attack adjacent targets." };
            }
            cost = Math.ceil(attackCostScale * this.state.battleExhaustion * pathRes.cost);
          }

          const affordability = this.checkActionAffordability(cost);
          if (!affordability.possible) {
            return affordability;
          }

          const multiplier = calculateAttackMultiplier(this.gameState, this.cell, this.damage.elevationAdjustment, entity, this);
          // The player twists (damage type, damageVs, terrain) are inside
          // the multiplier's total — calculateAttackMultiplier gets them
          // from the attacking player's getAttackValue, so the AI sees the
          // same number when it calls it through the helper.
          const rawDamage = this.damage.value * multiplier.total;
          const lifeFractionStr = this.damage.lifeFraction ? ` + ${this.damage.lifeFraction} of current health` : '';

          return {
            possible: true,
            reason: `Attack ${entity.name.toUpperCase()} for ~${displayNum(rawDamage)} dmg (${displayNum(multiplier.direction)}x dir, ${displayNum(multiplier.elevation)}x elev)${lifeFractionStr} costing ${displayNum(cost)} AP and 1 order.`,
            cost: cost,
            ordersRequired: affordability.ordersRequired,
            multiplier: multiplier.direction,
            elevationFactor: multiplier.elevation,
            rawDamage: rawDamage
          };
        },
        do: (cell, entity) => {
          const actionObj = this.actions.find(a => a.name === "Attack");
          const check = actionObj.canDo(cell, entity);
          if (!check.possible) return false;

          // Update attacker facing towards target (target's real cell)
          if (this.gameState && this.gameState.hexGrid) {
            const dirToTarget = this.gameState.hexGrid.directionTo(this, entity.cell);
            this.facing = dirToTarget.fromSource;
          }

          this.spendActionCost(check.cost, check.ordersRequired);
          // Sequenced combat audio: the attacker's sound (bow draw,
          // sword swing) plays first, the target's damage/destroy
          // impact layer sequences after it ends. Playing
          // the attack sound here — not in the UI after do() returns —
          // is what guarantees the order (receiveDamage used to fire
          // the impact synchronously, before the caller played the
          // attack sound, so impacts were heard before the draw), and
          // it covers AI/barbarian attacks as well as human ones.
          // Fog-gated on the endpoint the cue describes: the clip
          // names the attacker (and, via target rules, the target)
          // and is positioned at the attacker, so a hidden attacker
          // stays silent - the visible target's damage cue below is
          // the feedback - and a hidden target never shapes the
          // choice (generic attacker cue instead).
          const attackCue = actorCueVisibility({
            showAll: CONFIG.SHOW_ALL,
            actorVisible: this.gameState?.isVisibleToHuman(this.cell),
            otherVisible: this.gameState?.isVisibleToHuman(entity.cell),
          });
          let attackSound = null;
          if (attackCue.play) {
            attackSound = audio.playEntitySfx(this, 'action', {
              action: 'Attack',
              target: attackCue.includeOther ? entity : null,
            });
          }
          const targetHealthBefore = entity.health;
          // Impact/damage/fatal sequences after the attack sound ends
          // (its `ended` promise), never overlapping it.
          entity.receiveDamage({ ...this.damage, value: check.rawDamage }, this, { soundAfter: attackSound?.ended || null });
          const actualDamage = targetHealthBefore - entity.health;
          this.state.battleExhaustion++;

          // Add history entry for attack action
          if (this.owner && this.gameState) {
            this.owner.addHistoryEntry(this.gameState.currentRound, {
              category: 'action',
              details: `${this.name} at (${this.q}, ${this.r}) attacked ${entity.name} for ${actualDamage.toFixed(1)} ${this.damage.type} damage`,
              extra: {
                entityName: this.name,
                entityId: this.id,
                actionName: 'Attack',
                targetEntityName: entity.name,
                targetEntityId: entity.id,
                damageDealt: actualDamage,
                damageType: this.damage.type,
                apCost: check.cost,
                ordersCost: check.ordersRequired,
                multiplier: check.multiplier,
                elevationFactor: check.elevationFactor,
                targetDestroyed: entity.destroyed
              }
            });
          }

          return true;
        }
      });
    }

    // 4. Repair Action (if repairables is defined)
    if (this.state.repairables && this.state.repairables.length > 0) {
      this.actions.push({
        name: "Repair",
        description: "Repair an adjacent entity, consuming all AP to restore HP.",
        canDo: (cell, target) => {
          if (!target) return { possible: false, reason: "No target to repair." };
          if (!this._isLiveTarget(target)) return { possible: false, reason: "Target is destroyed or no longer in the game." };
          // Repair anything (own, ally, even enemy) — intentional design,
          // not a bug. Hark flagged it as L1; Shahin confirmed 2026-11-05
          // the unrestricted repair is intended.
          if (!this.active) return { possible: false, reason: "Entity is inactive." };
          if (this.actionPoints <= 0) return { possible: false, reason: "Entity has no Action Points left." };
          if (!this.state.repairables.some(r => r.toLowerCase() === target.name.toLowerCase())) return { possible: false, reason: "Target is not repairable by this entity." };
          if (target.health >= target.maxHealth) return { possible: false, reason: "Target is already at full health." };
          // Distance from the target's actual cell, never a caller-supplied cell.
          const dist = HexGrid.distance(this, target.cell);
          if (dist !== 1) return { possible: false, reason: "Target must be adjacent (1 cell away)." };
          const cost = this.actionPoints;
          const affordability = this.checkActionAffordability(cost);
          if (!affordability.possible) return affordability;
          const healAmount = (this.state.repairAmountPerAp || 1) * cost;
          return {
            possible: true,
            reason: `Repair ${target.name.toUpperCase()} for +${healAmount} HP consuming all ${cost} AP and 1 order.`,
            cost: cost,
            ordersRequired: affordability.ordersRequired,
            healAmount: healAmount
          };
        },
        do: (cell, target) => {
          const actionObj = this.actions.find(a => a.name === "Repair");
          const check = actionObj.canDo(cell, target);
          if (!check.possible) return false;
          this.spendActionCost(check.cost, check.ordersRequired);
          const oldHealth = target.health;
          target.health = Math.min(target.maxHealth, target.health + check.healAmount);
          const actualHeal = target.health - oldHealth;

          // Repair sound plays here, like Attack/Build, so AI repair
          // and medic heal are audible too — not only the human click
          // path in main.js. Fog-gated like Attack: a hidden repairer
          // stays silent, and a hidden target never shapes the choice
          // (generic repairer cue instead).
          const repairCue = actorCueVisibility({
            showAll: CONFIG.SHOW_ALL,
            actorVisible: this.gameState?.isVisibleToHuman(this.cell),
            otherVisible: this.gameState?.isVisibleToHuman(target.cell),
          });
          if (repairCue.play) {
            audio.playEntitySfx(this, 'action', {
              action: 'Repair',
              target: repairCue.includeOther ? target : null,
            });
          }

          // Add history entry for repair action
          if (this.owner && this.gameState) {
            this.owner.addHistoryEntry(this.gameState.currentRound, {
              category: 'action',
              details: `${this.name} at (${this.q}, ${this.r}) repaired ${target.name} for +${actualHeal} HP at (${target.q}, ${target.r})`,
              extra: {
                entityName: this.name,
                entityId: this.id,
                actionName: 'Repair',
                targetEntityName: target.name,
                targetEntityId: target.id,
                healAmount: actualHeal,
                apCost: check.cost,
                ordersCost: check.ordersRequired
              }
            });
          }

          return true;
        }
      });
    }

    // 5. Build Actions (for each item in buildables)
    for (const buildable of this.state.buildables || []) {
      const targetName = camelToTitle(buildable);
      const actionName = `Build ${targetName}`;
      const meta = this.gameState?.manifestData?.entities?.[buildable];
      this.actions.push({
        name: actionName,
        buildTarget: buildable,
        canDo: (cell, entity) => {
          if (!this.active) return { possible: false, reason: "Worker is inactive." };
          if (!cell) return { possible: false, reason: "No target cell selected." };
          // Engine-side validation: resolve against the real grid and check
          // occupancy ourselves — never trust the caller's cell/entity args.
          const realCell = this._resolveCell(cell);
          if (!realCell) return { possible: false, reason: "Target cell does not exist." };
          const occupant = this.gameState?.getEntityAt?.(realCell.q, realCell.r);
          if (occupant && occupant !== this) return { possible: false, reason: "Target cell is occupied." };

          // Only spawnConditions gates where an entity can be built (Shahin,
          // 2026-11-05): movement cost governs moving onto a cell, not
          // building on it — a stationary village must be able to spawn
          // units on terrain it can't be built on, and a worker must be
          // able to build a ship on water it can't stand on. No builder
          // check either.
          const spawnConditions = meta ? meta.spawnConditions : null;

          // The construct being built must allow the target terrain.
          if (Array.isArray(spawnConditions?.terrain) && spawnConditions.terrain.length > 0) {
            const terrainName = realCell.terrain ? realCell.terrain.name : '';
            const allowed = spawnConditions.terrain.some(t => t.toLowerCase() === terrainName.toLowerCase());
            if (!allowed) {
              return { possible: false, reason: `Cannot build ${targetName} on ${terrainName} terrain (requires ${spawnConditions.terrain.join(', ')}).` };
            }
          }

          // Check minSeparation (only if BOTH the new and existing entity have minSeparation defined)
          const newMinSep = spawnConditions ? spawnConditions.minSeparation : undefined;
          if (typeof newMinSep === 'number' && this.gameState) {
            const allEntities = this.gameState.entities || [];
            const manifestEntities = this.gameState.manifestData?.entities || {};

            for (const e of allEntities) {
              const eMeta = manifestEntities[e.name];
              const existingMinSep = eMeta?.spawnConditions?.minSeparation;

              if (typeof existingMinSep === 'number') {
                const requiredSep = Math.max(newMinSep, existingMinSep);
                if (requiredSep > 0) {
                  const dist = HexGrid.distance(realCell, e);
                  if (dist < requiredSep) {
                    return {
                      possible: false,
                      reason: `Too close to existing entity (${camelToTitle(e.name)} at distance ${dist}, required separation is ${requiredSep}).`
                    };
                  }
                }
              }
            }
          }

          const dist = HexGrid.distance(this, realCell);
          if (dist !== 1) return { possible: false, reason: "Target must be adjacent (1 cell away)." };

          // Build always costs 1 AP (Shahin, 2026-11-05). An entity with no
          // AP system can't build even with a buildables list — a misconfig
          // then shows up immediately because the entity can't build
          // anything, instead of silently building for free.
          const apCost = 1;
          const affordability = this.checkActionAffordability(apCost);
          if (!affordability.possible) return affordability;

          // Leader twist (Phase 25): the owner's spawnCost multiplier for
          // the entity being built, from the owning player's getSpawnCost.
          const cost = this.owner ? this.owner.getSpawnCost(buildable) : { ...(meta && meta.spawnCost) };
          const costStr = Object.entries(cost).map(([k, v]) => `${v} ${k}`).join(', ');
          if (this.owner && !this.owner.hasResources(cost)) {
            return { possible: false, reason: `Insufficient resources to build ${targetName} (${costStr} required).` };
          }
          const apStr = apCost > 0 ? ', 1 AP' : '';
          return {
            possible: true,
            reason: `Build ${targetName} on (${realCell.q}, ${realCell.r}) costing ${costStr}${apStr} and 1 order.`,
            cost: cost,
            apCost: apCost,
            ordersRequired: affordability.ordersRequired
          };
        },
        do: (cell, entity) => {
          const actionObj = this.actions.find(a => a.name === actionName);
          const check = actionObj.canDo(cell, entity);
          if (!check.possible) return false;
          // Use the real grid cell, not the caller's object.
          cell = this._resolveCell(cell);
          if (!cell) return false;
          if (this.owner) {
            this.owner.consumeResources(check.cost);
          }
          this.spendActionCost(check.apCost, check.ordersRequired);
          if (this.gameState) {
            // L6: a treasure under the build site pays its reward instead of
            // vanishing silently. (checkTreasurePickup takes the collecting
            // unit; the build site is the cell that matters.)
            // Build sound plays here (actor + buildable target), like
            // Attack, so a treasure under the site can sequence after
            // it ends and AI builds are audible too. Fog-gated like
            // Attack: a hidden builder stays silent, and a hidden
            // site never shapes the choice (no buildable/terrain, so
            // the builder's generic build cue) or the position.
            const buildCue = actorCueVisibility({
              showAll: CONFIG.SHOW_ALL,
              actorVisible: this.gameState?.isVisibleToHuman(this.cell),
              otherVisible: this.gameState?.isVisibleToHuman(cell),
            });
            let buildSound = null;
            if (buildCue.play) {
              buildSound = audio.playEntitySfx(this, 'action', {
                action: actionName,
                targetName: buildCue.includeOther ? buildable : null,
                terrain: buildCue.includeOther ? cell?.terrain?.name : null,
              });
            }
            if (cell.resource?.kind === 'treasure') {
              const pickup = checkTreasurePickup({ gameState: this.gameState, cell, owner: this.owner, name: this.name });
              if (pickup && pickup.rewarded && this.owner && !this.owner.isAI
                && (CONFIG.SHOW_ALL || this.gameState?.isVisibleToHuman(cell))) {
                audio.playEvent('treasure', { after: buildSound?.ended || null, position: HexGrid.axialToPixel(cell.q, cell.r) });
              }
            }
            // If building a construct on a resource cell, destroy the resources
            // before spawning so they don't interfere. The renderer's
            // reconcileCellResources() will clean up the 3D models.
            if (cell.resource && !meta?.movement) {
              delete cell.resource;
            }
            const newEntity = this.gameState.spawnEntity(buildable, cell, this.owner);
            // No build sound on the new entity: the actor's Build action
            // sound (played by the caller with the buildable as target)
            // covers it. Playing both doubled the sound.
            const { x, z } = HexGrid.axialToPixel(cell.q, cell.r);
            spawnParticleBurst(x, cell.terrain.height, z, 0xcca055);
            if (this.state.buildCharges !== undefined) {
              this.state.buildCharges -= 1;
              if (this.state.buildCharges <= 0) {
                this.destroy(true);
              }
            }

            // Add history entry for build action
            if (this.owner && newEntity) {
              this.owner.addHistoryEntry(this.gameState.currentRound, {
                category: 'action',
                details: `${this.name} at (${this.q}, ${this.r}) built ${newEntity.name} at (${cell.q}, ${cell.r})`,
                extra: {
                  entityName: this.name,
                  entityId: this.id,
                  actionName: 'Build',
                  builtEntityName: newEntity.name,
                  builtEntityId: newEntity.id,
                  targetCell: { q: cell.q, r: cell.r },
                  resourceCost: check.cost,
                  apCost: check.apCost,
                  ordersCost: check.ordersRequired
                }
              });
            }
          }
          return true;
        }
      });
    }

    // 6. Self Destruct — available for every player-owned entity, so the
    // owner can stop paying its maintenance. Costs 0 AP and 1 order.
    // Deliberately NOT gated on active: an inactive entity (maintenance
    // unpaid) can still be removed to stop the upkeep retry.
    this.actions.push({
      name: "Self Destruct",
      description: "Destroy this entity to stop paying its maintenance. Costs 0 AP and 1 order.",
      canDo: (cell, entity) => {
        if (this.destroyed) return { possible: false, reason: "Entity is already destroyed." };
        if (!this.owner) return { possible: false, reason: "Only a player-owned entity can self-destruct." };
        const affordability = this.checkActionAffordability(0);
        if (!affordability.possible) return affordability;
        return {
          possible: true,
          reason: `Self-destruct ${this.name} for 0 AP and 1 order (stops its maintenance).`,
          cost: 0,
          ordersRequired: affordability.ordersRequired
        };
      },
      do: (cell, entity) => {
        const actionObj = this.actions.find(a => a.name === "Self Destruct");
        const check = actionObj.canDo(cell, entity);
        if (!check.possible) return false;
        this.spendActionCost(check.cost, check.ordersRequired);

        // Add history entry before destroying (destroy() adds its own
        // 'destroy' entry via removeEntity).
        if (this.owner && this.gameState) {
          this.owner.addHistoryEntry(this.gameState.currentRound, {
            category: 'action',
            details: `${this.name} at (${this.q}, ${this.r}) self-destructed`,
            extra: {
              entityName: this.name,
              entityId: this.id,
              actionName: 'Self Destruct',
              apCost: check.cost,
              ordersCost: check.ordersRequired
            }
          });
        }

        this.destroy();
        return true;
      }
    });
  }

  /**
   * Descriptive summary for inspect panel UI.
   * @returns {string}
   */
  info() {
    const ownerName = this.owner ? this.owner.name : 'Neutral';
    const activeStr = this.active ? 'ACTIVE' : 'INACTIVE (No Maintenance)';
    let yieldStr = '';
    const baseYields = this.baseYields;
    const baseKeys = Object.keys(baseYields);
    if (baseKeys.length > 0) {
      const adjusted = this.yields;
      const parts = [];
      for (const [type, baseVal] of Object.entries(baseYields)) {
        const adjVal = adjusted[type];
        if (typeof baseVal === 'number' && typeof adjVal === 'number' && adjVal > baseVal) {
          parts.push(`+${displayNum(baseVal)} ${type} → <b>+${displayNum(adjVal)} ${type}</b>`);
        } else {
          parts.push(`+${baseVal} ${type}`);
        }
      }
      yieldStr = parts.join(', ');
    }
    let apStr = '';
    if (this.maxActionPoints !== undefined && this.maxActionPoints > 0) {
      apStr = `AP: ${displayNum(this.actionPoints)}/${displayNum(this.maxActionPoints)}. `;
    }

    const base = `${camelToTitle(this.name)}. Owner: ${ownerName}. HP: ${Math.max(0, Math.round(this.state.health))}/${this.maxHealth}. ${apStr}Status: ${activeStr}.${yieldStr ? ` Income/turn: ${yieldStr}` : ''}`;

    if (this.isConstruct) {
      return base;
    }

    const rangeStr = this.range ? `Rng:${this.range.minCells}-${this.range.maxCells}` : 'Melee';
    const attack = this.getAttackValue();
    const atkValue = attack?.value ?? this.damage?.value;
    const atkType = attack?.type ?? this.damage?.type;
    const atkStr = this.damage && atkValue > 0 ? ` Atk: ${displayNum(atkValue)} (${atkType}, ${rangeStr}).` : '';
    return `${base}${atkStr} Facing: ${this.facing}`;
  }

  /**
   * Serializes entity to JSON-friendly data object.
   * @returns {Object}
   */
  toJSON() {
    return {
      id: this.id,
      name: this.name,
      ownerId: this.owner ? this.owner.id : null,
      q: this.q,
      r: this.r,
      // Instance age (not part of state): drives barbarian maxAge deaths,
      // so saves must carry it or a loaded game resets every age to 0.
      age: this.age,
      // Q4: the entity's full manifest entry, so the save is self-contained
      // — a loaded game is an exact snapshot and no longer depends on the
      // live manifest (old saves without it fall back to the manifest).
      data: this.data,
      state: this.state
    };
  }
}

export { Entity };
