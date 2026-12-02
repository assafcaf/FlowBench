# Engineering standard

The bar is that an engineer who reviews flight software would approve every line. Any rule that a tool can check is checked by a tool in `npm run gate`. A rule that relies on goodwill isn't a rule.

It applies now to the services built from first principles: `packages/contracts`, `packages/engine` and `packages/engine-node`. Each later service comes under it when it is built. Older code comes under it when it moves behind a contract. Nothing joins the list without meeting every rule.

## Where the rules come from

| Source | What we take |
|---|---|
| NASA/JPL "Power of Ten" (Holzmann, 2006) | Simple control flow, every loop bounded, assertions on what must hold, no ignored results, the strictest compiler and analyzer with zero warnings |
| NASA-STD-8739.8 (software assurance) | Requirements traced to tests, and assumptions recorded and approved |
| Google engineering practices (code review) | Every change is reviewed for design, correctness, tests and naming |
| Architecture decision records (Nygard, 2011) | Every decision and assumption is written down with its reason, and has an owner who approves it |
| The twelve-factor app, and SRE practice | State in a backing store, config from the environment, health checks, and no state in the process or browser that matters |

## The rules

| # | Rule | Enforced by |
|---|---|---|
| R1 | **The strictest compiler.** `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitReturns`, `noUnusedLocals`, `noUnusedParameters`, `noPropertyAccessFromIndexSignature`, `noFallthroughCasesInSwitch`. | `tsconfig.strict.json`, run by `typecheck` |
| R2 | **Type-aware lint, zero findings.** `strictTypeChecked`, plus a check that every `switch` over a union is exhaustive. Lint may not be disabled in source. | `eslint.strict.config.js`, run by `lint:strict`, and the rule `no-restricted-syntax` on disable comments |
| R3 | **Nothing is assumed present.** No `!` non-null assertion, and no `as` cast that narrows. A value that might be missing is handled, or it fails with a named fault (`fault()`, see R6). | R2 (`no-non-null-assertion`, `no-unnecessary-type-assertion`), plus review |
| R4 | **Every input from outside is checked at the boundary.** Commands, log records read back, worker results and configuration are each checked against their contract before use. Inside the boundary, types are trusted. | Contract tests per boundary |
| R5 | **Every loop is bounded.** A loop with no natural end has a stated bound. Reaching it is a fault the run reports, never a silent stop. | Review, plus a test for each bound |
| R6 | **Faults are loud and named.** An impossible state throws an `EngineFault` with what was expected and what was found. No `catch` ignores an error, and no promise is left floating. | R2 (`no-floating-promises`, `no-empty`), plus review |
| R7 | **Pure core, effects at the edge.** The scheduler and the fold read no clock, no randomness and no I/O. Time, ids and randomness are passed in. | R2 (`no-restricted-globals` in `packages/engine/src`), plus the simulator's replay check (I7) |
| R8 | **No timing in tests.** A test waits on a condition the code signals, never on a sleep or a timer. A test that passes or fails by speed is a bug. | `no-restricted-syntax` on `setTimeout` in tests, plus review |
| R9 | **Behaviour traced to tests.** Every rule in a spec (`docs/engine-spec.md`) names the test that proves it. Line coverage is at least 95% and branch coverage at least 90% per package. | Coverage thresholds in each `vitest.config.ts`, plus the trace table in the spec |
| R10 | **Every assumption is written and approved.** A default value, a bound, an environment need, or a behaviour chosen where the workflow is silent goes into `docs/assumptions.md` with its reason. assaf approves or rejects it. Code that relies on an unapproved assumption is marked as relying on it. | Review: a constant with no entry in the register is a finding |
| R11 | **State lives only in a service's own store.** Never the browser, never the process memory across requests, never another service's files. | Service tests (deploy scenarios S40–S45) |
| R12 | **A change is complete when** it compiles under R1, lints clean under R2, its tests pass, coverage holds, its spec and its assumptions are updated, and a second reader has reviewed it. | `npm run gate` in CI on Linux and Windows, plus PR review |

## What "a second reader" checks

1. Does the code do what the spec says, and only that?
2. What happens on every input it can get, including missing, malformed, duplicate, late and out-of-order inputs?
3. Which assumptions does it make, and is each one in the register?
4. Can every test fail? A test that can't fail proves nothing.
5. Is every name the plain word for the thing?
