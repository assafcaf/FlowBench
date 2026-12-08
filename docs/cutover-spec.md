# The web app on the services (piece P5)

The web app, the studio server and the MCP run tools move off the old run engine (studio's `runs/` driving `fb.sh`) and off browser storage, onto the Gateway (`gateway/1.0`, docs/engine-service-spec.md §6), the Registry (`registry/1.1`, docs/registry-spec.md) and, as they land, the Library and Assistant services. The rule (assaf, 2026-12-02): the UI is unchanged in behaviour and kept minimal; platform behaviour depends only on the platform; nothing that must persist lives in the browser.

## 1. Who talks to whom

```
browser ──same origin──▶ dev server door ──session──▶ Gateway ──▶ engine (runs)
   │                     (packages/stack)                 └──▶ Registry (projects, drafts, versions)
   └──▶ studio routes: repositories on this machine only (folders, dress, preflight) until a Repos service exists
MCP / CLI ──GatewayClient (own session)──▶ Gateway
```

| Concern | Before | After |
|---|---|---|
| Projects, drafts, versions | localStorage (`store/persist.ts`, `projects.ts`, `versions.ts`) | Registry through the Gateway (`POST /v1/registry`), one-time `project.import` of what the browser held |
| Catalog for Find and MCP | `PUT /__flowbench/claude/catalog`, `.flowbench/catalog.json` | Registry `catalog.list`; then the Library service's `find.*` |
| Run list, run page, live updates | studio `GET /runs`, `/runs/<rid>`, `/runs/stream` from `.work/runs` and `log.md` | Gateway `GET /v1/runs`, `/v1/runs/<id>/events`, and the run's topic on the browser's one live stream (`/v1/live`, ADR-0050), folded by `@flowbench/run-view` |
| Answer, retry, message, stop, resume, abandon | studio routes | Gateway `POST /v1/runs/<id>/commands` |
| Start, restart, continue | studio `POST /runs/launch` (it also drove the run) | studio checks the repository through the Gateway's preflight (`POST /v1/runs/preflight`, writing nothing) and starts the run with Gateway `POST /v1/runs` from the branch's commit, naming the published version; the engine lays the harness on the run's own branch (ADR-0048, ADR-0056) |
| Ask (talks), Review | studio talks | Assistant service routes on the Gateway (`/v1/assistant`), when they land |
| Credentials | none | the person's access token in a file the dev server reads on use; the session lives only in the dev server's memory |

## 2. The web door (`packages/stack`, `gatewayDoor`)

| # | Rule | Proven by |
|---|---|---|
| DOOR1 | The door signs in with the person's access token (read from its file when it signs in, never kept), keeps the session in memory only, and passes each request under its prefix to the Gateway with that session: method, path, query, body and the headers the contract names. Anything else the browser sends (cookies, its own authorization) is dropped. A session the Gateway no longer knows is replaced once. Run streams pass at the browser's pace and end when the browser leaves. | `packages/stack/test/door.test.ts` › DOOR1 |
| DOOR2 | A body over the Gateway's own bound (1 MiB, GA4) is refused before it is sent. | › DOOR2 |
| DOOR3 | Only the page's own scripts use it: a request must name its client (`flowbench-client`, which a cross-site page cannot send without a preflight the door never answers) and may not come from another origin. | › DOOR3 |
| DOOR4 | A Gateway that cannot be reached, or that refuses the token, is a 503 whose message says which, and the dev server's log has it. | › DOOR4 |

## 3. The Gateway client (`packages/gateway-client`)

One client for the browser (through the door), MCP and the CLI (each with its own session).

| # | Rule | Proven by |
|---|---|---|
| GC1 | Every request names `gateway/1.0` and the client; a session is sent only when the client holds one; commands and starts carry the caller's idempotency key. | `client.test.ts` › GC1 |
| GC2 | Every route the app uses, each answer proven against the contract. | › GC2 |
| GC3 | Registry requests go through `POST /v1/registry` as `{type, v: 1, body}`; keys on commands only. | › GC3 |
| GC4 | A refusal travels as the Gateway gave it; an answer outside the contract, or no answer, is `unavailable`, naming the Gateway. | › GC4 |
| GC5 | A run stream resumes from the last event received after a dropped link (`Last-Event-ID`): no gap, no repeat. | › GC5 |
| GC6 | A refusal, a stream line that is not an event, or a gap ends the stream with why; stopping ends it quietly. | › GC6 |
| LIVE-1 | **One live stream per browser** (ADR-0050). The web app reads every live thing (a run, a talk, the Assistant panel, Find, the Run dialog's launch progress) as a topic of one `/v1/live` stream, through `apps/web/src/live`: a SharedWorker holds it for every tab; without one, the tabs elect a leader with Web Locks (`flowbench-live-host`) that relays over a BroadcastChannel, and every tab asks the new leader again from where each reader is; without either, a tab holds its own. A way counts only once its host answers the tab's `hello` within GA18: a SharedWorker that fails to load, throws or stays silent (P6-2, the Claude desktop app's browser pane) is left for the next way, and every reader is asked for again from where it is. The way in use is logged once (`[flowbench live] shared|leader|direct (why)`) and shown in Settings › Live updates. A tab that goes is noticed through its lock (`flowbench-live-tab:<tab>`). `GatewayClient` and `AssistantClient` read through it when given `live`. The lint rule `flowbench/one-stream` refuses any other stream in `apps/web/src`. | `apps/web/test/live/live.test.ts`; `tests/ui/tabs.test.ts` |
| SSE-1 | The stream is read as the HTML standard defines server-sent events, every line ending, chunks split anywhere; a line past 4 MiB is a broken stream. The one parser is `@flowbench/contracts` `SseParser`, shared by the Gateway and its clients (ADR-0050). | `contracts/test/sse.test.ts` |

## 4. The run view (`packages/run-view`)

The engine's log is the one source of truth for a run (handoff property A). The run page's shapes (`@flowbench/schema` runs.ts) are a pure fold of it, in `@flowbench/run-view`, run in the browser over the events the Gateway passes. Its rules are in docs/run-view-spec.md.

## 5. What the old app did that the services do not do yet

Each is kept working through studio until its service lands, or is named here as not available, never faked.

| Feature | Where it goes | Until then |
|---|---|---|
| Repositories on this machine: list, add, create, fix, dress, preflight | a Repos service | studio routes, unchanged; a repository must be named in `FLOWBENCH_ENGINE_REPOS` to run |
| Run files (reports, lists, copies) | restored: the engine's `GET /v1/runs/<id>/files` through the Gateway (engine-api 1.1); the Files tab and MCP `read_run_file` read it, paths relative to the run's files (`runPath`) | — |
| Delete a run | restored: the engine's `DELETE /v1/runs/<id>?branches=` through the Gateway; a run that has not ended is refused (abandon it first). The run page's Delete and MCP `delete_run` use it | — |
| Runs the old engine made | restored: `npm run import -w @flowbench/run-import -- <app folder> --gateway <url> --token-file <file>` sends each one to `POST /v1/runs/import` (GW12) once; a run imported before is skipped. They list with the person's runs (one that named no project shows in every project), read only: their page and Delete, nothing else | — |
| Talks beside a run, Review | Assistant service | Ask and Review say they are not connected yet |
| Search runs by words | Insights | search over the runs the page holds |
| Continue a run on a newer version | restored (docs/runs-update.md "On the engine service"): the studio's launch plans the carry with `planContinue` (@flowbench/run-view) from the old run's log and both versions, and starts through the Gateway with `continues {run, commit, carry}` from that commit; the engine lays the new version's harness over it (ADR-0056); the engine records `InstanceCarried` | — |
| Start from a dressed repository alone, or from a workflow file | the Registry (publish first) | runs start from a saved project version; the MCP `start_run` says so. The workflow the person picked goes as `StartRequest.workflow`, so a non-root workflow starts itself |

### One command: `startApp(env)` (packages/stack `app.ts`)

The Registry, the Library, the engine and the Gateway in one process, and the web app's dev server beside them.
It reads the services' own variables (`FLOWBENCH_ENGINE_*`, `FLOWBENCH_GATEWAY_*`,
`FLOWBENCH_REGISTRY_*`, `FLOWBENCH_LIBRARY_*`), plus `FLOWBENCH_WEB_PORT` (0: the web server binds a free port itself and names it, APP5) and `FLOWBENCH_PERSON`
(default `me`); `FLOWBENCH_WEB_WAIT_MS` (default 120 s) only bounds a web server that hangs, and each stack keeps its own Vite cache. It opens the Compiler on this repository's kit for the Registry (a caller may pass other `definitions`), and the Gateway serves the Registry at `/v1/registry` and the Library at `/v1/library` (docs/library-spec.md §6: the core's `judgeEntity` judges, the core's `rankCatalog` ranks, and Find reads the Registry's `catalog.list`).

| # | Rule | Tests |
|---|---|---|
| APP1 | It refuses an environment it cannot run, naming the variable, and leaves nothing running. | `packages/stack/test/app.test.ts` › APP1 |
| APP2 | It makes the engine's service token once (0600, kept) and a fresh access token for the person each start (0600); the web door signs in with it. | `packages/stack/test/app.test.ts` › APP1–3 |
| APP3 | `close()` stops the web server, the Gateway, the engine, the Library and the Registry, last first; one that fails is reported and the rest still stop. | `packages/stack/test/app.test.ts` › APP3 |
| APP4 | `npm run app` (`packages/stack/src/main.ts`) runs it as one process: it reads `.env.app` in the repository root when there is one (`.env.app.example` lists every variable; `.env` is the containers' file, docs/docker.md), names every missing required variable and exits 78, exits 70 when starting fails after that, prints the web app's and the Gateway's addresses and the person's token file, and stops everything in order on Ctrl+C or SIGTERM (exit 0). Windows has no SIGTERM: stop it with Ctrl+C, or end its whole process tree. | `packages/stack/test/main.test.ts` › npm run app (APP4) |
| APP5 | **The web server binds its own port and says so; its end is a signal.** On `FLOWBENCH_WEB_PORT=0` Vite gets `--port 0` and `apps/web/vite.config.ts` writes the P16 `listening` line with the URL it bound; a port asked for is `--strictPort`. The web server starts before the Gateway, which is told its URL as the launcher; the Gateway's port is held from the start and the Gateway takes that very server over (`listenOn`), so nothing is picked, freed and handed over. The start ends on the first of: the `listening` line and then one GET `/` (a status that is not ok fails the start, naming it); the server's exit or a failed spawn ("The web app's server ended (exit code n) before it answered", with its last lines, WEB24); or `FLOWBENCH_WEB_WAIT_MS`. A later exit is reported with its last lines. The door reads `web.token` on each sign-in, so a request before it is written is a 503 that names the missing file. | `packages/stack/test/app.test.ts` › APP5; `door.test.ts` › APP5; `packages/gateway/test/http.test.ts` › "takes over a server already listening" |

A run needs a published, runnable version in the Registry.

### MCP run tools

The MCP server (packages/mcp `runs.ts`) reads and steers runs the way the web app does: a
`RunsSource` (packages/runs-client) over a `GatewayClient` pointed at the app's door
(`<app>/__flowbench/gateway`, client `mcp`), so it holds no credential and a run's page is the same
fold. An item to answer is named `<runId>:<item>` (run ids hold no ":"). `wait_for_run` follows the
run's own stream; without a run it looks at the list every 3 s (the Gateway has no stream of every
run). `find_workflow` ranks with the Library's `find.workflows` and describes each match from the Registry's `catalog.list`, both through the same door (`/v1/library`, `/v1/registry`); the studio's `/catalog` and `.flowbench/catalog.json` are gone. Repositories and starting a run stay on the app's own routes.

## 6. Retiring the old engine

The studio's in-process run engine is removed: `runs/drive.ts`, `walk.ts`, `engine-io.ts`, `agent-turn.ts`, `records.ts`, `state.ts`, `lifecycle.ts`, `derive.ts`, `activity.ts`, `copies.ts`, `history.ts`, `talks.ts`, `carry.ts`, `update.ts`, `files.ts`, `store.ts`, `needs.ts`, `protocol.ts` and the terminal walker (`terminal.ts`), with their tests, and the run routes (list, view, file, lines, answer, message, stop, resume, abandon, restart, delete, talks). `fb.sh` is no longer a state store.

What stays in the studio, and why:

| Kept | Why |
|---|---|
| `runs/folders.ts`, `repos.ts`, `git.ts` and `/runs/folders…` | The Run dialog's repositories (list, add, create, init, remove, fix) until a Repos service exists (§5). |
| `runs/launch.ts` and `/runs/launch/plan`, `/runs/launch` | The Run dialog's compile, check, dress, commit and preflight on this machine; the start goes only through `EngineStart` (the Gateway). Without it the plan's start stage says the engine service is not connected; a continue (`continues`) reads the old run through `EngineReader` (stack `engineRuns`) and plans what carries (docs/runs-update.md); a version that is not a project's published one cannot start. |
| `/runs/stream` | Only the launch's progress (`launch` events), which the Run dialog draws live. The browser never reads it itself: the Gateway reads it as the live stream's `launch` topic (GW17, ADR-0050). |
| `runs/fb.ts` (`shellFb`), `engine.ts` | The harness's preflight runs this FlowBench's `fb.sh`. |

`flowbench run <repo> <command>` no longer walks a run in the terminal: it says to start the run from the app or with MCP `start_run`. `flowbench run <repo>` still puts `fb.sh` in place.

### Converting old runs

Runs the studio engine made stay on disk: studio records in `<app>/.flowbench/runs/<rid>.json` (with `<rid>.ndjson` and talks), and fb.sh run folders in `<repo>/.work/runs/<runId>/`. `@flowbench/run-import` reads them and turns each into an **imported run**: a log the run page reads, and that nothing can resume.

**Not engine events.** An old run has no plan hash, no harness sha256, no base commit and no effect ids. A `RunStarted`, `InstanceDone` or `Answered` written for it would make those up. The engine's fold would then place it as a run it can resume, stop or answer. So an imported log is a separate proposed contract, `import/0` (`packages/contracts/src/imported.ts`):

- one `RunImported` fact holds everything the old files prove, and `lost`, which lists in words what they hold that is not carried;
- then its transcript follows in `ImportedLines` chunks of at most 500 lines.

`EngineEventBody` is unchanged. Adding to it is the engine owner's call (ADR-0012).

**Where the plan comes from.** The plan is the run's own `definition.json`, compiled by today's compiler (`openCompiler({kit: KIT}).value.plan(doc)`).

- When the plan compiles, the page shows every step of the root workflow in the plan's order and with its names. Each status and time still comes from the old files.
- When it does not compile (no `definition.json`, not JSON, not a `flowbench.workflow/v1` document, refused, or the compiler failed), `plan` says why. The rows are only the keys the old files name, and the page says the list is not the whole workflow.

A plan is never made up.

**What is carried, and what is not:**

| Carried (from) | Not carried (named in `lost`) |
|---|---|
| Each step's status (`steps/<key>.status`), its last start and end (log.md), its gate decision and comment (`gates/`) | Agent and script lanes: who worked, their tools, tokens and plans per lane |
| How it ended (log.md `Run finished`, `ABANDONED`, the `abandoned` file), the halt reason when it never ended | Each transcript line's details: paths touched, errors, plans (only what it said is kept) |
| Questions and their answers: the record's items (who: `you`/`elsewhere`, when, comment); for a folder alone, open waits (`waits/`) and gate decisions (`elsewhere`) | Loop counts as tries (the old files do not keep each loop's limit) |
| The transcript (`<rid>.ndjson`, the newest 5,000 lines); for a folder alone, log.md's lines as milestones | Copies of a nested workflow per item (shown as step rows `<key>.<n>`) |
| Project, version, harness hash, title, request, n, cost, tokens, branch (`STEP … done: branch=`), restart and continue links | Run files (they stay on disk; their count is said), talks (their count is said), a folder `FLOWBENCH_ENGINE_REPOS` does not name |

**How it gets in (proposed for P4).** `POST /v1/runs/import` on the Gateway takes `ImportPart` bodies, each at most the body bound:

- body: `{runId, from, events, last}`;
- key: `import:<runId>:<from>`;
- answer: `ImportAnswer {runId, seq}`.

The Gateway records the importing person as the run's owner and passes the part to an engine import route. Only the engine appends, so it stays the only writer of its log. It proves the whole log with `checkImported`, keeps it read only and never schedules it. The client is `GatewayClient.importRun`, and the command is `npm run import -w @flowbench/run-import -- <app folder> (--out <dir> | --gateway <url> --token-file <file>)`. With `--out` it writes each log to `<dir>/<runId>.import.ndjson`. With `--gateway` it signs in as the person and sends the parts. Until the route exists, the Gateway answers `not_found`, and the command says so and stops. Old files are never moved or changed.

| # | Rule | Tests |
|---|---|---|
| CONV1 | Old runs are found and read as they were left: every studio record (with its run folder, transcript and talk count), then every run folder under a repository `FLOWBENCH_ENGINE_REPOS` names that no record names (matched by real path). A record that is not one, or a file that cannot be read, is said, never guessed. | `packages/run-import/test/disk.test.ts`, `convert.test.ts` › CONV1 |
| CONV2 | The plan is the run's `definition.json` compiled now, or none with why; rows, end and questions are only what the old files say; a run whose files do not say when it started, or that breaks a bound, is refused, saying why. | `packages/run-import/test/convert.test.ts` › CONV2 |
| CONV3 | An imported log holds when `RunImported` is first at seq 1, its lines follow in order with no gap or repeat, exactly as many as it said, and nothing else. | `packages/contracts/test/imported.test.ts`, `packages/run-view/test/imported.test.ts` › CONV3 |
| CONV4 | One rid, one run id: `imported-` and the rid, every character outside letters, digits and "-" written `_xx`, so two rids never share one and each id is a valid `RunId`. | `packages/run-import/test/convert.test.ts` › CONV4 |
| CONV5 | An imported run is read only. `RunFold` refuses its log, and a client tells it apart by its first line (`isImportedStart`) and reads it with `importedView`. The view marks the run `imported` and shows nothing open: an unanswered question is `expired`, and an unfinished run reads `stopped` with a note that says it cannot go on. The web run page offers no action on it but copying its id. The engine (proposed) answers every command with `IMPORTED_READ_ONLY`. | `packages/run-view/test/imported.test.ts` › CONV5 |
| CONV6 | Everything not carried is named in `lost` (at most 100 entries). This covers lanes, line details, loops, copies, run files, talks, an unnamed repository, unreadable lines and questions, cut texts and dropped old lines. | `packages/run-import/test/convert.test.ts` › CONV6 |
| CONV7 | The command writes the logs, or sends them in parts within the body bound with a key per part. Any refused run ends it with 1, and a Gateway without the route ends it with 2 after saying so. | `packages/run-import/test/cli.test.ts`, `packages/gateway-client/test/client.test.ts` › CONV7 |

**Questions for P4 (engine and Gateway):**

1. Is `import/0` acceptable as a second kind of log in the engine store? The alternative is adding `RunImported` and `ImportedLines` to `EngineEventBody`. Either way, the runtime's "the log starts with RunStarted" rule and the fold must refuse to schedule or resume an imported run.
2. Which engine route appends a part? The proposal is `POST /v1/runs/import` with the service token, idempotent per key, all or nothing per part. A run counts as present only once `last` is in.
3. How does an imported run show in `RunSummary`/`MyRun`? Options are a status `imported` or a flag. The run list (WEB4) must be able to tell it apart without reading its log.
4. Does the ownership table take the importing person as owner? Old runs name no person. Are imports limited to an operator?
5. Should `GET /v1/runs/<id>/events` serve the imported log as is? The Gateway client today proves every line with `checkEvent`, so it would need `checkImported` for these runs.
6. Should run files (P4's files route) cover an imported run's old folder, or stay on disk only, as now?

