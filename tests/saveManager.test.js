/**
 * Node-based tests for src/saveManager.js against a tiny in-memory IndexedDB
 * stand-in (only the calls saveManager makes). Run from the repo root with:
 *   node --import=./tests/headless/preload.mjs --input-type=module -e "import('./tests/saveManager.test.js')"
 *
 * Covers: save/load round trip, overwrite by name, cleanBoundary coercion
 * (only a literal true survives, Q1), newest-first listing, delete, and
 * pruneAutoSaves (keeps the N newest autosaves, never touches manual saves).
 */
const stores = new Map();
function fakeIndexedDB() {
    return {
        open() {
            const req = {};
            queueMicrotask(() => {
                const db = {
                    objectStoreNames: { contains: (n) => stores.has(n) },
                    createObjectStore(n) { stores.set(n, new Map()); return { createIndex() {} }; },
                    transaction(n) {
                        const m = stores.get(n);
                        const tx = {};
                        const done = () => queueMicrotask(() => tx.oncomplete && tx.oncomplete());
                        tx.objectStore = () => ({
                            put(v) { m.set(v.name, structuredClone(v)); done(); },
                            delete(k) { m.delete(k); done(); },
                            get(k) { const r = {}; queueMicrotask(() => { r.result = m.has(k) ? structuredClone(m.get(k)) : undefined; r.onsuccess && r.onsuccess(); }); return r; },
                            getAll() { const r = {}; queueMicrotask(() => { r.result = [...m.values()].map(v => structuredClone(v)); r.onsuccess && r.onsuccess(); }); return r; },
                        });
                        // read-only transactions never fire oncomplete in saveManager; writes do
                        return tx;
                    },
                };
                req.result = db;
                if (!stores.has('saves') && req.onupgradeneeded) req.onupgradeneeded({ target: { result: db } });
                req.onsuccess && req.onsuccess();
            });
            return req;
        },
    };
}
globalThis.indexedDB = fakeIndexedDB();
const { saveGame, loadGame, listSaves, deleteSave, pruneAutoSaves } = await import('../src/saveManager.js');

let passed = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}: ${e.message}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function reset() { stores.clear(); }

const realNow = Date.now;
let clock = 1000;
Date.now = () => clock;
const rec = (name, auto, extra = {}) => ({ name, turnNumber: 5, auto, data: '{"x":1}', ...extra });
async function put(name, auto, at, extra) { clock = at; await saveGame(rec(name, auto, extra)); }

await test('save then load returns the record with a timestamp', async () => {
    reset(); await put('a', false, 1234);
    const r = await loadGame('a');
    assert(r && r.name === 'a' && r.turnNumber === 5 && r.auto === false && r.data === '{"x":1}', 'fields');
    assert(r.timestamp === 1234, `timestamp ${r.timestamp}`);
});
await test('loading a missing save gives null', async () => { reset(); assert(await loadGame('nope') === null, 'null'); });
await test('saving under an existing name overwrites it', async () => {
    reset(); await put('a', false, 1); await put('a', false, 2, { turnNumber: 9 });
    const all = await listSaves();
    assert(all.length === 1 && all[0].turnNumber === 9 && all[0].timestamp === 2, 'one record, newest content');
});
await test('cleanBoundary is true only for a literal true', async () => {
    reset();
    await put('t', true, 1, { cleanBoundary: true });
    await put('s', true, 2, { cleanBoundary: 'yes' });
    await put('u', false, 3);
    assert((await loadGame('t')).cleanBoundary === true, 'true kept');
    assert((await loadGame('s')).cleanBoundary === false, 'truthy string coerced to false');
    assert((await loadGame('u')).cleanBoundary === false, 'absent becomes false');
});
await test('listSaves is newest first', async () => {
    reset(); await put('old', false, 10); await put('new', false, 30); await put('mid', true, 20);
    assert((await listSaves()).map(s => s.name).join(',') === 'new,mid,old', 'order');
});
await test('deleteSave removes only that save (and deleting a missing one is fine)', async () => {
    reset(); await put('a', false, 1); await put('b', false, 2);
    await deleteSave('a'); await deleteSave('zzz');
    assert((await listSaves()).map(s => s.name).join(',') === 'b', 'only b left');
});
await test('pruneAutoSaves keeps the N newest autosaves and never touches manual saves', async () => {
    reset();
    for (let i = 1; i <= 5; i++) await put('auto' + i, true, i * 10);
    await put('manual-old', false, 1); await put('manual-new', false, 99);
    await pruneAutoSaves(2);
    const names = (await listSaves()).map(s => s.name).sort().join(',');
    assert(names === 'auto4,auto5,manual-new,manual-old', names);
});
await test('pruneAutoSaves does nothing at or under the limit; 0 removes every autosave', async () => {
    reset(); await put('a1', true, 1); await put('a2', true, 2); await put('m', false, 3);
    await pruneAutoSaves(2);
    assert((await listSaves()).length === 3, 'under limit: unchanged');
    await pruneAutoSaves(0);
    assert((await listSaves()).map(s => s.name).join(',') === 'm', 'limit 0 leaves manual only');
});

Date.now = realNow;
console.log(`\nsaveManager: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
