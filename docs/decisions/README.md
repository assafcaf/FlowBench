# Architecture decisions

Each file here records one decision: its context, what was decided, what follows from it, and what else was considered. The format is Michael Nygard's (2011), with two lines added: who decided, and the alternatives. Rule A1 of `docs/engineering-standard.md` explains the process, and `npm run check:standard` checks it.

- A decision starts as **Proposed**. Only assaf moves it to **Accepted** or **Rejected**, himself or through his standing delegation of 2026-12-02 (the record's "Decided by" says which).
- To change a decision, write a new one. The old one's status becomes "Superseded by ADR-NNNN", and it stays.
- Copy the shape of any file below for a new one, and take the next number.

| File | Decision | Status |
|---|---|---|
| [0001-record-architecture-decisions.md](0001-record-architecture-decisions.md) | Record architecture decisions | Accepted |
| [0002-run-state-is-an-event-log.md](0002-run-state-is-an-event-log.md) | A run's state is a fold over an append-only event log, with one scheduler | Accepted |
| [0003-services-talk-through-versioned-contracts.md](0003-services-talk-through-versioned-contracts.md) | Services talk only through versioned contracts | Accepted |
| [0004-engine-runs-as-its-own-process-first.md](0004-engine-runs-as-its-own-process-first.md) | The engine runs as its own process first; other services stay modules in one process | Accepted |
| [0005-fb-sh-is-not-a-state-store.md](0005-fb-sh-is-not-a-state-store.md) | fb.sh is retired as a state store | Accepted |
| [0006-run-policy-is-in-the-run-plan.md](0006-run-policy-is-in-the-run-plan.md) | Run policy lives in the run plan | Accepted |
| [0007-the-engine-reads-only-a-proven-run-plan.md](0007-the-engine-reads-only-a-proven-run-plan.md) | The engine reads only a proven run plan, and does not depend on the compiler | Accepted |
| [0008-each-service-owns-its-data.md](0008-each-service-owns-its-data.md) | Each service owns its data, and config comes from the environment | Accepted |
| [0009-node-24-lts-is-the-minimum.md](0009-node-24-lts-is-the-minimum.md) | Node 24 LTS is the minimum runtime, and CI also runs the current LTS | Accepted |
| [0010-the-engine-log-store-is-sqlite-via-better-sqlite3.md](0010-the-engine-log-store-is-sqlite-via-better-sqlite3.md) | The engine's local log store is SQLite through better-sqlite3, behind the LogStore contract | Accepted |
| [0011-no-dependency-runs-an-install-script.md](0011-no-dependency-runs-an-install-script.md) | No dependency runs an install script | Accepted |
| [0012-stored-events-evolve-only-by-adding.md](0012-stored-events-evolve-only-by-adding.md) | Stored events evolve only by adding, and every log names its contract version | Accepted |
| [0013-the-registry-keeps-projects-drafts-and-versions.md](0013-the-registry-keeps-projects-drafts-and-versions.md) | The Registry keeps projects, one shared draft each, and frozen versions, in its own database; two writers meet by optimistic concurrency | Accepted |
| [0014-the-compiler-is-a-stateless-service.md](0014-the-compiler-is-a-stateless-service.md) | The Compiler is a stateless service with a versioned contract, and dressing is a plan of effects | Accepted |
| [0015-the-library-keeps-shared-entities-projects-keep-copies.md](0015-the-library-keeps-shared-entities-projects-keep-copies.md) | The Library keeps shared entities with frozen versions in its own database; a project keeps a copy of each entity it uses | Accepted |
| [0016-an-agent-asks-only-through-a-declared-question-file.md](0016-an-agent-asks-only-through-a-declared-question-file.md) | An agent asks the person only through a declared question file | Accepted |
| [0017-abandon-restart-and-continue-are-engine-commands.md](0017-abandon-restart-and-continue-are-engine-commands.md) | Abandon, Restart and Continue are engine commands, and every command takes an idempotency key | Accepted |
| [0018-join-first-cancels-what-began.md](0018-join-first-cancels-what-began.md) | `join: first` cancels what began, and a turn or script that may have half-run is never redone on its own | Accepted |
| [0019-messages-between-agents-go-through-the-engine.md](0019-messages-between-agents-go-through-the-engine.md) | Messages between agents go through the engine | Accepted |

## Decisions to write next

The independent design review (PR #85, gap G7) found decisions the code already makes that have no ADR yet. Each one is written by the piece that owns it:

- Where a run's files live, and how a nested workflow's item reaches its agent.
- The worker contract: what a worker may do, and how it answers.
- Identity: run, step, copy and attempt ids.
