# The Library (`library/1`)

The Library keeps the building blocks every project shares: agents, skills, plugins (MCP servers), rules, artifact types and scripts. Each one is an **entity**, named once per kind, with frozen versions v1, v2, … . The Library also answers **Find**: its own entities by their words, and the workflows of every project, which it reads from the Registry's catalog. It keeps its entities in its own database, and nothing else reads that database (ADR-0008). Every client reaches it only through the `library/1.0` contract (ADR-0003). This file is the contract the code and its tests hold to (rule D1).

- **Contract:** `packages/contracts/src/library.ts`.
- **Service:** `packages/library` (`Library.handle`, `SqliteLibraryStore`, `openLibrary`).
- **Ports' compiler side:** `packages/core/src/library` (`judgeEntity`, `rankCatalog`).
- **Decision:** ADR-0015. **Failure modes:** `docs/failure-modes/library.md`. **Assumptions:** L1–L15 in `docs/assumptions.md`.

## 1. What it keeps, and what it does not

| It keeps | It does not keep |
|---|---|
| Entities: a kind, a name never reused, a revision, the description its newest version shows, and whether retired | A project's own copies of entities (they live in its workflow document, in the Registry) |
| Versions: frozen definitions, numbered, each with its note, who published it, and the Judge that passed it | Secrets: a plugin names `${NAME}`, never a value (F23, judged before anything is kept) |
| The events of every change, in one stream | Projects, drafts, versions of workflows (the Registry), runs (the engine) |
| | Anything in a browser (ADR-0008) |

**How a project uses the Library (ADR-0015).** A workflow document carries a copy of each entity it uses in its `library`, exactly as today. So a published workflow version is whole on its own, frozen with the very definitions it ran with, and a later change in the Library never changes a run. The Library is where copies come from (`entity.get`, `entity.version`) and go back to (`entity.create`, `entity.publish`). `entity.match` tells the editor how a copy stands: the version it equals, or that it changed in the project.

**Find replaces the browser's catalog.** `find.workflows` reads the Registry's `catalog.list` (every live project at its newest version) through the Catalog port, so nothing is pushed from a browser and nothing is kept in `.flowbench/catalog.json`.

## 2. The contract

Every request is an envelope (`RequestEnvelope`), proven first. Its `type` names a command or a query, and its body is proven by that type's schema. A command needs an `idempotencyKey`. Every answer can be proven by the client with `LibraryAnswers[type]`.

| Command | Does | Answers |
|---|---|---|
| `entity.create` | Adds an entity of a kind. Its definition, judged valid, becomes v1. The name is the definition's `name`. | `EntitySummary` |
| `entity.publish` | Freezes a new definition, judged valid, as the next version, from the revision the caller read. The name never changes. | `EntityVersionSummary` |
| `entity.retire` | Retires the entity (L8). | `{kind, name, revision}` |

| Query | Answers |
|---|---|
| `entity.list` | Live entities of one kind, in name order, a page at a time (`after`, `limit` ≤ 100) |
| `entity.get` | A live entity with its newest definition |
| `entity.versions`, `entity.version` | Versions newest first; one version with its definition (a retired entity's too) |
| `entity.match` | For a definition: the live entity's newest version, and the version that holds exactly this definition, if one does |
| `find.entities` | Live entities whose name or description hold every word, best first (§5) |
| `find.workflows` | Workflows of every live project, or one, at its newest version, best first, with how many projects were searched and whether that was all (§5) |
| `events.read` | The events after a seq, in order |

Refusals use the one `ServiceError` shape. `invalid`: the request breaks the contract, or the Judge finds the definition is not a valid entity (its problems in `details`). `not_found`: no such entity or version, or it was retired. `conflict`: the entity moved on since the caller read it; read again, then decide. `refused`: a name is taken, a definition equals the newest version, a bound is reached, or a key was reused. `unavailable`: the store or a port failed; nothing was changed. `incompatible`: another major, or another body version.

## 3. States

An entity has two states: **live** and **retired**. One function moves it, `Library` command by command, and every change adds one to its revision.

```
              create
                │
                ▼
   ┌──────── live ────────┐
   │  publish             │  retire
   │  (v1 → v2 → v3 …)    ├─────────▶ retired (never live again; name never reused; versions kept)
   └──────────────────────┘
```

## 4. Concurrency, idempotency and order

- **Optimistic concurrency (L12).** `entity.publish` and `entity.retire` name the revision they read (`expectedRevision`). The store checks it inside the write's transaction; when it no longer holds, the answer is `conflict` with the revision now. Nothing is merged or overwritten.
- **Idempotency (L7).** A command's answer is kept under its key, in the same transaction as the change. The same key and request get the first answer, done once; the same key with another request is refused. A key is kept 7 days (`KEY_DAYS`, as the engine's P11); after that it names a new request.
- **One stream (L13).** Every change writes one event in the same transaction, with the next gap-free seq.
- **The ports.** The Library depends only on contracts. Its composition root passes in three ports, and the Library proves each answer:
  - **Judge** `check(kind, definition)` → `{ok: true}` or `{ok: false, problems}`. A definition is kept only when the Judge passes it: a shared entity must be whole on its own (L4). `judgeEntity` in core judges the kind's schema, and for a plugin F22 and F23.
  - **Catalog** `page(after, limit)` → what the Registry's `catalog.list` answers. In one process it is `registry.handle({type: 'catalog.list', …})`.
  - **Ranker** `rank(query, candidates, limit)` → hits. `rankCatalog` in core is the same words-first ranking as the app's Find and MCP's `find_workflow` (docs/search.md). Every hit must name a project and a workflow it was handed, once, within the limit: a ranker can never invent a workflow.
  - A port that breaks its contract is a fault: the request fails as `unavailable`, the fault is reported, and nothing is kept.

## 5. Find

- **`find.entities`** is words, not meaning, and pure: an entity matches when every word of the search is in its name or its description, whole or as the start of a word. Weights: the whole name 8, a whole word of the name 4, the start of one 2, inside the name 1, a whole word of the description 1.5, the start of one 1. Ties go by kind (agent, skill, plugin, rule, artifact, script), then name. Each hit says where its words were found (L14).
- **`find.workflows`** walks the catalog a page at a time, reads at most 1,000 projects (L15), and says `complete: false` when there were more, never cutting silently. With `project`, it searches that one project, or answers nothing when it is not live. Meaning beyond words stays with the agent rerank of docs/search.md, on top of these candidates.

## 6. For the Gateway and the web cut-over

The Gateway mounts `library.handle` beside the Registry's, as the Registry does (ADR-0004: in one process for now), with `judge = {judge: '@flowbench/core <version>', check: (k, d) => Promise.resolve(judgeEntity(k, d))}`, `catalog = {page: (after, limit) => registry.handle(<catalog.list envelope>).then(r => r.ok ? r.value : Promise.reject(…))}` and `ranker = {ranker: …, rank: (q, c, n) => Promise.resolve(rankCatalog(q, c, n))}`.

The web app today keeps the Library only inside each project's document, and pushes every project to `PUT /__flowbench/claude/catalog` for Find. With the Library:

| Today | With the Library |
|---|---|
| Library pages read `doc.library` | The project's copies still come from `doc.library`; "From the Library" lists `entity.list`, and adding one copies `entity.get` into the draft |
| No shared library across projects | `entity.create` / `entity.publish` from a project's copy ("Save to the Library"); `entity.match` shows "up to date", "vN available" or "changed here" |
| `PUT /catalog` from the browser, `.flowbench/catalog.json` | Nothing: `find.workflows` reads the Registry's catalog |
| Plugin gallery hard-coded in the app | Unchanged for now; seeding it as Library entities is later work |

In the web app (apps/web/src/library/service.ts, Shared.tsx): every Library tab has "From the Library" (`entity.list`; adding copies `entity.get` into the draft under a free name), and an entity page shows its copy's standing from `entity.match` as glyph + word (Up to date, vN available, Changed here, Not in the Library) with one action: "Save to the Library" (`entity.create`, or `entity.publish` naming the revision `entity.get` read) or "Use vN". A copy with problems shows them instead: the Library keeps only valid entities (L4). Tests: apps/web/test/registry/library.test.ts.

**Where a copy came from (`library.from`, 2026-12-06, tech lead on authoring QA).** The document records, per collection and name, the Library version a copy was taken from or saved as: `{version, hash}`, the hash being that version's content hash as the Library gives it. It sits outside every entity, so `entity.match` and the entity's identity are unchanged, and the compiler ignores it; it travels with export and import (an imported copy keeps its base, under its new name when it was renamed). "From the Library", "Save to the Library" and taking a version record it; a rename moves it, a delete drops it. A changed copy shows "Copy of Library vN · changed here", with "Publish to the Library as vM+1" and "Take Library's newest (vM)", only when this Library holds the recorded hash under that name (`entity.versions`); a base from another Library is not named, so the copy is "Changed here". Tests: packages/core/test/edit/library.test.ts, merge.test.ts, apps/web/test/registry/library.test.ts, tests/ui/library-copy.test.ts.

## 7. Rules and the tests that prove them

| Rule | What holds | Tests | Not tested because |
|---|---|---|---|
| LIB1 | An entity is made with v1 holding its definition, at revision 1. | `packages/library/test/library.test.ts` › is made with v1 holding its definition, at revision 1 (LIB1) | — |
| LIB2 | An entity comes back with every field as sent, in its order; its hash is over canonical JSON. | `packages/library/test/library.test.ts` › its hash is over canonical JSON (LIB2) | — |
| LIB3 | An entity shows its description, or a rule its text, on one line and cut to its bound. | `packages/library/test/library.test.ts` › shows its description, or a rule its text, on one line and cut to its bound (LIB3) | — |
| LIB4 | An entity lists in name order, one kind at a time, a page at a time. | `packages/library/test/library.test.ts` › lists in name order, one kind at a time, a page at a time (LIB4) | — |
| LIB5 | Publish freezes the definition as the next number, with who and why; earlier versions never change. | `packages/library/test/library.test.ts` › earlier versions never change (LIB5) | — |
| LIB6 | Publish is refused when the definition equals the newest version. (L11) | `packages/library/test/library.test.ts` › is refused when the definition equals the newest version (LIB6, L11) | — |
| LIB7 | Publish never renames: the definition keeps the entity name. | `packages/library/test/library.test.ts` › never renames: the definition keeps the entity name (LIB7) | — |
| LIB8 | Publish lists versions newest first a page at a time, and names the newest when a number is missing. | `packages/library/test/library.test.ts` › lists versions newest first a page at a time, and names the newest when a number is missing (LIB8) | — |
| LIB9 | Retire leaves every list and search, answers not_found, keeps its versions and its name. (L8) | `packages/library/test/library.test.ts` › leaves every list and search, answers not_found, keeps its versions and its name (LIB9, L8) | — |
| LIB10 | Retire a name is one per kind: the same name in another kind is another entity. | `packages/library/test/library.test.ts` › a name is one per kind: the same name in another kind is another entity (LIB10) | — |
| LIB11 | Match says which version of the live entity holds a definition, if any. | `packages/library/test/library.test.ts` › says which version of the live entity holds a definition, if any (LIB11) | — |
| LIB12 | Match proves the definition it is asked about. | `packages/library/test/library.test.ts` › proves the definition it is asked about (LIB12) | — |
| LIB13 | The Judge refuses a definition that is not a valid entity, naming its problems, and writes nothing. | `packages/library/test/library.test.ts` › refuses a definition that is not a valid entity, naming its problems, and writes nothing (LIB13) | — |
| LIB14 | The Judge names at most its bound of problems, and how many more there were. (L6) | `packages/library/test/library.test.ts` › names at most its bound of problems, and how many more there were (LIB14, L6) | — |
| LIB15 | The Judge is asked once per command, never by a query. | `packages/library/test/library.test.ts` › is asked once per command, never by a query (LIB15) | — |
| LIB16 | Events: one stream, seq 1, 2, 3 … with no gaps, each one a contract event. (L13) | `packages/library/test/library.test.ts` › one stream, seq 1, 2, 3 … with no gaps, each one a contract event (LIB16, L13) | — |
| LIB17 | A request is proven before anything reads it. | `packages/library/test/refusals.test.ts` › is proven before anything reads it (LIB17) | — |
| LIB18 | A request names an unknown type and what the Library knows. | `packages/library/test/refusals.test.ts` › names an unknown type and what the Library knows (LIB18) | — |
| LIB19 | A request refuses another body version as incompatible. | `packages/library/test/refusals.test.ts` › refuses another body version as incompatible (LIB19) | — |
| LIB20 | A request a command needs an idempotency key. | `packages/library/test/refusals.test.ts` › a command needs an idempotency key (LIB20) | — |
| LIB21 | A request every body is proven by its type, naming the field. | `packages/library/test/refusals.test.ts` › every body is proven by its type, naming the field (LIB21) | — |
| LIB22 | A definition must be JSON within its bounds. (L1) | `packages/library/test/refusals.test.ts` › must be JSON within its bounds (LIB22, L1) | — |
| LIB23 | The state: a missing entity is not_found; a taken name is refused. | `packages/library/test/refusals.test.ts` › a taken name is refused (LIB23) | — |
| LIB24 | The state: a stale revision is a conflict for every command that changes an entity. (L12) | `packages/library/test/refusals.test.ts` › a stale revision is a conflict for every command that changes an entity (LIB24, L12) | — |
| LIB25 | The state: an entity at its most versions refuses another. (L3) | `packages/library/test/refusals.test.ts` › an entity at its most versions refuses another (LIB25, L3) | — |
| LIB26 | The state: a Library at its most entities refuses another, counting retired ones. (L3) | `packages/library/test/refusals.test.ts` › a Library at its most entities refuses another, counting retired ones (LIB26, L3) | — |
| LIB27 | Idempotency: the same key and request answers what it answered first, and does it once. (L7) | `packages/library/test/refusals.test.ts` › the same key and request answers what it answered first, and does it once (LIB27, L7) | — |
| LIB28 | Idempotency: the same key with another request is refused. (L7) | `packages/library/test/refusals.test.ts` › the same key with another request is refused (LIB28, L7) | — |
| LIB29 | Idempotency: a request that lands while another works is settled inside the write: replayed, taken, full, stale or refused. | `packages/library/test/refusals.test.ts` › a request that lands while another works is settled inside the write: replayed, taken, full, stale or refused (LIB29) | — |
| LIB30 | What the Library relies on: a judge that breaks its contract fails the command loudly and changes nothing. | `packages/library/test/refusals.test.ts` › a judge that breaks its contract fails the command loudly and changes nothing (LIB30) | — |
| LIB31 | What the Library relies on: a store that fails answers unavailable, reports it, and is not ready. | `packages/library/test/refusals.test.ts` › a store that fails answers unavailable, reports it, and is not ready (LIB31) | — |
| LIB32 | What the Library relies on: what the store gives back that does not hold is a fault, never passed on. | `packages/library/test/refusals.test.ts` › what the store gives back that does not hold is a fault, never passed on (LIB32) | — |
| LIB33 | What the Library relies on: the hello takes the same major at a minor it speaks. | `packages/library/test/refusals.test.ts` › the hello takes the same major at a minor it speaks (LIB33) | — |
| LIB34 | What the Library relies on: names the problem without a place when the judge gives none. | `packages/library/test/refusals.test.ts` › names the problem without a place when the judge gives none (LIB34) | — |
| LIB35 | The store keeps everything across a restart. | `packages/library/test/store.test.ts` › keeps everything across a restart (LIB35) | — |
| LIB36 | The store two Libraries on one file never lose a change or a seq. (L12, L13) | `packages/library/test/store.test.ts` › two Libraries on one file never lose a change or a seq (LIB36, L12, L13) | — |
| LIB37 | The store refuses a database of another schema, or of another service. (L9) | `packages/library/test/store.test.ts` › refuses a database of another schema (LIB37, L9); `packages/library/test/store.test.ts` › refuses a database of another service (LIB37, L9) | — |
| LIB38 | The store a closed store is not ready, and says why. | `packages/library/test/store.test.ts` › a closed store is not ready, and says why (LIB38) | — |
| LIB39 | The store a row in a shape it does not write is a LibraryStoreError naming it. | `packages/library/test/store.test.ts` › a row in a shape it does not write is a LibraryStoreError naming it (LIB39) | — |
| LIB40 | The store text that is not JSON, or not a definition, or another name, is named. | `packages/library/test/store.test.ts` › text that is not JSON, or not a definition, or another name, is named (LIB40) | — |
| LIB41 | The store events that skip or repeat are named, never passed on. | `packages/library/test/store.test.ts` › events that skip or repeat are named, never passed on (LIB41) | — |
| LIB42 | The store a kept answer that is not JSON is named. | `packages/library/test/store.test.ts` › a kept answer that is not JSON is named (LIB42) | — |
| LIB43 | The store a change for an entity that is not there, or a new one without its version, is refused by the store. | `packages/library/test/store.test.ts` › a change for an entity that is not there, or a new one without its version, is refused by the store (LIB43) | — |
| LIB44 | find.entities holds every word: in the name first, then the description, whole words above their start. | `packages/library/test/find.test.ts` › holds every word: in the name first, then the description, whole words above their start (LIB44) | — |
| LIB45 | find.entities keeps to one kind when asked, and to its limit, ties by kind then name. | `packages/library/test/find.test.ts` › keeps to one kind when asked, and to its limit, ties by kind then name (LIB45) | — |
| LIB46 | find.entities ranks the same entities and words the same way every time. (L14) | `packages/library/test/find.test.ts` › ranks the same entities and words the same way every time (LIB46, L14) | — |
| LIB47 | find.entities cuts a long description to a window around the first word it found. | `packages/library/test/find.test.ts` › cuts a long description to a window around the first word it found (LIB47) | — |
| LIB48 | find.workflows ranks the workflows of every live project at its newest version. | `packages/library/test/find.test.ts` › ranks the workflows of every live project at its newest version (LIB48) | — |
| LIB49 | find.workflows searches one project when asked, and none that is not live. | `packages/library/test/find.test.ts` › searches one project when asked, and none that is not live (LIB49) | — |
| LIB50 | find.workflows says when the catalog holds more projects than one search reads, never cutting silently. (L15) | `packages/library/test/find.test.ts` › says when the catalog holds more projects than one search reads, never cutting silently (LIB50, L15) | — |
| LIB51 | find.workflows a catalog that breaks its contract fails the search as unavailable, reported. | `packages/library/test/find.test.ts` › a catalog that breaks its contract fails the search as unavailable, reported (LIB51) | — |
| LIB52 | find.workflows a ranker can never invent a workflow, repeat one, or give more than asked. | `packages/library/test/find.test.ts` › a ranker can never invent a workflow, repeat one, or give more than asked (LIB52) | — |
| LIB53 | find.workflows asks no ranker when there is nothing to search. | `packages/library/test/find.test.ts` › asks no ranker when there is nothing to search (LIB53) | — |
| LIB54 | openLibrary opens its own database in its data folder and is ready. | `packages/library/test/start.test.ts` › opens its own database in its data folder and is ready (LIB54) | — |
| LIB55 | openLibrary refuses an older Node, naming both versions. | `packages/library/test/start.test.ts` › refuses an older Node, naming both versions (LIB55) | — |
| LIB56 | openLibrary refuses a missing, relative or misspelt setting, never echoing a value. | `packages/library/test/start.test.ts` › refuses a missing, relative or misspelt setting, never echoing a value (LIB56) | — |
| LIB57 | openLibrary says why when its database cannot open. | `packages/library/test/start.test.ts` › says why when its database cannot open (LIB57) | — |
| LIB58 | Canonical JSON: the same values hash the same, whatever the key order; absent keys are absent. | `packages/library/test/canonical.test.ts` › absent keys are absent (LIB58) | — |
| LIB59 | Canonical JSON: refuses what JSON cannot carry, naming where. | `packages/library/test/canonical.test.ts` › refuses what JSON cannot carry, naming where (LIB59) | — |
| LIB60 | Canonical JSON: a value that throws while read is not swallowed. | `packages/library/test/canonical.test.ts` › a value that throws while read is not swallowed (LIB60) | — |
| LIB61 | Queries never write: every query type, answered or refused, leaves the store as it was. | `packages/library/test/queries.test.ts` › never write: every query type, answered or refused, leaves the store as it was (LIB61) | — |
| LIB62 | The contract: every request type is a command or a query, never both, and each has an answer. | `packages/contracts/test/library.test.ts` › every request type is a command or a query, never both, and each has an answer (LIB62) | — |
| LIB63 | The contract: a definition keeps every field it is sent; only its name is proven. | `packages/contracts/test/library.test.ts` › only its name is proven (LIB63) | — |
| LIB64 | The contract: kinds are the six collections of a document library; names keep the library form. | `packages/contracts/test/library.test.ts` › names keep the library form (LIB64) | — |
| LIB65 | The contract: searches are bounded: words, hits and a default. (L14) | `packages/contracts/test/library.test.ts` › searches are bounded: words, hits and a default (LIB65, L14) | — |
| LIB67 | A key is kept 7 days, then forgotten: the same request replays until then, and afterwards the key names a new request (L7, P11). | `packages/library/test/refusals.test.ts` › a key is kept 7 days, then forgotten, as the engine keeps its own (LIB67, L7, P11) | — |
| LIB68 | The age is worked out from the clock the Library is given; a clock that is not ISO 8601 is a fault (L7). | `packages/library/test/refusals.test.ts` › the age is worked out from the clock it is given, and a clock that is not ISO 8601 is a fault (LIB68, L7) | — |
| LIB69 | A schema 1 file is upgraded in place when the Library is opened with its clock: a copy is kept as `<file>.schema-1.bak`, the data is unchanged, and a key kept from schema 1 replays for 7 more days; a schema it does not know is still refused (L9). A new file is made in one commit, its request index included; only an upgraded file gets the index after (FLOW-117). | `packages/library/test/store.test.ts` › upgrades a schema 1 file in place when it is given the clock, keeping a copy (LIB69, L9); `packages/library/test/store.test.ts` › still refuses a schema it does not know, even with the clock (LIB69, L9); `packages/library/test/store.test.ts` › makes a new file in one commit, its request index included (LIB69, L9) | — |
| LIB66 | The contract: events are past tense facts of one stream. | `packages/contracts/test/library.test.ts` › events are past tense facts of one stream (LIB66) | — |
