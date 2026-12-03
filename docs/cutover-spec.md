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
| Run list, run page, live updates | studio `GET /runs`, `/runs/<rid>`, `/runs/stream` from `.work/runs` and `log.md` | Gateway `GET /v1/runs`, `/v1/runs/<id>/events`, `/v1/runs/<id>/stream`, folded by `@flowbench/run-view` |
| Answer, retry, message, stop, resume, abandon | studio routes | Gateway `POST /v1/runs/<id>/commands` |
| Start, restart, continue | studio `POST /runs/launch` (it also drove the run) | studio prepares the repository (dress, commit, preflight) and answers `{repo, base, branch}`; the browser starts the run with Gateway `POST /v1/runs` naming the published version |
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
| SSE-1 | The stream is read as the HTML standard defines server-sent events, every line ending, chunks split anywhere; a line past 4 MiB is a broken stream. | `sse.test.ts` |

## 4. The run view (`packages/run-view`)

The engine's log is the one source of truth for a run (handoff property A). The run page's shapes (`@flowbench/schema` runs.ts) are a pure fold of it, in `@flowbench/run-view`, run in the browser over the events the Gateway passes. Its rules are in docs/run-view-spec.md.

## 5. What the old app did that the services do not do yet

Each is kept working through studio until its service lands, or is named here as not available, never faked.

| Feature | Where it goes | Until then |
|---|---|---|
| Repositories on this machine: list, add, create, fix, dress, preflight | a Repos service | studio routes, unchanged; a repository must be named in `FLOWBENCH_ENGINE_REPOS` to run |
| Run files (reports, lists, copies) | a Gateway route over the engine's run folder | the Files tab says files are not served yet |
| Delete a run | engine retention (not specified) | the delete action is hidden |
| Talks beside a run, Review | Assistant service | Ask and Review say they are not connected yet |
| Search runs by words | Insights | search over the runs the page holds |
| Continue a run on a newer version | restored (docs/runs-update.md "On the engine service"): the studio's launch plans the carry with `planContinue` (@flowbench/run-view) from the old run's log and both versions, merges the old run's branch into the new dress, and starts through the Gateway with `continues`; the engine records `InstanceCarried` | — |
| Start from a dressed repository alone, or from a workflow file | the Registry (publish first) | runs start from a saved project version; the MCP `start_run` says so |

### One command: `startApp(env)` (packages/stack `app.ts`)

The Registry, the Library, the engine and the Gateway in one process, and the web app's dev server beside them.
It reads the services' own variables (`FLOWBENCH_ENGINE_*`, `FLOWBENCH_GATEWAY_*`,
`FLOWBENCH_REGISTRY_*`, `FLOWBENCH_LIBRARY_*`), plus `FLOWBENCH_WEB_PORT` (0: a free port) and `FLOWBENCH_PERSON`
(default `me`); `FLOWBENCH_WEB_WAIT_MS` (default 120 s) bounds the wait for the web server, and each stack keeps its own Vite cache. It opens the Compiler on this repository's kit for the Registry (a caller may pass other `definitions`), and the Gateway serves the Registry at `/v1/registry` and the Library at `/v1/library` (docs/library-spec.md §6: the core's `judgeEntity` judges, the core's `rankCatalog` ranks, and Find reads the Registry's `catalog.list`).

| # | Rule | Tests |
|---|---|---|
| APP1 | It refuses an environment it cannot run, naming the variable, and leaves nothing running. | `packages/stack/test/app.test.ts` › APP1 |
| APP2 | It makes the engine's service token once (0600, kept) and a fresh access token for the person each start (0600); the web door signs in with it. | `packages/stack/test/app.test.ts` › APP1–3 |
| APP3 | `close()` stops the web server, the Gateway, the engine, the Library and the Registry, last first; one that fails is reported and the rest still stop. | `packages/stack/test/app.test.ts` › APP3 |

A run needs a published, runnable version in the Registry.

### MCP run tools

The MCP server (packages/mcp `runs.ts`) reads and steers runs the way the web app does: a
`RunsSource` (packages/runs-client) over a `GatewayClient` pointed at the app's door
(`<app>/__flowbench/gateway`, client `mcp`), so it holds no credential and a run's page is the same
fold. An item to answer is named `<runId>:<item>` (run ids hold no ":"). `wait_for_run` follows the
run's own stream; without a run it looks at the list every 3 s (the Gateway has no stream of every
run). Repositories, the catalogue and starting a run stay on the app's own routes.

## 6. Retiring the old engine

The studio's in-process run engine is removed: `runs/drive.ts`, `walk.ts`, `engine-io.ts`, `agent-turn.ts`, `records.ts`, `state.ts`, `lifecycle.ts`, `derive.ts`, `activity.ts`, `copies.ts`, `history.ts`, `talks.ts`, `carry.ts`, `update.ts`, `files.ts`, `store.ts`, `needs.ts`, `protocol.ts` and the terminal walker (`terminal.ts`), with their tests, and the run routes (list, view, file, lines, answer, message, stop, resume, abandon, restart, delete, talks). `fb.sh` is no longer a state store.

What stays in the studio, and why:

| Kept | Why |
|---|---|
| `runs/folders.ts`, `repos.ts`, `git.ts` and `/runs/folders…` | The Run dialog's repositories (list, add, create, init, remove, fix) until a Repos service exists (§5). |
| `runs/launch.ts` and `/runs/launch/plan`, `/runs/launch` | The Run dialog's compile, check, dress, commit and preflight on this machine; the start goes only through `EngineStart` (the Gateway). Without it the plan's start stage says the engine service is not connected; a continue (`continues`) reads the old run through `EngineReader` (stack `engineRuns`) and plans what carries (docs/runs-update.md); a version that is not a project's published one cannot start. |
| `/runs/stream` | Only the launch's progress (`launch` events), which the Run dialog draws live. |
| `runs/fb.ts` (`shellFb`), `engine.ts` | The harness's preflight runs this FlowBench's `fb.sh`. |
| `/catalog` | Find reads it until the Library service serves Find. |

`flowbench run <repo> <command>` no longer walks a run in the terminal: it says to start the run from the app or with MCP `start_run`. `flowbench run <repo>` still puts `fb.sh` in place.

Still to do: old runs under `.work/runs` and the old records in `.flowbench/runs/` stay on disk, unread. A one-time conversion into engine logs (`flowbench runs import`) is not written yet.
