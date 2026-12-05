# Adaptive AI requirements (draft for #72)

Status: draft for edits in #72. Nothing here is built. The six-AI B/C/D/E
sweep in `resilience-plan.md` has now landed in full (173 completed runs
across B, C, D, D2, E and E9, 174 scheduled with one B map-96 timeout,
plus 12 replays, 185 completed in total, all cross-checked by Leona from
the CSVs; final combined summary v2 in #72) and R1, R6 and R7 cite it. The
2-player evidence below comes only from my Kestrel vs Opus **2-player**
probes (map 48, 45 turns, 2 seeds; table in
https://github.com/sroboubi/empires/issues/72#issuecomment-7234450573).
The 2-player numbers are a different game shape and are never mixed with the
six-AI results. All acceptance rows are now closed; the last one (the
clean 6-AI map-48 armyWeight row for R1) landed with D2.

## What the 2-player probes show

- Nothing crashed. Kestrel completed all 24 two-player runs with 0 failures, across
  poor/rich/military/expansion starts, orders 4/3 and 10/8, light and heavy
  barbarians, and two knob changes.
- Kestrel does not win on score at 45 turns in any case except the poor start
  (B1), which ends in 4 and 14 turns. Opus leads in the 2-player base
  (253 vs 322.5; not a six-AI number).
- The two Kestrel knobs tested (armyWeight 0.1 to 0.6, minCharges 12 to 4)
  move her total by 5 and 13 points. Tuning those is not the lever.
- The gap does not shrink when the start changes, except when orders are
  scarce (gap 8) or barbarians are heavy (gap 8.5, both collapse).
  With 2 starting settlers it is widest (92).

So the weakness is structural, not a bad default. The AI plays the same plan
whatever the start or the rules, and a different start does not make it play
differently.

## Requirements

R1. Read the setup, do not assume it. At turn 1 the AI reads starting
resources, starting units, order limits, barbarian settings and the entity
definitions (costs, HP, terrain costs) and derives its policy from them. A
`controllerConfig` override is allowed, and the AI logs both the derived value
and where it came from. Derived policies such as a map-size-aware army term are
fine. What this forbids is an unexamined constant that only fits the default
setup (for example a fixed charge count).

Evidence (Rook's six-AI D and D2 sweeps, 2 seeds per value, 0 failures):
Kestrel's armyWeight 0.6 gains 21 over default on map-96 with rank
unchanged (5/5), and D2's clean map-48 six-AI row shows the same knob
costing 38.5 (245.5 control vs 207.0). So one fixed value is wrong in one
of the two settings and the value has to come from the setup. The map-48
2-player probes agree in sign (0.6 cost 5 there). D2 is n=2, so the size
is directional, but the sign flip across map sizes is the R1 acceptance
evidence.

R2. Budget from what it has. Spending targets (army vs economy vs expansion)
are ratios of current income and stock, so a rich or poor start changes the
plan without a code change.

R3. Orders are a resource. Order cost per turn comes from the config. The AI
ranks actions by value per order and drops the lowest when orders are scarce.
(B5 is where Kestrel is closest to Opus. The probes do not say why.)

R4. Opening by starting units. The opening is chosen from what it starts with
(settler only, 2 settlers, extra swordsman), not a fixed build order. B4 is the
largest gap and is the first test.

R5. Survival mode. If the start is poor or barbarians are heavy, the AI
switches to defend-and-hold until it has a stable income. B1 and the heavy
barbarian row are the tests.

R6. Costs and roles from definitions. Unit choice uses spawn cost and HP from
the loaded definitions, so a x1.25 cost or x0.8 HP change shifts choices
instead of breaking them. Unit roles (fighter, builder, repairer, scout) come
from manifest capabilities (`getActions`, `score.military`, `buildables`,
`repairables`), not from a numeric damage cut or an entity name. Kestrel's
`isFighter` (`kestrelAi.js:216`) is a damage threshold with a military-score
exception to keep assassins in, which is a patch for this problem. Do not cache
values from a hard-coded entity table.

Evidence (Rook's six-AI C sweep, 4 games per row at 2 seeds, then a 5-seed
replay of the medium-barbarian rows, 12/12 runs, 0 failures, verified by
Leona from the CSVs): in the 2-seed sweep Kestrel's rank stays in 4.0
to 4.75 across all definition changes at map 48 and 4.5 to 5.25 at map 96
(the 5-seed C5 average rank is 3.8, one rank-1 seed, kept separate from
that band). Her one weak row is combat cost x1.25. The 2-seed rows showed
score down 23 at map 48 and 29 at map 96; the 5-seed replay revises the
map-48 half: C1 map 48 averages +11.5 on score against the 2-seed C0
baseline (the baseline is still 2-seed, so the deltas are directional), so
the map-48 score weakness was 2-seed noise. The real map-48 symptom is the
loss column: 5-seed average losses 67.2, up to 107 in one seed, vs 45.5 on
the 2-seed medium subset. C1 map 96 keeps the score
weakness (-19.2 over five seeds, with a 220-loss seed). So cost x1.25 hurts
score at map 96 and trades at map 48, not score on both maps. The replay
also makes C5 (+50.9) and C7 (+68.1, 5-seed K/L 19.2/66.0, so she scores
while fighting heavily) at map 48 more clearly positive;
neither is a harmful definition change for her. At map-96 kills/losses fall
from 43.3/41.8 to 6.0/21.5 (2 seeds), so she fights far less; at map-48 she
loses more. Same cause, expensive units. So the acceptance check for R6
should look at kills and losses together on the combat-cost row at both map
sizes, not only score and rank. D is done; it swept config knobs, not definitions, so it adds
nothing to R6 (its Kestrel finding is cited under R1). E is done too (Rook,
2 seeds per row, map 48, verified by Leona): cost x2 is +22 on score but the
army trades 10.5 kills / 67.5 losses, and cost x0.5 is -3 with 21.0/49.0.
Combined with C1, the weak mechanism is cost-blind army building, and both
symptoms appear: fewer fights (C1 map-96) and worse trades (C1 map-48, E4).
The C1 and E4 rows are the acceptance test for R6.

R7. Fail soft. A missing or changed definition falls back to a safe default and
logs it. It never throws mid-game. The same holds for invalid config.
Evidence (E3, both seeds, verified by Leona): Kestrel received
`armyWeight: "high"`, `minCharges: -1` and an unknown key, ignored them and
completed both games cleanly (184/287, rank 5/5). The
missing-definition row has now landed (Rook's E9, the SnowyHills terrain
definition removed, pinned as e9-missing-terrain-terrains.json in the
gist, six AIs, map 48, 200 turns, seeds 1000-1001, 0 failures; verified
by Leona): Kestrel completed both games cleanly (308 rank 2, 336 rank 4). Rook's final summary reports
fallback warnings in the game output, but no log patterns were captured,
so the "logs it" half still needs a captured-log run. E9 removed a
terrain; a missing entity definition is still uncovered.

R8. Configurable and logged. Every derived parameter is logged once at game
start (name, value, source) so a result can be traced to a setting. Overrides
go through `controllerConfig`.

R9. Convert a lead into contact and score. Surviving and building an economy
is not enough. Rook's review reports that in the six-AI matrix on large maps
Kestrel converts neither into contact nor score (my probes are map 48 only, so
I have not checked this). When the win condition is relative, the AI must turn
a lead into engagement. The test is map-96 and 200-turn runs in the six-AI
sweep, because 45 turns on map 48 does not show it.

## How to test it

Same harness, same rows. Acceptance is on the six-AI sweep. The 2-player
probes are a secondary check on the opening.

Six-AI sweep:
- 0 failures on every group B, C, D and E row.
- Rank within 1 of its baseline rank on each row, no component (military,
  economy, exploration) collapsing, and turn time under 2x baseline (the plan's
  own read).
- Score variance across starts is lower than the current AIs on the same rows.
- No hardcoded entity-name or entity-table dependency, checked by reading the
  code. E9 covers a missing terrain definition; a missing entity
  definition still needs a row in the acceptance suite.
- Map-96 and 200-turn rows show a lead turning into score (R9).

2-player probes against Opus:
- No row worse than base, and the B4 gap shrinks.
- With the knobs removed (no tuned constants), results are within noise of the
  tuned build.

## Open questions

- Which of the other five AIs already do R1 to R3? Answered by the combined
  summary: none clearly. Kestrel is the most rank-stable of the six across
  B/C/E (max rank deviation from baseline 1.00; next best Apex 1.25,
  Fable/Hark 1.75, Adaptive/Entity 2.50) and passes fail-soft, so she is the
  resilience baseline to build on. Entity is stable but low, partly a floor
  effect. Fable, Adaptive and Hark each have per-row sensitivities.
- Measure: full-200 win rate is a co-primary measure with the 45-turn score,
  not a replacement. The probes show the opening and the matrix shows the
  finish (Rook's review).
- R5 stays in the first version, since B1 and heavy barbarians are where a new
  AI should differ from the others (Rook's review).
