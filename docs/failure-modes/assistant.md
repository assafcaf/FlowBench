# Failure modes: the Assistant

Rules D3 and A6 of `docs/engineering-standard.md`, for `packages/assistant` (`docs/assistant-spec.md`). For each input the Assistant takes, what happens when it is missing, malformed, duplicated, late or out of order; then its failure model.

## Inputs

### Requests (from the Gateway)

| Case | What happens | Proven by |
|---|---|---|
| No token, a wrong one, another contract | 401 `refused` / 400 `invalid`; nothing is read. | `http.test.ts` › "answers only the Gateway…" |
| No `flowbench-person` header | 400 `invalid`: everything but profiles and hello acts for a person. | the same |
| Another person's conversation | 404, as one that does not exist (AS2). | `assistant.test.ts` › "belong to the person who made them…" |
| Malformed body, an attachment too large, too many, or past 40 MiB together | 400 `invalid`, naming the bound; a body past 48 MiB is refused before it is read whole. | `assistant-api.test.ts`; `http.test.ts` › "refuses a body past its bound…" |
| A grant header that is not 1–4096 printable characters | 400 `invalid`, never echoing it. | `http.ts` (AA9) |
| A grant a client tries to send through the Gateway | Never passed on: the Gateway mints the turn's grant itself (GWA4). | `gateway/test/assistant.test.ts` › "gives each turn a grant…" |
| A grant that outlives its hour, or whose person was revoked | The Gateway refuses it (401); the tool's answer is `refused`, telling the agent to tell the person. | `gateway/test/grants.test.ts`; `workflow-tools/test/gateway.test.ts` › "a refused grant is refused…" |
| No idempotency key on a change | 400 `invalid`, saying how to send one. | `http.test.ts` |
| Duplicated (same key, same request) | The kept answer, once; two at once too. | `assistant.test.ts` › "the same key and request answer the same…" |
| Same key, another request | 409 `conflict`. | `assistant.test.ts` › "the same key for another request…" |
| A message while a turn runs | 409 `conflict`; send again when it ends. | `assistant.test.ts` › "runs one turn at a time…" |
| No room (`maxTurns` running) | 503 `unavailable`, not kept, so a retry with the same key can pass. | `assistant.test.ts` › "keeps refusals too, but not one that may pass later…" |
| Stop with no turn; an answer to a closed or unknown question | 409 `conflict` / 404. | `assistant.test.ts` › "Stop ends the turn as stopped…"; "reach the person and close with their answer" |
| Late (`Last-Event-ID` behind) | The stream replays what the client missed, then follows (AS12). | `stream.test.ts` › "replays the log page by page…" |
| Out of order (an answer after its deadline, Stop after the end) | The question is already closed: 409; Stop after the end: 409. | `assistant.test.ts` › "close with no option at their deadline…" |
| Too many streams on one conversation | `unavailable` naming the bound; close one or try again. | `http.test.ts` › "…bounds streams per conversation" |

### The agent (over ACP)

| Case | What happens | Proven by |
|---|---|---|
| It cannot resume or load the session | A notice says so and a new session starts; the conversation goes on. | `acp.test.ts` › "starts a new session, saying why…" |
| Its process ends mid-turn | The turn fails with the agent's own reason; what it said is kept. | `acp.test.ts` › "rejects with the agent's own reason…" |
| It never ends the turn | Stopped at the turn's deadline (AA3), failing saying so. | `assistant.test.ts` › "a turn past its deadline…" |
| It floods updates | Stopped at `eventsPerTurn`; its end still fits. | `assistant.test.ts` › "a turn that writes too many events…" |
| An update it does not know, a call with no id, a late repeat of a call's end | Ignored. | `acp.test.ts` › "ignores a call with no id…"; "…a late repeat of its end ignored" |
| A call to a gated server's edit tool in a read-only turn | The person is asked once to open edit mode (AS14); "keep" refuses it and every later one that turn. An agent that does not ask meets the tool's refusal (AA15). | `permissions.test.ts` › "keeps the turn read-only when the person says so…"; `workflow-tools/test/tools.test.ts` › "edits only while the turn's mode file says edit…" |
| A read outside the open folders, or through a link out of them | Every path is resolved through its links first; outside, the person is asked (or it is refused when the profile does not ask) (AS15). | `permissions.test.ts` › "reads in the open folders run…"; `files.test.ts` › "resolves a path through its links…" |
| A call that names no server the turn bound | The agent's own question to the person (AA13). | `acp.test.ts` › "are named by server and tool…" |
| A permission no one answers | Closed with no option at its deadline (AA4); the agent is told it was cancelled. | `assistant.test.ts` › "close with no option at their deadline…" |
| It takes no images / no HTTP tool servers | Told an image was attached / the turn fails naming the server. | `acp.test.ts` › "sends images as images only…"; "refuses an HTTP tool server…" |
| A plain `Error` thrown on resume | The SDK answers it as "Internal error"; it is treated as a failed resume (AA10). | `acp.test.ts` › "starts a new session, saying why…" |

### Configuration and files

| Case | What happens | Proven by |
|---|---|---|
| A variable missing, misspelt, out of range, bad JSON | Refused by name, never by value; exit 78. | `config.test.ts`; `process.test.ts` › "refuses a bad configuration…" |
| A profile naming a missing server; bad `{instructions}` or `{param:…}` use; allowing or gating a server it does not bind, or gating one with no `{param:modeFile}` | Refused at start (ASC1–ASC6). | `config.test.ts` |
| A person past 1000 always-read folders | "Always" holds for the turn only, and a notice says the list is full (AA14). | `permissions.test.ts` › "keeps always for the turn only…" |
| Instructions file missing, a folder, or past 256 KiB | The turn fails naming it; the service keeps running. | `files.test.ts` › "reads instructions, and refuses a file too large and a folder" |
| A file that cannot be removed on delete | Reported; the conversation is forgotten anyway. | `assistant.test.ts` › "reports files it could not remove" |

## Failure model (A6)

| Event | What happens | Built |
|---|---|---|
| **Crash** mid-turn | Every event written is durable (SQLite, WAL, synchronous FULL). On start, conversations left `running` get `turn.ended` `interrupted` and their open questions close with `restart` (AS11). The agent process dies with its parent. | Yes |
| **Restart** | The same; the next message resumes the agent's session when it can (AS8). Clients resume streams from their last id. | Yes |
| **Shutdown** (SIGTERM) | New turns refused, running turns stopped and ended `interrupted`, streams ended, store closed, all within `SHUTDOWN_MS`; then exit. | Yes |
| **Partition** from the Gateway | Nothing reaches the Assistant; turns in flight go on and are read later from the log. | Yes |
| **Two Assistants on one data folder** | Not supported: one process owns its database. A second one would recover the first's running turns as interrupted. Deploy one per data folder. | Recorded (AA11) |
| **Store full / write fails** | The turn is stopped and the fault reported; requests answer 500 `internal` and are reported. | `assistant.test.ts` › "a turn whose story cannot be written is stopped…" |
| **Slow client** | Cut off past `streamBacklog`; resumes from its last id. | `stream.test.ts` › "cuts off a client too far behind…" |

Readiness (`/readyz`): the store answers, and the runner says it is ready (the agent program can be started).
