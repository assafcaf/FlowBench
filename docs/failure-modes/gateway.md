# Failure modes: the Gateway

Rules D3 and A6 of `docs/engineering-standard.md`, for `packages/gateway` (`docs/engine-service-spec.md` §6). For each input the Gateway takes, what happens when it is missing, malformed, duplicated, late or out of order; then its failure model.

## Inputs

### Sign-in and sessions

| Case | What happens | Proven by |
|---|---|---|
| No session, an unknown one, an ended one | 401 `refused`: "Sign in…". | `identity.test.ts` |
| A token it did not issue, or a revoked one | 401 `refused`, saying to ask for a new one. Revoking ends the person's sessions. | `identity.test.ts` › "refuses a token it did not issue…" |
| Malformed sign-in body | 400 `invalid`. | `identity.test.ts` |

### Starting a run

| Case | What happens | Proven by |
|---|---|---|
| No idempotency key, or one with spaces | 400 `invalid`, saying how to send one. | `runs.test.ts` |
| Malformed body (a field missing, a plan sent) | 400 `invalid`: the request names a version, never a plan (strict schema). | `runs.test.ts` |
| A version the Registry lacks, or one that does not compile | The Registry's refusal; nothing reaches the engine or the person's runs. | `runs.test.ts` › "a version the Registry refuses…" |
| Duplicated (same key, same request) | The same run and answer; two at once too. | `runs.test.ts` › "keys are scoped by person…" |
| Same key, another request | 409 `conflict`. | the same |
| Restarting or continuing someone else's run | 404, as a run that does not exist. | `runs.test.ts` › "another person's run…" |
| The engine refuses it (no clone of the repository, a bad place) | The engine's refusal; the run lists with no engine record (GA9). | `runs.test.ts` › "a start the engine refuses…" |

### The Registry (`POST /v1/registry`)

| Case | What happens | Proven by |
|---|---|---|
| A body naming who acts, an id or a key | 400 `invalid`: only `type`, `v` and `body` are taken (strict schema); the Gateway fills the rest. | `registry.test.ts` › "a client cannot name who acts…" |
| A command with no idempotency key | 400 `invalid`, saying how to send one; nothing reaches the Registry. | `registry.test.ts` › "a command needs a key…" |
| A query with a key | Answered; the key is not passed on, since a read has nothing to guard. | the same |
| Malformed body, a key with spaces, another `v` | 400 `invalid`. | `registry.test.ts` › "is for a signed-in person…" |
| The Registry refuses | Its refusal, at its status. | `registry.test.ts` › "passes the Registry's refusal on…" |
| The Registry answers outside `registry/1.1` | 503 `unavailable`, naming the request type; nothing is passed on. | the same; `registry.test.ts` › "refuses a plan the Registry answers outside…" |

### Commands, events, streams

| Case | What happens | Proven by |
|---|---|---|
| Another person's run, or none | 404, the same words either way (GA8). | `runs.test.ts` |
| `start` sent as a command | 400 `invalid`: start is its own request. | `runs.test.ts` |
| The engine refuses the command | Its refusal, as it gave it. | `runs.test.ts` |
| A bad `Last-Event-ID` or `after` | 400 `invalid`. | `stream.test.ts`, `runs.test.ts` |

### The live stream (`GET /v1/live`, `POST /v1/live/<stream>`, GW17)

| Case | What happens | Proven by |
|---|---|---|
| A change to another person's stream, or to one that ended | 404 `not_found`, saying to open a new one; the client's link opens a new stream and subscribes to every topic again. | `live.test.ts` › "a stream is its person's…"; `gateway-client/test/live.test.ts` › LV5 |
| A malformed stream id, topic or change; a change naming no topic | 400 `invalid`. | `live.test.ts` › "a stream is its person's…"; `contracts/test/live.test.ts` |
| The same change twice; unsubscribing a topic it does not carry | The same answer: a subscription starts the topic again from its `after`; an unsubscribe of nothing does nothing. | `live.test.ts` › "subscribing again starts the topic over…" |
| A topic subscribed again while its old reader is still reading | The old reader stops before the new `subscribed` frame and writes nothing more; the client drops any frame of the topic before its newest `subscribed`. | `live.test.ts` › "a topic subscribed again while its old reader…"; `gateway-client/test/live.test.ts` › LV2 |
| Another person's run as a topic; no Assistant or no launcher | The topic ends with the refusal (`not_found`, not retryable); the stream goes on. | `live.test.ts` › "a run that is not the person's…", "without an Assistant or a launcher…" |
| A source that does not answer, opens with no body, sends what is not bytes, breaks mid-stream or closes | Reported; the topic ends `unavailable`, retryable; the client subscribes again from its last seq. | `live.test.ts` › "a source that throws…" |
| A source event outside its contract, or a gap or repeat in its seqs | Reported; the topic ends `unavailable`, retryable, naming what was wrong. Nothing unproven is passed on. | `live.test.ts` › "an Assistant topic carries…", "proves every source event…" |
| Too many streams for one person, or topics for one stream | 429 "Too many live connections for you: close some FlowBench tabs or windows" / 403 `refused`, saying why (GA12, GA13). Swapping a topic for another fits. | `live.test.ts` › "bounds streams per person…", "a stream carries at most…" |
| A client that stops reading | Cut once 8 MiB are unsent (GA14); it reconnects and resumes each topic from its seq. | `live.test.ts` › "a slow client is cut…" |
| The client goes away | Every topic's reader stops; the person's stream count drops. | `live.test.ts` › "bounds streams per person…" (a closed stream frees its place) |
| Shutdown | Every live stream ends. | `live.test.ts` › "ends every live stream when it shuts down" |
| The `registry` topic: the Registry refuses, throws or answers outside registry/1 when the topic opens | The topic ends with that refusal, or `unavailable` naming it; the stream goes on. | `registry-feed.test.ts` › "a Registry that refuses, throws or breaks its contract…" |
| The `registry` topic: the Registry stops answering after it opened, or a reader waited GA20's bound with nothing new | The topic ends `unavailable`, retryable; the client subscribes again from its last seq and misses nothing. | `registry-feed.test.ts` › "a Registry that refuses…", "a reader woken IDLE_WAKES times…" |
| The `registry` topic on a Gateway that does not follow the Registry, or asked as a single-topic stream | `not_found`, saying the page must be reloaded to see changes; the stream goes on. | `live.test.ts` › "is no single-topic stream…" |

### The Run dialog's repositories (`/v1/launch/folders…`, FLOW-76)

| Case | What happens | Proven by |
|---|---|---|
| A slow repository (a large checkout, a slow mount) | The list answers with no git (`?git=later`) and the dialog draws every row at once, "Checking…"; each row's git comes from its own `GET …/folders/state?folder=` and fills its row alone. The other rows can be picked and planned meanwhile; a picked row's plan waits for that row only. | `apps/web/test/runs/folder-rows.test.ts`; `tests/e2e/web.test.ts` › "Runs screens" |
| One row's git does not answer (launcher down, an error) | That row says "Couldn't check it" with the launcher's words and Look again; it cannot be picked. The other rows are untouched. | `folder-rows.test.ts` › "a row whose git does not answer…" |
| `…/folders/state` for a folder not on the list, or none | 404 from the launcher, in plain words; git is never run outside the listed folders. | `packages/studio/test/runs.test.ts` › "FLOW-76…" |
| An older launcher that ignores `git=later` | Its rows come with their git and are drawn as they are; nothing is asked per row. | `folder-rows.test.ts` |
| The list is read again while rows are being checked (a clone polls it) | A row keeps the git it showed until its new answer comes, and a row already being asked is not asked again, so a slow one still answers. | `folder-rows.test.ts` |

### A run's files (`GET /v1/runs/<id>/files`)

| Case | What happens | Proven by |
|---|---|---|
| Another person's run | 404, as a run that does not exist. | `runs.test.ts` › "serves a run's own files…" |
| A path leading out, a missing file | The engine's `invalid` or `not_found`, passed on. | the same |

### Deleting a run (`DELETE /v1/runs/<id>`)

| Case | What happens | Proven by |
|---|---|---|
| Another person's run, or one already deleted | 404, as a run that does not exist. | `runs.test.ts` › "deletes an ended run…" |
| A run not ended, a branch that cannot go | The engine's `conflict` or `refused`, passed on; the Gateway marks nothing. | `delete.test.ts` |
| The start key of a deleted run sent again | 409 `conflict`: a new key starts a new run. | `runs.test.ts` |
| A schema 1 database | Read as schema 2 once, in one transaction, keeping every run. | `store.test.ts` |

### Importing a run (`POST /v1/runs/import`)

| Case | What happens | Proven by |
|---|---|---|
| No key, or a body that is not an `ImportPart` | 400. | `runs.test.ts` › "imports an old run part by part…" |
| A part from 1 that does not start with this run's `RunImported` | 400 before the engine is asked. | the same |
| A later part of a run that is not the person's | 404, naming the part from 1. | the same |
| An id that is already another run | 409 `conflict`. | the same |
| A log the engine refuses whole | Its `invalid` passed on; the Gateway keeps no record of the run. | the same |

### A turn's grant (GW13)

| Case | What happens | Proven by |
|---|---|---|
| A grant on any route but `POST /v1/registry`, or for any call but `draft.get` and `draft.save` | 403 `refused`, naming what a grant may do. | `grants.test.ts` |
| An expired grant, or one whose person's tokens were revoked | 401, as a request with no session. | the same |
| A save with no key | 400, as for a person. | the same |

### The engine's answers

| Case | What happens | Proven by |
|---|---|---|
| Not JSON, or not engine-api/1.0's shape | `unavailable`, naming the engine and what broke. | `http.test.ts` › "names an engine that answers outside engine-api…" |
| It refuses the Gateway's token | `unavailable`: the two were given different token files. | the same |
| It does not answer | `unavailable`, naming its URL; `/readyz` reports `engine` not ready. | `http.test.ts` › "starts while the engine is down…" |
| Another major at startup | The Gateway refuses to start. | the same |
| A field a newer engine added, in the same major | Read without it; the answer is passed on in the Gateway's own contract (ADR-0055). | `compat.test.ts` › "an engine answer with a field a newer engine added…" |
| Another major, or an older minor, after startup (one side updated first) | `/readyz` reports `engine` (or `assistant`) not ready, naming both versions and which side to restart. | `compat.test.ts` › "names another major, or an older minor…" |
| A command field the engine does not know | 400 `invalid`, naming the field: commands are read strictly, never dropped. | `runs.test.ts`, `identity.test.ts` |

## Failure model

| Failure | What happens | Status |
|---|---|---|
| **Gateway crash** | Its database (WAL, `synchronous = FULL`) keeps tokens, sessions and run owners. A start retried with its key after the crash names the same run; the engine answers it once (ES7). | Built |
| **Engine down or restarting** | Requests that need it are `unavailable` (retryable); sign-in and `/v1/me` still work; streams end, and the client resumes with `Last-Event-ID`. | Built |
| **Registry down** | Starts are refused with its answer; everything else works. `/readyz` reports `registry`. | Built (through the `Plans` port) |
| **Two Gateways on one database** | Not supported: one Gateway per data folder. SQLite serialises their writes, so nothing is lost, but there is no lease. | Open: a server deployment uses a shared database (Postgres) behind the same store. |
| **Stolen database** | Holds only digests of 256-bit secrets (GA7): no one can sign in with it. | Built |
