/**
 * Node-based contract tests for the AI base class and the tactical AIs.
 * Run from the repo root with:
 *   node --import=./tests/headless/preload.mjs --input-type=module -e "import('./src/ai/tests/aiContract.test.js')"
 *
 * baseManager.js says every AI must implement processTurn, and must implement
 * generateChatReply and summarizeChatAndAddNote "even non-LLM AIs", so any
 * player can talk to any other. A new tactical AI that forgets one would only
 * fail at runtime (the base class throws) in the middle of a game, or when a
 * human opens a chat with it. These tests fail at CI time instead.
 *
 * Also checks that the default prompt URLs point at files that exist.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BaseManager } from '../baseManager.js';
import { DEFAULT_PROMPT_URLS } from '../llm/promptUrls.js';
import KestrelAI from '../tactical/kestrelAi.js';
import FableAi from '../tactical/fableAi.js';
import ApexAi from '../tactical/apexAi.js';
import OpusAI from '../tactical/opusAi.js';
import { EntityCentricAI } from '../tactical/entityCentricAi.js';
import { AdaptiveManager } from '../tactical/adaptiveManager.js';
import { HarkManager } from '../tactical/harkManager.js';
import { BigPickleManager } from '../tactical/bigPickle.js';
import { SmartManager } from '../standard/smartManager.js';
import { LlmBaseManager } from '../llm/llmBase.js';

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}: ${e.message}`); }
}
async function atest(name, fn) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}: ${e.message}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

const player = { id: 1, name: 'P', controller: { config: {} } };
const helper = { getGameState: () => ({ currentRound: 1 }), aiLog: () => {} };

console.log('\n## BaseManager');
test('constructor requires both player and helper', () => {
    let threw = 0;
    for (const args of [[], [player], [null, helper]]) {
        try { new BaseManager(...args); } catch (e) { if (/requires both/.test(e.message)) threw++; }
    }
    assert(threw === 3, `expected 3 throws, got ${threw}`);
});
test('constructor wires player, helper, gameState, controller and an action api', () => {
    const m = new BaseManager(player, helper);
    assert(m.player === player && m.helper === helper, 'player/helper');
    assert(m.gameState.currentRound === 1, 'gameState from helper');
    assert(m.controller === player.controller, 'controller');
    assert(m.actions && typeof m.actions === 'object', 'actions');
});
await atest('abstract methods throw and name themselves', async () => {
    const m = new BaseManager(player, helper);
    for (const name of ['processTurn', 'generateChatReply', 'summarizeChatAndAddNote']) {
        let msg = null;
        try { await m[name](player); } catch (e) { msg = e.message; }
        assert(msg && msg.includes(name), `${name} should throw a message naming it, got ${msg}`);
    }
});
await atest('default trade handling rejects politely and names the player', async () => {
    const m = new BaseManager(player, helper);
    const r = await m.handleTradeOffer({ id: 2 }, { type: 'one_time', proposerGives: {}, proposerAsks: {} });
    assert(r.action === 'reject', `action ${r.action}`);
    assert(r.message.includes('P'), 'message names the player');
    assert(r.counterOffer === undefined, 'no counter offer');
});

console.log('\n## every tactical AI implements the contract');
const AIS = { KestrelAI, FableAi, ApexAi, OpusAI, EntityCentricAI, AdaptiveManager, SmartManager, HarkManager, BigPickleManager };
function definedBelowBase(proto, name) {
    for (let o = proto; o && o !== BaseManager.prototype && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
        if (Object.hasOwn(o, name) && typeof o[name] === 'function') return true;
    }
    return false;
}
for (const [name, C] of Object.entries(AIS)) {
    test(`${name} extends BaseManager`, () => assert(C.prototype instanceof BaseManager, 'not a BaseManager'));
    for (const method of ['processTurn', 'generateChatReply', 'summarizeChatAndAddNote']) {
        test(`${name} implements ${method} (not the base-class stub)`, () => assert(definedBelowBase(C.prototype, method), 'inherits the throwing stub'));
    }
}
test('LLM base implements the chat methods; subclasses supply processTurn', () => {
    assert(LlmBaseManager.prototype instanceof BaseManager, 'extends BaseManager');
    assert(definedBelowBase(LlmBaseManager.prototype, 'generateChatReply'), 'generateChatReply');
    assert(definedBelowBase(LlmBaseManager.prototype, 'summarizeChatAndAddNote'), 'summarizeChatAndAddNote');
    assert(!definedBelowBase(LlmBaseManager.prototype, 'processTurn'), 'processTurn is left to the harnesses');
});

console.log('\n## default prompt URLs');
test('prompt URL keys are the five the harnesses use', () => {
    assert(Object.keys(DEFAULT_PROMPT_URLS).sort().join(',') === 'chat,chatSummation,command,menu,strategic', 'keys: ' + Object.keys(DEFAULT_PROMPT_URLS));
});
test('every default prompt URL is repo-relative and the file exists and is non-empty', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
    for (const [k, url] of Object.entries(DEFAULT_PROMPT_URLS)) {
        assert(url.startsWith('./src/ai/'), `${k} should live under ./src/ai/: ${url}`);
        const f = path.join(root, url);
        assert(fs.existsSync(f), `${k}: missing file ${url}`);
        assert(fs.statSync(f).size > 100, `${k}: file is nearly empty`);
    }
});

console.log(`\naiContract: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
