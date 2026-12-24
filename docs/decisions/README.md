# Architecture decisions

Each file here records one decision: its context, what was decided, what follows from it, and what else was considered. The format is Michael Nygard's (2011), with two lines added: who decided, and the alternatives. Rule A1 of `docs/engineering-standard.md` explains the process, and `npm run check:standard` checks it.

- A decision starts as **Proposed**. Only assaf moves it to **Accepted** or **Rejected**, himself or through his standing delegation of 2026-12-02 (the record's "Decided by" says which).
- To change a decision, write a new one. The old one's status becomes "Superseded by ADR-NNNN", and it stays.
- Copy the shape of any file below for a new one, and take the next number.

| File | Decision | Status |
|---|---|---|
| [0001-record-architecture-decisions.md](0001-record-architecture-decisions.md) | Record architecture decisions | Accepted |
| [0002-run-state-is-an-event-log.md](0002-run-state-is-an-event-log.md) | A run's state is a fold over an append-only event log, with one scheduler | Accepted |
| [0003-services-talk-through-versioned-contracts.md](0003-services-talk-through-versioned-contracts.md) | Services talk only through versioned contracts | Accepted |
| [0004-engine-runs-as-its-own-process-first.md](0004-engine-runs-as-its-own-process-first.md) | The engine runs as its own process first; other services stay modules in one process | Accepted |
| [0005-fb-sh-is-not-a-state-store.md](0005-fb-sh-is-not-a-state-store.md) | fb.sh is retired as a state store | Accepted |
| [0006-run-policy-is-in-the-run-plan.md](0006-run-policy-is-in-the-run-plan.md) | Run policy lives in the run plan | Accepted |
| [0007-the-engine-reads-only-a-proven-run-plan.md](0007-the-engine-reads-only-a-proven-run-plan.md) | The engine reads only a proven run plan, and does not depend on the compiler | Accepted |
| [0008-each-service-owns-its-data.md](0008-each-service-owns-its-data.md) | Each service owns its data, and config comes from the environment | Accepted |
| [0009-node-24-lts-is-the-minimum.md](0009-node-24-lts-is-the-minimum.md) | Node 24 LTS is the minimum runtime, and CI also runs the current LTS | Accepted |
| [0010-the-engine-log-store-is-sqlite-via-better-sqlite3.md](0010-the-engine-log-store-is-sqlite-via-better-sqlite3.md) | The engine's local log store is SQLite through better-sqlite3, behind the LogStore contract | Accepted |
| [0011-no-dependency-runs-an-install-script.md](0011-no-dependency-runs-an-install-script.md) | No dependency runs an install script | Accepted |
| [0012-stored-events-evolve-only-by-adding.md](0012-stored-events-evolve-only-by-adding.md) | Stored events evolve only by adding, and every log names its contract version | Accepted |
| [0013-the-registry-keeps-projects-drafts-and-versions.md](0013-the-registry-keeps-projects-drafts-and-versions.md) | The Registry keeps projects, one shared draft each, and frozen versions, in its own database; two writers meet by optimistic concurrency | Accepted |
| [0014-the-compiler-is-a-stateless-service.md](0014-the-compiler-is-a-stateless-service.md) | The Compiler is a stateless service with a versioned contract, and dressing is a plan of effects | Accepted |
| [0015-the-library-keeps-shared-entities-projects-keep-copies.md](0015-the-library-keeps-shared-entities-projects-keep-copies.md) | The Library keeps shared entities with frozen versions in its own database; a project keeps a copy of each entity it uses | Accepted |
| [0016-an-agent-asks-only-through-a-declared-question-file.md](0016-an-agent-asks-only-through-a-declared-question-file.md) | An agent asks the person only through a declared question file | Accepted |
| [0017-abandon-restart-and-continue-are-engine-commands.md](0017-abandon-restart-and-continue-are-engine-commands.md) | Abandon, Restart and Continue are engine commands, and every command takes an idempotency key | Accepted |
| [0018-join-first-cancels-what-began.md](0018-join-first-cancels-what-began.md) | `join: first` cancels what began, and a turn or script that may have half-run is never redone on its own | Accepted |
| [0019-messages-between-agents-go-through-the-engine.md](0019-messages-between-agents-go-through-the-engine.md) | Messages between agents go through the engine | Accepted |
| [0020-the-engine-process-is-plain-node-http.md](0020-the-engine-process-is-plain-node-http.md) | The engine process serves plain `node:http`, holds its runs under leases, and owns one data folder | Accepted |
| [0021-one-writer-per-run-by-fenced-leases.md](0021-one-writer-per-run-by-fenced-leases.md) | One writer per run, by fenced leases checked in the append's own transaction | Accepted |
| [0022-run-files-live-in-a-platform-workspace.md](0022-run-files-live-in-a-platform-workspace.md) | A run works in a folder the engine owns, never in the person's checkout | Accepted |
| [0023-secrets-are-files-read-on-use.md](0023-secrets-are-files-read-on-use.md) | Secrets are files the engine reads on use, and their values never reach the log | Accepted |
| [0024-the-engine-answers-only-the-gateway.md](0024-the-engine-answers-only-the-gateway.md) | The engine answers only the Gateway, which signs people in and fills who acts | Accepted |
| [0025-workers-speak-a-versioned-message-contract.md](0025-workers-speak-a-versioned-message-contract.md) | Workers speak `worker/1`, a versioned message contract any channel can carry | Accepted |
| [0026-agents-are-configured-acp-programs.md](0026-agents-are-configured-acp-programs.md) | The engine reaches every agent through ACP, as a program named in configuration | Accepted |
| [0027-the-assistant-is-its-own-service.md](0027-the-assistant-is-its-own-service.md) | The Assistant is its own service, with its own database, reached through the Gateway | Accepted |
| [0028-the-gateway-names-the-person-to-the-assistant.md](0028-the-gateway-names-the-person-to-the-assistant.md) | The Gateway names the person to the Assistant, under the service token | Accepted |
| [0029-assistant-profiles-are-configuration.md](0029-assistant-profiles-are-configuration.md) | What a conversation gets is a profile in configuration | Accepted |
| [0030-agent-tools-edit-the-shared-draft-through-the-gateway.md](0030-agent-tools-edit-the-shared-draft-through-the-gateway.md) | An agent's workflow tools edit the project's shared draft through the Gateway, as one person | Accepted |
| [0031-the-web-app-reaches-the-gateway-through-a-same-origin-door.md](0031-the-web-app-reaches-the-gateway-through-a-same-origin-door.md) | The web app reaches the Gateway through a door on its own origin, and holds no credential | Accepted |
| [0032-each-service-process-is-its-own-container.md](0032-each-service-process-is-its-own-container.md) | Each service process is its own container image; one compose file runs them all | Accepted |
| [0033-the-run-dialog-goes-through-the-gateway-with-a-launch-grant.md](0033-the-run-dialog-goes-through-the-gateway-with-a-launch-grant.md) | The Run dialog goes through the Gateway, which passes each request on with a launch grant | Accepted |
| [0034-assistant-settings-and-find-are-the-assistant-services.md](0034-assistant-settings-and-find-are-the-assistant-services.md) | Assistant settings and Find's rerank are the Assistant service's, through the Gateway | Accepted |
| [0035-a-step-reaches-its-run-as-the-harness-contract-writes-it.md](0035-a-step-reaches-its-run-as-the-harness-contract-writes-it.md) | A step reaches its run as the harness contract writes it: arguments as written, run files linked, the run kit | Accepted |
| [0036-start-inputs-are-written-where-the-trigger-says.md](0036-start-inputs-are-written-where-the-trigger-says.md) | A run's start inputs are written where its trigger says, before any step | Accepted |
| [0037-a-run-binds-each-need-to-the-plugin-its-repository-picks.md](0037-a-run-binds-each-need-to-the-plugin-its-repository-picks.md) | A run binds each need to the servers of the plugin its repository picks; a session names them by the need | Accepted |
| [0038-agent-prompts-name-run-files-as-the-workflow-wrote-them.md](0038-agent-prompts-name-run-files-as-the-workflow-wrote-them.md) | Agent prompts name run files as the workflow wrote them: no relative rewrite | Accepted |
| [0039-old-flowbench-images-are-removed-by-their-label.md](0039-old-flowbench-images-are-removed-by-their-label.md) | Old FlowBench images are removed by their label, and only theirs | Accepted |
| [0040-tool-server-tokens-stay-out-of-agents-reach.md](0040-tool-server-tokens-stay-out-of-agents-reach.md) | Tool server tokens come from the engine's environment and stay out of its agents' reach | Accepted |
| [0041-agents-get-repository-settings-from-the-engine.md](0041-agents-get-repository-settings-from-the-engine.md) | Agents get repository settings from the engine, never from fb.sh | Accepted |
| [0042-platform-plumbing-never-touches-the-users-definitions.md](0042-platform-plumbing-never-touches-the-users-definitions.md) | Platform plumbing never touches the user's definitions; crossings are compile errors | Accepted |
| [0043-agents-name-their-harness-and-the-engine-runs-one-agent-per-harness.md](0043-agents-name-their-harness-and-the-engine-runs-one-agent-per-harness.md) | Agents name their harness; the engine runs one ACP agent per harness | Accepted |
| [0044-repositories-are-added-from-the-app-into-one-folder.md](0044-repositories-are-added-from-the-app-into-one-folder.md) | Repositories are added from the app (new, or cloned from an https address) into one repositories folder every service reads live | Accepted |
| [0045-agents-are-checked-signed-in-before-a-run-writes-anything.md](0045-agents-are-checked-signed-in-before-a-run-writes-anything.md) | An agent's sign-in is checked, as the agent says it (ACP `auth/status`), before a run writes anything | Superseded by ADR-0046 |
| [0046-the-engine-owns-the-machine-setup-and-answers-readiness.md](0046-the-engine-owns-the-machine-setup-and-answers-readiness.md) | The engine owns the machine's setup and answers one readiness question for every screen | Accepted |
| [0047-a-plugins-servers-are-defined-once-in-the-library.md](0047-a-plugins-servers-are-defined-once-in-the-library.md) | A plugin's tool servers are defined once, in the Library, and reach every harness through ACP | Accepted |
| [0048-a-run-never-writes-to-the-persons-repository.md](0048-a-run-never-writes-to-the-persons-repository.md) | A run never writes to the person's repository; the engine lays the harness down on the run's own branch | Accepted |
| [0049-a-runs-files-live-inside-its-checkout.md](0049-a-runs-files-live-inside-its-checkout.md) | A run's files live inside its checkout, so an agent sees one folder | Accepted |
| [0050-one-event-stream-per-browser.md](0050-one-event-stream-per-browser.md) | The browser holds one event stream, shared by its tabs and split by topic | Accepted |
| [0051-every-halt-resumes-through-one-command.md](0051-every-halt-resumes-through-one-command.md) | Every halt resumes through one command, and the run log records what the agent really did | Accepted |
| [0052-entities-are-referenced-by-id-names-are-shown-not-copied.md](0052-entities-are-referenced-by-id-names-are-shown-not-copied.md) | Entities are referenced by id; names and derived facts are shown, never copied | Accepted |
| [0053-overlays-use-the-browsers-top-layer.md](0053-overlays-use-the-browsers-top-layer.md) | Menus, popovers and dialogs use the browser's top layer; stacking has one scale | Accepted |
| [0054-the-host-boundary-is-handled-once-at-container-start.md](0054-the-host-boundary-is-handled-once-at-container-start.md) | The host boundary is handled once, when a container starts, and the engine keeps its own clones | Accepted |
| [0055-readers-accept-newer-minor-versions-and-name-a-major-mismatch.md](0055-readers-accept-newer-minor-versions-and-name-a-major-mismatch.md) | Readers accept a newer minor version of a contract; a major mismatch is named, never a parse error | Accepted |
| [0056-the-engine-applies-dress-effects-the-gateway-asks-the-compiler.md](0056-the-engine-applies-dress-effects-the-gateway-asks-the-compiler.md) | The engine keeps its own clone and lays a run's harness over its checkout, never into history; the Gateway asks the Compiler for it | Accepted |
| [0057-a-remote-tool-server-signs-in-with-oauth-through-the-persons-browser.md](0057-a-remote-tool-server-signs-in-with-oauth-through-the-persons-browser.md) | A remote tool server signs in with OAuth through the person's browser; the engine is the client and keeps the token, bound to that server | Accepted |
| [0058-a-published-version-freezes-its-build.md](0058-a-published-version-freezes-its-build.md) | A published version freezes its build (intent files, content-addressed by the pin); platform plumbing is laid by the engine and stays out of the pin | Accepted |
| [0059-continue-any-run-from-its-last-commit.md](0059-continue-any-run-from-its-last-commit.md) | Continue any run from its last commit; carry a step only when its compiled step and every input it read are unchanged; Start from a branch or a past run; `fb.sh base` | Accepted |
| [0060-a-person-steers-a-running-run-without-changing-what-it-runs.md](0060-a-person-steers-a-running-run-without-changing-what-it-runs.md) | A person steers a running run's pace (at most N at once, pause, hold a copy, priority) without changing what it runs | Accepted |
| [0061-how-much-a-machine-runs-at-once.md](0061-how-much-a-machine-runs-at-once.md) | How much a machine runs at once is the platform's: steps at once (worked out, set in Settings › Runs), a memory floor, the control plane kept alive (compose limits, OOM order); per-run caps plug in later | Accepted |
| [0062-the-engines-clone-survives-a-hard-reboot.md](0062-the-engines-clone-survives-a-hard-reboot.md) | The engine's clone is written durably and checked once at a run's first effect; damage halts the step with Retry, never repaired | Accepted |
| [0063-a-loops-re-entered-step-keeps-its-session-only-when-its-author-says-so.md](0063-a-loops-re-entered-step-keeps-its-session-only-when-its-author-says-so.md) | A loop's re-entered step keeps its session only when its author says so (`session: keep`); a session that cannot be continued halts with Retry, never starts fresh | Accepted |
| [0064-a-version-keeps-the-results-people-record-against-its-harness.md](0064-a-version-keeps-the-results-people-record-against-its-harness.md) | A version keeps the results people record against its harness pin; recording one does not move the project's revision | Accepted |
| [0065-a-version-names-the-version-it-came-from-and-its-branch.md](0065-a-version-names-the-version-it-came-from-and-its-branch.md) | A version names the version it came from and the branch it is on; branching is starting the draft from a version | Accepted |
| [0066-a-person-protects-parts-of-a-project-from-agents.md](0066-a-person-protects-parts-of-a-project-from-agents.md) | A person protects parts of a project; an agent's save may not change them, checked by the Registry inside the write | Accepted |
| [0067-a-project-holds-proposals-beside-its-draft.md](0067-a-project-holds-proposals-beside-its-draft.md) | A project holds proposals beside its draft, each with its own revision, published on its own | Accepted |
| [0068-an-installed-harness-may-carry-a-suggested-way-of-working.md](0068-an-installed-harness-may-carry-a-suggested-way-of-working.md) | An installed harness may carry a suggested way of working; a goal-and-limits agent step reads as a loose step | Accepted |
| [0069-steps-and-loops-may-carry-a-token-budget-and-a-version-may-be-run-as-trials.md](0069-steps-and-loops-may-carry-a-token-budget-and-a-version-may-be-run-as-trials.md) | Steps and loops may carry a token budget, and a version may be run as a set of trials | Accepted |

## Decisions to write next

The independent design review (PR #85, gap G7) found decisions the code already makes that have no ADR yet. Each one is written by the piece that owns it:

- How a nested workflow's item reaches its agent. (Where a run's files live: ADR-0022. The worker contract: ADR-0025.)
- Identity: run, step, copy and attempt ids.
