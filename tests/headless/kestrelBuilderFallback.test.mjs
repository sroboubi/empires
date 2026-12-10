import assert from 'node:assert/strict';
import KestrelAI from '../../src/ai/tactical/kestrelAi.js';

function scenario({ sites, plans = [], topAp = 5, nextAp = 4 }) {
  const calls = [];
  const helper = {
    getGameState: () => null,
    aiLog: () => {},
    camelToTitle: s => s,
    findBuildCandidates: (_gs, entity) => {
      calls.push(entity.id);
      return { candidates: sites.includes(entity.id)
        ? [{ cell: { q: 0, r: 0 }, stage: { path: [] }, yield: 4 }]
        : [] };
    },
  };
  const ai = new KestrelAI({ id: 1, name: 'K', controller: { config: {} } }, helper);
  const worker = (id, ap) => ({ id, q: 0, r: 1, mobile: true, maxAp: 5, ap, e: { id } });
  ai.defs = { farm: { spawnCost: { wood: 4 }, yields: { food: 4 } } };
  ai.eco = { stock: { wood: 50, food: 50 }, net: { wood: 5, food: 5 } };
  ai.resNames = ['wood', 'food'];
  ai.gameState = { currentRound: 10 };
  ai.siteCache = new Map();
  ai.mem = { plans: new Map(plans), seen: new Map(), hazard: new Map() };
  ai.armyIds = new Set();
  ai.structs = [];
  ai.typeGain = () => ({ value: 10, yieldPts: 4, upkeepPts: 0 });
  ai.availableBuilders = () => [worker('top', topAp), worker('next', nextAp)];
  ai.execBuild = b => b.id;
  const options = [];
  ai.buildCands(options);
  return { builders: options.map(o => o.exec()), calls };
}

assert.deepEqual(scenario({ sites: ['next'] }), { builders: ['next'], calls: ['top', 'next'] }, 'try the next worker when the first has no site');
assert.deepEqual(scenario({ sites: ['top', 'next'], nextAp: 5 }), { builders: ['top'], calls: ['top'] }, 'keep the first eligible builder on a tie and stop at the first site');
assert.deepEqual(scenario({ sites: ['top', 'next'], plans: [['next', { type: 'farm', round: 9 }]] }), { builders: ['next'], calls: ['next'] }, 'prefer a builder committed to this build');
assert.deepEqual(scenario({ sites: ['next'], plans: [['next', { type: 'mine', round: 9 }]] }), { builders: [], calls: ['top'] }, 'do not pull a worker from a different fresh plan');
assert.deepEqual(scenario({ sites: ['next'], nextAp: 1 }), { builders: [], calls: ['top'] }, 'do not try a worker without enough AP');
assert.deepEqual(scenario({ sites: [] }), { builders: [], calls: ['top', 'next'] }, 'emit no build when every site search fails');
console.log('kestrelBuilderFallback: all assertions passed');
