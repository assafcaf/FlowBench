# Domains

For each domain: what is built and why, where the code is, what to read, the decisions that shape it, and the traps. The Jira epic holds the tickets.

## Engine and run execution (FLOW-32)

Runs a published version on a repository. Each run is an append-only event log. A pure fold gives its state, and one scheduler decides what happens next. Workers do the side effects (git, scripts, agent turns over ACP) and report facts back. The engine runs in its own process behind the Gateway. It works in its own clone of the repository, lays the harness over the run branch as an overlay, and never writes the person's working tree. Halts resume through one command. Continue starts a new run from an ended run's last commit and carries unchanged steps.

**Code:** [`packages/engine`](../../packages/engine), [`packages/engine-node`](../../packages/engine-node), [`packages/engine-server`](../../packages/engine-server), [`packages/agent-acp`](../../packages/agent-acp)

**Read:** [engine-spec.md](../engine-spec.md), [engine-service-spec.md](../engine-service-spec.md), [engine.md](../engine.md), [fb-sh-contract.md](../fb-sh-contract.md), [failure-modes/engine.md](../failure-modes/engine.md)

**Decisions:**

- [ADR-0002](../decisions/0002-run-state-is-an-event-log.md): A run's state is a fold over an append-only event log, with one scheduler
- [ADR-0004](../decisions/0004-engine-runs-as-its-own-process-first.md): The engine runs as its own process first; other services stay modules in one process
- [ADR-0005](../decisions/0005-fb-sh-is-not-a-state-store.md): fb.sh is retired as a state store
- [ADR-0006](../decisions/0006-run-policy-is-in-the-run-plan.md): Run policy lives in the run plan
- [ADR-0007](../decisions/0007-the-engine-reads-only-a-proven-run-plan.md): The engine reads only a proven run plan, and does not depend on the compiler
- [ADR-0010](../decisions/0010-the-engine-log-store-is-sqlite-via-better-sqlite3.md): The engine's local log store is SQLite through better-sqlite3, behind the LogStore contract
- [ADR-0012](../decisions/0012-stored-events-evolve-only-by-adding.md): Stored events evolve only by adding, and every log names its contract version
- [ADR-0016](../decisions/0016-an-agent-asks-only-through-a-declared-question-file.md): An agent asks the person only through a declared question file
- [ADR-0017](../decisions/0017-abandon-restart-and-continue-are-engine-commands.md): Abandon, Restart and Continue are engine commands, and every command takes an idempotency key
- [ADR-0018](../decisions/0018-join-first-cancels-what-began.md): `join: first` cancels what began, and a turn or script that may have half-run is never redone on its own
- [ADR-0019](../decisions/0019-messages-between-agents-go-through-the-engine.md): Messages between agents go through the engine
- [ADR-0020](../decisions/0020-the-engine-process-is-plain-node-http.md): The engine process serves plain `node:http`, holds its runs under leases, and owns one data folder
- [ADR-0021](../decisions/0021-one-writer-per-run-by-fenced-leases.md): One writer per run, by fenced leases checked in the append's own transaction
- [ADR-0022](../decisions/0022-run-files-live-in-a-platform-workspace.md): A run works in a folder the engine owns, never in the person's checkout
- [ADR-0023](../decisions/0023-secrets-are-files-read-on-use.md): Secrets are files the engine reads on use, and their values never reach the log
- [ADR-0025](../decisions/0025-workers-speak-a-versioned-message-contract.md): Workers speak `worker/1`, a versioned message contract any channel can carry
- [ADR-0026](../decisions/0026-agents-are-configured-acp-programs.md): The engine reaches every agent through ACP, as a program named in configuration
- [ADR-0035](../decisions/0035-a-step-reaches-its-run-as-the-harness-contract-writes-it.md): A step reaches its run as the harness contract writes it
- [ADR-0036](../decisions/0036-start-inputs-are-written-where-the-trigger-says.md): A run's start inputs are written where its trigger says, before any step
- [ADR-0038](../decisions/0038-agent-prompts-name-run-files-as-the-workflow-wrote-them.md): Agent prompts name run files as the workflow wrote them
- [ADR-0041](../decisions/0041-agents-get-repository-settings-from-the-engine.md): Agents get repository settings from the engine, never from fb.sh
- [ADR-0043](../decisions/0043-agents-name-their-harness-and-the-engine-runs-one-agent-per-harness.md): Agents name their harness; the engine runs one ACP agent per harness
- [ADR-0045](../decisions/0045-agents-are-checked-signed-in-before-a-run-writes-anything.md): An agent's sign-in is checked, as the agent says it, before a run writes anything
- [ADR-0046](../decisions/0046-the-engine-owns-the-machine-setup-and-answers-readiness.md): The engine owns the machine's setup and answers one readiness question for every screen
- [ADR-0048](../decisions/0048-a-run-never-writes-to-the-persons-repository.md): A run never writes to the person's repository; the engine lays the harness down on the run's own branch
- [ADR-0049](../decisions/0049-a-runs-files-live-inside-its-checkout.md): A run's files live inside its checkout, so an agent sees one folder
- [ADR-0051](../decisions/0051-every-halt-resumes-through-one-command.md): Every halt resumes through one command, and the run log records what the agent really did
- [ADR-0054](../decisions/0054-the-host-boundary-is-handled-once-at-container-start.md): The host boundary is handled once, when a container starts, and the engine keeps its own clones
- [ADR-0056](../decisions/0056-the-engine-applies-dress-effects-the-gateway-asks-the-compiler.md): The engine lays a run's harness over its checkout; the Gateway asks the Compiler for it
- [ADR-0059](../decisions/0059-continue-any-run-from-its-last-commit.md): Continue any run from its last commit; carry a step only when its compiled step and inputs are unchanged
- [ADR-0060](../decisions/0060-a-person-steers-a-running-run-without-changing-what-it-runs.md): A person steers a running run's pace without changing what it runs
- [ADR-0062](../decisions/0062-the-engines-clone-survives-a-hard-reboot.md): The engine's clone is written durably and checked once at a run's first effect; damage halts with Retry, never repaired (Proposed)
- [ADR-0063](../decisions/0063-a-loops-re-entered-step-keeps-its-session-only-when-its-author-says-so.md): A loop's re-entered step keeps its session only when its author says so; a session that cannot be continued halts with Retry (Accepted)
- [ADR-0068](../decisions/0068-an-installed-harness-may-carry-a-suggested-way-of-working.md): An installed harness may carry a suggested way of working; a goal-and-limits agent step reads as a loose step
- [ADR-0069](../decisions/0069-steps-and-loops-may-carry-a-token-budget-and-a-version-may-be-run-as-trials.md): Steps and loops may carry a token budget, and a version may be run as a set of trials

**Traps:**

- The engine runs exactly what the plan says. Never add a retry, a redo, a reorder or a prompt word of its own.
- A new event type or field is additive only (ADR-0012), and the log names its contract version.
- Every command takes an idempotency key. A turn that may have half-run is never redone on its own: it halts.
- A failed effect halts its step, item or copy once. Any new path in `decide.ts` that asks an effect for an instance reads `broke()` first, or a failure that changes nothing is asked again at once, forever (FLOW-126; simulator I16). A run-level effect (no instance, such as the end's `work` reading) has no step to halt: its failure halts the run itself (`RunHalted`, ADR-0051 amendment 2), never reads as an answer (FLOW-130).
- The run checkout is on the run branch, and each worktree on its own (ADR-0049 amendment 3). A new git write in `engine-node` (a commit, a merge, a branch made from HEAD, a push) calls `holdBranch` first, or it may land on a branch an agent switched to (FLOW-127). A new effect that runs code in a step's worktree reports where it left it (`worktree`, `Workspace.standsAt`), read after a `going(ctx.signal)` check; `decide` judges it with the run checkout's one rule (`offOf`), the run checkout first (FLOW-133).
- A worktree's name and branch come from the instance's attempt (`wt/<inst>-a<n>`), and the same attempt asked again answers the same folder. To give a step a new worktree, move it to a new attempt (as `newWorktree` does in `resume`: the highest attempt so far + 1, recorded in `s.attempts`, and `st.branch` forgotten), never reuse or delete the old one (ADR-0049 amendment 4, FLOW-136).
- After a hard reboot an object can be an empty file that is still *there*: `cat-file -e` and a fetch both take it as present. Read the object itself (`cat-file commit`, `ls-tree`, `rev-list --verify-objects`), and read git's `error:` lines too: up to 2.43 `rev-list --verify-objects` can report a broken object and exit 0 (ADR-0062).
- `packages/engine` is pure (no fs, no clock). Side effects belong in `engine-node`.
- Windows: a named pipe drops an answer on a half-closed connection, so answer on the newline. Closing an agent waits for its process to exit (EPERM otherwise).
- A try a loop sends back starts a new session unless its block says `session: keep` (ADR-0063). A kept session is carried only through `LoopWentBack` and the next `InstanceReady` (`kept`); a turn that carries `keep: true` must never fall back to a new session in a runner: it fails (`SessionNotContinued`) and the step halts with Retry.
- Shutdown waits for its workers (`Run.shutdown`, ES3, E27): a worker told to stop does nothing more in the checkout, and a stopped turn settles once its agent has exited. A new follow-up after a worker's work checks `ctx.signal` first (FLOW-135).
- A token budget counts input + cache writes + output of ended turns (never cache reads, which the run view's total includes). ACP's live `usage` is context size, not spend: never budget from it.

## Compiler and harness (FLOW-31)

Turns a workflow document into a run plan and a harness for each agent's harness (Claude Code, Codex, Pi): agents, skills, settings, hooks and the fixed kit (`fb.sh`). It is deterministic: same input, same bytes, same hash. It is a stateless service. Dressing is a plan of effects that the engine applies. A published version freezes its build, and the platform's plumbing (kit, guards, hook runner, run.env) is laid fresh at dress time, outside the pin. The compiler proves at compile time that every agent can follow every rule it gets.

**Code:** [`packages/core`](../../packages/core), [`packages/compiler`](../../packages/compiler), [`packages/kit`](../../packages/kit), [`packages/schema`](../../packages/schema), [`packages/cli`](../../packages/cli)

**Read:** [compiler-spec.md](../compiler-spec.md), [failure-modes/compiler.md](../failure-modes/compiler.md), [fb-sh-contract.md](../fb-sh-contract.md), [plugins.md](../plugins.md)

**Decisions:**

- [ADR-0007](../decisions/0007-the-engine-reads-only-a-proven-run-plan.md): The engine reads only a proven run plan, and does not depend on the compiler
- [ADR-0014](../decisions/0014-the-compiler-is-a-stateless-service.md): The Compiler is a stateless service with a versioned contract, and dressing is a plan of effects
- [ADR-0035](../decisions/0035-a-step-reaches-its-run-as-the-harness-contract-writes-it.md): A step reaches its run as the harness contract writes it
- [ADR-0038](../decisions/0038-agent-prompts-name-run-files-as-the-workflow-wrote-them.md): Agent prompts name run files as the workflow wrote them
- [ADR-0041](../decisions/0041-agents-get-repository-settings-from-the-engine.md): Agents get repository settings from the engine, never from fb.sh
- [ADR-0042](../decisions/0042-platform-plumbing-never-touches-the-users-definitions.md): Platform plumbing never touches the user's definitions
- [ADR-0043](../decisions/0043-agents-name-their-harness-and-the-engine-runs-one-agent-per-harness.md): Agents name their harness; the engine runs one ACP agent per harness
- [ADR-0058](../decisions/0058-a-published-version-freezes-its-build.md): A published version freezes its build; platform plumbing stays out of the pin
- [ADR-0063](../decisions/0063-a-loops-re-entered-step-keeps-its-session-only-when-its-author-says-so.md): A loop's re-entered step keeps its session only when its author says so; a session that cannot be continued halts with Retry (Accepted)

**Traps:**

- A change to core changes compiled output: rebuild the kit (`npm run build -w @flowbench/kit`) and run `npm run golden:update`, then review the golden diff.
- Classify compiled files by author: what the workflow declares is intent (in the pin); what enforces it is plumbing (laid at dress).
- A rule the agent can't follow (for example it needs Bash it doesn't have) is a compile error, never a mid-run surprise.
- A step with `session: keep` needs a harness that can continue a session (T11, `SESSION_RESUME`, proven by the pinned agents' recorded `initialize`; a new agent pin records it again) and an agent that never works in a worktree (F35). Only `keep` reaches the plan: a new default must add nothing to compiled output, or every stored build is re-pinned (ADR-0058).
- An install-time choice (the suggested way of working, `CompileOptions.wayOfWorking`) is a compile option honoured only in the installable form, never a document field, so pins never move. A name it emits goes into `emittedNames` (validate/references.ts) so collisions are found.

## Registry, Library and authoring (FLOW-33)

The Registry keeps projects, one shared draft each, and frozen published versions with their builds. The Library keeps shared agents, skills, plugins, rules, artifact types and scripts with frozen versions. A project keeps a copy of each entity it uses. Entities are referenced by id; names and derived facts are shown, never copied. The editor (canvas, inspector, Library pages) lives in the web app. AI agents edit the shared draft through the workflow tools.

**Code:** [`packages/registry`](../../packages/registry), [`packages/library`](../../packages/library), [`packages/workflow-tools`](../../packages/workflow-tools), [`packages/mcp`](../../packages/mcp), [`apps/web`](../../apps/web)

**Read:** [registry-spec.md](../registry-spec.md), [library-spec.md](../library-spec.md), [workflow-tools-spec.md](../workflow-tools-spec.md), [failure-modes/registry.md](../failure-modes/registry.md), [failure-modes/library.md](../failure-modes/library.md)

**Decisions:**

- [ADR-0013](../decisions/0013-the-registry-keeps-projects-drafts-and-versions.md): The Registry keeps projects, one shared draft each, and frozen versions, in its own database
- [ADR-0015](../decisions/0015-the-library-keeps-shared-entities-projects-keep-copies.md): The Library keeps shared entities with frozen versions in its own database; a project keeps a copy of each entity it uses
- [ADR-0030](../decisions/0030-agent-tools-edit-the-shared-draft-through-the-gateway.md): An agent's workflow tools edit the project's shared draft through the Gateway, as one person
- [ADR-0052](../decisions/0052-entities-are-referenced-by-id-names-are-shown-not-copied.md): Entities are referenced by id; names and derived facts are shown, never copied
- [ADR-0064](../decisions/0064-a-version-keeps-the-results-people-record-against-its-harness.md): A version keeps the results people record against its harness pin; recording one does not move the project's revision
- [ADR-0065](../decisions/0065-a-version-names-the-version-it-came-from-and-its-branch.md): A version names the version it came from (`parent`) and its branch; branching is `draft.reset` with a new `branch`; numbers stay one sequence
- [ADR-0066](../decisions/0066-a-person-protects-parts-of-a-project-from-agents.md): A person protects parts of a project (entities, workflows, steps with their connections, parameters); a save with `keep: "protected"`, which the Gateway sets on every grant save, may not change them; the Registry checks it inside the write
- [ADR-0067](../decisions/0067-a-project-holds-proposals-beside-its-draft.md): A project holds proposals beside its draft, each with its own revision, published on its own onto its branch; agents may open and save proposals, only a person publishes or closes one

**Traps:**

- Opening a draft never writes. Format upgrades happen in the Registry: on save, and once at start.
- A version that can't compile still publishes, marked not runnable, with the Registry's reason.
- The web tests' Registry judges runnability with core `runPlan`.
- Results (`result.record`) are kept by harness pin, not version number: two versions with one pin show the same results. They never touch the project's revision, so they never make an editor's save stale; their events (`ResultRecorded`, `ResultWithdrawn`) make an open tab read only results again.
- The draft's resting state is the version it started from (`basedOn`), which may not be the newest (ADR-0065). Compare a draft with that version, never with `latest`; `draftChanged` still means "differs from the newest" for older readers. A project's `latest` is the newest on any branch.
- Protected parts (ADR-0066) live on the project, not in the document: an agent that edits the document must not be able to drop the mark. The comparison (`protectedTouched` in contracts) reads the document loosely, so a new library collection is protectable with no change. A new grant call must be narrowed in `asGrantCall` (gateway) first; a test fails otherwise.
- A proposal's writes go through `writeProposal` (its own transaction), never `write`: they must not move or check the project's revision. Only `proposal.publish` is a project write. Proposal events carry the project's revision unmoved, so a reader that treats every event as "the project is at revision n" stays right.

## Web app and run experience (FLOW-34)

The React app: projects, the editor, the Run dialog (Compile › Agents ready › Check › Start), the run page (graph, steps, agents, transcripts, halt cards, Commit), the inbox and settings. It reaches the Gateway only through a same-origin door and holds no credential. The browser keeps one live event stream shared by all tabs. A run's page is a pure fold of the engine's events.

**Code:** [`apps/web`](../../apps/web), [`packages/run-view`](../../packages/run-view), [`packages/runs-client`](../../packages/runs-client), [`packages/gateway-client`](../../packages/gateway-client)

**Read:** [run-view-spec.md](../run-view-spec.md), [cutover-spec.md](../cutover-spec.md), [runs-workspace.md](../runs-workspace.md), [web-registry-cutover.md](../web-registry-cutover.md)

**Decisions:**

- [ADR-0031](../decisions/0031-the-web-app-reaches-the-gateway-through-a-same-origin-door.md): The web app reaches the Gateway through a door on its own origin, and holds no credential
- [ADR-0033](../decisions/0033-the-run-dialog-goes-through-the-gateway-with-a-launch-grant.md): The Run dialog goes through the Gateway, which passes each request on with a launch grant
- [ADR-0034](../decisions/0034-assistant-settings-and-find-are-the-assistant-services.md): Assistant settings and Find's rerank are the Assistant service's; the Run dialog asks the engine which harness it runs
- [ADR-0050](../decisions/0050-one-event-stream-per-browser.md): The browser holds one event stream, shared by its tabs and split by topic
- [ADR-0053](../decisions/0053-overlays-use-the-browsers-top-layer.md): Menus, popovers and dialogs use the browser's top layer; stacking has one scale
- [ADR-0069](../decisions/0069-steps-and-loops-may-carry-a-token-budget-and-a-version-may-be-run-as-trials.md): The Run dialog's *Times to run* starts a set of trials; the version page shows each set from the person's runs (`versions/trials.ts`), and only the person's click records one as a result

**Traps:**

- Every menu or dialog is a `Popover` or `Modal` in the top layer. Never set your own z-index.
- No internal ids or rule codes in visible text: problems are sentences, and the code is a field.
- Every message that tells the person to do something carries that action's button.
- `npm run gate` and `npm run ui` rewrite tracked screenshots. Restore them with `git checkout -- '*.png'` unless the change is visual.
- An open tab hears Registry changes only on the live stream's `registry` topic (`followRegistry` in `store/projects.ts`, ADR-0050 amendment 1). A new way to write to the Registry must go through the Gateway's Registry port, or open tabs never hear of it (GA20).

## Integrations and agent harnesses (FLOW-35)

Agents are ACP programs named in configuration: Claude Code, Codex and Pi, one ACP agent per harness. A workflow step asks for a kind of tool (a need, such as a tracker), and each repository picks the plugin. A plugin's tool servers are defined once, in the Library, and reach every harness through ACP. Readiness is proven before a run writes anything: agent sign-in, and an MCP handshake that lists tools. Remote servers sign in with OAuth through the person's browser, and the engine keeps the token.

**Code:** [`packages/agent-acp`](../../packages/agent-acp), [`packages/engine-server`](../../packages/engine-server), [`packages/library`](../../packages/library)

**Read:** [plugins.md](../plugins.md), [engine-service-spec.md](../engine-service-spec.md)

**Decisions:**

- [ADR-0026](../decisions/0026-agents-are-configured-acp-programs.md): The engine reaches every agent through ACP, as a program named in configuration
- [ADR-0037](../decisions/0037-a-run-binds-each-need-to-the-plugin-its-repository-picks.md): A run binds each need to the plugin its repository picks
- [ADR-0040](../decisions/0040-tool-server-tokens-stay-out-of-agents-reach.md): Tool server tokens come from the engine's environment and stay out of its agents' reach
- [ADR-0043](../decisions/0043-agents-name-their-harness-and-the-engine-runs-one-agent-per-harness.md): Agents name their harness; the engine runs one ACP agent per harness
- [ADR-0045](../decisions/0045-agents-are-checked-signed-in-before-a-run-writes-anything.md): An agent's sign-in is checked, as the agent says it, before a run writes anything
- [ADR-0046](../decisions/0046-the-engine-owns-the-machine-setup-and-answers-readiness.md): The engine owns the machine's setup and answers one readiness question for every screen
- [ADR-0047](../decisions/0047-a-plugins-servers-are-defined-once-in-the-library.md): A plugin's tool servers are defined once, in the Library, and reach every harness through ACP
- [ADR-0057](../decisions/0057-a-remote-tool-server-signs-in-with-oauth-through-the-persons-browser.md): A remote tool server signs in with OAuth, through the person's browser, and the engine keeps its token

**Traps:**

- Server tokens stay in the engine's environment, never in an agent's reach.
- Codex runs no hooks headless, so an agent with hooks on Codex is refused (T10).
- Real ACP transcripts are pinned as test fixtures; a change to how a harness reports must keep them passing.

## Platform: services, contracts and Docker (FLOW-36)

Services: Gateway (the one door, sign-in, sessions, launch grants), Engine, Registry, Library, Compiler, Assistant. Each owns its database and speaks a versioned contract from `packages/contracts`. Readers are tolerant within a major; commands are strict. Docker runs one image per service process (built JS), with a dev mode that reloads live and `npm run update`, which updates itself and waits for running steps. A deployment-version mismatch makes the app read-only, never down.

**Code:** [`packages/contracts`](../../packages/contracts), [`packages/gateway`](../../packages/gateway), [`packages/service-node`](../../packages/service-node), [`packages/stack`](../../packages/stack), [`packages/assistant`](../../packages/assistant), [`docker`](../../docker), [`compose.yaml`](../../compose.yaml)

**Read:** [services.md](../services.md), [04-architecture.md](../04-architecture.md), [docker.md](../docker.md), [stack.md](../stack.md), [assistant-spec.md](../assistant-spec.md), [failure-modes/gateway.md](../failure-modes/gateway.md), [failure-modes/assistant.md](../failure-modes/assistant.md), [failure-modes/stack.md](../failure-modes/stack.md)

**Decisions:**

- [ADR-0003](../decisions/0003-services-talk-through-versioned-contracts.md): Services talk only through versioned contracts
- [ADR-0008](../decisions/0008-each-service-owns-its-data.md): Each service owns its data, and config comes from the environment
- [ADR-0009](../decisions/0009-node-24-lts-is-the-minimum.md): Node 24 LTS is the minimum runtime, and CI also runs the current LTS
- [ADR-0011](../decisions/0011-no-dependency-runs-an-install-script.md): No dependency runs an install script
- [ADR-0024](../decisions/0024-the-engine-answers-only-the-gateway.md): The engine answers only the Gateway, which signs people in and fills who acts
- [ADR-0027](../decisions/0027-the-assistant-is-its-own-service.md): The Assistant is its own service, with its own database, reached through the Gateway
- [ADR-0028](../decisions/0028-the-gateway-names-the-person-to-the-assistant.md): The Gateway names the person to the Assistant, under the service token
- [ADR-0029](../decisions/0029-assistant-profiles-are-configuration.md): What a conversation gets is a profile in configuration
- [ADR-0031](../decisions/0031-the-web-app-reaches-the-gateway-through-a-same-origin-door.md): The web app reaches the Gateway through a door on its own origin, and holds no credential
- [ADR-0032](../decisions/0032-each-service-process-is-its-own-container.md): Each service process is its own container image; one compose file runs them all
- [ADR-0039](../decisions/0039-old-flowbench-images-are-removed-by-their-label.md): Old FlowBench images are removed by their label, and only theirs
- [ADR-0044](../decisions/0044-repositories-are-added-from-the-app-into-one-folder.md): Repositories are added from the app, into one repositories folder every service reads live
- [ADR-0054](../decisions/0054-the-host-boundary-is-handled-once-at-container-start.md): The host boundary is handled once, when a container starts, and the engine keeps its own clones
- [ADR-0055](../decisions/0055-readers-accept-newer-minor-versions-and-name-a-major-mismatch.md): Readers accept a newer minor version of a contract; a major mismatch is named, never a parse error

**Traps:**

- A contract change adds a change file under `packages/contracts/changes/<contract>/<major>/`. Never type a version. Then run `npm run contracts:shapes`.
- A new dependency needs a row in `docs/stack.md`, with an exact pin and no install script (`.npmrc` ignore-scripts).
- `architecture.json` says which package may import which. `check:standard` enforces it.
- A child server binds port 0 itself and reports its URL (the P16 `listening` line); never pick a free port and hand it over: under parallel starts another listener takes it in between (FLOW-131). A port this process must know before a server starts is held open and the server takes that socket over (`startGateway`'s `listenOn`). A child's exit is a signal: read its output and fail the start with its last lines, never poll a dead port.

## QA and testing (FLOW-37)

Unit and contract tests per package (coverage ≥95% lines and functions, ≥90% branches), service tests against the contracts (`tests/services`), engine scenarios, end-to-end runs on a mock ACP agent (`tests/e2e`, `tests/ui`), and Docker tests (`tests/docker`). Stress tests build and run realistic workflows through the UI. Real-agent QA runs on the owner's Docker app.

**Code:** [`tests`](../../tests), [`packages/testkit`](../../packages/testkit)

**Read:** [engineering-standard.md](../engineering-standard.md), [failure-modes/](../failure-modes/)

**Traps:**

- Coverage counts per package: a route exercised only through another package's tests doesn't count.
- Spec rules name their test as `<path>.test.ts › <title>`, with no `;` in titles.
- Never skip or quarantine a test to get green.
- Every package's `vitest.config.ts` holds the one hang-only limit: the `HANG_ONLY` line (30 s, 120 s on Windows, test and hook), word for word, spread into `test`, with no `testTimeout` of its own. Vitest's 5 s default fails real work on a loaded Windows runner (FLOW-117, FLOW-134). `npm run check:standard` refuses a standard package without it (R8, assumption C6); copy the line from any package, since a config can't import a root file (A3).
