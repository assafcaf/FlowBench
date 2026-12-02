# Assumptions register

This page lists every choice the code makes that neither the workflow nor a contract decides. Each one has a reason and an owner who approves it, as rule R10 of the engineering standard requires. It starts with the engine (`packages/engine`).

**Status:**
- **Proposed** is waiting for assaf.
- **Approved** and **Rejected** are assaf's decisions.
- **Changed** means the old behaviour was a shortcut and the code now does what the row says.

## Policy defaults (a workflow can set these in its plan)

| # | What the engine does | Why | Status |
|---|---|---|---|
| E1 | When a workflow sets no `checkTries`, a failed output check goes back to the agent **2** times. The third failure halts the step. | Two tries let an agent fix a real mistake. More tries tend to repeat the same failure. | Proposed |
| E2 | When a workflow sets no `sameAsks`, the step halts once the agent has ended the same way **3** times in a row. "The same way" means the same question, or the same missing outputs. So the person is asked twice, and the third time halts. | This stops a loop the person can't end by answering. | Proposed |

## Reading what an agent did

| # | What the engine does | Why | Status |
|---|---|---|---|
| E3 | **A turn "asks the person" when its text asks.** That means its last paragraph ends with "?", or it ends with a list of choices under a question, or one of its last three paragraphs holds a "?". | ACP has no signal that says "this turn is a question", so the engine reads the agent's own words and adds nothing to its prompt. The risk is that a rhetorical "?" is read as a question. **The alternative:** a workflow declares a question output, such as a file the agent writes, and the engine reads only that. | Proposed. This is the most important one to decide. |
| E4 | **An output is missing** when the file is absent after the turn, or unchanged since before the turn. | A step's output is new work. A file left as it was isn't this try's work. | Proposed |
| E5 | A try that a loop sent back, and that doesn't ask anything, may keep its earlier output unchanged. | A reviewer's loop can find nothing to change. Calling that "missing" would make the agent change something for no reason. | Proposed |
| E6 | Repetition is counted per instance and per cause. The cause is the set of missing outputs when outputs are missing, even when the agent words its question differently each time. It is the question's text only when every output is there. | Before this was fixed, rewording made the count start again, so a step could ask forever. The test suite found it (S07). | Changed |
| E7 | A turn whose stop reason is not `end_turn` (refusal, `max_tokens`, `max_turn_requests`, or any other) halts the step and names the reason. | These are the ACP stop reasons where the agent didn't finish. Going on would act on unfinished work. | Proposed |

## Runs and scopes

| # | What the engine does | Why | Status |
|---|---|---|---|
| E8 | A nested workflow succeeded when it ended `done` or `success`, ignoring case. Any other result halts its block. | These are the plan's result words for success. The others (`failure`, `cancelled`, `halted`) mean the block did not do its job. | Proposed |
| E9 | A workflow whose stages all finished without reaching an End ends `done`. | That workflow did everything it defines. | Proposed |
| E10 | Merging work that conflicts halts the step and names the files. Retry does the work again from the run branch as it is now. | The workflow decides how to avoid conflicts. The engine never redoes work by itself. | Approved (principle of 2026-12-02) |
| E11 | After a crash or a Resume, an interrupted turn starts a **fresh** session from its brief. What it wrote stays. | Half a turn can't be continued reliably. A fresh session from the brief is the step as defined. | Proposed |
| E12 | The run keeps **its own copy** of the plan it started with. | A caller that changes its own plan object must never change a run in flight. The test suite found the aliasing. | Changed |

## Text the engine fills in

| # | What the engine does | Why | Status |
|---|---|---|---|
| E13 | In a step that isn't per item, `{item}` reads `1`. Outside a copy, `{copy}` reads `1`. | A step that isn't per item is one item. Paths stay the same shape either way. | Proposed |
| E14 | A copy's own item list goes in `.work/runs/<run>/copies/<copy>/`. | This is the platform's run folder, inside the run's checkout. | Proposed |
| E15 | The commit made before a step is named `<workflow>: before <step>`. | It tells a reader of the history where each step began. | Proposed |
| E16 | A required repository value that is missing or empty halts the step before any work starts. | Working without it would act on a brief with a hole in it. | Proposed |
| E17 | A `{param:x}` placeholder whose value nobody set, and which the brief marks optional, is removed. A required one is E16. | The brief marks the value optional, so leaving it out is what the workflow said. | Proposed |

## Bounds (rule R5)

| # | Bound | What happens at it | Status |
|---|---|---|---|
| B1 | One pump takes at most 10,000 actions before handing work to the workers. | Reaching it is a fault. The run is marked faulted with the last action taken. It never stops silently. | Changed (it stopped silently before) |
| B2 | A group of copies or items with `max` below 1 | It is refused when the plan is built, not treated as 1. | Changed (it was treated as 1 silently before) |

## The service runtime contract (`packages/contracts/src/service.ts`)

| # | What the code does | Why | Status |
|---|---|---|---|
| C1 | A Node version that is not a plain release (a nightly, a release candidate, or one written with a leading "v") is refused at startup, even when its number is above the minimum. | Pre-releases are not supported by Node for production, and we test only releases. | Proposed |
| C2 | A variable under the service's own prefix that the service does not define is refused at startup. | A misspelt setting that is silently ignored runs the service with a default nobody chose. | Proposed |
| C3 | A service that declares no readiness checks is ready as soon as it answers. | Readiness is "every declared check passes". A service's failure model (A6) must declare the checks it needs; a service with no dependency has none. | Proposed |

## The standard's checks (`packages/checks`)

| # | Bound | What happens at it | Status |
|---|---|---|---|
| C4 | A package is read at most 16 folders deep and 5,000 code files wide. | Reaching it is a `CheckFault` (exit 2), never a partial answer. Today's largest standard package has under 40 files. | Proposed |
| C5 | Only workspace globs of the form `<dir>/*` are understood. | Any other form is a `CheckFault`, so a new form is never misread as "no packages". | Proposed |

## The Registry (`packages/registry`, `packages/contracts/src/registry.ts`)

| # | What the Registry does | Why | Status |
|---|---|---|---|
| G1 | **Bounds of a document:** at most 4 MiB as JSON in UTF-8, and at most 64 levels deep. A request may carry the most documents an import holds (200 versions and a draft), each at that bound. Past it, the request is refused as `invalid`, naming where. | The largest example today (`examples/pad-like`) is 23 KB, so 4 MiB is about 180 times it. A bound keeps one request from filling the store or the memory of a process. | Proposed |
| G2 | **A page** holds at most 100 items, and 50 when the caller names none. | Every list is bounded (R5); a client pages with `after` or `before`. | Proposed |
| G3 | **A project keeps every version**, up to 10,000. The next publish past that is refused, and says to make a new project. | Runs and history point at versions, so none is dropped. The old app kept only the newest 50, and a pinned run could lose its version. | Proposed |
| G4 | **An import** brings at least 1 and at most 200 versions. | The old app kept at most 50 per project; 200 leaves room for a hand-made import. | Proposed |
| G5 | **Ids and words:** a project id is 1 to 64 lower-case letters, digits or dashes, not starting with a dash. A name is 1 to 200 characters, trimmed. A note is at most 2,000 characters. | Ids go in URLs, event bodies and database keys, so they have one plain form. | Proposed |
| G6 | **Problems of a version that does not compile:** at most 50 are kept, each at most 2,000 characters. With more, the first 49 are kept and the 50th says how many were left out. | The first problems are what a person fixes first; a bound keeps one version's row small. | Proposed |
| G7 | **Idempotency keys** are at most 200 characters, and each is kept with its answer for as long as the store lives. The same key with another request is refused. | A retry after a lost answer must get the first answer, however late. Keys don't expire yet; a purge with a stated age is later work, recorded here so it is not forgotten. | Proposed |
| G8 | **Delete retires a project.** It leaves every list and answers `not_found`, its versions stay in the store, and its id is never used again. | A run, an event or a link may name the project or its versions; an id that came back as another project would mislead them. Removing data for good is a separate, later operation. | Proposed |
| G9 | **The database names its schema and its service.** `meta.schema` must be `1` and `meta.service` must be `registry`, or the Registry refuses to open it. A second process waits up to 5 seconds for the write lock, then the write fails as `unavailable`. | A newer schema or another service's file is never read by guesswork (ADR-0008). Writes are short; a lock held longer than 5 seconds means something is wrong, and failing says so. | Proposed |
| G10 | **A document's identity** is SHA-256 over its canonical JSON: object keys sorted by UTF-16 code unit, no whitespace, numbers as JavaScript writes them. An object key whose value is undefined counts as absent, as `JSON.stringify` writes it; an undefined array item, NaN, infinity, a bigint, a function, a symbol or a non-plain object is refused. The text kept is the document as sent, except that the five outer fields (`format`, `harness`, `library`, `workflows`, `root`) come first. | Two documents with the same values are one version, whatever order their keys were written in. Keeping the sent order elsewhere keeps the editor's own comparisons stable. | Proposed |
| G11 | **Publishing a draft that equals the newest version is refused.** | A version is a change someone made; an empty one would only add noise to history and to what runs are pinned to. | Proposed |
| G12 | **One draft per project, shared by everyone.** A change names the revision it read, and is refused as `conflict` when the project moved on. Nothing is merged. | The person decides what to keep after reading the newer state. A silent last-writer-wins is how a fresh browser once overwrote the catalog. Per-person drafts wait for users and auth. | Proposed |
| G13 | **One event stream for the whole Registry**, `registry`, with seq 1, 2, 3 … and no gaps. | A client follows every change in order from one number. Writes are rare, so one stream is not a bottleneck. | Proposed |
| G14 | **A draft save that changes nothing writes nothing:** no event and no new revision. | Autosave sends the same draft often; only real changes are history. | Proposed |
| G15 | **Event ids come from the composition root** (`crypto.randomUUID()`), never a counter, so two processes on one store can't make the same id. | The events table refuses a repeated id, which would fail the write. | Proposed |
| G16 | **A draft is proven only in its outer shape** (`WorkflowDocument`); the full workflow schema and the compile rules are the compiler's to judge, when a version is published. | A draft is work in progress and may be unfinished; the editor shows its problems. A version records them (assaf, 2026-12-02: a version that doesn't compile is kept, not runnable). | Proposed |
