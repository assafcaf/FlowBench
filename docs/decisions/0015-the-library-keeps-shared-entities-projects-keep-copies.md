# ADR-0015: The Library keeps shared entities with frozen versions in its own database; a project keeps a copy of each entity it uses

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the independent reviewer, on assaf's standing delegation, 2026-12-03. It meets the core principles: the Library owns its data (ADR-0008), depends only on contracts, and a published workflow version stays whole on its own, so no run depends on the Library. Proposed by the Library thread on the coordinator's direction (2026-12-02).

## Context

Agents, skills, plugins, rules, artifact types and scripts live only inside each project's workflow document (`library`). There is no library shared across projects: the same agent is retyped or copied by hand. Find reads a catalog the browser pushes to the local server (`PUT /__flowbench/claude/catalog`, `.flowbench/catalog.json`), which a fresh browser once overwrote (S44). The agreed model (compiler-model.md) makes Agent, Skill and Plugin primitives that are versioned and owned on their own. ADR-0008 says each service owns its data; ADR-0013 gives projects, drafts and versions to the Registry.

## Decision

- **What it keeps.** An entity has a kind (one of the six collections of a document's `library`) and a name, unique per kind and never reused. It has a revision that every change raises by one, and versions v1, v2, … each frozen with its definition, note, who published it and the Judge that passed it. Retire takes it out of every list and search and keeps its versions.
- **Projects keep copies, not links.** A workflow document still carries every entity it uses in its own `library`. A published workflow version is whole and frozen on its own, and a run never depends on the Library. The Library is where copies come from and are promoted to; `entity.match` says which Library version a copy equals, if any.
- **Only valid entities are kept.** A definition is kept only when the Judge (a port; `judgeEntity` in core) passes it: its kind's schema, and for a plugin F22 and F23 (no credential). A shared entity must be whole on its own, unlike a draft.
- **Where.** In its own SQLite database (better-sqlite3, ADR-0010), behind the `LibraryStore` contract, so a Postgres store can follow. Nothing in a browser.
- **How writers meet, retries and order.** As the Registry (ADR-0013): optimistic concurrency on the revision, the idempotency key kept with its answer in the same transaction, and one gap-free event stream.
- **Find.** `find.entities` ranks the Library's own entities by their words, inside the service. `find.workflows` reads the Registry's catalog through the Catalog port and ranks it through the Ranker port (`rankCatalog` in core, the same ranking as the app and MCP). The Library depends on no other package than contracts.

## Consequences

- The same agent, skill or plugin is defined once and used by any project, and a change to it is a new version that projects take when they choose.
- No run, published version or draft changes when the Library changes. The cost is that a project's copy can fall behind; the editor shows it with `entity.match`.
- A secret can't reach the shared Library: F23 is judged before anything is kept.
- Find no longer depends on what a browser pushed; the catalog is the Registry's.
- Two services now answer reads the web app made from one document; the web cut-over (P5) maps each screen (docs/library-spec.md §6).

## Alternatives considered

- **Projects link to Library versions (`agent: planner@3`) instead of copying.** One source of truth, but a published workflow version would no longer be whole: compiling or running it would need the Library at that moment, and the Registry's version hash would not cover what runs. A lock (as `package-lock.json` pins npm packages) could fix the hash, but needs a document format change and a resolver in the compile path. Revisit when layers and overrides arrive.
- **Keep the Library inside the Registry.** One service fewer, but entities have their own lifecycle and readers (Library pages, Find, the plugin catalogue), and the Registry's unit is a project. Keeping them apart keeps each store small and each contract about one thing.
- **Keep invalid definitions, marked not usable (as the Registry keeps versions that do not compile).** History is kept, but a shared Library is a source others copy from; a broken or secret-bearing entry would spread. Drafts stay in projects, where the editor shows their problems.
- **Find inside the web app only.** No service, but MCP and other clients need the same answers, and the catalog would stay a browser push.
