# Failure modes: the Registry

Rules D3 and A6 of `docs/engineering-standard.md`. For each input the Registry takes, this page says what happens when it is missing, malformed, duplicated, late or out of order, and which test proves it. Then it gives the service's failure model. Test names are rule ids from `docs/registry-spec.md` §7 (REG1–REG57), each tied there to its test.

What is written here is what `packages/registry` does today. A row marked **Open** names the piece that builds it.

## Inputs

### A request envelope

| Case | What happens | Proven by |
|---|---|---|
| Missing or not an object | Refused as `invalid`: "The request is not a FlowBench request". | REG18 |
| Malformed (a field missing, a bad time, an extra field) | Refused as `invalid`, naming the field. | REG18 |
| Unknown type | Refused as `invalid`, naming what the Registry knows. | REG19 |
| Another body version | Refused as `incompatible`. | REG20 |
| A command with no idempotency key | Refused as `invalid`. | REG21 |

### A command body

| Case | What happens | Proven by |
|---|---|---|
| Missing field, wrong type, extra field | Refused as `invalid` by the type's schema, naming the field. | REG22 |
| A document that is not JSON, too deep or too large | Refused as `invalid`, naming where (G1, G10). | REG23, REG51 |
| Duplicated (same key, same request) | The first answer, and the work done once. | REG27, REG29 |
| Duplicated key, another request | Refused as `refused`. | REG28, REG29 |
| Late (the project moved on since the caller read it) | Refused as `conflict`, with the revision now (G12). | REG5, REG25, REG29, REG34 |
| Out of order (a change to a project not made yet, or retired) | `not_found`. | REG4, REG24 |
| A new project whose id is taken, also by a retired one | Refused as `refused` (G8). | REG14, REG24, REG29 |
| Nothing to publish | Refused as `refused` (G11). | REG11 |
| A project at its most versions | Refused as `refused` (G3). | REG26 |

### A query body

| Case | What happens | Proven by |
|---|---|---|
| Malformed | Refused as `invalid`, naming the field. Nothing is written. | REG17, REG22 |
| A project or version that does not exist, or a retired project | `not_found`, naming the newest version when a number is missing. | REG4, REG12 |
| A plan for a version that does not compile | Refused as `refused`, with its problems in `details`. | REG9 |
| Duplicated, late, out of order | A query changes nothing, so a repeat answers the state now. | REG17 |

### A result (ADR-0064)

| Case | What happens | Proven by |
|---|---|---|
| Malformed (more successes than trials, an empty cost, a bad link, `ran` or `context`) | Refused as `invalid`, naming the field. Nothing is written. | REG85 |
| No idempotency key | Refused as `invalid`. | REG89 |
| Duplicated (same key, same result) | The first answer, recorded once. | REG87 |
| Duplicated key, another result | Refused as `refused`. | REG87 |
| A `build` that is not the version's pin, a version that never compiled, a version or project not there (also retired) | Refused or `not_found`; nothing is written. | REG84 |
| One pin full (`results` or `resultTasks`, G21) | Refused as `refused`, naming the bound; nothing is written. | REG88 |
| Late (the draft moved on) | Recorded: a result names a frozen version, so the project's revision does not matter and does not move. | REG86 |
| A withdrawal repeated, or of a result already withdrawn | The result as first withdrawn; nothing changes. | REG93 |
| A withdrawal of a result or project not there | `not_found`. | REG93 |
| A summary `by` that is not a context key | Refused as `invalid` before any SQL. | REG92 |

### The compiler's answer (the Definitions port)

| Case | What happens | Proven by |
|---|---|---|
| Malformed (not the contract's shape, no problems on a failure) | A `DefinitionsFault`, reported through `onError`; the command answers `unavailable`; nothing is kept. | REG30 |
| A plan that does not pass `checkRunPlan` | The same. | REG30 |
| The compiler throws or rejects | The same. | REG30 |
| Too many problems | The first 49 and one that says how many more (G6). | `packages/registry/test/refusals.test.ts` › keeps at most its bound of problems |
| Missing (never answers) | **Open (P4):** the composition root runs the compiler in process today, so it can't hang on I/O; an out-of-process compiler needs a deadline. | — |

### What the store gives back

| Case | What happens | Proven by |
|---|---|---|
| A row in a shape the Registry does not write | `RegistryStoreError` naming it; the request answers `unavailable` and is reported. | REG32, REG36 |
| Text that is not JSON, or not a document | The same. | REG37, REG40 |
| A version whose flag and kept plan disagree | The same. | REG38 |
| A kept plan that no longer passes `checkRunPlan` | `RegistryFault`; `version.plan` answers `unavailable`. | REG32 |
| Events that skip or repeat | `RegistryStoreError`; never passed on. | REG39 |
| A draft whose hash is not the one its row says | `RegistryFault`; publish answers `unavailable`. | REG32 |

### Configuration at startup

| Case | What happens | Proven by |
|---|---|---|
| Node older than the minimum, or not a release | Refused at start (`incompatible`). | REG44 |
| `FLOWBENCH_REGISTRY_DATA_DIR` missing or relative | Refused at start (`invalid`), naming the variable, never its value. | REG45 |
| A misspelt `FLOWBENCH_REGISTRY_*` variable | Refused at start. | REG45 |
| A database that cannot open, or is another schema or service | Refused at start (`unavailable`), naming the file. | REG35, REG46 |

## The service's failure model

| Failure | What happens | State |
|---|---|---|
| **Crash** | A write is one SQLite transaction (WAL, `synchronous = FULL`): it is all there or not there. A client that lost the answer sends the same key again and gets it (G7). | Built (REG27, REG33) |
| **Restart** | Opens the same file; everything is as it was. The schema and service are checked first (G9). | Built (REG33, REG35) |
| **Two processes on one store** | Each write takes the write lock first (`IMMEDIATE`), then checks the key and the revision inside the transaction. The second writer gets `conflict`, `refused` or the kept answer; seq never skips or repeats. Event ids are random per process (G15). | Built (REG29, REG34) |
| **Partition from its store** | The store is a local file today. A failing call answers `unavailable` and `/readyz` reports the database as not ready. | Built (REG31, REG42). A server store (Postgres) needs a connection deadline: **Open** with that store. |
| **Partition from the compiler** | In process today (see above). | Open (out-of-process compiler) |
| **Store full or unwritable** | The transaction fails and rolls back; the command answers `unavailable`, reported through `onError`. Nothing half-written. | Built (REG31; SQLITE_FULL is one more driver error on the same path) |
| **A second writer holds the lock** | The write waits up to 5 seconds, then fails as `unavailable` (G9). | Built; no test makes a lock wait (R8 forbids timing tests). |
| **Clock jumps** | Time comes from `now`; order comes from `seq` and revisions, never from time. | Built |

## Readiness

`Registry.ready()` answers `/readyz` with one check, `database`: the store opens and reads its schema. `/livez` is the process answering, served by the Gateway (P4).
