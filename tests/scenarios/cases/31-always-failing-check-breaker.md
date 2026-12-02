---
id: S31
title: A check that always fails loops up to its limit, then halts; Retry gives a fresh budget; Abandon ends the run
area: engine
found: iteration 4 #6 (passing), iteration 5 run B (passing)
severity: n/a (keep it passing)
old_engine: passing
workflow: workflows/feature-lab-v5.json (tests check, fail loops to implement, max 2)
repo: a repo with a guard test that always fails (for example `test/guard.test.js` with `assert.fail()`)
needs: a mock or real implementer; npm test fails every time
---

## Steps a person takes

1. Start with 3-4 tasks. Every copy's check fails twice, then halts: "Sent back twice; no tries left".
2. Press Retry on one copy's card: "Retry · Back to Implement (copy 1) · 2 more tries".
3. Press Retry on 4 copies in the same second (API or two tabs).
4. Abandon… with a reason.

## What should happen

- Each copy runs at most maxAttempts implement attempts per budget. The halt reason names the loop and its limit.
- Retry resets the budget exactly once, and the card's count matches the tries that follow.
- 4 Retries at once all start within the fan-out limit, with no git errors (see S11).
- Abandon ends the run `abandoned`, with the reason recorded and nothing left running.
