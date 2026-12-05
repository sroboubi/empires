/**
 * Focused test for Kestrel's hazard-aware site selection (R5 slice):
 * build sites near visible attackers or remembered attack locations lose
 * to safe sites; when nothing hostile is known, the best site wins as before.
 *
 * Asserts:
 *  - a visible barbarian near site A makes the AI pick site B;
 *  - no hostiles: the closer/better site A wins as before;
 *  - a remembered attack (hazard memory) near A also redirects to B;
 *  - hazard memory expires after the planning horizon;
 *  - when every site is hazardous, the AI still builds (no paralysis).
 *
 * Run with: node --import ./preload.mjs ./kestrelHazardSites.test.mjs
 */
import KestrelAI from '../../src/ai/tactical/kestrelAi.js';

let failed = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ✓ ${msg}`);
  else { failed++; console.error(`  FAIL: ${msg}`); }
}

const player = { id: 1, controller: { config: {} }, name: 'K' };
const helper = { getGameState: () => null, aiLog: () => {}, camelToTitle: (s) => s };

const CELL_A = { q: 0, r: 0 };
const CELL_B = { q: 5, r: 5 };

function makeAi({ seen = [], hazard = [], round = 10 } = {}) {
  const ai = new KestrelAI(player, helper);
  ai.defs = { lumberMill: { yields: { wood: 4 } } };
  ai.gameState = { currentRound: round };
  ai.siteCache = new Map();
  ai.mem = { plans: new Map(), seen: new Map(), hazard: new Map() };
  ai.structs = [];
  let i = 0;
  for (const s of seen) ai.mem.seen.set('e' + i++, { round, ...s });
  for (const [q, r, hz] of hazard) ai.mem.hazard.set(q + ',' + r, hz);
  ai.helper = {
    ...helper,
    findBuildCandidates: () => ({ candidates: [
      { cell: { ...CELL_A }, stage: { path: [] }, yield: 4 },
      { cell: { ...CELL_B }, stage: { path: [] }, yield: 4 },
    ] }),
  };
  return ai;
}

const WORKER = { id: 'w1', q: 0, r: 0, mobile: true, maxAp: 4, ap: 4, e: {} };
const BARB = { q: 1, r: 0, ownerId: null, mobile: true, name: 'barbarian', def: { movement: 2, damage: { value: 20 }, health: 60 } };

// 1. No hostiles: site A (the builder's own cell, zero walk) wins.
{
  const ai = makeAi();
  const site = ai.siteFor(WORKER, 'lumberMill');
  assert(site && site.cell.q === CELL_A.q && site.cell.r === CELL_A.r, 'no hostiles: the walk-free site wins');
}

// 2. A visible barbarian next to site A redirects the build to site B.
{
  const ai = makeAi({ seen: [BARB] });
  const site = ai.siteFor(WORKER, 'lumberMill');
  assert(site && site.cell.q === CELL_B.q && site.cell.r === CELL_B.r, 'visible attacker near a site redirects the build');
}

// 3. A friendly (own) unit near A does not redirect.
{
  const ai = makeAi({ seen: [{ ...BARB, ownerId: 1 }] });
  const site = ai.siteFor(WORKER, 'lumberMill');
  assert(site && site.cell.q === CELL_A.q, 'own units do not count as hostile');
}

// 4. A remembered attack near A redirects even with nobody visible now.
{
  const ai = makeAi({ hazard: [[1, 0, { n: 1, round: 8 }]], round: 10 });
  const site = ai.siteFor(WORKER, 'lumberMill');
  assert(site && site.cell.q === CELL_B.q && site.cell.r === CELL_B.r, 'remembered attack site redirects the build');
}

// 5. Hazard memory expires after the planning horizon (default 40 since #105).
{
  const ai = makeAi({ hazard: [[1, 0, { n: 1, round: 2 }]], round: 45 });
  const site = ai.siteFor(WORKER, 'lumberMill');
  assert(site && site.cell.q === CELL_A.q, 'expired hazard memory no longer redirects');
  assert(ai.mem.hazard.size === 0, 'expired hazard entries are purged');
}

// 6. Everything hazardous: still builds (penalty, not a ban).
{
  const ai = makeAi({ seen: [BARB, { ...BARB, q: 5, r: 4 }] });
  const site = ai.siteFor(WORKER, 'lumberMill');
  assert(!!site, 'all sites hazardous: still picks the least bad one');
}

// 7. observeAttacks records the attacker's cell, caps the count, and stamps the round.
{
  const ai = makeAi();
  const att = { owner: { id: 9 }, q: 2, r: 3 };
  ai.mem.attackedBy = new Map();
  ai.gameState = { currentRound: 10, getEntityById: () => att };
  ai.player = { id: 1, getHistoryRange: () => Array.from({ length: 6 }, () => ({ category: 'damaged', extra: { attackerId: 'x' } })) };
  ai.observeAttacks(10);
  const hz = ai.mem.hazard.get('2,3');
  assert(hz && hz.round === 10, 'observeAttacks stores the attacker cell with the round');
  assert(hz && hz.n === 3, 'hazard count is capped at 3');
}

if (failed) {
  console.error(`\n${failed} assertion(s) failed`);
  process.exit(1);
}
console.log('\nkestrelHazardSites: all assertions passed');
