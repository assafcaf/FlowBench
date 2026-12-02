# Architecture decisions

Each file here records one decision: its context, what was decided, what follows from it, and what else was considered. The format is Michael Nygard's (2011), with two lines added: who decided, and the alternatives. Rule A1 of `docs/engineering-standard.md` explains the process, and `npm run check:standard` checks it.

- A decision starts as **Proposed**. Only assaf moves it to **Accepted** or **Rejected**.
- To change a decision, write a new one. The old one's status becomes "Superseded by ADR-NNNN", and it stays.
- Copy the shape of any file below for a new one, and take the next number.

| File | Decision | Status |
|---|---|---|
| [0001-record-architecture-decisions.md](0001-record-architecture-decisions.md) | Record architecture decisions | Proposed |
| [0002-run-state-is-an-event-log.md](0002-run-state-is-an-event-log.md) | A run's state is a fold over an append-only event log, with one scheduler | Accepted |
| [0003-services-talk-through-versioned-contracts.md](0003-services-talk-through-versioned-contracts.md) | Services talk only through versioned contracts | Accepted |
| [0004-engine-runs-as-its-own-process-first.md](0004-engine-runs-as-its-own-process-first.md) | The engine runs as its own process first; other services stay modules in one process | Accepted |
| [0005-fb-sh-is-not-a-state-store.md](0005-fb-sh-is-not-a-state-store.md) | fb.sh is retired as a state store | Accepted |
| [0006-run-policy-is-in-the-run-plan.md](0006-run-policy-is-in-the-run-plan.md) | Run policy lives in the run plan | Accepted |
| [0007-the-engine-reads-only-a-proven-run-plan.md](0007-the-engine-reads-only-a-proven-run-plan.md) | The engine reads only a proven run plan, and does not depend on the compiler | Proposed |
| [0008-each-service-owns-its-data.md](0008-each-service-owns-its-data.md) | Each service owns its data, and config comes from the environment | Accepted |
| [0009-node-24-lts-is-the-minimum.md](0009-node-24-lts-is-the-minimum.md) | Node 24 LTS is the minimum runtime, and CI also runs the current LTS | Accepted |
| [0010-the-engine-log-store-is-sqlite-via-better-sqlite3.md](0010-the-engine-log-store-is-sqlite-via-better-sqlite3.md) | The engine's local log store is SQLite through better-sqlite3, behind the LogStore contract | Accepted |
