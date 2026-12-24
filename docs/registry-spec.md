# The Registry (`registry/1`)

The Registry keeps what people design: projects, the one shared draft of each, and the versions they publish. It keeps them in its own database, and nothing else reads that database (ADR-0008). Every client reaches it only through the `registry/1` contract (ADR-0003). This file is the contract the code and its tests hold to (rule D1).

- **Contract:** `packages/contracts/src/registry.ts`.
- **Service:** `packages/registry` (`Registry.handle`, `SqliteRegistryStore`, `openRegistry`).
- **Decision:** ADR-0013. **Failure modes:** `docs/failure-modes/registry.md`. **Assumptions:** G1–G21 in `docs/assumptions.md`.

## 1. What it keeps, and what it does not

| It keeps | It does not keep |
|---|---|
| Projects: an id, a name, a revision, when made and changed, and whether retired | Runs, their logs or their files (the engine) |
| Each project's draft: one workflow document, shared by everyone | Repositories, their settings or secrets (Repos) |
| Versions: frozen documents, numbered, each with its note, who published it, and what it compiled to | Anything in a browser (ADR-0008) |
| Results recorded against a version's harness pin: a task, its trials and successes, optionally its cost, note and link (ADR-0064) | How a run that made a result went: that is the engine's, or the runner's outside FlowBench |
| The events of every change, in one stream | Chats, inbox items, insights |

The **catalog** is not kept: it is a read, `catalog.list`, of every live project at its newest version. Nobody writes it, so a fresh browser has nothing to push and can't overwrite it. This replaces `PUT /__flowbench/claude/catalog` and `.flowbench/catalog.json`.

## 2. The contract

Every request is an envelope (`RequestEnvelope`), proven first. Its `type` names a command or a query, and its body is proven by that type's schema. A command needs an `idempotencyKey`. Every answer can be proven by the client with `RegistryAnswers[type]`.

| Command | Does | Answers |
|---|---|---|
| `project.create` | Makes a project. Its document becomes v1, and its draft starts there. | `ProjectSummary` |
| `draft.save` | Replaces the draft, from the revision the caller read. | `ProjectSummary` |
| `version.publish` | Freezes the draft as the next version, with a note. | `VersionSummary` |
| `version.republish` | Publishes a `plan-unreadable` version again as the next version: its document unchanged, built by today's compiler, with a note that says so. Refused for any other version, naming why (G20, ADR-0058). | `VersionSummary` |
| `draft.reset` | Sets the draft to what a version holds (discard, or start from an earlier one). | `ProjectSummary` |
| `project.rename` | Renames the project. | `ProjectSummary` |
| `project.delete` | Retires the project (G8). | `{project, revision}` |
| `project.import` | Brings a project with its history, once, from the old app's browser storage. | `ProjectSummary` |
| `project.starter` | The first project, made once by the Registry when it has none; every caller gets the same one (G18). | `{made, project: ProjectSummary}` |
| `result.record` | Records a result against a version, kept under its harness pin (ADR-0064, G21), with what ran (`ran`: the version's `build`, whose hash must be the pin, or an `installed` harness, whose lock hash is kept as said) and the `context` the pin leaves out. A version that never compiled is refused. The project's revision does not move; one `ResultRecorded` event carries it as it is, so open tabs read that pin's results again. | `RecordedResult` |
| `result.withdraw` | Withdraws a result recorded by mistake, with a reason: it stays listed, marked, and no summary counts it. Once withdrawn it stays as it was. The first withdrawal writes `ResultWithdrawn`. | `RecordedResult` |

| Query | Answers |
|---|---|
| `project.list`, `project.get` | Live projects, a page at a time (`after`, `limit` ≤ 100) |
| `draft.get` | The draft, its revision, its hash and the version it started from |
| `version.list`, `version.get` | Versions newest first; one version with its document and problems; `republish` says why one cannot run as it is kept (G20) |
| `version.plan` | A runnable version's run plan, proven again, with the hash and root it pins |
| `version.build` | A runnable version's build (ADR-0058): the harness it was compiled to, kept under its pin, which a run dresses as it is |
| `catalog.list` | Every live project at its newest version |
| `result.list` | A version's results (all those under its harness pin), newest first, a page at a time (`before`) |
| `result.summary` | A version's results per task (split by a `context` key when `by` names one), and over all tasks: records, trials, successes, the rate and its 95% Wilson interval (`successInterval`), each cost with the trials that reported it, and how many ran an installed harness. Withdrawn results are not counted |
| `events.read` | The events after a seq, in order, and the `head`: the newest seq it holds (where a reader of what comes next starts, the live stream's `registry` topic) |

Refusals use the one `ServiceError` shape. `invalid`: the request breaks the contract. `not_found`: no such project or version, or the project was deleted. `conflict`: the project moved on since the caller read it; read again, then decide (not retryable as sent). `refused`: an id is taken, the draft has nothing new to publish, a bound is reached, a key was reused, a version doesn't compile, or a version asked to be published again is not `plan-unreadable`. `unavailable`: the store or the compiler failed; nothing was changed. `incompatible`: another major, or another body version.

## 3. States

A project has two states: **live** and **retired**. One function moves it, `Registry` command by command, and every change adds one to its revision.

```
            create / import
                  │
                  ▼
   ┌────────── live ──────────┐
   │  draft.save, publish,    │  delete
   │  reset, rename           ├─────────▶ retired (never live again; id never reused)
   └──────────────────────────┘
```

Inside a live project, the draft and the versions relate like this:

```
 versions:   v1 ── v2 ── v3          frozen; a number is never reused or changed
                    ▲      ▲
 draft:      basedOn│      │publish freezes the draft as v(n+1); basedOn = n+1
                    └─ reset sets the draft to a version's document; basedOn = that version
 draftChanged = (draft hash ≠ newest version's hash)
```

## 4. Concurrency, idempotency and order

- **Optimistic concurrency (G12).** Every command that changes a project names the revision it read (`expectedRevision`). The store checks it inside the write's transaction. When it no longer holds, the answer is `conflict` with the revision now. Nothing is merged and nothing is overwritten: two browsers, two tabs, or the assistant and a person can't lose each other's work (stress S44, the old catalog overwrite).
- **Idempotency (G7).** A command's answer is kept under its key, in the same transaction as the change. The same key and the same request get the first answer, and the work is done once. The same key with another request is refused. A key is kept 7 days (`KEY_DAYS`, as the engine's P11); after that it names a new request.
- **One stream (G13).** Every change writes one event in the same transaction. Its seq is the next one in the Registry's single stream, with no gaps. A client that reads `events.read` from its last seq sees every change, in order, once; each answer names the `head`, so a client that wants only what comes next starts there.
- **The compiler is a port.** `version.publish`, `project.create` and `project.import` ask the `Definitions` port to compile each new version. Its answer is proven, and a plan must pass `checkRunPlan`. A compiler that breaks this is a fault, so nothing is kept. The Registry doesn't depend on the compiler package; its composition root passes one in.

## 5. What the engine reads (for piece P4)

To start a run from a published version, the caller asks `version.plan {project, version}`. The answer is the `StartRun` fields the Registry owns:

| `StartRun` field | From `version.plan` |
|---|---|
| `plan` | `plan`, proven by `checkRunPlan` on the way out |
| `versionHash` | `hash` (`sha256:` over the canonical document, G10) |
| `version` | `version` |
| `workflow` | `root`, or an entry of `plan.entries` the person picked |

A version that doesn't compile is refused (`refused`, with its problems in `details`), so the engine is never handed a plan nobody proved. A version that cannot run as it is kept is refused with `details.republish` too, and the message names the way on (G20): `does-not-compile`, open it as a draft, fix it and publish; `plan-unreadable`, publish it again as the next version.

## 6. Cut-over of the web app (for piece P5)

The web app keeps today's projects, drafts and versions in localStorage (`apps/web/src/store/persist.ts`, `projects.ts`, `versions.ts`). The cut-over replaces each with a Registry call through the Gateway:

| Today (browser) | With the Registry |
|---|---|
| `flowbench.projects.v1`, `flowbench.project.<id>.v1` | `project.list`, `project.create`, `project.rename`, `project.delete` |
| `flowbench.doc.v1` and `flowbench.draft.v1`, autosaved | `draft.get`, `draft.save` with `expectedRevision` |
| `flowbench.history.<id>.v1`, the newest 50 | `version.list`, `version.get`, `version.publish` (all kept, G3) |
| Open an earlier version as a draft | `draft.reset` |
| `PUT /catalog` from the browser | Nothing: `catalog.list` reads the Registry |

Each browser's storage is imported once with `project.import`, keyed by a hash of what it holds, so a second import of the same data is answered, not repeated. Then the app stops writing localStorage.

## 7. Rules and the tests that prove them

| Rule | What holds | Tests | Not tested because |
|---|---|---|---|
| REG1 | A project is made with v1 holding its document; its draft starts on v1, at revision 1. | `packages/registry/test/registry.test.ts` › is made with v1 holding its document and a draft that starts there (REG1) | — |
| REG2 | A document comes back with every value as sent; the five outer fields first, the rest in their order. Its hash is over canonical JSON. | `packages/registry/test/registry.test.ts` › (REG2) | — |
| REG3 | A project is renamed; live projects list in id order, a page at a time. | `packages/registry/test/registry.test.ts` › is renamed, and lists in id order a page at a time (REG3) | — |
| REG4 | A deleted project leaves every list and answers `not_found`; its versions stay in the store (G8). | `packages/registry/test/registry.test.ts` › when deleted, leaves every list and answers not_found, and its versions are kept (REG4) | — |
| REG5 | A draft saves only from the revision it was read at; every change adds one to the revision (G12). | `packages/registry/test/registry.test.ts` › saves only from the revision it was read at, and every save adds one (REG5) | — |
| REG6 | A draft save that changes nothing writes nothing (G14). | `packages/registry/test/registry.test.ts` › a save that changes nothing writes nothing (REG6, G14) | — |
| REG7 | The draft resets to any version: discard, or start again from an earlier one. | `packages/registry/test/registry.test.ts` › resets to any version: discard, or start again from an earlier one (REG7) | — |
| REG8 | Publish freezes the draft as the next number, with who published it and the note; later drafts never change it. | `packages/registry/test/registry.test.ts` › freezes the draft as the next number, with who and why (REG8) | — |
| REG9 | A version that does not compile is kept, not runnable, with its problems; its run plan is refused (assaf, 2026-12-02). | `packages/registry/test/registry.test.ts` › (REG9, assaf 2026-12-02) | — |
| REG10 | `version.plan` gives a run its plan, proven again by `checkRunPlan`, with the hash and root it pins. | `packages/registry/test/registry.test.ts` › gives a run its plan, proven, with the hash and the root it pins (REG10) | — |
| REG11 | Publish is refused when the draft equals the newest version (G11). | `packages/registry/test/registry.test.ts` › is refused when the draft equals the newest version (REG11, G11) | — |
| REG12 | Versions list newest first, a page at a time; a missing number names the newest. | `packages/registry/test/registry.test.ts` › lists newest first a page at a time, and names the newest when a number is missing (REG12) | — |
| REG13 | Import keeps each version's number, time and note, and the draft; the next publish follows the newest. | `packages/registry/test/registry.test.ts` › (REG13) | — |
| REG14 | Import is refused when numbers do not rise, or the id is taken. | `packages/registry/test/registry.test.ts` › is refused when numbers do not rise, and when the id is taken (REG14) | — |
| REG15 | The catalog is every live project at its newest version, never a draft; it is only read. | `packages/registry/test/registry.test.ts` › (REG15) | — |
| REG16 | Events form one stream, seq 1, 2, 3 … with no gaps; each is a contract event (G13). | `packages/registry/test/registry.test.ts` › one stream, seq 1, 2, 3 … with no gaps, each one a contract event (REG16) | — |
| REG16a | `events.read` names the `head`, the newest seq the Registry holds (0 when none), whatever page it answers (G13, FLOW-120). | `packages/registry/test/registry.test.ts` › every page names the head, where a reader of what comes next starts | — |
| REG17 | No query writes, whether it is answered or refused (S42). | `packages/registry/test/queries.test.ts` › never write: every query type, answered or refused, leaves the store as it was (REG17) | — |
| REG18 | The envelope is proven before anything reads it. | `packages/registry/test/refusals.test.ts` › is proven before anything reads it (REG18) | — |
| REG19 | An unknown request type is refused, naming what the Registry knows. | `packages/registry/test/refusals.test.ts` › names an unknown type and what the Registry knows (REG19) | — |
| REG20 | A body version other than 1 is refused as `incompatible`. | `packages/registry/test/refusals.test.ts` › refuses another body version as incompatible (REG20) | — |
| REG21 | A command needs an idempotency key. | `packages/registry/test/refusals.test.ts` › a command needs an idempotency key (REG21) | — |
| REG22 | Every body is proven by the schema of its type, naming the field. | `packages/registry/test/refusals.test.ts` › every body is proven by its type, naming the field (REG22) | — |
| REG23 | Every document is JSON within its bounds, in the request and on its own (G1, G10). | `packages/registry/test/refusals.test.ts` › must be JSON within its bounds (REG23, G1, G10); `packages/registry/test/refusals.test.ts` › (REG23, G1); `packages/registry/test/refusals.test.ts` › is refused in every command that takes one, and a bad import version is named (REG23) | — |
| REG24 | A missing project is `not_found`; a taken id is refused, also after a delete (G8). | `packages/registry/test/refusals.test.ts` › (REG24, G8) | — |
| REG25 | A stale revision is a `conflict` for every command that changes a project (G12). | `packages/registry/test/refusals.test.ts` › a stale revision is a conflict for every command that changes a project (REG25, G12) | — |
| REG26 | A project at its most versions refuses another (G3). | `packages/registry/test/refusals.test.ts` › a project at its most versions refuses another (REG26, G3) | — |
| REG27 | The same key and request answers what it answered first, and does the work once (G7). | `packages/registry/test/refusals.test.ts` › the same key and request answers what it answered the first time, and does it once (REG27) | — |
| REG28 | The same key with another request is refused (G7). | `packages/registry/test/refusals.test.ts` › the same key with another request is refused (REG28) | — |
| REG29 | Requests that race are settled inside the write: replayed, taken, stale or refused. | `packages/registry/test/refusals.test.ts` › a request that lands while another works is settled inside the write: replayed, taken, stale or refused (REG29) | — |
| REG30 | A compiler that breaks the Definitions contract fails the command as `unavailable`, reported, with nothing changed. | `packages/registry/test/refusals.test.ts` › a compiler that breaks its contract fails the command loudly and changes nothing (REG30); `packages/registry/test/refusals.test.ts` › a compiler answer that is not an object is named as the answer (REG30) | — |
| REG31 | A store that fails answers `unavailable`, reports it, and makes the Registry not ready. | `packages/registry/test/refusals.test.ts` › a store that fails answers unavailable, reports it, and is not ready (REG31) | — |
| REG32 | What the store gives back that does not hold is a fault, never passed on. | `packages/registry/test/refusals.test.ts` › what the store gives back that does not hold is a fault, never passed on (REG32) | — |
| REG33 | Everything survives a restart. | `packages/registry/test/store.test.ts` › keeps everything across a restart (REG33) | — |
| REG34 | Two Registries on one file never lose a change or a seq (G12, G13). | `packages/registry/test/store.test.ts` › two Registries on one file never lose a change or a seq (REG34, G12, G13) | — |
| REG35 | A database of another schema, or of another service, is refused (G9, ADR-0008). | `packages/registry/test/store.test.ts` › refuses a database of another schema (REG35, G9); `packages/registry/test/store.test.ts` › refuses a database of another service (REG35, G9) | — |
| REG36 | A row in a shape the Registry does not write is a `RegistryStoreError` naming it. | `packages/registry/test/store.test.ts` › a row in a shape it does not write is a RegistryStoreError naming it (REG36) | — |
| REG37 | Stored text that is not JSON, or not a document, is named. | `packages/registry/test/store.test.ts` › text that is not JSON, or not a document, is named (REG37) | — |
| REG38 | A version whose runnable flag and kept plan disagree is named. | `packages/registry/test/store.test.ts` › a version whose runnable flag and kept plan disagree is named (REG38) | — |
| REG39 | Events that skip or repeat are named, never passed on. | `packages/registry/test/store.test.ts` › events that skip or repeat are named, never passed on (REG39) | — |
| REG40 | A kept answer that is not JSON is named. | `packages/registry/test/store.test.ts` › a kept answer that is not JSON is named (REG40) | — |
| REG41 | A change for a project that is not there, or a new one without its draft, is refused by the store. | `packages/registry/test/store.test.ts` › a change for a project that is not there, or a new one with no draft, is a RegistryStoreError (REG41) | — |
| REG42 | A closed store is not ready, and says why. | `packages/registry/test/store.test.ts` › a closed store is not ready, and says why (REG42) | — |
| REG43 | The Registry opens its own database in its data folder and is ready (A5). | `packages/registry/test/start.test.ts` › opens its own database in its data folder and is ready (REG43) | — |
| REG44 | An older Node is refused at startup (A5, ADR-0009). | `packages/registry/test/start.test.ts` › refuses an older Node, naming both versions (REG44) | — |
| REG45 | A missing, relative or misspelt setting is refused at startup, and no value is echoed (A5, SE2). | `packages/registry/test/start.test.ts` › refuses a missing, relative or misspelt setting, never echoing a value (REG45) | — |
| REG46 | A database that cannot open is named at startup. | `packages/registry/test/start.test.ts` › says why when its database cannot open (REG46) | — |
| REG47 | The same values hash the same, whatever the key order (G10). | `packages/registry/test/canonical.test.ts` › the same values hash the same, whatever the key order (REG47) | — |
| REG48 | The text keeps the order it was written in. | `packages/registry/test/canonical.test.ts` › keeps the text in the order it was written, and an object with no prototype is plain (REG48) | — |
| REG49 | A symbol is not JSON. | `packages/registry/test/canonical.test.ts` › a symbol is not JSON (REG49) | — |
| REG50 | A value that throws while it is read is not swallowed. | `packages/registry/test/canonical.test.ts` › a value that throws while read is not swallowed (REG50) | — |
| REG51 | A request is named by its fields and held to its own bounds (G1). | `packages/registry/test/canonical.test.ts` › a request is named by its fields, and is refused past its own bounds (REG51) | — |
| REG52 | Every request type is a command or a query, never both, and has an answer schema. | `packages/contracts/test/registry.test.ts` › every request type is a command or a query, never both, and each has an answer (REG52) | — |
| REG53 | A document keeps every field it is sent; only its outer shape is proven. | `packages/contracts/test/registry.test.ts` › (REG53) | — |
| REG54 | Ids, hashes and names are held to their forms (G5). | `packages/contracts/test/registry.test.ts` › ids, hashes and names are held to their forms (REG54) | — |
| REG55 | An import brings at least one version and at most its bound (G4). | `packages/contracts/test/registry.test.ts` › an import brings at least one version and at most its bound (REG55) | — |
| REG56 | Events are facts of the one stream. | `packages/contracts/test/registry.test.ts` › events are past tense facts of one stream (REG56) | — |
| REG58 | A key is kept 7 days, then forgotten: the same request replays until then, and afterwards the key names a new request (G7, P11). | `packages/registry/test/refusals.test.ts` › a key is kept 7 days, then forgotten, as the engine keeps its own (REG58, G7, P11) | — |
| REG59 | The age is worked out from the clock the Registry is given; a clock that is not ISO 8601 is a fault (G7). | `packages/registry/test/refusals.test.ts` › the age is worked out from the clock it is given, and a clock that is not ISO 8601 is a fault (REG59, G7) | — |
| REG60 | A schema 1 file is upgraded in place when the Registry is opened with its clock: a copy is kept as `<file>.schema-1.bak`, the data is unchanged, and a key kept from schema 1 replays for 7 more days; a schema it does not know is still refused (G9). A new file is made in one commit, its request index included; only an upgraded file gets the index after (FLOW-117). | `packages/registry/test/store.test.ts` › upgrades a schema 1 file in place when it is given the clock, keeping a copy (REG60, G9); `packages/registry/test/store.test.ts` › still refuses a schema it does not know, even with the clock (REG60, G9); `packages/registry/test/store.test.ts` › makes a new file in one commit, its request index included (REG60, G9) | — |
| REG61 | A project's name is unique among live projects, compared without case or extra spaces; create, rename and import with a name in use are refused with a free one to use; `project.create` may leave the id to the Registry (G17, ADR-0052). | `packages/registry/test/refusals.test.ts` › a name a live project uses is refused on create, whatever its case and spacing, with a free one to use (REG61) | — |
| REG62 | The starter project is made by the Registry, once, inside the write: `project.starter` makes it (as `p1`, or a new id if `p1` was used) only when no live project exists, and otherwise answers with the first live project and `made: false`, so every tab that asks gets the same project and none is refused (G18, ADR-0052). | `packages/registry/test/refusals.test.ts` › is made once, as p1, and every later ask gets that same project (REG62); `packages/registry/test/refusals.test.ts` › asked by many tabs at once, makes one project and gives each the same answer; `packages/registry/test/refusals.test.ts` › a starter that read no project but lost the write to another gets the other one | — |
| REG63 | Names an old publish overwrote are given back once per store, at start: a project whose newest name came from a rename written right after its own `VersionPublished` with that version's harness name gets the name it had before the first such rename in a row, as a `ProjectRenamed` whose `causation` is the rename it undoes. A name a person set later stays; a name another live project uses now is kept and said; deleted projects are left; the fix is recorded in `meta` and never runs again (G19). | `packages/registry/test/names.test.ts` › are given back once, as a rename caused by the one it undoes, and said (REG63); `packages/registry/test/names.test.ts` › never touch a name a person set: a rename after the publish-rename, or one that follows no publish; `packages/registry/test/names.test.ts` › keep the name when another live project uses the old one now, and leave duplicates as they are | — |
| REG64 | Drafts are brought to a document format once per store, at start (`upgradeDrafts`, the stack's `adopt-derived-names` fix for ADR-0052): a project with no draft change is left, published versions are never touched, a draft that differs from its newest version only in format is reset to that version (`DraftReset`), and any other draft is saved upgraded (`DraftSaved`); each write is keyed by the fix, the project and its revision, a project that changed meanwhile is left, and the fix is recorded in `meta` (N7, QA P13-4). | `packages/registry/test/drafts-upgrade.test.ts` › resets a draft that differs only in format, upgrades a changed one, leaves the rest, once (REG64); `packages/stack/test/front.test.ts` › a stray draft the old editor wrote on open reads as no change once upgraded, and a save in the old format is upgraded as it is written | — |
| REG65 | A draft save takes the current format as part of that write (`RegistryOptions.upgrade`, N7): the draft is kept upgraded, and a draft equal to the newest version once both are in the current format is kept as that version, so it is no change; published versions are never upgraded. | `packages/registry/test/drafts-upgrade.test.ts` › a real change on an older-format version is kept in the current format, and one only in format is no change (REG65) | — |
| REG70 | A version is kept with its build, content-addressed by its pin (the hash of its intent files, ADR-0058); `version.build` gives it to a run with that pin. | `packages/registry/test/builds.test.ts` › keeps the build a version is published with, and gives it to a run with its pin (REG70) | — |
| REG71 | A version that does not compile has no build: `version.build` refuses it. | `packages/registry/test/builds.test.ts` › a version that does not compile has no build to give (REG71) | — |
| REG72 | Versions published before builds were kept get theirs once per store, at start (`recordBuilds`, ADR-0058): each runnable one is compiled once by today's compiler, its build kept under its new pin, and `rebuilt {compiler, at, previous}` recorded and shown; from then on it is never compiled again. Versions that never compiled are left. Reads never write: before the upgrade, `version.build` finds nothing and compiles nothing. The fix is recorded in `meta`. | `packages/registry/test/builds.test.ts` › records each older version’s build once, at start, rebuilt with today’s compiler, and a read never writes (REG72) | — |
| REG73 | A version today's compiler cannot build is marked `republish: 'does-not-compile'` and nothing else; `version.plan` refuses it saying to open it as a draft, fix it and publish, with `details.republish`. | `packages/registry/test/builds.test.ts` › a version today’s compiler cannot build is marked to publish again, and a run of it is refused saying so (REG73) | — |
| REG75 | At every start (`judgePlans`, G20), a version kept as runnable whose plan is in a format this FlowBench cannot read is judged once by compiling its document today: one that compiles is marked `plan-unreadable`, and `version.plan` refuses it saying to publish it again as the next version. Before it is judged it reads as not runnable with the format as its problem. What it compiled to is kept as it was, and a judged version is never compiled again. | `packages/registry/test/republish.test.ts` › is judged at start: it compiles today, so it is marked plan-unreadable and a run of it is refused saying to publish it again (REG75) | — |
| REG76 | `version.republish` publishes a `plan-unreadable` version again as the next version: the same document and hash, today's build and plan, a note that says why, `VersionPublished.republishOf`; a draft that holds that document stands on the new version; the old version is kept as it was. | `packages/registry/test/republish.test.ts` › is published again as the next version, unchanged, with today’s build, and the old one is kept as it was (REG76); `apps/web/test/registry/cutover.test.ts` › Save version with no change publishes it again, unchanged, and then has nothing to publish again | — |
| REG77 | A version whose unreadable plan does not compile today is marked `does-not-compile` with today's problems; `version.republish` and `version.plan` refuse it, naming the first problem and saying to fix it in a draft. | `packages/registry/test/republish.test.ts` › that does not compile today is marked does-not-compile, and publishing it again is refused, naming the problem (REG77) | — |
| REG78 | A version an older store marked `build-missing` reads as `does-not-compile`. | `packages/registry/test/republish.test.ts` › a version an older store marked build-missing reads as does-not-compile (REG78) | — |
| REG79 | `version.republish` is refused for a version that runs as it is, one that never compiled, one that is not there, and at a stale revision. | `packages/registry/test/republish.test.ts` › is refused for a version that never compiled, one that is not there, and at a stale revision (REG79); `packages/registry/test/republish.test.ts` › is published again as the next version, unchanged, with today’s build, and the old one is kept as it was (REG76) | — |
| REG74 | A compiler that does not answer stops the upgrade unrecorded, so the next start goes on from the versions not done yet. | `packages/registry/test/builds.test.ts` › a compiler that does not answer leaves the upgrade unrecorded, so the next start goes on (REG74) | — |
| REG75 | A problem's message is a sentence for a person and its compile rule a field (`rule`), never in the text: a compiler's "F31: …" and problems kept before the field existed read as the sentence alone with the rule moved to `rule` (`sentenceOf`, at the port and when a version is read). | `packages/registry/test/problems.test.ts` › reads a rule-prefixed message from the compiler as the sentence with its rule, and keeps it so (REG75); `packages/registry/test/problems.test.ts` › reads a problem kept with its rule in the text as the sentence with its rule (REG75); `packages/registry/test/problems.test.ts` › moves only a leading rule id, and keeps a rule the problem already names | — |
| REG57 | A request envelope is strict; its body is left for its type. | `packages/contracts/test/registry.test.ts` › a request envelope is strict, and its body is left for its type (REG57) | — |
| REG80 | A result is kept under the version's harness pin, with who recorded it and when. | `packages/registry/test/results.test.ts` › keeps a result under the version’s harness pin and answers it with who recorded it and when (REG80) | — |
| REG81 | `result.summary` adds results up per task and over all tasks, with the 95% Wilson interval, and each cost over the trials that reported it. | `packages/registry/test/results.test.ts` › rolls results up per task with the 95% Wilson interval, and costs over the trials that reported them (REG81) | — |
| REG82 | Versions with one harness pin share their results; another pin's are apart. | `packages/registry/test/results.test.ts` › shares results between versions with one harness, and keeps another harness’s apart (REG82) | — |
| REG83 | `result.list` gives results newest first, a page at a time. | `packages/registry/test/results.test.ts` › lists results newest first, a page at a time (REG83) | — |
| REG84 | A result whose `build` hash is not the version's pin, for a version that never compiled, or for a version or project that is not there is refused, and nothing is written; an `installed` hash is kept as said. | `packages/registry/test/results.test.ts` › refuses a result for another harness, a version that cannot run, a version or project that is not there (REG84) | — |
| REG85 | A result body that breaks the contract (counts, cost, link, task, `ran`, `context` keys and their number) is `invalid`. | `packages/registry/test/results.test.ts` › refuses a body that breaks the contract: more successes than trials, an empty cost, a link that is not http(s), a long task (REG85) | — |
| REG86 | Recording a result does not move the project's revision; it writes one `ResultRecorded` event carrying that revision, and a retry writes none. | `packages/registry/test/results.test.ts` › does not move the project’s revision, writes one ResultRecorded event at it, and a draft saved from it still lands (REG86) | — |
| REG87 | A result is recorded once per idempotency key; the key for another result is refused. | `packages/registry/test/results.test.ts` › records once per idempotency key, and refuses the key for another result (REG87) | — |
| REG88 | One pin holds at most `results` results and `resultTasks` tasks (G21); past either, the result is refused naming the bound. | `packages/registry/test/results.test.ts` › refuses a result past the bounds of one harness, and records nothing (REG88) | — |
| REG89 | `result.record` is a command: it needs an idempotency key. | `packages/registry/test/results.test.ts` › is a command: without an idempotency key it is refused (REG89) | — |
| REG90 | `successInterval` is the 95% Wilson interval, inside [0, 1], exact at none or all. | `packages/contracts/test/registry.test.ts` › gives the 95% Wilson interval of a success rate, inside 0 and 1 and exact at none or all (REG90) | — |
| REG91 | `result.record` is a command, its body is proven, and `RegistryEvent` is open: a reader skips a type it does not know. | `packages/contracts/test/registry.test.ts` › records a result as a command whose body is proven, and keeps the event union open (REG91) | — |
| REG92 | `result.summary` with `by` splits each task by that `context` key, and every task counts the results that ran an installed harness. A `by` that is not a key is `invalid`. | `packages/registry/test/results.test.ts` › splits a summary by a context key and counts results that ran an installed harness (REG92) | — |
| REG93 | `result.withdraw` marks a result with who, when and why: it stays listed and no summary counts it, and the first withdrawal writes one `ResultWithdrawn` at the project's revision; withdrawing it again, or retrying its key, changes nothing and writes no event; a result or project that is not there is `not_found`. | `packages/registry/test/results.test.ts` › withdraws a result: it stays listed, marked, and no summary counts it, and once withdrawn it stays as it was (REG93) | — |
| REG94 | A version keeps its results, and takes new ones, when its kept plan becomes unreadable or it no longer compiles: results follow the build's pin, not the plan. | `packages/registry/test/results.test.ts` › keeps a version’s results when its kept plan becomes unreadable, and still takes new ones (REG94) | — |
| REG95 | `events.read` reads past an event type a newer Registry wrote, keeping its place (`last`) in the stream (ADR-0055). | `packages/registry/test/results.test.ts` › reads past an event type a newer Registry wrote, keeping its place in the stream (REG95) | — |
| REG96 | A published version names its `parent` (the version its draft started from) and its `branch` (the draft's); version 1 is on `main` with no parent. `draft.reset` with a new `branch` starts a branch from any version; numbers stay one sequence and `latest` is the newest on any branch. `VersionPublished` and `DraftReset` name them (ADR-0065). | `packages/registry/test/branches.test.ts` › records each version’s parent and branch: main from the start, a new branch from any version, one number sequence (REG96) | — |
| REG97 | `draft.reset` names an existing branch only at that branch's head, else it is `refused` naming the head; with no name the draft goes on the version's own branch (from an older version: a revert on it). A name outside the pattern is `invalid`. | `packages/registry/test/branches.test.ts` › continues a branch only from its head under its name, and without a name starts again on the version’s own branch (REG97) | — |
| REG98 | `version.publish` refuses a draft that holds exactly the version it started from, also when a save brought it back to it. | `packages/registry/test/branches.test.ts` › refuses to publish a draft that holds exactly the version it started from (REG98) | — |
| REG99 | A project holds at most `branches` branches (G22); a new one past it is `refused` naming the bound and the way on; an existing one still continues. | `packages/registry/test/branches.test.ts` › refuses a new branch past the bound, naming the way on (REG99) | — |
| REG100 | `version.republish` puts the new version on the republished version's branch with it as the parent; a draft holding that document moves to the new version and its branch. | `packages/registry/test/branches.test.ts` › republishes a version on its own branch with it as the parent, and moves a draft holding it to that branch (REG100) | — |
| REG101 | A store from before branches gains the columns at open: its versions have no parent and are on `main`, as is its draft; the next version names its parent. | `packages/registry/test/branches.test.ts` › gives a store from before branches parent-less versions on main, and its draft on main (REG101) | — |
| REG102 | `project.import` keeps numbers, not lineage: imported versions have no parent and are on `main`. | `packages/registry/test/branches.test.ts` › imports versions with no parent, on main (REG102) | — |
| REG103 | A draft on a branch is judged against its parent in the current format: the format upgrade resets it to its parent and keeps its parent and branch; a save equal to the parent keeps the parent itself; publishing a copy of the parent, or of the newest version in the current format, is `refused`. | `packages/registry/test/branches.test.ts` › judges a draft on a branch against its parent, not the newest, in the current format (REG103) | — |
| REG104 | `project.protect` sets the whole list of protected parts (ADR-0066) against the revision it read: each part once, the revision raised, one `ProjectProtected` carrying the list. `ProjectSummary` and `Draft` answer it; an empty list answers none. The answer names the parts the draft does not hold (`absent`), which are kept. | `packages/registry/test/protect.test.ts` › sets the whole list as a person’s write: each part once, the revision raised, one event, answered by the project and its draft (REG104) | — |
| REG105 | `draft.save` with `keep: "protected"` that changes, adds or removes a protected Library entity, step (its connections included) or parameter is `refused` with reason `protected-part`, `details.parts` naming each, and saves nothing; the same save without `keep` is a person's and is saved. | `packages/registry/test/protect.test.ts` › refuses a save that must keep protected parts when it changes one, naming each, and saves nothing (REG105) | — |
| REG106 | Such a save may change everything else, the layout of a protected workflow included, and a retried key gets its kept answer. | `packages/registry/test/protect.test.ts` › lets a save that must keep protected parts change everything else, the layout of a protected workflow included (REG106) | — |
| REG107 | What points at a protected part is part of it: a step naming a protected agent or script, or a protected workflow, keeps naming it (a new use is no change), and `root` stays while a workflow or step is protected. A part absent before and after is kept; a copy's provenance and key order do not count. | `packages/registry/test/protect.test.ts` › keeps what points at a protected part, and the root while a workflow or step is protected (REG107) | — |
| REG108 | The comparison is in the current format (N7), on both sides: a draft kept in an older format is not read as changed, nor is a save that brings the draft back to its base kept in an older format. | `packages/registry/test/protect.test.ts` › compares a protected part in the current format, so a draft kept in an older one is not changed by being upgraded (REG108) | — |
| REG109 | The list is bounded (G23): past `protectedParts` parts, a collection that is not a key, a name past `partChars`, or an unknown kind is `invalid`. | `packages/registry/test/protect.test.ts` › bounds the list: at most the parts G23 allows, each named within its length, and anything else is invalid (REG109) | — |
| REG110 | A store from before protected parts gains the column at open, with nothing protected. | `packages/registry/test/protect.test.ts` › gives a store from before protected parts the column at open, with nothing protected (REG110) | — |
| REG111 | `proposal.open` opens a named proposal from a version (ADR-0067) with its own revision 1, `by` the person, without moving the project's revision; `ProposalOpened` carries the project's revision unmoved and `proposalRevision`. With no `branch` the version must be its branch's head; an existing branch only at its head; a name in use is `refused`; a version that is not there is `not_found`. `proposal.list` and `proposal.get` answer it. | `packages/registry/test/proposals.test.ts` › opens a proposal from a branch’s head with its own revision, leaving the project’s revision where it was (REG111) | — |
| REG112 | `proposal.save` names the proposal's revision: the draft's and other proposals' saves never refuse it, nor it them. A stale revision is `conflict`; a save that changes nothing writes nothing; a retried key gets its kept answer. | `packages/registry/test/proposals.test.ts` › saves a proposal from its own revision: the draft and other proposals never refuse it, nor it them (REG112) | — |
| REG113 | `proposal.publish` names the proposal's and the project's revisions, publishes the next version with `parent` its `basedOn` on its branch, and closes it in the same write; `VersionPublished` names the proposal; the draft is untouched. A branch whose head moved on, or a proposal holding its parent, is `refused`; a stale project revision is `conflict`. | `packages/registry/test/proposals.test.ts` › publishes a proposal as the next version on its branch, with its parent, and closes it in the same write (REG113) | — |
| REG114 | `proposal.close` closes it without publishing (`ProposalClosed`); then it is `not_found`, and its name may be used again. | `packages/registry/test/proposals.test.ts` › closes a proposal without publishing it, and then it is gone (REG114) | — |
| REG115 | A project holds at most `proposals` open proposals and `grantProposals` opened with a grant (G24), past which opening is `refused` naming the bound; a save with `via: "grant"` reaches only a proposal opened with a grant, else `refused` with reason `grant-scope`. | `packages/registry/test/proposals.test.ts` › bounds proposals, and those opened with a grant on their own, and keeps an agent out of a person’s proposal (REG115) | — |
| REG116 | A proposal save with `keep: "protected"` is refused when it changes a protected part (ADR-0066); the store refuses a save compared against a protected list that changed meanwhile. | `packages/registry/test/proposals.test.ts` › keeps the project’s protected parts in a proposal saved with keep, and checks the list inside the write (REG116) | — |
| REG117 | Deleting a project closes its proposals in the same write. | `packages/registry/test/proposals.test.ts` › closes a retired project’s proposals with it (REG117) | — |
| REG118 | A proposal that holds its parent is `refused` at publish also when the parent is kept in an older format (N7): opened from it, or saved back to it. | `packages/registry/test/proposals.test.ts` › refuses to publish a proposal that holds its parent kept in an older format, opened or saved back to it (REG118) | — |