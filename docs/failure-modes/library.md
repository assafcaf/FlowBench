# Failure modes: the Library

Rules D3 and A6 of `docs/engineering-standard.md`. For each input the Library takes, this page says what happens when it is missing, malformed, duplicated, late or out of order, and which test proves it. Then it gives the service's failure model. Test names are rule ids from `docs/library-spec.md` §7 (LIB1–LIB66), each tied there to its test.

What is written here is what `packages/library` does today. A row marked **Open** names the piece that builds it.

## Inputs

### A request envelope

| Case | What happens | Proven by |
|---|---|---|
| Missing or not an object | Refused as `invalid`: "The request is not a FlowBench request". | LIB17 |
| Malformed (a field missing, a bad time, an extra field) | Refused as `invalid`, naming the field. | LIB17 |
| Unknown type | Refused as `invalid`, naming what the Library knows. | LIB18 |
| Another body version | Refused as `incompatible`. | LIB19 |
| A command with no idempotency key | Refused as `invalid`. | LIB20 |

### A command body

| Case | What happens | Proven by |
|---|---|---|
| Missing field, wrong type, extra field, a bad name | Refused as `invalid` by the type's schema, naming the field. | LIB21 |
| A definition that is not JSON, too deep or too large | Refused as `invalid`, naming where (L1, L10). | LIB22 |
| A definition the Judge does not pass (schema, F22, F23) | Refused as `invalid`, with its problems in `details`; nothing is written (L4, L6). | LIB13, LIB14, LIB34 |
| A publish whose definition names another entity | Refused as `invalid`: names never change. | LIB7 |
| Duplicated (same key, same request) | The first answer, and the work done once. | LIB27, LIB29 |
| Duplicated key, another request | Refused as `refused`. | LIB28, LIB29 |
| Late (the entity moved on since the caller read it) | Refused as `conflict`, with the revision now (L12). | LIB24, LIB29, LIB36 |
| Out of order (a change to an entity not made yet, or retired) | `not_found`. | LIB9, LIB23 |
| A new entity whose name is taken in its kind, also by a retired one | Refused as `refused` (L8). | LIB9, LIB23, LIB29 |
| Nothing to publish | Refused as `refused` (L11). | LIB6 |
| An entity at its most versions, or the Library at its most entities | Refused as `refused` (L3). | LIB25, LIB26 |

### A query body

| Case | What happens | Proven by |
|---|---|---|
| Malformed | Refused as `invalid`, naming the field. Nothing is written. | LIB21, LIB61 |
| An entity or version that does not exist, or a retired entity | `not_found` (a retired entity's versions are still read), naming the newest when a number is missing. | LIB8, LIB9, LIB23 |
| A definition to match that is not JSON or too large | Refused as `invalid`. | LIB12 |
| Duplicated, late, out of order | A query changes nothing, so a repeat answers the state now. | LIB61 |

### What the ports answer

| Case | What happens | Proven by |
|---|---|---|
| The Judge answers outside its contract | The command fails as `unavailable`, reported through `onError`; nothing is kept. | LIB30 |
| The Judge names more problems than the bound | The first 49 and one that says how many more (L6). | LIB14 |
| The catalog answers outside its contract, goes back in id order, gives an empty page with a next one, or never ends | The search fails as `unavailable`, reported. | LIB51 |
| The catalog holds more projects than one search reads | Answered with `complete: false` (L15). | LIB50 |
| The ranker answers outside its contract, names a project or workflow it was not handed, repeats one, or gives more than asked | The search fails as `unavailable`, reported: a ranker can never invent a workflow. | LIB52 |
| The catalog is empty, or the one project is not live | Answered with no hits; the ranker is not asked. | LIB49, LIB53 |

### What the store gives back

| Case | What happens | Proven by |
|---|---|---|
| A row in a shape the Library does not write | `LibraryStoreError` naming it; the request fails as `unavailable`. | LIB39 |
| A definition that is not JSON, not a definition, or named for another entity | `LibraryStoreError` naming it. | LIB40 |
| Events that skip or repeat | `LibraryStoreError`; never passed on. | LIB41 |
| A kept answer that is not JSON | `LibraryStoreError`; the request fails as `unavailable`. | LIB42 |
| An entity whose newest version is missing or hashes otherwise | `LibraryFault`, reported; `unavailable`. | LIB32 |

## The service's failure model (A6)

| Event | What happens | Built |
|---|---|---|
| **Crash** in the middle of a command | A write is one SQLite transaction: it is all there or not at all. The caller sends again with the same key and gets the first answer, or does the work once. | Yes (LIB27, LIB35) |
| **Restart** | Everything is in the database; nothing in process memory matters across requests (R11). | Yes (LIB35) |
| **Two processes on one store** | The write lock serialises writes; key, name, room and revision are checked inside the transaction; seq stays gap-free. | Yes (LIB29, LIB36) |
| **The Registry is down (partition)** | `find.workflows` fails as `unavailable`; every other request is answered. Nothing the Library keeps depends on the Registry. | Yes (LIB51) |
| **The store is full or does not answer** | `unavailable`, reported; `/readyz` says not ready. | Yes (LIB31, LIB38) |
| **A database of another schema or service** | The Library refuses to open it (L9). | Yes (LIB37) |
| **Served over HTTP behind the Gateway** | **Open:** the Gateway thread mounts `handle`, `hello` and `ready` (ADR-0004, in one process for now). | No |
