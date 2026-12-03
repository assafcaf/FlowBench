# The engine service (`engine-api/1`) and the Gateway (`gateway/1`)

The engine core (`docs/engine-spec.md`) runs one run in memory against a `LogStore` and `Workers`. This page specifies the **process** that hosts it (`packages/engine-server`) and the **Gateway** in front of it (`packages/gateway`). Rules are numbered `ES…` (engine service) and `GW…` (Gateway); each names the test that proves it (rule R9, D1), as `file` › "test name". A rule marked **Open** is not built yet and names the piece that builds it. Choices nobody else decides are in `docs/assumptions.md` under **P** (process) and **GA** (Gateway). Decisions are ADR-0020 to ADR-0026. What every service process on Node shares (the HTTP door, secret files, request fingerprints) is `packages/service-node`.

```
web ─┐                       ┌──────────── engine process (one per data dir) ─────────────┐
cli ─┼─▶ Gateway ──HTTP────▶ │ HTTP API ─▶ RunHost ─▶ Run (core) ─▶ Workers (engine-node)  │
mcp ─┘   sign-in, Registry   │   ▲ SSE        │ leases          │ turns ─▶ ACP runner      │
         module, run owners  │   └────────────┴─ engine.db (events, leases) · commands.db  │
                             └───────────── <dataDir>/runs/<run>/{files,checkout,wt} ─────┘
```

## 1. Startup and shutdown (ADR-0020)

| # | Rule | Proven by |
|---|---|---|
| ES1 | The process proves its runtime (`checkRuntime`) and its configuration (`engineConfig`, prefix `FLOWBENCH_ENGINE_`) before it opens anything. Any problem is printed by variable, never by value, and the process exits with code 78 (`EX_CONFIG`); so does a token file it cannot use. | `config.test.ts` › "refuses what is missing, misspelt, out of range or not absolute…"; `process.test.ts` › "refuses to start without a valid configuration…" |
| ES2 | It opens its stores, then takes a lease on every run that has not ended or faulted and that no other live process holds, opens each, and only then listens (`startEngine`). | `host.test.ts` › "an engine that stops gives its runs back, and another takes them over…" |
| ES3 | Shutdown stops taking requests, ends every stream, closes every `Run` (workers are told to stop), gives its leases back and closes its stores, in that order (`RunningEngine.close`). Commands that arrive meanwhile are `unavailable`. SIGTERM and SIGINT start it; past `SHUTDOWN_MS` (P5) the process exits with code 70. | `host.test.ts` › "refuses commands while it shuts down", "an engine that stops gives its runs back, and another takes them over…"; `process.test.ts` › "runs a run to its end with a real agent process, then shuts down in order on SIGTERM" |
| ES4 | `/livez` answers 200 while the event loop answers. `/readyz` answers 200 only when every check passes: `store` (the last list, renewal or sweep reached the store), `runs` (no run is left closed after REOPEN_LIMIT, ES15), `runner` (the agent runner says it can start an agent). It answers 503 naming the failing checks otherwise. Neither needs a token. | `http.test.ts` › "answers the probes without a token, and names a failing readiness check"; `reopen.test.ts` › "reports a store that fails while listing or renewing…" |

## 2. Configuration

| Variable | Meaning | Default |
|---|---|---|
| `FLOWBENCH_ENGINE_DATA_DIR` | Absolute folder the engine owns alone. | required |
| `FLOWBENCH_ENGINE_HOST` / `_PORT` | Where it listens. | `127.0.0.1` (P1) / `7431` |
| `FLOWBENCH_ENGINE_TOKEN_FILE` | File holding the service token the Gateway presents (ADR-0024). | required |
| `FLOWBENCH_ENGINE_SECRETS_DIR` | Folder of secret files, one per secret name (ADR-0023). | `<DATA_DIR>/secrets` |
| `FLOWBENCH_ENGINE_REPOS` | JSON map, repository name → absolute path of its clone on this machine, until a Repos service exists (P6). | `{}` |
| `FLOWBENCH_ENGINE_LEASE_MS` | Lease length (ADR-0021). | `30000` (P2) |
| `FLOWBENCH_ENGINE_TURN_DEADLINE_MS` | Longest an agent turn may take before it is a named failure. | `14400000` (4 h, P3) |
| `FLOWBENCH_ENGINE_EFFECT_DEADLINE_MS` | Longest any other effect (a script, a git move) may take. | `7200000` (2 h, P12) |
| `FLOWBENCH_ENGINE_SHUTDOWN_MS` | Time shutdown has before the process exits anyway. | `10000` (P5) |
| `FLOWBENCH_ENGINE_AGENT` | The ACP agent every turn starts: `{"command", "args", "env", "meta", "target"}` (`target`: the compile target whose harness it reads, default `claude`), with `{agent}`, `{cwd}`, `{roleFile}` filled per turn (ADR-0026). | required |
| `FLOWBENCH_ENGINE_SERVERS` | Tool servers runs may bind, by name: `{"type": "stdio", "command", "args", "env"}` or `{"type": "http", "url", "headers"}`; `{param:<name>}` is filled from the turn's secrets. | `{}` |
| `FLOWBENCH_ENGINE_BASH` / `_PYTHON` | The shell and Python scripts run with. On Windows the shell must be named (Git Bash, P13). | `bash` / found on `PATH` |
| `FLOWBENCH_ENGINE_INSTANCE` | This process's name in leases. | host name + pid + a random suffix |

## 3. The HTTP API (`engine-api/1.2`, `packages/contracts/src/engine-api.ts`)

Every request except the probes carries `Authorization: Bearer <service token>` and `FlowBench-Contract: engine-api/1.<n>`. A wrong token is 401 with no detail; a contract of another major is 400 `incompatible`, naming what the engine speaks (`welcome`). Bodies are JSON, at most 1 MiB (P4); larger is 413.

| Method and path | Body / answer |
|---|---|
| `POST /v1/hello` | `Hello` → `HelloAnswer` |
| `POST /v1/commands` | `CommandRequest` → `CommandAnswer` (`{runId, seq}`) or a `ServiceError` |
| `GET /v1/agent` | `EngineAgent` (1.2): `{target}`, the compile target whose harness files the engine's agent reads (`FLOWBENCH_ENGINE_AGENT`'s `target`, else `claude`) (ES28) |
| `GET /v1/runs?after=&limit=` | `RunPage`: runs by id, each with its status, seq, project, workflow |
| `POST /v1/runs/lookup` | `RunLookup` (`{runs}`, 1 to 1000 ids) → `RunLookupAnswer`: the summaries of those that have a log, by id (the Gateway's view of a person's runs) |
| `GET /v1/runs/<id>/events?after=&limit=` | `EventPage`: events after `after`, at most `limit` (≤ 1000) |
| `DELETE /v1/runs/<id>?branches=` | `RunDeleted` (1.1): delete an ended run (ES26) |
| `POST /v1/runs/import` | `EngineImport {by, part}` → `ImportAnswer` (1.1): one part of an imported run, `import/0` (ES27) |
| `GET /v1/runs/<id>/files?path=&after=` | `RunFilesAnswer` (1.1): a folder's entries in path order, a page at a time, or a file's text, whole (ES25) |
| `GET /v1/runs/<id>/stream` | Server-sent events, `event: engine`, `id:` its seq, `data:` the stored event as the log holds it, from `Last-Event-ID` (or `?after=`) on |

| # | Rule | Proven by |
|---|---|---|
| ES5 | A command names its type from `EngineCommands` (the engine's own list), its run, its actor and an **idempotency key** (required). The body is proven against that command's schema before anything else. The key travels once, in the envelope: a body that names another key is `invalid`, and the run records the envelope's key on the event the command writes. Abandon is done for the actor (`by`), with the person's reason. | `http.test.ts` › "proves every command at the door: shape, key, body, size, JSON", "gives a run up for the person who asks, saying why (Abandon)"; `idempotency.test.ts` › "carries the key once, in the envelope…"; `host-commands.test.ts` › "proves each body against its own command, and names what is wrong" |
| ES6 | Error codes map to HTTP: `invalid` 400, `incompatible` 400, `not_found` 404, `conflict` 409, `refused` 422, `unavailable` 503. The body is always the `ServiceError`. | `http.test.ts` › "maps each error code to its status…"; `contracts/test/engine-api.test.ts` |
| ES7 | **Idempotency.** The same key with the same request (type, run and body hash) gets the first answer back, whether it was an answer or a refusal, without doing anything again. The same key with a different request is `conflict`. Two identical requests at once share one execution. Keys are kept 7 days (P11). An answer that only says the engine could not do it now (`unavailable`) is not kept, so the same key may try again. After a crash between the log append and the answer, the retried key is found in the run's log (ADR-0017) and answers ok, writing nothing. | `idempotency.test.ts` › "after a crash between the log and the keys database…" |
| ES8 | A command for a run this process does not hold is `unavailable` (retryable), naming the holder when another process holds it. A run it does not hold yet but may lease is leased and opened for the command; two commands at once share one opening. | `host.test.ts` › "a second engine on the same store cannot act on a run the first holds, and names the holder"; `host-commands.test.ts` › "two commands for a run it does not hold yet share one opening" |
| ES9 | Every page is bounded: `limit` defaults to 100 and is at most 1000; a larger one is `invalid`, never clamped silently. | `http.test.ts` › "bounds every page…" |
| ES10 | **The stream** sends every event of the run after the client's last seq, in order, with no gaps, then each new one as it is appended. `id:` is the seq. A comment line every 15 s keeps idle links open (P7). A client that falls more than 1000 events behind is cut off and resumes with `Last-Event-ID`; at most 64 streams per run (P8), the 65th is `unavailable`. Only the process that holds the run serves its stream. | `stream.test.ts` |

## 4. Leases: one writer per run (ADR-0021, finding F11)

| # | Rule | Proven by |
|---|---|---|
| ES11 | A process acts on a run only while it holds that run's lease in the store. A lease is taken when no one holds it, when its holder is this process, or when it has expired; taking it from another holder raises its **fence** number. | `engine-node/test/lease.test.ts` › "gives a free run to the first that asks…", "lets another take a lease that ran out, raising the fence…" |
| ES12 | Every append checks, in the same transaction, that the lease is held by this process. An append without it fails, so a process that lost its lease can never write, even once. | `lease.test.ts` › "refuses an append without the lease, and after losing it, even once"; `host.test.ts` › "a crashed engine's runs are taken over…" |
| ES13 | The process renews its leases every third of `LEASE_MS`. A renewal that finds another holder closes that `Run` at once and drops it; so does a command whose append finds the lease gone. | `host-commands.test.ts` › "lets go of a run another engine took over when its renewal finds out", "a command after another engine took the run over…" |
| ES14 | Every `LEASE_MS` the process looks for unfinished runs whose lease has expired and takes them over (a crashed peer). A turn or script that had begun is not run again on its own: its step halts, saying so, until the person's Retry (core decision D6). | `host.test.ts` › "a crashed engine's runs are taken over once its lease runs out…" |
| ES15 | A `Run` that closed itself after a failed append (core, F11) is reopened from its log: lease again, fold, go on. A run that fails to open counts too. At most 3 reopens in 10 minutes (P9); past that the run is left closed and `/readyz` names it. | `reopen.test.ts`; `host-commands.test.ts` › "a write that fails after a worker answered closes the run…" |

## 5. Workers in the process

| # | Rule | Proven by |
|---|---|---|
| ES16 | **Run workspace (ADR-0022).** The engine owns `<DATA_DIR>/runs/<run>/`: `files/` holds what the plan calls run files (lists, copies, reports, gathered outputs); `checkout/` is a git worktree of the run's repository on `place.branch`, made from `place.base` before the run starts; `wt/` holds per-instance worktrees. Nothing is written into the person's own working folder, and no absolute path is put into a prompt: a run path stays as the workflow wrote it, and `.work/runs/<run>` in the checkout and every worktree links to `files/` (ADR-0035, ADR-0038). A run whose repository the engine no longer has fails its next effect, naming the setting. | `engine-node/test/workspace.test.ts`; `host.test.ts` › "a run works only in its own folder…"; `edges.test.ts` › "a run whose repository the engine no longer has…" |
| ES17 | **Deadlines.** Every effect has one: agent turns `TURN_DEADLINE_MS`, every other effect `EFFECT_DEADLINE_MS` (inside which scripts keep their own timeout and git its own, W9). Reaching it aborts the work and fails the effect naming the deadline, whether or not the worker ever answers. | `guard.test.ts` › "stops a worker that does not answer by its deadline…" |
| ES18 | **Secrets (ADR-0023, F22).** A secret is read from `SECRETS_DIR/<name>` when a worker uses it, never before, never kept. The file must be a regular file of at most 64 KiB, and on POSIX not readable by group or others; otherwise the effect fails naming the file and the reason. A turn gets the values of the secret params it names for its call only; they are forgotten when it ends. Every value read is replaced by `[secret <name>]` in every progress report, permission, result and error before the engine sees it. | `secrets.test.ts`; `guard.test.ts` |
| ES19 | **The worker contract (`worker/1.0`, F16).** Everything between the engine and a worker is a message in `packages/contracts/src/worker.ts`: `hello` and `welcome` or `refused`, `perform`, `progress`, `permission` and its `answer`, `steerable` and `steer`, `abort`, `done`, `failed`. `serveWorkers` and `remoteWorkers` carry `Workers` over any message channel, proving every message on arrival. A message that breaks the contract fails the call it names (either side), or is reported when it names none. | `contracts/test/worker.test.ts`; `channel.test.ts` |

## 5b. Agent turns (`packages/agent-acp`, ADR-0026)

| # | Rule | Proven by |
|---|---|---|
| ES20 | A turn starts the configured agent in the turn's folder, continues the session the effect names (resume, or load without replaying its history) or opens a new one, and sends only the engine's text: the brief, or what the session is told. A session that cannot go on is replaced by a new one given the brief and then the text, and a notice says so. | `agent-acp/test/runner.test.ts` |
| ES21 | The agent gets exactly the tool servers its run bound; a server the engine does not have, one the agent cannot reach, or one whose secret param the step does not name fails the turn, naming it. | `runner.test.ts` › "the tool servers of a turn" |
| ES22 | What the agent says and does is reported as whole pieces of text (thinking apart), one line per tool call when it ends, plans and context use; a subagent's words stay out. Every permission it asks goes to the person; their choice, or a cancel, goes back. | `updates.test.ts`; `runner.test.ts` |
| ES23 | The person's words go into the running turn when the agent says it takes them (`_session/steering`), and a notice says when they did not land. Stop cancels the session and ends the agent's process after 2 s (AC3); the turn ends as stopped. An agent that exits mid-turn fails it with its exit code and the last lines it wrote on stderr. | `runner.test.ts`; `agent-acp/test/process.test.ts` |
| ES24 | `/readyz`'s `runner` check passes only when the agent's program can be found here. | `runner.test.ts` › "says whether it can start an agent here"; `program.test.ts` |
| ES25 | **Run files (1.1).** A run the engine has a log of serves its own files: paths relative to its files folder (`RunFilePath`: no empty, `.` or `..` part, no `\`, nothing absolute), a folder as its entries in path order (files and folders only; a link only when it stays inside, as what it leads to), at most 1000 a page with `next`, a file as its UTF-8 text, whole. A path leading out (through `..` or a link) is `invalid`; a missing one `not_found`; a file over `fileBytes` (P17) or not UTF-8 is `refused` with its size, never cut short. A run with no folder yet has an empty root. Nothing here writes. | `files.test.ts` |
| ES26 | **Delete a run (1.1).** Only a run whose log ends in `RunEnded` or `RunFaulted`; any other is `conflict` ("Abandon it first"), removing nothing. The engine closes the run if it holds it, ends its streams, removes its folder and the clone's record of its worktrees, then, only with `branches=true`, the branches its own log names (the run branch and each attempt's; never guessed from names), and last its log and lease in one transaction. A folder or branch that cannot go is `refused`, naming it, and the log is kept, so the delete is asked again. Asked again after it finished, it removes nothing and says so (`lines: 0`). Another engine that held the run lets go on its next renewal. | `delete.test.ts`, `sqlite.test.ts`, `workspace.test.ts` |
| ES27 | **Import an old run (1.1, `import/0`, docs/cutover-spec.md §6).** A run the old engine made comes as `ImportPart`s: `RunImported` first, then `ImportedLines`. They are not engine events, since an old run has no plan hash, harness or base to put in one. Each line is kept with its seq (from `from` on) and the time the engine took it, in the run's log, with no lease. An `imports` row marks the run. A part already held, line for line apart from `at`, changes nothing. A part past the next seq is `invalid` and names the next `from` (`details.next`). A line that differs, a part after the run is whole, or a run that ran here, is `conflict`. With `last`, `checkImported` reads the whole log and it must name this run: if not, every line is dropped and the import starts again (`invalid`). The run is listed only once whole, with `imported: true` and status `ended` (`stopped` when the old run never ended). It is never swept, leased or run; every command to it is `conflict`. Its events are served proven by `import/0`, and deleting it (ES26) removes its log and touches no repository. | `import.test.ts`, `lease.test.ts` |
| ES28 | **The engine's agent (1.2).** `GET /v1/agent` answers `{target}`: the compile target whose harness files the configured agent reads, `FLOWBENCH_ENGINE_AGENT`'s `target` when it names one, else `claude`. It comes from the engine's configuration only, so the Run dialog checks a version against the agent that will run it (ADR-0034). | `http.test.ts` › "says which harness its agent reads…" |

## 6. The Gateway (`gateway/1.0`, `packages/gateway`, ADR-0024)

The Gateway is how a person's client (web, CLI, MCP) reaches FlowBench: `contracts/src/gateway-api.ts`. It decides who a request is and what they may touch; everything about a run is the engine's, passed on as the engine answered. Choices it makes on its own are rows **GA** in `docs/assumptions.md`; its failure model is `docs/failure-modes/gateway.md`.

| Path | What |
|---|---|
| `GET /livez`, `GET /readyz` | Probes, no session: checks `store`, `engine` (its `/readyz`), `registry`. |
| `POST /v1/hello` | The contract handshake. |
| `POST /v1/sign-in` | `{token}` → `{session, person, expiresAt}`. |
| `GET /v1/me`, `POST /v1/sign-out` | Who the session is; end it. |
| `GET /v1/engine/agent` | `EngineAgent` (gateway/1.3): the harness target the engine's agent reads, as the engine answers it (GW15). |
| `GET /v1/runs?before&limit`, `POST /v1/runs` | The person's runs, newest first; start a run of a published version. |
| `GET /v1/runs/<id>`, `GET …/events`, `GET …/stream`, `POST …/commands` | One of the person's runs; its events; its stream (`Last-Event-ID`); a command to it. |
| `GET /v1/runs/<id>/files?path=&after=`, `DELETE /v1/runs/<id>?branches=` | The run's own files (GW10); delete it once it has ended (GW11). |
| `POST /v1/runs/import` | `ImportPart` with `idempotency-key`: one part of an old run imported as the person's (GW12, `import/0`). |
| `POST /v1/registry` | A Registry request as the person: `{type, v: 1, body}` (`RegistryCall`); the answer is `RegistryAnswers[type]`. |
| `GET /v1/launch/folders`, `GET …/stream`, `POST …/folders/fix`, `…/folders/remove`, `…/launch/plan`, `…/launch` | The Run dialog's repository work, passed to the launcher (GW14, gateway/1.2); the answers are the launcher's own. |

Every request but the probes names `flowbench-contract: gateway/1.3` (or an older minor: `gateway/1.2` lacks only `/v1/engine/agent`, `gateway/1.1` also `/v1/launch`, `gateway/1.0` also `/v1/registry`); every POST but sign-in, sign-out and a Registry query carries `idempotency-key`; a client may name itself in `flowbench-client`.

| # | Rule | Proven by |
|---|---|---|
| GW1 | Every client reaches the services only through the Gateway. It proves its configuration (prefix `FLOWBENCH_GATEWAY_`, by name, never by value), says hello to the engine before it listens (another major: it refuses to start; an engine not up yet: it starts and `/readyz` says so), and answers `/livez` and `/readyz` (store, engine, Registry). `Plans` come from the Registry's `version.plan` (`registryPlans`), so a run's harness is the one frozen with its version. The Gateway has no entry point of its own: it takes the Registry and the engine through ports, and the one composition root (`packages/stack`, coordinator's decision of 2026-12-02) opens the Compiler, the Registry, the engine and the Gateway together. **Open:** that composition root (P5). | `gateway/test/config.test.ts`; `gateway/test/http.test.ts` › "answers the probes…", "starts while the engine is down…", "names its own database on /readyz…" |
| GW2 | **Sign-in.** A person signs in with an access token issued to them (`npm run token -w @flowbench/gateway -- create <person>`, printed once); the Gateway keeps only its SHA-256, and answers with a session (256 random bits, kept as its SHA-256) that ends after `SESSION_MS` (GA2) or at sign-out. Revoking a person's tokens ends their sessions. Every request but the probes, hello and sign-in needs a live session (401 otherwise). | `identity.test.ts`; `tokens.test.ts`; `cli.test.ts`; `store.test.ts` › "keeps tokens and sessions only as digests…" |
| GW3 | The Gateway fills `by` on every command with the signed-in person and the client's name; a client cannot set it. | `identity.test.ts` › "a client cannot act as someone else…" |
| GW4 | A run belongs to the person who started it. A person sees and acts only on their own runs; another's run answers exactly as a run that does not exist (`not_found`, GA6), and a start cannot restart or continue it. | `runs.test.ts` › "another person's run is not there for you…" |
| GW5 | **Starting a run** names the project, version, place, bindings, inputs, params and secret names, and may name the workflow to start: one the plan can start on its own (a root workflow), the version's root when it names none; a nested workflow or one the plan lacks is `invalid`, naming those it can start. The Gateway asks the Registry for `version.plan`; a refusal there is the answer, and nothing reaches the engine. The plan, its hash, its harness and its root come from the Registry, never from the client. The Gateway names the run (`run-<uuid>`), records its owner, and sends `start` to the engine. | `runs.test.ts` › "start asks the Registry…", "starts the workflow it names…", "a version the Registry refuses…", "a start the engine refuses…" |
| GW6 | Idempotency keys are required on every command and start, and scoped by person (`<person>:<key>`), so two people's keys never meet. The same key and start answer the same run (two at once too); the same key with another start is `conflict`. | `runs.test.ts` › "keys are scoped by person…" |
| GW7 | The run stream is passed through from the engine from the client's `Last-Event-ID`, for the run's owner, at the client's pace; shutdown ends every stream it passes. | `stream.test.ts` |
| GW8 | Every engine answer is proven against `engine-api/1.2` before it is used; one that breaks it, an engine that does not answer, or one that refuses the Gateway's service token is `unavailable`, naming the engine, never the person's fault. | `http.test.ts` › "names an engine that answers outside engine-api…" |
| GW9 | **The Registry door.** A person reaches the Registry as themselves: the Gateway builds the envelope (id, time, `by` from the session, the person's own key for a command, as GW6), so a client names only the type, its revision and the body. A command needs a key; a query's key is left out. Every answer is proven by `registry/1.1` before it is passed on; one outside it is `unavailable`. Any signed-in person may use every project (GA11). | `registry.test.ts` |
| GW10 | A run's own files (ES25) are served to its owner only, as the engine answers them, proven by `engine-api/1.1`; another's run answers as one that does not exist. | `runs.test.ts` › "serves a run's own files…" |
| GW11 | A person deletes only their own run (ES26), and only `DELETE` with no key: deleting is the same however often it is asked. Once the engine has removed it, the Gateway keeps only that it was deleted: the run leaves the person's list and answers as one they do not have, and the key that started it is `conflict`, never a new start of the same run. | `runs.test.ts` › "deletes an ended run…", `store.test.ts` |
| GW12 | A person imports an old run part by part (ES27). The part from 1, whose `RunImported` names the run, makes it theirs under that id, with project and version only when it names them. Every later part must be a run of theirs. An id already another run's is `conflict`. A run the engine keeps nothing of (refused whole) leaves no record, so it can be sent again, and an imported run its owner deleted can be imported again. `MyRun` carries `imported: true`; project and version are absent only when the old run named none. | `runs.test.ts` › "imports an old run part by part…" |
| GW13 | **A turn's grant.** `mintGrant(person)` makes a new 256-bit secret for one Assistant turn (the Assistant forwards it as `flowbench-grant`, and its tools send it as their bearer). It is kept only as a digest, lasts `GRANT_MS` (P20), and ends with its person's revoked tokens. A grant acts as its person only for `POST /v1/registry` with `draft.get` or `draft.save` (`GRANT_CALLS`), with that person's own keys. Anything else is 403 `refused`, naming what it may do, and an expired grant is 401. | `grants.test.ts` |
| GW14 | **The Run dialog** (ADR-0033). With a launcher configured (`FLOWBENCH_GATEWAY_LAUNCHER_URL` and `FLOWBENCH_GATEWAY_LAUNCHER_KEY_FILE`, both or neither), a signed-in person's `<LAUNCH_PREFIX><route>` for a route in `LAUNCH_ROUTES` goes to the launcher as `/runs<route>` with its query, carrying a launch grant in `flowbench-launch-grant`: HMAC-SHA256 under the launch key over the person, the method, that path and an end one minute away (LG1–LG3, `@flowbench/service-node` `launch-grant.ts`). The launcher's JSON answer (at most 4 MiB) and its stream come back as they are. Another route is 404 naming the ones there are; a launcher that does not answer is `unavailable`; with none configured every route is `not_found`, saying what to set. The launcher is not on `/readyz`. The launcher (the studio) serves a request from off its machine only with a grant for exactly that request, for the person its own session is, and never adds a new folder for one. | `gateway/test/launcher.test.ts`; `service-node/test/launch-grant.test.ts`; `studio/test/launch-grant.test.ts` |
| GW15 | **The engine's agent** (gateway/1.3). `GET /v1/engine/agent` answers any signed-in person with the engine's `EngineAgent` (ES28), proven by `engine-api/1.2`; an engine that does not answer is `unavailable`. It names a harness target only, nothing about the agent's program, environment or sign-in. The Run dialog's plan checks a version compiles for it (ADR-0034). | `gateway/test/http.test.ts` › "passes on which harness the engine's agent reads…" |

## 7. Failure model

See `docs/failure-modes/engine.md` (process rows) and `docs/failure-modes/gateway.md`.
