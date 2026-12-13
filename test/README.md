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

## Adding a case

Prefer asserting something a **user would notice**. The column-visibility checks exist
because a CSS rule once hid the Luck column on phones, which no logic test would have
found.
