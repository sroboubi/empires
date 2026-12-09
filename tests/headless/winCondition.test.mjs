/**
 * Win-rule resolution for headless games.
 *
 * Regression for the bug found in issue #117: `winCondition: null` in a suite
 * config was silently replaced by the `definitions/defaultSettings.json` rule
 * (absolute 500, relative 2), because the resolver used `cfg.winCondition ||
 * ds.winCondition`. An explicit null must mean "no win rule"; only an omitted
 * key may fall back to the default.
 *
 * Run with: node --import ./preload.mjs ./winCondition.test.mjs
 */
import { resolveWinCondition } from './settings.mjs';

let failed = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ✓ ${msg}`);
  else { failed++; console.error(`  FAIL: ${msg}`); }
}

const DEFAULT = { absoluteScore: 500, relativeScore: 2 };
const OFF = { absoluteScore: 0, relativeScore: 0 };
const LONG = { absoluteScore: 1000, relativeScore: 2 };

assert(resolveWinCondition(undefined, DEFAULT) === DEFAULT, 'omitted: falls back to the default rule');
assert(resolveWinCondition(undefined, undefined) === null, 'omitted with no default: no rule');
assert(resolveWinCondition(undefined, null) === null, 'omitted with a null default: no rule');
assert(resolveWinCondition(null, DEFAULT) === null, 'explicit null disables the default rule');
assert(resolveWinCondition(null, undefined) === null, 'explicit null with no default: no rule');
assert(resolveWinCondition(OFF, DEFAULT) === OFF, 'an explicit off rule is passed through untouched');
assert(resolveWinCondition(LONG, DEFAULT) === LONG, 'an explicit rule overrides the default');
assert(resolveWinCondition(LONG, DEFAULT).absoluteScore === 1000, 'the explicit rule is not merged with the default');

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nwinCondition resolution tests passed');
