---
id: S21
title: Run cost equals the tokens priced at the model's rates, everywhere it is shown
area: reporting
found: iteration 1 #4 (MCP rounded to cents), iteration 5 #7 and iteration 6 Medium 2 (Haiku runs about 8× too low)
severity: Medium
old_engine: MCP rounding fixed (iteration 2); cost for runs where the app drives each agent step is still too low
workflow: workflows/feature-lab-v8.json (Haiku), workflows/ship-v2.json (Opus/Sonnet)
repo: any
needs: known per-turn usage and model ids (a mock executor can report them)
---

## What went wrong

| Run | Tokens | Model | Cost shown | Expected at Haiku prices |
|---|---|---|---|---|
| R8 | 2.30M | Haiku | $0.062 | about $0.5 |
| A (iteration 5) | 2.04M, of which 1.9M cache read | Haiku | $0.056 | about $0.45 |
| C6 | 2.60M | Opus/Sonnet | $1.38 | plausible |

The cost seems to add up only the `done` events' `costUsd`, leaving out the sessions the engine drives itself, although their tokens are counted.

## What should happen

- `costUsd` = Σ over turns of usage × that turn's model price (input, output, cache read, cache write, with the cache-write duration priced correctly).
- App, API, MCP and CLI show the same figure, to at least 4 decimals.
- The header totals include cache-read tokens, or say they leave them out. Iteration 5 showed "108k in · 29k out" and left out 1.9M cache read.
