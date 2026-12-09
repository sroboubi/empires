/**
 * Win-rule resolution for headless runs.
 *
 * An explicit `null` in a config disables the win rule; only an omitted key
 * falls back to definitions/defaultSettings.json. Using `||` here silently
 * turned an explicit `null` back into the default 500/2 rule, so a suite
 * asking for "no win condition" still ended its games at 500 points.
 */
export function resolveWinCondition(configWin, defaultWin) {
  if (configWin !== undefined) return configWin;
  return defaultWin ?? null;
}
