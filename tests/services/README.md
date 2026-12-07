# Service tests

Tests for every FlowBench service and for the app as a whole, written against the contracts
(`packages/contracts`), the engine spec (`docs/engine-spec.md`) and the services design
("FlowBench services and contracts"), never against an implementation. A suite switches on when
its implementation is bound in `sut.ts`, and says why it is skipped until then.

```sh
npm run test:services                         # everything that is bound
npx vitest run --root tests/services engine   # one folder
FB_SUT_STRICT=1 npm run test:services         # a missing binding fails instead of skipping (CI, once all are built)
```

Agents are the mock ACP agent from `@flowbench/testkit` (a real process speaking ACP over stdio,
driven by a behaviour script). No test calls a model or the network, so the suite costs nothing.

## What runs where

| Folder | Proves | Binds to |
|---|---|---|
| `envelope/` | hello / welcome / incompatible, version parsing, the error shape and codes, command schemas | `@flowbench/contracts` |
| `engine/contract.test.ts` | each command of spec §6: what it records, what it refuses | `@flowbench/engine` |
| `engine/log-and-fold.test.ts` | one truth: fold is pure; the running engine, a second engine and the oracle read the same states | `@flowbench/engine` |
| `engine/ids.test.ts` | the identity grammar (scopes, instances, copies) | `@flowbench/engine` |
| `engine/simulation.test.ts` | 8 stress profiles of generated workflows plus every stress-round workflow, under misbehaving workers, Stop, Resume and crashes, judged after every few moves by the oracle | `@flowbench/engine` |
| `engine/durability.test.ts` | a crash at any event reaches the same outcome; no finished merge, save or gather is done twice | `@flowbench/engine` |
| `engine/scenarios.test.ts` | the engine-level regression cases from stress rounds 1–6 (`tests/scenarios/cases`) | `@flowbench/engine` |
| `engine/stress.test.ts` | scale: 200-item lists under a limit, 40-step chains, 20 runs at once on one store, fold cost | `@flowbench/engine` |
| `stores/` | one suite every LogStore backend must pass: order, gap-free seq, refusing a fork, copies, restart, two handles | in-memory reference always; SQLite and Postgres via `@flowbench/engine/stores` |
| `workers/` | the agent (ACP), script (bash) and workspace (git) workers, each effect of `EffectInput` on real processes and real repositories | `@flowbench/engine/workers` |
| `services/conformance.test.ts` | what every service must do: live and ready, the handshake, the error shape, restart, two copies, data only in its own folder, structured logs | each service's `start` |
| `services/per-service.test.ts` | each service's own row of the services doc, as `todo` until its contract exists | — |
| `dev/dev-run.test.ts` | dev mode: each service's watch set is its import graph as the images bundle it (a contracts change reaches every service), and a synced (replaced) file restarts the service every time (QA P14-1) | `docker/graph.mjs`, `docker/dev-run.mjs` |
| `e2e/app.test.ts` | the app through the gateway: a run start to end, `since`, idempotency, two clients answering at once, engine restart, web server restart, secrets, Unicode paths | `@flowbench/gateway` `startApp` |

The oracle (`@flowbench/testkit` `checkRun`) reads only the log and the plan. It checks the
spec's invariants: fidelity to the definition, limits, no invented work, exactly-once, honest
status, nothing platform-specific. Its own tests (`packages/testkit/test/oracle.test.ts`) feed it
about 38 broken logs, and it must catch each one under the right invariant.

## Scaling and replaying

| Variable | Default | Effect |
|---|---|---|
| `FB_SEEDS` | 40 per profile | how many generated workflows each profile runs (CI nightly: 1000) |
| `FB_SEED`, `FB_PROFILE` | – | replay one failure exactly (the failure message prints both) |
| `FB_CHECK_EVERY` | 10 | run the oracle every n moves of a simulation |
| `FB_CRASH_POINTS` | 25 | how many crash points the durability suite tries per workflow |
| `FB_PG_URL` | – | run the LogStore suite on Postgres too |
| `FB_SUT_WORKERS` | `@flowbench/engine/workers` | point the worker suites at another implementation |

## The engineering standard here

`packages/testkit` and `tests/services` are held to docs/engineering-standard.md, in `npm run typecheck` and `npm run lint`:

- Strict types and type-aware lint with zero findings. No `!`, and no cast that narrows: what a
  worker, a service or the compiler answers is proven against its contract first (`perform` in
  `workers/ctx.ts`, `proven` in the end-to-end suite, `compiler()` in the test kit).
- No timing (R8). Engine tests settle with `settle()`, which is a language guarantee. Worker tests
  wait on the worker's own progress, or on a named pipe whose end means every holder has exited
  (`holders()` in `support/repo.ts`). The end-to-end suite long-polls the gateway. Nothing measures
  speed; a hang fails by the test's timeout.
- No engine error is dropped: `setup.ts` fails any test that leaves one in `engineErrors`.
- Every choice the tests make that no contract decides is a row in docs/assumptions.md (T1 to T8).

## How the suites were proven

- The oracle catches about 38 deliberately broken logs (`packages/testkit/test/oracle.test.ts`).
- The worker suites pass a small reference implementation and fail on deliberate bugs in it: a
  prompt with one added word, a script killed without its process group (the rewritten tests still catch it, without timers), a merge left half done,
  a script run outside `.flowbench/scripts/`, tokens reported as zero, a permission answered for
  the person, no ACP cancel on Stop, a snapshot that ignores where the agent worked.
- The engine suites ran against the engine branch; every failure they report is either fixed
  there or open with the engine thread.

## Open questions (not tested until answered)

- The unit of a script's `timeout` (assumption T6: seconds).
- The lock check before a script runs is now tested as P3 wrote it (W10): manifest + SHA-256 lock.
- How steering words reach a working agent over ACP, and how `agent` picks a launch.
- Structured log fields (assumption T4) and the gateway's long poll (T5).
- Each service's command bodies: `services/per-service.test.ts` becomes tests as contracts land.
