# The Compiler (`compiler/1.1`)

The Compiler turns a workflow document into the two things the rest of FlowBench runs on: the **run plan** the engine walks, and the **harness** a repository is dressed with. It also plans how to **dress** a repository with a harness, and how to **undress** it, from a snapshot of what the repository holds. It keeps nothing. Every client reaches it only through the `compiler/1.0` contract (ADR-0003). This file is the contract the code and its tests hold to (rule D1).

- **Contract:** `packages/contracts/src/compiler.ts`.
- **Service:** `packages/compiler` (`Compiler.handle`, `openCompiler`, `definitionsOf`).
- **Core:** `packages/core` (`compile`, `runPlan`, `planDress`, `planUndress`): the compiler model's rules (C1–C36, F, T) live there, unchanged.
- **Decision:** ADR-0014. **Failure modes:** `docs/failure-modes/compiler.md`. **Assumptions:** K1–K8 in `docs/assumptions.md`.

## 1. What it does, and what it does not

| It does | It does not |
|---|---|
| Judge a document against the compile rules, and say every finding with its rule and where it points | Keep documents, versions or drafts (the Registry) |
| Compile a document to its run plan, proven by `checkRunPlan`, and to its harness, file by file | Run anything (the engine) |
| Name the harness by a hash over its files, so a version pins the harness it runs with | Read or write a repository: an applier reads the snapshot and applies the effects (the CLI today, the Repos service later) |
| Plan a dress or an undress from a snapshot, as ordered effects an applier makes without deciding anything | Add a word of its own to an agent's prompt: the plan carries the workflow's words only (`docs/engine.md`) |

**Deterministic.** The same request, compiler version and kit version always give the same answer, byte for byte (K7). Nothing reads a clock, draws randomness, or depends on where it runs. A document's identity leaves out its layout (moving a block on the canvas changes no hash).

## 2. The contract

Every request is a `RequestEnvelope`, proven first. Its `type` names a query, and its body is proven by that type's schema, then by its bounds (K1, K4). Every request is a **query**: it changes nothing, so it needs no idempotency key (one sent is ignored), and sending it twice is harmless. Every answer is proven by the contract before it leaves; a client proves it again with `CompilerAnswers[type]`.

| Query | Takes | Answers |
|---|---|---|
| `plan.compile` | `doc`, `targets?` | `{runnable: true, compiler, source, harness, root, plan, warnings}`, or `{runnable: false, compiler, problems}` |
| `harness.compile` | `doc`, `targets?` | `{runnable: true, compiler, source, harness, targets, files, warnings}`, or not runnable |
| `dress.reads` | `doc`, `targets?`, `harness` (the pin), `locks` (the state files found) | The paths an applier reads, the state files and base folders it always reads |
| `dress.plan` | `doc`, `targets?`, `harness` (the pin), `repo` (a `RepoSnapshot`), `options` | The steps, the blockers, the lock, the `effects` in order, `noop` |
| `install.reads` | `doc`, `targets?`, `harness` (the pin), `wayOfWorking?`, `locks` | `dress.reads` for the installable harness (part 2b) |
| `install.plan` | `doc`, `targets?`, `harness` (the pin), `wayOfWorking?`, `installed` (`{project, workflow, version}`), `repo`, `options` | `dress.plan` for the installable harness, `installed` written into the lock; a lock naming another project's or workflow's installed harness is a blocker (part 2b) |
| `undress.plan` | `repo`, `options` | The same, for taking the harness off |

- `harness` in an answer is `sha256:` over `path\0mode\0sha256\n` of every file in path order; `source` is `sha256:` over the document's canonical form without layout.
- Every query compiles the document one way, so `plan.compile`, `harness.compile` and the pin `dress.reads` and `dress.plan` check name **one hash**. **The pin is the hash of the harness's intent tree** (ADR-0058): what the workflow itself compiles to, read through `splitBuild` (`packages/core/src/compile/build.ts`). Plumbing (the kit's files, version stamps, the lock, origins) is left out, so a compiler or kit release that changes only plumbing keeps every pin. A dress lock names the whole tree's hash, not the pin.
- **The build is frozen** (ADR-0058). `plan.compile` answers the version's `build` (its harness files and source hash) and the Registry keeps it under the pin. `dress.*` and `install.*` take that `build`: once its intent files hash to the pin, its intent is dressed as it is and the document is not compiled, so a compiler release never breaks a published version. Its plumbing is today's (`freshPlumbing`, `packages/core/src/compile/plumbing.ts`): the kit's files (`fb.sh`), the line files, the compiler and kit named in the manifests and the lock, the platform's deny rules in Claude's settings, the hook runner (`claude-hook.mjs`) and its calls in those settings, and the Pi guard's code are laid from the release that runs. Which hooks an agent has is intent; how they reach the harness is plumbing, so hooks an older build wired in Claude agents' frontmatter (which Claude Code never runs headless) are taken out of it and wired as today wires them, with no republish. The pin proves the build as stored; after laying, the Compiler checks that the build still means the same (`meaningHash`: the intent view with Claude's agent hooks compared by agent, event, matcher, runtime and script, however wired), so a plumbing bug can never change a workflow's rules unseen, around the workflow's own part; the pin is checked again over the result. The plumbing the build was stored with is provenance only. A build that does not hash to the pin is `refused`; a file whose content is not its `sha256` is `invalid`. Without a `build`, the document is compiled and its intent must hash to the pin; a pin made before ADR-0058 (the whole tree's hash) is refused, as the Registry's one-time upgrade re-pinned every version that still compiles. The installable form is still compiled from the document, once the build proves the version. It is the harness an engine run dresses, with every tool server given to the sessions through ACP and none in `.mcp.json` (ADR-0047). Nothing a run picks (bindings, the settings `options.set` writes, the repository) is an input; what those shape is the dress's own, checked by its effects' hash. Before QA P13-5, `harness.compile` and the dress queries compiled the `.mcp.json` form while `plan.compile` compiled the engine's, so a version whose agents use a plugin was refused at its first Check.
- **One form under the pin.** The harness for Claude Code used directly, with its tool servers in `.mcp.json` (part 2b's Install harness), is a different artifact, the **installable harness**, with its own name and its own hash. It is never compared with the pin and never what a run dresses. Two forms never share one hash. `install.reads` and `install.plan` check the pin first (the document must still be the version published), then compile the installable form. Its hash is SHA-256 over `flowbench.installable/v1\n` and its file tree's hash, so it never equals a pin, even where no tool server moves a file. Its lock names whose it is by ids (`installed`), so two projects whose harnesses share a name never take each other's for their own.
- **The suggested way of working** (ADR-0068). `install.reads` and `install.plan` may say `wayOfWorking: "skill"`. The installable form then carries one more skill, `<namespace>way-of-working`, written from what the manifest holds for each workflow: how it starts, its steps in stage order, who does each, where the work goes next (decisions, loops and their tries) and each agent step's done-when. It is a suggestion that only a person loads (`disable-model-invocation: true`), with no protocol and nothing in any agent's prompt. It is a choice made at install, never part of the document, so the pin, the version's build and the run's form never change. Its name is one the compiler emits, so a library skill or command of that name is refused (F3) when it is asked for. A run's dress over a repository that holds it removes it as it removes any file of the installed harness the run's harness does not have.
- `compiler` names the core and the kit: `@flowbench/core 0.1.0 · kit 0.7.0`.
- A document that does not compile is an **answer**, not a refusal: `runnable: false` with at least one error, errors first, then warnings, each `{rule, level, message, where?, pointer?}`.

Refusals use the one `ServiceError` shape. `invalid`: the request breaks the contract or a bound, or a lock in the snapshot is in a lock's format but not a lock's shape. `refused`: the harness this compiler makes is not the one pinned (with `expected`, `actual` and `compiler` in `details`). `incompatible`: another body version. `unavailable`: the compiler broke its own contract; it is reported through `onError`, and the message says it is the compiler's fault, not the request's.

## 3. States

The Compiler has none. A dressed **repository** has states, and the effects move it between them:

```
   bare ──dress──▶ intent written ──writes, removals──▶ lock written ──▶ dressed
     ▲                   │ (stopped)                         │ (stopped)
     │                   ▼                                    ▼
     │         plan again: the intent says        plan again: only the intent
     │         what the stopped dress meant       is removed
     │         to record; finish it
     └────────────────────────────── undress ◀──────────────── dressed
```

## 4. The Registry's port

Whoever starts the Registry passes `definitionsOf(compiler)` as its `Definitions` port. It answers what the port asks: `{runnable: true, plan, harness}` from `plan.compile`, or `{runnable: false, problems}` with the **errors** only, each as the Registry's `Problem`: `"<rule>: <message>"` and `where`, held to the Registry's bound of characters (K6). Warnings are the editor's to show; a version keeps what stops it running. The Registry never depends on the compiler (architecture.json).

## 5. Dressing

An applier dresses a repository in four steps. It decides nothing itself.

1. Read every state file that exists (`DRESS_STATE_PATHS`: the lock, kit 0.3's lock, the pending intent).
2. Ask `dress.reads` with those files and the version's pinned `harness`. Read every path it names that exists, and every file under each folder of `DRESS_BASE_DIRS`.
3. Ask `dress.plan` with that snapshot. A `blockers` list that is not empty stops the dress: `effects` is empty. `noop` says nothing would change.
4. Apply `effects` in order:
   - `write`: write `content` whole (a temporary file, then rename). `mode`: `exec` sets 0755, `plain` 0644, `keep` keeps the file's mode (0644 for a new file).
   - `remove`, `removeTree`: remove the file or folder, then each parent folder it left empty, up to the repository's root.

**The order** is the crash story (D6): the intent (`DRESS_PENDING_PATH`, the lock about to be written) first; then every write, base copies before the files they are the base of (the bytes of a file before a merge are safe before the merge is made); then every removal; then the lock; then the intent is removed. A dress that stops anywhere is finished by planning again: the plan reads the intent and plans from what the stopped dress meant to record, so the entries it merged into the person's files and the files it created stay known as the harness's, and a later undress takes them off. The repository's real lock still decides whether the lock is written and which bytes a base copy keeps.

The planner is the core's `planDress` and `planUndress`, unchanged: the effects of a plan leave a repository equal, file for file and mode for mode, to what the kit's `applyPlan` (`flowbench dress`) leaves. Older dresses are moved to the current places: kit 0.3's lock and base folder, and the base folder from before kit 0.2.

**The pin.** `dress.reads` and `dress.plan` compile `doc` and refuse when its intent tree is not the one the caller pinned: the compiler changed what the workflow compiles to since the version was published, and the repository would get a harness no version names.

## 6. Starting

`openCompiler({nodeVersion, env, kit, onError, version})` proves the Node it runs on (A5, ADR-0009), reads its configuration under `FLOWBENCH_COMPILER_` (it has no settings, so any variable there is a misspelling and is refused, naming the variable and never its value), and proves the kit (`@flowbench/kit`'s `KIT`) that the composition root passes in. `/readyz` is ready once it has started. It runs in the process of whoever mounts it (ADR-0004) until it moves out behind the same contract.

## 7. Rules and the tests that prove them

| Rule | What holds | Tests | Not tested because |
|---|---|---|---|
| CMP1 | Every example compiles to the golden run plan the engine is proven with; the plan passes `checkRunPlan`; its harness hash equals `harness.compile`'s. | `packages/compiler/test/compile.test.ts` › to the golden run plan the engine is proven with, and names the harness it runs with (CMP1) | — |
| CMP2 | The same request gets the same answer, whatever the order of its keys; layout changes no hash. | `packages/compiler/test/compile.test.ts` › answers the same request the same way, whatever order its keys were written in (CMP2); `packages/compiler/test/compile.test.ts` › moving a block changes no hash (CMP2) | — |
| CMP3 | A harness is its files in path order, each with the hash of its content; its pin is the hash of its intent files (ADR-0058). | `packages/compiler/test/compile.test.ts` › as files in path order, each with its hash, and the pin: the hash of its intent files (CMP3, ADR-0058) | — |
| CMP4 | A document that does not compile is not runnable; its errors come first and name the rule. | `packages/compiler/test/compile.test.ts` › is not runnable, and its errors name the rule, errors first (CMP4) | — |
| CMP5 | Warnings are carried in every answer, by rule. | `packages/compiler/test/compile.test.ts` › carries its warning, by rule, in whatever it answers (CMP5) | — |
| CMP6 | A request may name the targets; an unknown one is a finding (T1). | `packages/compiler/test/compile.test.ts` › compiles for the targets a request names, and refuses one it does not know (CMP6) | — |
| CMP7 | A document in another format is refused at the boundary. | `packages/compiler/test/compile.test.ts` › a document in another format is refused at the boundary, naming the field (CMP7) | — |
| CMP10 | The envelope is proven before anything reads it. | `packages/compiler/test/refusals.test.ts` › proves the envelope before anything reads it (CMP10) | — |
| CMP11 | An unknown type is refused, naming what the Compiler knows. | `packages/compiler/test/refusals.test.ts` › (CMP11) | — |
| CMP12 | Another body version is `incompatible`. | `packages/compiler/test/refusals.test.ts` › refuses another body version as incompatible (CMP12) | — |
| CMP13 | Every body is proven by its type's schema, naming the field. | `packages/compiler/test/refusals.test.ts` › proves every body by the schema of its type, naming the field (CMP13) | — |
| CMP14 | Every request is a query with an answer schema; a key changes nothing. | `packages/compiler/test/refusals.test.ts` › (CMP14) | — |
| CMP15 | A document past its bounds is refused, naming the bound (K1). | `packages/compiler/test/refusals.test.ts` › refuses a document past its bounds, naming the bound (CMP15, K1) | — |
| CMP16 | A snapshot past its bounds is refused (K4). | `packages/compiler/test/refusals.test.ts` › refuses a snapshot past its bounds (CMP16, K4) | — |
| CMP17 | A repository path that could leave the repository is refused (SE4). | `packages/compiler/test/refusals.test.ts` › refuses a repository path that could leave the repository (CMP17, SE4) | — |
| CMP18 | An answer its own contract refuses, or a throw inside, is a fault: reported, answered `unavailable`. | `packages/compiler/test/refusals.test.ts` › an answer its own contract refuses is a fault: reported, and answered as unavailable (CMP18); `packages/compiler/test/refusals.test.ts` › a throw inside the compiler is reported and answered as unavailable, never thrown at the caller (CMP18) | — |
| CMP19 | Past the bound of problems, the first ones and a count of the rest (K3). | `packages/compiler/test/refusals.test.ts` › (CMP19, K3) | — |
| CMP20 | A hello of the same major is accepted; another is refused. | `packages/compiler/test/refusals.test.ts` › accepts the same major at a lower or equal minor, and refuses another (CMP20) | — |
| CMP21 | It is ready once started. | `packages/compiler/test/refusals.test.ts` › is ready once started, and says so with its version (CMP21) | — |
| CMP22 | A core that breaks what the service relies on (a plan where none compiled, a plan the engine refuses, a refusal with no finding) is a fault. | `packages/compiler/test/refusals.test.ts` › (CMP22) | — |
| CMP30 | It starts on the minimum Node with the real kit. | `packages/compiler/test/start.test.ts` › (CMP30) | — |
| CMP31 | An older Node is refused at startup. | `packages/compiler/test/start.test.ts` › refuses an older Node, naming both versions (CMP31) | — |
| CMP32 | A setting under its prefix is refused, never echoing a value. | `packages/compiler/test/start.test.ts` › (CMP32, SE2) | — |
| CMP33 | A kit that is not a kit is refused at startup. | `packages/compiler/test/start.test.ts` › refuses a kit that is not a kit, naming what is wrong (CMP33) | — |
| DEF1 | The port names itself as the Compiler does. | `packages/compiler/test/definitions.test.ts` › names itself as the Compiler does (DEF1) | — |
| DEF2 | The port gives a version its golden run plan and its harness hash. | `packages/compiler/test/definitions.test.ts` › its golden run plan and the hash of the harness it runs with (DEF2) | — |
| DEF3 | The port gives a version that does not compile its errors, each a sentence for a person with its compile rule as a field, never in the text. | `packages/compiler/test/definitions.test.ts` › (DEF3) | — |
| DEF4 | Each finding is held to the Registry's bounds (K6). | `packages/compiler/test/definitions.test.ts` › (DEF4, K6) | — |
| DRS1 | A dress leaves the same files and modes as the kit; the lock is written last; dressing again changes nothing. | `packages/compiler/test/dress.test.ts` › (DRS1) | — |
| DRS2 | An upgrade merges a file the person edited, like the kit. | `packages/compiler/test/dress.test.ts` › (DRS2) | — |
| DRS3 | A dress with force on files the person rewrote leaves what the kit leaves. | `packages/compiler/test/dress.test.ts` › (DRS3) | — |
| DRS4 | Older dresses move to the current places (kit 0.3, and before kit 0.2). | `packages/compiler/test/dress.test.ts` › moves a dress of kit 0.3 to the current places: lock, base copies, config (DRS4); `packages/compiler/test/dress.test.ts` › moves base copies kept before kit 0.2 out of their old folder (DRS4) | — |
| DRS5 | A dress stopped anywhere is finished by planning again, to the same repository; it undresses cleanly; the intent comes first and goes last. | `packages/compiler/test/dress.test.ts` › a dress that stops part way is finished by planning again, to the same repository (DRS5, D6); `packages/compiler/test/dress.test.ts` › writes its intent first and removes it last, around every other change (DRS5, D6); `packages/compiler/test/dress.test.ts` › (DRS5, D6); `packages/compiler/test/dress.test.ts` › an intent left after the lock was written is only removed (DRS5, D6) | — |
| DRS6 | A blocker stops the whole dress: no effects. | `packages/compiler/test/dress.test.ts` › a blocker stops the whole dress: no effects, and not a no-op (DRS6) | — |
| DRS7 | A harness other than the one pinned is refused, naming both. | `packages/compiler/test/dress.test.ts` › refuses to dress with a harness other than the one pinned, naming both (DRS7) | — |
| DRS8 | A document that does not compile is answered as not runnable for reads and plans. | `packages/compiler/test/dress.test.ts` › (DRS8) | — |
| DRS9 | `dress.reads` names what the harness and the lock name, and the places always read. | `packages/compiler/test/dress.test.ts` › (DRS9) | — |
| DRS10 | The contract's places equal the core's. | `packages/compiler/test/dress.test.ts` › (DRS10) | — |
| DRS11 | Text at a lock's place that is not a lock is passed over. | `packages/compiler/test/dress.test.ts` › (DRS11) | — |
| DRS12 | A lock in a lock's format but not its shape is refused, naming it. | `packages/compiler/test/dress.test.ts` › (DRS12) | — |
| DRS13 | The current lock and base copy win over older ones. | `packages/compiler/test/dress.test.ts` › (DRS13) | — |
| DRS14 | With force, a file the person rewrote and the harness changed is kept as `.bak`, like the kit. | `packages/compiler/test/dress.test.ts` › (DRS14) | — |
| DRS15 | An upgrade stopped part way is finished by planning again, and undresses cleanly. | `packages/compiler/test/dress.test.ts` › an upgrade stopped part way is finished by planning again, and undresses cleanly (DRS15, D6) | — |
| DRS16 | An intent for another harness is passed over; one that is not a lock's shape is refused. | `packages/compiler/test/dress.test.ts` › (DRS16) | — |
| UND1 | An undress takes the harness off, back to the repository as it was, like the kit. | `packages/compiler/test/dress.test.ts` › (UND1) | — |
| UND2 | An undress of a bare repository says so and changes nothing. | `packages/compiler/test/dress.test.ts` › (UND2) | — |
| UND3 | A plan with a blocker has no effects. | `packages/compiler/test/dress.test.ts` › (UND3) | — |
| UND4 | An undress with force keeps an edited file as `.bak`, like the kit. | `packages/compiler/test/dress.test.ts` › (UND4) | — |
| GLD1 | Every example compiles to its committed golden harness. | `packages/compiler/test/golden.test.ts` › compiles to its golden harness (GLD1) | — |
| WOW1 | The suggested way of working is in the installable form only, when asked for: the pin never moves, and an install without it takes it off (ADR-0068). | `packages/compiler/test/install.test.ts` › ADR-0068: the suggested way of working is chosen at install, the pin never moves, and a later install without it takes it off; `packages/compiler/test/install.test.ts` › ADR-0068: a run dressed over an install that carries the suggested way of working does not keep it; `packages/core/test/compile/way.golden.test.ts` › is in the installable harness only: the engine form is the same bytes with the option and without it | — |
| WOW2 | It is written from the workflow, the same for every target that has it (Codex also told that only a person loads it), and its name is one the compiler emits. | `packages/core/test/compile/way.golden.test.ts` › is written from the workflow, as a suggestion only a person loads; `packages/core/test/compile/way.golden.test.ts` › is written once for Claude Code and once for the exec targets; `packages/core/test/compile/way.golden.test.ts` › refuses a library skill of the same name, only when the skill is asked for; `packages/core/test/compile/way.golden.test.ts` › refuses a command of the same name, only when the skill is asked for | — |
| SES1 | An agent step's `session: keep` reaches its plan step (ADR-0063); `fresh` is the default and writes nothing: said aloud, it compiles to the same bytes and pin as said not at all, so no build is re-pinned. | `packages/core/test/validate/session.test.ts` › a kept step is valid where a loop goes back over it, and its plan step says keep; `packages/core/test/validate/session.test.ts` › fresh, said or not, writes nothing: the compiled output is byte-identical to a step that never said it | — |
| SES2 | A kept step whose agent works in a worktree is an error (F35); one no loop goes back over is a warning (F36). | `packages/core/test/validate/session.test.ts` › F35: a kept step whose agent works in a worktree is refused, naming what to do; `packages/core/test/validate/session.test.ts` › F36: a kept step no loop goes back over is a warning | — |
| SES3 | A kept step runs only on a harness that can continue a session (T11, K10); each harness's value is proven by its pinned ACP agent's recorded `initialize`. | `packages/core/test/validate/session.test.ts` › every harness FlowBench runs can continue a session, as the pinned ACP agents answered initialize; `packages/core/test/validate/session.test.ts` › accepts a kept step on each harness, and refuses it, naming the agent and harness, on one that cannot continue a session | — |

## 8. What comes next

- **Its own process.** The Compiler is a module in its caller's process today (ADR-0004). It moves out behind the same contract on the shared HTTP door (`packages/service-node`, PR #89) when a second caller needs it remotely; nothing in the contract changes.
- **The Repos service** becomes the applier (§5) and the one place a repository is read and written; the CLI's `flowbench dress` moves onto the same effects.
- **The core under the standard.** `packages/core` and `packages/schema` are brought under the engineering standard in the same change as this service (strict compiler and lint, exact pins, coverage).
