# Failure modes: the Compiler

Rules D3 and A6 of `docs/engineering-standard.md`. For each input the Compiler takes, this page says what happens when it is missing, malformed, duplicated, late or out of order, and which test proves it. Then it gives the service's failure model. Test names are rule ids from `docs/compiler-spec.md` §7, each tied there to its test.

## Inputs

### A request envelope

| Case | What happens | Proven by |
|---|---|---|
| Missing or not an object, a field missing or extra | Refused as `invalid`: "The request is not a FlowBench request", naming the field. | CMP10 |
| Unknown type (also a name an object has, such as `toString`) | Refused as `invalid`, naming what the Compiler knows. | CMP11 |
| Another body version | Refused as `incompatible`. | CMP12 |
| Duplicated | Every request is a query: the same request gets the same answer, and nothing changes. A key is ignored. | CMP2, CMP14 |
| Late or out of order | Nothing depends on order: the Compiler keeps no state. | CMP2 |

### A body

| Case | What happens | Proven by |
|---|---|---|
| Missing field, wrong type, extra field | Refused as `invalid` by the type's schema, naming the field. | CMP13 |
| A document in another format | Refused as `invalid`. | CMP7 |
| A document past 4 MiB or 64 levels (K1) | Refused as `invalid`, naming the bound. | CMP15 |
| A document that does not compile | Answered: `runnable: false` with every finding, errors first (not a refusal). | CMP4, CMP5 |
| More findings than an answer carries (K3) | The first ones and one that counts the rest. | CMP19 |
| An unknown target | A finding (T1), not runnable. | CMP6 |
| A snapshot past its bounds (K4) | Refused as `invalid`. | CMP16 |
| A path that could leave the repository | Refused as `invalid` (SE4). | CMP17 |
| A lock in a lock's format but not its shape | Refused as `invalid`, naming the file. | DRS12 |
| Text at a lock's place that is not a lock | Passed over, as an applier always has. | DRS11 |
| A pinned harness this compiler does not make | Refused as `refused`, naming both hashes. | DRS7 |
| An intent (`DRESS_PENDING_PATH`) left by a dress that stopped | The plan finishes that dress. | DRS5, DRS15 |
| An intent for another harness | Passed over; the planner refuses that dress as it always has. | DRS16 |

### What the core gives back

| Case | What happens | Proven by |
|---|---|---|
| An answer the contract refuses (a bad path, a missing field) | `CompilerFault`, reported through `onError`; answered `unavailable`. | CMP18 |
| A throw (an `Error` or anything else) | The same. | CMP18 |
| A harness with no run plan, a plan `checkRunPlan` refuses, a refusal with no finding | The same. | CMP22 |

### Configuration at startup

| Case | What happens | Proven by |
|---|---|---|
| Node older than the minimum | Refused at start (`incompatible`). | CMP31 |
| Any `FLOWBENCH_COMPILER_*` variable (it has no settings) | Refused at start, naming the variable, never its value. | CMP32 |
| A kit that is not a kit | Refused at start, naming what is wrong. | CMP33 |

## The service's failure model

| Failure | What happens | State |
|---|---|---|
| **Crash** | Nothing is lost: the Compiler keeps nothing. A caller asks again and gets the same answer. | Built (CMP2) |
| **Restart** | Nothing to reopen. | Built |
| **Two processes** | Independent: the same request gets the same answer from each (K7). | Built (CMP2) |
| **Partition** | It calls nothing. A caller that cannot reach it gets no answer; the Registry then answers `unavailable` and keeps nothing (REG30). | Built |
| **Store full** | It has no store. | — |
| **An applier stops part way through the effects** | The intent written first lets the next plan finish the dress; the lock is written last; the intent is removed last. | Built (DRS5, DRS15) |
| **A request that takes too long** | Compiling is bounded by the input bounds (K1); it does no I/O. A deadline per request comes with its own process. | **Open** (with the HTTP door, A7) |

## Readiness

`Compiler.ready()` answers `/readyz` with one check, `kit`: the kit it started with was proven. `/livez` is the process answering, served by whoever mounts it.
