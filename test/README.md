# Tests

## Why

`node --check` validates syntax and **cannot** see an undefined variable. A missing
`const callout=` once shipped and broke every league load while every syntax check
passed. Only executing the page catches that class of bug.

## Running

```bash
npm i -D playwright      # once, if you don't already have it
node test/smoke.mjs
```

Exit code is 0 when everything passes, 1 otherwise, so it drops into CI unchanged.

## What it does

Serves the repo over a local HTTP server, opens `index.html` in headless Chromium at
**phone width (390px)**, and intercepts every Sleeper and FantasyCalc request with the
fixtures in `fixtures.mjs`. No network, no real league, deterministic.

The fixture league is a 12-team dynasty with 2 divisions, 3 weeks played, a live 4th
week, one trade, one FAAB claim, a traded future pick, and a completed rookie draft.

## What it asserts

| Check | Catches |
|---|---|
| No runtime errors on load or after visiting every tab | undefined variables, bad property access |
| Error banner empty, entry screen hidden | the half-rendered overlap a thrown render causes |
| Pulse / Snapshot / Standings / Luck / Efficiency / Managers render content | a section silently producing nothing |
| Luck and Efficiency columns visible at 390px | the responsive rule hiding a section's headline number |
| Efficiency never exceeds 100% | a broken optimal-lineup solver |
| Streak never exceeds weeks played | an in-progress week counted as a result |
| Trades and History tabs render | breakage only reachable behind a tab |
| Playoff odds sum to spots x 100 | a seeding or tiebreak bug in the simulation |
| Every row carries a known status tag | a tag falling through to undefined |
| Nothing clinched or eliminated in week 3 | the exact arithmetic calling a race too early |
| Odds table fits 390px without scrolling | the Status column drifting off a phone screen |
| Divisional assumption and tiebreak stated | the model quietly guessing a league's rules |
| Median badge shows in the format row | a league rule that changes every record going unsaid |
| Weeks remaining counts weeks, not results | two-results-a-week read as two weeks |
| Playoff odds render in a median league | the section silently hiding itself |
| Luck shows the head-to-head record | the median game inflating every luck number |
| Streak <= weeks played in a median league | the live week creeping back into the streak |
| A SUPER_FLEX slot is read as superflex | Sleeper's spelling drifting from what we match on |
| numQbs / numTeams / ppr match the league | value requests hardcoded to one format |
| Switching to 1QB refetches values | a format change only re-multiplying locally |
| The screen states the pricing format | the label claiming a format we didn't ask for |
| Second opinion is offered but not fetched | a "light" feature loading data unasked |
| Agreement and disagreement both reported | a cross-check that only ever confirms |
| Numbers stay behind a toggle | the badge growing into a table |
| Unpriced assets are admitted, not zeroed | a missing player reading as a lopsided trade |
| Both value sources carry a working link | a source doing real work going uncredited |
| The DynastyProcess link is labelled, rel=noopener | an unlabelled or unsafe outbound link |
| Every real hop shown, no-op rows are not | Sleeper's same-roster rows read as trades |
| The chain is ordered oldest first | unsorted API order reading as the pick's life |
| A complete chain is not flagged as broken | the consistency check crying wolf |
| An incomplete chain says so | a confident chain built on missing trades |
| It claims no holder it cannot support | the timeline contradicting its own warning |
| Pick rows are reachable by keyboard | a click handler on a plain div |

## Adding a case

Prefer asserting something a **user would notice**. The column-visibility checks exist
because a CSS rule once hid the Luck column on phones, which no logic test would have
found. The playoff-odds width check exists for the same reason: the Status tag is the
point of that table, and it was scrolling off a phone screen while every logic test passed.

The transactions route serves trades for the league under test only. Returning them
for the previous league too replays the same pick hops, and a pick chain then doubles
back on itself and invents gaps between the copies. The app dedupes by transaction id
as well, but the fixture should not manufacture the problem in the first place.

`data/second-opinion.json` in the repo is keyed by real Sleeper ids, so the suite
serves `fixtures.secondOpinion` instead, keyed by the fixture's own player ids. The
first fixture player is deliberately priced far below its FantasyCalc value, which is
what makes a genuine source disagreement reachable in a test.

The suite loads **two** leagues: the normal one, and `MEDIAN_LEAGUE_ID`, the same
league with Sleeper's "Extra Game Each Week Against League Median" turned on. In that
mode `roster.settings` counts two results per week, which broke three separate things
at once, so the median pass is not optional decoration.

Note that `fixtures.matchups()` returns **pairings with `points: 0`** for unplayed weeks,
matching the real API. Returning `[]` there would hide the remaining schedule and with it
the entire playoff-odds feature.
