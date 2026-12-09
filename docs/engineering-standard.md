# Engineering standard

The bar is that an engineer who reviews flight software would approve every line, and every design, architecture and stack decision behind it (assaf, 2026-12-02). Any rule that a tool can check is checked by a tool in `npm run gate`. A rule that relies on goodwill isn't a rule. Where no tool can check a rule, the rule says exactly what the second reader checks.

The rules come in five groups: **code** (R1–R12), **design** (D1–D7), **architecture** (A1–A10), **security** (SE1–SE4) and **tech stack** (TS1–TS5). Rule ids are their own: scenarios are S01–S45, and assumptions have their own letters in `docs/assumptions.md`.

It applies now to the services built from first principles: `packages/contracts`, `packages/engine`, `packages/engine-node`, the Registry, `packages/registry`, the Library, `packages/library`, the Compiler service, `packages/compiler`, and the run view the app draws runs from, `packages/run-view`; to the compiler core, `packages/core`, and the workflow file's contract it reads, `packages/schema`; and to the tools that check it, `packages/checks`. The list lives in `architecture.json`. Each later service comes under it when it is built. Older code comes under it when it moves behind a contract. Nothing joins the list without meeting every rule.

## Where the rules come from

| Source | What we take |
|---|---|
| NASA/JPL "Power of Ten" (Holzmann, 2006) | Simple control flow, every loop bounded, assertions on what must hold, no ignored results, the strictest compiler and analyzer with zero warnings |
| NASA-STD-8739.8 (software assurance) | Requirements traced to tests, and assumptions recorded and approved |
| Google engineering practices (code review) | Every change is reviewed for design, correctness, tests and naming |
| Architecture decision records (Nygard, 2011) | Every decision and assumption is written down with its reason, and has an owner who approves it |
| The twelve-factor app, and SRE practice | State in a backing store, config from the environment, health checks, and no state in the process or browser that matters |
| Failure mode and effects analysis (FMEA), and Google SRE "Addressing cascading failures" | For each input and each dependency: how it fails, what that does, and what we do about it |
| OWASP ASVS and the OpenSSF Scorecard checks | Least privilege, secrets kept out of logs, no shell strings, pinned dependencies and actions, signed packages |
| Kubernetes probe conventions | `/livez` says the process answers; `/readyz` says it can do its work now |

## The rules

| # | Rule | Enforced by |
|---|---|---|
| R1 | **The strictest compiler.** `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitReturns`, `noUnusedLocals`, `noUnusedParameters`, `noPropertyAccessFromIndexSignature`, `noFallthroughCasesInSwitch`. | `tsconfig.strict.json`, run by `typecheck` |
| R2 | **Type-aware lint, zero findings.** `strictTypeChecked`, plus a check that every `switch` over a union is exhaustive. Lint may not be disabled in source. | `eslint.strict.config.js`, run by `lint:strict`, and the rule `no-restricted-syntax` on disable comments |
| R3 | **Nothing is assumed present.** No `!` non-null assertion, and no `as` cast that narrows. A value that might be missing is handled, or it fails with a named fault (`fault()`, see R6). | R2 (`no-non-null-assertion`, `no-unnecessary-type-assertion`), plus review |
| R4 | **Every input from outside is checked at the boundary.** Commands, log records read back, worker results and configuration are each checked against their contract before use. Inside the boundary, types are trusted. **What a service writes is proven by the same contract it will be read with**, before it is written, so a store never holds a record its reader refuses. | Contract tests per boundary; a store test per writer that writes and reads back |
| R5 | **Every loop is bounded.** A loop with no natural end has a stated bound. Reaching it is a fault the run reports, never a silent stop. | Review, plus a test for each bound |
| R6 | **Faults are loud and named.** An impossible state throws an `EngineFault` with what was expected and what was found. No `catch` ignores an error, and no promise is left floating. | R2 (`no-floating-promises`, `no-empty`), plus review |
| R7 | **Pure core, effects at the edge.** The scheduler and the fold read no clock, no randomness and no I/O. Time, ids and randomness are passed in. | R2 (`no-restricted-globals` in `packages/engine/src`), plus the simulator's replay check (I7) |
| R8 | **No timing in tests.** A test waits on a condition the code signals, never on a sleep or a timer. A test that passes or fails by speed is a bug. | `no-restricted-syntax` on `setTimeout` in tests, plus review. A test's limit only catches a hang: every package's `vitest.config.ts` holds the one `HANG_ONLY` line (assumption C6), and `check:standard architecture` refuses a standard package without it or with a limit of its own |
| R9 | **Behaviour traced to tests.** Every rule in a spec (`docs/engine-spec.md`) names the test that proves it. Line coverage is at least 95% and branch coverage at least 90% per package. | Coverage thresholds in each `vitest.config.ts`, plus the trace table in the spec |
| R10 | **Every assumption is written and approved.** A default value, a bound, an environment need, or a behaviour chosen where the workflow is silent goes into `docs/assumptions.md` with its reason. assaf approves or rejects it. Code that relies on an unapproved assumption is marked as relying on it. | Review: a constant with no entry in the register is a finding. `check:standard` prints, on every run, each Proposed decision and assumption still waiting for assaf |
| R11 | **State lives only in a service's own store.** Never the browser, never the process memory across requests, never another service's files. | Service tests (deploy scenarios S40–S45), plus A4 |
| R12 | **A change is complete when** it compiles under R1, lints clean under R2, its tests pass, coverage holds, `check:standard` is clean, its spec, failure modes, decisions, stack rows and assumptions are updated, and a second reader has reviewed it. | `npm run gate` in CI on Linux and Windows at the minimum and current Node, plus PR review |

## Design rules

| # | Rule | Enforced by |
|---|---|---|
| D1 | **A spec comes before the code.** Each package under the standard has a spec that names its inputs, its outputs, its states and its rules. Every rule names the test that proves it (R9). Code that does something the spec doesn't say is a finding, and so is a rule no test proves. | Review, against the spec's trace table. `check:standard` checks every trace table it knows (`tests/scenarios/TRACE.md`): each named test file exists and holds the named test, and a row with no test gives a reason. **Open:** `docs/engine-spec.md` has no rule → test table yet (design review G1) |
| D2 | **Every state machine is explicit.** Its states are one union type, its transitions are a table or diagram in the spec, one function applies them, and every `switch` over the states is exhaustive. No state is implied by a mix of flags. | R2 (`switch-exhaustiveness-check`), plus review against the spec's diagram |
| D3 | **Every input has a failure-mode table.** For each input: what happens when it is missing, malformed, duplicated, late or out of order, and the test that proves it. A row with no test is marked as a finding. The tables live in `docs/failure-modes/<service>.md`. | Review: an input with no row, or a row with no test, is a finding |
| D4 | **Designs are generic.** A design works for any workflow the platform may run. It is never tuned to one workflow or one example run, and it never compensates for a workflow's own design. | Review, plus tests on generated plans (the simulator) |
| D5 | **Product and UX design is backed by research and minimal.** A screen or interaction cites the products it learned from, the pattern taken and the anti-pattern avoided. Every element has a reason to exist. | Review of the design doc that comes with the change |
| D6 | **Every effect says how it survives a crash.** Each kind of effect (a commit, a worktree, a turn, a script, …) states whether doing it twice is harmless, or how the worker finds out it was already done and reconciles. A crash between the intent and the answer must leave a state the worker can recognise. | The simulator, against a world model with crash points between an effect and its answer. **Open:** the world model (P4) |
| D7 | **Overlays open in the browser's top layer; the page has one stacking scale** (ADR-0053). A menu, popover, tooltip or toast is a `Popover` and a dialog a `Modal` (`apps/web/src/ui/layer.tsx`), so no overlay can open under another or be clipped by a scroll box. What stays in the page is ordered by the `--z-*` tokens in `ui/tokens.css`; a `z-index` is never a number. | `check:standard overlays` (`packages/checks/src/overlays.ts`): a numeric `z-index` in CSS or `zIndex` in code, an element with role menu, dialog, alertdialog or tooltip that is not a `Popover`, `Modal` or `<dialog>`, and `aria-modal` |

## Architecture rules

| # | Rule | Enforced by |
|---|---|---|
| A1 | **Every decision is recorded.** An architecture, design or stack decision is an ADR in `docs/decisions/` (Nygard format, with who decided and the alternatives). It starts Proposed; only assaf accepts or rejects it. Numbers have no gaps and are never reused. | `check:standard decisions` |
| A2 | **Each package depends only on what its policy allows, with no cycles.** `architecture.json` lists, per package under the standard, the packages its shipped code may use; its `dependencies` are exactly those, and each one is used. Test tools come from the root. Today: contracts on zod; engine on contracts; engine-node on contracts, engine, better-sqlite3 and zod; registry and library on contracts, better-sqlite3 and zod; schema on zod; core on contracts, schema, @noble/hashes, node-diff3 and yaml; compiler on contracts, core, schema and zod; run-view on contracts, engine and schema (its run shapes, types only, through `@flowbench/schema/runs`). No cycle may pass through a standard package; cycles in older code are recorded and may only shrink. | `check:standard architecture` |
| A3 | **Imports stay inside their boundary.** A relative import never leaves its package, shipped code never imports a test, Node built-ins are named with `node:`, and only the built-ins the policy lists are used (the engine core and contracts use none). | `check:standard architecture` |
| A4 | **Services own their data and talk only through contracts.** A service reads and writes only its own store, and reaches another service only through `packages/contracts` (ADR-0003, ADR-0008). | A2 and A3 for packages; service tests S40–S45 for processes |
| A5 | **Every service proves its environment at startup and reports its health.** It checks the Node version (`checkRuntime`), reads its configuration from the environment under its own prefix and proves it (`readConfig`: a misspelt variable is refused, no value is ever echoed), and answers `/livez` and `/readyz` (`HEALTH_PATHS`, `readiness`). It refuses to serve when any check fails. | Contract tests (`packages/contracts/test/service.test.ts`), plus the service conformance tests |
| A6 | **Every service has a failure model.** Before a service joins, `docs/failure-modes/<service>.md` says what happens when it crashes, restarts, runs twice on one store, loses a dependency (partition), or its store is full, and which of those are built. A service with several kinds of worker has one model per kind. | Review |
| A7 | **Every service has a budget, and is measured against it.** Each service states how fast it answers and how much it holds (for example: a command answered within its budget at the declared load), and a load test proves it. Code on a serving path does no blocking I/O (`*Sync` calls). | The load test of each service, and a lint rule against `*Sync` calls in serving code. **Open:** both are added when the first service process lands (P4); engine-node's `spawnSync` git calls are the first to change |
| A8 | **Contracts evolve by the version rule (ADR-0055).** A service reads a command strictly; a client reads another service's answer, event or stream tolerantly (`readAnswer`, `readEvent`, `readEngineEvent` from `packages/contracts`), dropping fields and skipping event types of an open union it does not know. A change the other side accepts adds a minor; any other change opens a major. A version is never typed: a PR adds a change file, `packages/contracts/changes/<contract>/<major>/<slug>.md`, and the version is worked out from them (ADR-0055 item 7). Which changes those are depends on direction: an answer may add fields (optional or not), send fewer values, add event types to an open union; a command (marked `.meta({ direction: 'command' })`; every shape a service reads strictly at its door must be) may accept more (a field left out, a new optional field, a new value or option). A version constant opened to a pattern its old value matches (`sameMajor`) is additive either way. Every service names its contracts on `/readyz`. | `check:standard contracts`: `packages/contracts/shapes.json` equals the contracts (`npm run contracts:shapes` writes it), every contract file is listed, and each contract's version follows its changes since main (`FLOWBENCH_CONTRACTS_BASE` names another base): a change needs a new change file, and a change file main has is never removed or renamed; `packages/contracts/test/readers.test.ts` and a test per client (an extra answer field read) and per service (an unknown command field refused) |
| A9 | **The deployment shape is versioned (ADR-0055 item 5).** Any change to compose*.yaml or .env*.example bumps `DEPLOYMENT_VERSION` (`packages/service-node/src/deployment.ts`), and compose.yaml's `x-deployment` passes the same number to every service as `FLOWBENCH_DEPLOYMENT`. Every service calls `refuseOldSetup` first: under another setup it serves only the refusal, in plain words. Every image names its build commit; `/readyz` reports it as `image` (and `build`), and the code's commit as `code`. | `check:standard deployment`; `packages/service-node/test/deployment.test.ts`, `packages/checks/test/deployment.test.ts`, the Gateway's probe test |
| A10 | **A client explains a refusal from its reason, never from the HTTP status (ADR-0055 item 6).** A service that refuses names the cause in its `ServiceError` (`reason`: `deployment`, `token`, `session`, `REASONS` in `packages/contracts`); a client acts on that, or shows `message`. An answer with no refusal in the contract's shape is named as such, with no cause guessed from its status. | `check:standard reasons` (`packages/checks/src/reasons.ts`): a status compared with a 4xx or 5xx number, or a `case` of one in a switch on a status; `packages/stack/test/door.test.ts` › "explains a refusal from the reason…" |

## Security rules

| # | Rule | Enforced by |
|---|---|---|
| SE1 | **Least privilege.** A process gets only the environment, files and network it needs. Scripts run with an allowlisted environment, never the engine's own. CI tokens are read-only and are not kept in the checkout. | The script worker's env allowlist and its tests (P3); `permissions: contents: read` and `persist-credentials: false` in CI |
| SE2 | **Secrets never reach scripts, logs, events or errors.** A configuration error names the variable, never its value. The event log holds no secret. | `readConfig` tests (a value never appears in the answer), plus review of every log and event field |
| SE3 | **No code or command built from text.** No `eval` or `new Function`; no shell command line built from a string (`exec`, `execSync`): use `execFile` or `spawn` with an argument list. | R2 lint (`no-eval`, `no-new-func`, `no-restricted-imports`) |
| SE4 | **Every outside input is untrusted**, including workflow text and agent output. It is proven at the boundary (R4) and never interpreted as code or as a path outside its place. | R4, plus review |

## Tech-stack rules

| # | Rule | Enforced by |
|---|---|---|
| TS1 | **Exact pins.** Every dependency of a standard package, and every root tool, is pinned to an exact version; a workspace package is pinned to its own version. One version per dependency across standard packages. | `check:standard stack` |
| TS2 | **A register with a reason.** Every pinned dependency has a row in `docs/stack.md`: the version, why it is used, the alternatives considered, its licence and how long it is supported. A row and its pin change in the same PR. | `check:standard stack` |
| TS3 | **One minimum Node everywhere.** `engines.node` in the root and every standard package, `NODE_MINIMUM` in contracts (checked at startup, A5), the register's Node row and the minimum in CI are equal. `.nvmrc` pins an exact release at or above it. CI runs the gate on Linux and Windows at the minimum and at the current LTS. | `check:standard stack`, CI matrix |
| TS4 | **The supply chain is checked.** Installs come from the lockfile (`npm ci`). CI fails on a known vulnerability of moderate severity or above, and verifies registry signatures (`npm run audit:deps`). Actions are pinned by commit. **No dependency runs an install script** (`ignore-scripts=true` in `.npmrc`, ADR-0011). Updates come as Dependabot PRs, one at a time. | CI `audit` job, `.github/dependabot.yml`, `check:standard stack` (`.npmrc`) |
| TS5 | **Only supported versions.** No dependency, tool or runtime is past its end of support. The register's "Supported until" column is reviewed with every update, and at least every three months. | Review of `docs/stack.md`; npm's deprecation warnings |

## How to change a contract

A contract's version is never typed (A8, ADR-0055 item 7). To change one:

1. Change its shapes in `packages/contracts/src/<contract>.ts`, then run `npm run contracts:shapes`.
2. Add one change file, `packages/contracts/changes/<contract>/<major>/<what-changed>.md`, with one line on what the change adds. The minor is the number of change files of the highest major, so this one file is the bump. A change that breaks a reader opens the next major instead: a new folder with its `major.md`, which says what breaks.
3. Run `npm run contracts:versions` (every root script runs it too) to write the gitignored `src/versions.gen.ts`. Until it exists, an editor or a bare `tsc` names this command.

Never edit a version, and never remove or rename a change file: the folder is the contract's history, and a version never goes down. When you merge main, keep both sides' change files. Two PRs that each add one make two minors, with no renumbering.

## What "a second reader" checks

1. Does the code do what the spec says, and only that?
2. What happens on every input it can get, including missing, malformed, duplicate, late and out-of-order inputs? Is each case in the failure-mode table, with its test?
3. Which assumptions does it make, and is each one in the register?
4. Can every test fail? A test that can't fail proves nothing.
5. Is every name the plain word for the thing?
6. Does the change make a decision? Is it an ADR, with the alternatives, approved by assaf?
7. Does it add or upgrade a dependency? Is it pinned, in the register with a reason, supported, and allowed by `architecture.json`?
8. What does it do when the process crashes, restarts, runs twice, or loses a dependency?
9. Could a secret reach a script, a log, an event or an error?

## Where things are

| What | Where |
|---|---|
| The code rules' tools | `tsconfig.strict.json`, `eslint.config.js` (`STANDARD_FILES`), each package's `vitest.config.ts` |
| The architecture policy | `architecture.json` |
| The checks of the whole tree | `packages/checks` (`npm run check:standard`, first step of `npm run gate`) |
| The kept shapes of every contract (A8) | `packages/contracts/shapes.json`, written by `npm run contracts:shapes` |
| Each contract's change files, its version (A8) | `packages/contracts/changes/<contract>/<major>/`; `npm run contracts:versions` writes `packages/contracts/src/versions.gen.ts` |
| Decisions | `docs/decisions/` |
| The stack register | `docs/stack.md` |
| Failure modes | `docs/failure-modes/` |
| Assumptions | `docs/assumptions.md` |
| The service runtime contract | `packages/contracts/src/service.ts` |
| CI | `.github/workflows/ci.yml`, `.github/dependabot.yml` |
