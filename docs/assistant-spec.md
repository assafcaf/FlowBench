# The Assistant service (`packages/assistant`, `assistant-api/1.3`)

The Assistant is where a person talks with an agent: the editor's Assistant, Ask on a run, a run's review. Each of these is a **conversation** with any ACP agent, kept in the Assistant's own database, one turn at a time. People reach it only through the Gateway (ADR-0027). What a conversation gets (its instructions, its tool servers) is configuration, never code (ADR-0029).

## 1. Inputs and outputs

| In | From | Proven by |
|---|---|---|
| Requests under `/v1/...` | The Gateway only: service token (`Authorization: Bearer`), `flowbench-contract: assistant-api/1.3` (a 1.0 client is still served), the person in `flowbench-person` (ADR-0028) | `assistant-api.ts` schemas; `http.ts` |
| A turn's grant | The Gateway, in `flowbench-grant` on `POST …/turns` (1–4096 printable characters, AA9) | `http.ts` |
| The agent's updates, questions and end | The agent over ACP (stdio), through the `TurnRunner` port | `acp.ts` (`Translator`) |
| Configuration | `FLOWBENCH_ASSISTANT_*` (§4) | `config.ts` |

| Out | To |
|---|---|
| Answers and refusals (`ServiceError`) | The Gateway, which proves them again before passing them on |
| Events (`AssistantEvent`), stored gap-free per conversation, and live `delta` frames | `GET …/events` (pages), `GET …/stream` (server-sent events) |
| Prompts, the answers to the agent's questions, Stop | The agent over ACP |
| Files: attachments, instructions, a turn's grant and mode | Its data folder only (`conversations/<id>/…`, `grants/<turn>` at 0600, `modes/<turn>`) |

## 2. Routes

| Route | Body | Answer |
|---|---|---|
| `GET /v1/profiles` | — | `ProfileList` (1.1: what each reads, and whether its turns have modes) |
| `GET /v1/read-grants` | — | `ReadGrants`: the folders the person said the Assistant may always read |
| `DELETE /v1/read-grants?folder=` | — | `ReadGrants` after forgetting that folder (idempotent: no key) |
| `GET /v1/agent` | — | 1.3 `AgentCheck`: the configured agent started in an empty folder (`check/` under the data folder), initialized, a session opened and closed, no prompt (AS18) |
| `GET /v1/settings` | — | 1.3 `AssistantSettings`: the person's own model (`null`: the agent's default) |
| `PUT /v1/settings` (idempotency key) | `AssistantSettings` | `AssistantSettings` as kept (AS17) |
| `GET /v1/conversations?profile&ref&before&limit` | — | `ConversationPage`, newest first |
| `POST /v1/conversations` (idempotency key) | `NewConversation` | `Conversation` |
| `GET /v1/conversations/<id>` | — | `Conversation` |
| `DELETE /v1/conversations/<id>` (idempotency key) | — | `{conversation}` |
| `POST /v1/conversations/<id>/turns` (idempotency key, grant) | `SendMessage` | `TurnAnswer` |
| `POST /v1/conversations/<id>/stop` (idempotency key) | — | `TurnAnswer` |
| `POST /v1/conversations/<id>/answers` (idempotency key) | `QuestionAnswer` | `TurnAnswer` |
| `GET /v1/conversations/<id>/events?after&limit` | — | `AssistantEventPage` |
| `GET /v1/conversations/<id>/stream` (`Last-Event-ID` or `?after`) | — | `text/event-stream` |
| `POST /v1/hello`, `/livez`, `/readyz` | — | the service runtime contract |

## 3. A turn

1. `send` checks the conversation is the person's and has no turn running, and that the service has room (`maxTurns`). The conversation becomes `running` and `turn.started` is written with the message's text and a note per attachment.
2. Attachments are saved under the turn's folder; text is put inline, images go as images only to an agent that takes them. The grant, if any, is written to `grants/<turn>`.
3. The profile's tool servers are bound: `{param:ref|person|conversation|grantFile|modeFile}` filled from the conversation. A param it lacks fails the turn naming it. A profile with a `gate` writes the turn's mode (`ask` or `edit`, from the message) to `modes/<turn>`; `turn.started` says the mode.
4. The runner resumes the conversation's ACP session, else loads it (its replay is not reported), else starts a new one and says so. A new session with `via: prompt` is told the instructions first.
5. Updates become events: words in whole pieces (live as `delta` frames meanwhile), each tool call once running and once ended (a bound server's call names its server, tool and the start of its answer), plans, notices. A permission the agent asks goes through the profile's policy (AS14–AS16) and, when the person must decide, is a `question`, answered by the person, their deadline, Stop or the turn's end.
6. The turn ends `done`, `failed` (with the reason), `stopped` or `interrupted`; `turn.ended` carries what the agent reports of it: tokens, model, and (1.2) the agent's own name for itself. The grant and the mode file are removed and the conversation is `idle` again.

## 4. Configuration

| Variable | Meaning | Default |
|---|---|---|
| `FLOWBENCH_ASSISTANT_DATA_DIR` | Absolute folder for `assistant.db` and files | required |
| `FLOWBENCH_ASSISTANT_HOST` / `_PORT` | Where it listens (AA1) | `127.0.0.1` / `7432` |
| `FLOWBENCH_ASSISTANT_TOKEN_FILE` | Absolute path of the service token the Gateway also reads | required |
| `FLOWBENCH_ASSISTANT_AGENT` | The ACP agent: `AgentCommand` JSON, as the engine's | required |
| `FLOWBENCH_ASSISTANT_SERVERS` | Tool servers by name (`ServerDefs` JSON) | `{}` |
| `FLOWBENCH_ASSISTANT_PROFILES` | Profiles by name: `{description, instructions?, via?, servers, needsRef, allow?, gate?, reads?, meta?}`. `allow`: bound servers whose calls need no question. `gate: {server, reads}`: that server's tools other than `reads` need edit mode. `reads: {folders, ask}`: folders read without asking, and whether to ask for others (else refuse). `meta`: JSON merged over the agent's `meta` for this profile's sessions | required |
| `FLOWBENCH_ASSISTANT_MAX_TURNS` | Turns at once across the service (AA2) | `8` |
| `FLOWBENCH_ASSISTANT_TURN_DEADLINE_MS` | A turn's deadline (AA3) | 1 h |
| `FLOWBENCH_ASSISTANT_QUESTION_DEADLINE_MS` | A question's deadline (AA4) | 30 min |
| `FLOWBENCH_ASSISTANT_SHUTDOWN_MS` | Time to stop in order (AA5) | 10 s |

Configuration checks, at start (exit 78, by variable, never by value):

| # | Check | Tests | Why not tested |
|---|---|---|---|
| ASC1 | A profile names only tool servers that exist. | `packages/assistant/test/config.test.ts` › refuses a profile that binds a server it does not have | — |
| ASC2 | Instructions given `via: meta` need `{instructions}` in the agent's `meta`. | `packages/assistant/test/config.test.ts` › meta has no {instructions}, and takes them when it has | — |
| ASC3 | `{instructions}` is refused in the agent's command, arguments and environment. | `packages/assistant/test/config.test.ts` › meta (AS-C3) | — |
| ASC4 | A tool server's `{param:x}` is one of `ref`, `person`, `conversation`, `grantFile`, `modeFile`. | `packages/assistant/test/config.test.ts` › refuses a tool server param no turn fills, and takes the four it does (AS-C4) | — |
| ASC5 | `allow` and `gate` name only servers the profile binds. | `packages/assistant/test/config.test.ts` › refuses allowing or gating a server the profile does not bind (AS-C5) | — |
| ASC6 | A gated server's configuration names `{param:modeFile}`, so it can learn the turn's mode; read folders are absolute. | `packages/assistant/test/config.test.ts` › refuses gating a server that cannot learn the turn's mode (AS-C6) | — |

(In code comments these are AS-C1 to AS-C6.)

## 5. Rules

| # | Rule | Tests | Why not tested |
|---|---|---|---|
| AS1 | Starting proves the Node version and the configuration before anything opens; it opens its own database, ends turns a stopped process left running, then listens. SIGTERM stops turns, ends streams and closes the store within its time. | `packages/assistant/test/process.test.ts` › refuses a bad configuration with exit code 78, naming the variable and never its value; `packages/assistant/test/process.test.ts` › runs a turn to its end with a real agent process, then shuts down in order on SIGTERM | — |
| AS2 | It answers only the Gateway's token, in its contract, for the person the Gateway names. A conversation is its creator's; another person's answers as one that does not exist. | `packages/assistant/test/http.test.ts` › answers only the Gateway, in its contract, for a named person; `packages/assistant/test/assistant.test.ts` › belong to the person who made them: another person finds none, and learns nothing | — |
| AS3 | Every change takes an idempotency key, per person: the same key and request answer the same and act once; another request is `conflict`; refusals are kept except `unavailable`; a kept answer is proven again before it is given. | `packages/assistant/test/assistant.test.ts` › the same key and request answer the same, and do it once; `packages/assistant/test/assistant.test.ts` › keeps refusals too, but not one that may pass later (unavailable); `packages/assistant/test/assistant.test.ts` › refuses a kept answer the contract no longer allows | — |
| AS4 | One turn at a time per conversation, and at most `maxTurns` in the service; a turn starts with the person's message and ends with exactly one `turn.ended`. | `packages/assistant/test/assistant.test.ts` › runs one turn at a time per conversation; `packages/assistant/test/assistant.test.ts` › message, runs in the conversation, and ends done | — |
| AS5 | Every event is proven against the contract before it is written; a conversation's events have seq 1, 2, 3… with no gap. | `packages/assistant/test/store.test.ts` › gives each event the next seq of its conversation, and applies the patch with them; `packages/assistant/test/store.test.ts` › proves every event before it is written, and writes none of a batch that breaks the contract | — |
| AS6 | The agent's words are written in whole pieces of at most `textChars`, sent live as deltas meanwhile; a turn that writes `eventsPerTurn` events is stopped and its end still fits. | `packages/assistant/test/assistant.test.ts` › words in whole pieces and sends each piece live as it comes; `packages/assistant/test/assistant.test.ts` › splits a long piece into events of at most textChars, and long live words into deltas of it; `packages/assistant/test/assistant.test.ts` › a turn that writes too many events is stopped, and its end still fits | — |
| AS7 | A turn that cannot start (a profile no longer configured, a tool server param the conversation lacks, a message that cannot be prepared) or whose runner fails ends `failed`, saying why; a grant it kept is removed. | `packages/assistant/test/assistant.test.ts` › a profile no longer configured is said plainly; `packages/assistant/test/assistant.test.ts` › fails naming the param when a tool server needs what the conversation lacks; `packages/assistant/test/assistant.test.ts` › fails when the message cannot be prepared, and drops a grant it kept | — |
| AS8 | The runner reaches the agent only through ACP: resume, else load, else a new session (said in a notice); instructions only to a new session; images only to an agent that takes them; an HTTP tool server only to an agent that takes HTTP. | `packages/assistant/test/acp.test.ts` › session when the agent can, and does not tell the instructions again; `packages/assistant/test/acp.test.ts` › loads the session when the agent cannot resume, without reporting the history it replays; `packages/assistant/test/acp.test.ts` › starts a new session, saying so, when the agent can neither resume nor load; `packages/assistant/test/acp.test.ts` › sends images as images only to an agent that takes them; `packages/assistant/test/acp.test.ts` › refuses an HTTP tool server the agent cannot reach, and passes one it can | — |
| AS9 | Every permission the agent asks is a question to the person; it closes with their option, or with none at its deadline, on Stop, or when the turn ends. | `packages/assistant/test/assistant.test.ts` › reach the person and close with their answer; `packages/assistant/test/assistant.test.ts` › close with no option at their deadline, when the turn stops, and when it ends | — |
| AS10 | Stop ends the running turn as `stopped` (no turn: `conflict`); a turn past its deadline is stopped and fails saying so. | `packages/assistant/test/assistant.test.ts` › Stop ends the turn as stopped; `packages/assistant/test/assistant.test.ts` › a turn past its deadline is stopped and fails saying so | — |
| AS11 | A restart ends the turns a stopped process left running as `interrupted`, closing their questions; shutdown does the same to running turns and refuses new ones. | `packages/assistant/test/assistant.test.ts` › a restart ends the turns a stopped process left running, closing their questions; `packages/assistant/test/assistant.test.ts` › shutdown stops every turn, each ending interrupted, and refuses new ones | — |
| AS12 | The stream replays every stored event after the client's last id, then each new one, with no gap and no repeat; at most `streamsPerConversation` streams; a client too far behind is cut and resumes. | `packages/assistant/test/stream.test.ts` › replays the log page by page, then sends each new event once; `packages/assistant/test/stream.test.ts` › cuts off a client too far behind; `packages/assistant/test/http.test.ts` › conversation, and bounds streams per conversation | — |
| AS14 | A call to a gated server's tool other than its `reads`, in an `ask` turn, asks the person once per turn to open edit mode (`question` of kind `edit-mode`). Open: the turn's mode becomes `edit` (a `mode` event, the mode file rewritten) and the call goes on; anything else refuses it. Calls to an allowed or gated server otherwise need no question. | `packages/assistant/test/permissions.test.ts` › starts an ask turn read-only, asks once to open edit mode; `packages/assistant/test/permissions.test.ts` › keeps the turn read-only when the person says so; `packages/assistant/test/policy.test.ts` › asks to open edit mode for a change while the turn may only read | — |
| AS15 | With `reads`, a read or search inside the open folders (the profile's, the person's grants, folders allowed once this turn, the conversation's folder, files named in the message; every path resolved through its links) needs no question. Outside them it asks (`question` of kind `read`, naming the folder: once, always, deny) when `ask` is set, else it is refused with a notice. | `packages/assistant/test/permissions.test.ts` › reads in the open folders run; `packages/assistant/test/permissions.test.ts` › refuses a read outside the open folders; `packages/assistant/test/policy.test.ts` › reads inside the open folders and named files run; `packages/assistant/test/files.test.ts` › resolves a path through its links | — |
| AS16 | "Always" keeps the folder for the person (`read_grants`, at most 1000, then for the turn only with a notice), listed and forgotten at `/v1/read-grants`; "once" lasts the turn. Any other permission is the agent's own question (kind `permission`). | `packages/assistant/test/permissions.test.ts` › once or always for its folder; `packages/assistant/test/permissions.test.ts` › keeps always for the turn only; `packages/assistant/test/policy.test.ts` › finds the agent's own allow and reject options; `packages/assistant/test/http.test.ts` › lists and forgets the folders a person let the Assistant read | — |
| AS17 | Each person's model is theirs (`settings`, one row per person, kept across restarts). A new turn's session is set to it (ACP `session/set_config_option` on the agent's model option) when the agent offers it and the session is not on it; a model the agent no longer offers leaves the agent's own with a notice saying so. No choice changes nothing. | `packages/assistant/test/settings.test.ts` › start with the agent's own model, and keep each person's choice apart; `packages/assistant/test/settings.test.ts` › give each turn the person's model, from their next turn on; `packages/assistant/test/acp.test.ts` › sets a new session to the model the person chose; `packages/assistant/test/acp.test.ts` › says so and keeps the agent's model when the agent no longer offers the one chosen; `packages/assistant/test/http.test.ts` › checks the agent, and keeps the person's model with a key | — |
| AS18 | A check starts the configured agent in an empty folder, initializes it and opens a session with no tool servers, reads its name, version, sign-in methods and model option, and closes it: no prompt, so no tokens. An agent that advertises ACP `auth/status` is asked it first, and one that answers `unauthenticated` is `ok: false`, "not signed in", with how to sign it in (ADR-0045): opening a session does not prove a sign-in. A failure (it does not start, ends, or does not answer within AA16) is the answer `ok: false` with why. Checks asked while one runs share it. | `packages/assistant/test/acp.test.ts` › starts the agent in the check folder, opens a session, sends no prompt and closes it; `packages/assistant/test/acp.test.ts` › answers why when the agent's process ends, and closes it; `packages/assistant/test/acp.test.ts` › says the agent is not signed in when it says so itself; `packages/assistant/test/settings.test.ts` › shares one check among everyone who asks while it runs | — |
| AS13 | Deleting forgets the conversation, its events and its files, and ends its streams; not while a turn runs. | `packages/assistant/test/assistant.test.ts` › forgets the conversation, its log and its files, and ends its streams | — |

## 6. Through the Gateway

The Gateway (`packages/gateway/src/assistant.ts`) serves `/v1/assistant/...` to a signed-in person and forwards it to the Assistant as `/v1/...`, when `FLOWBENCH_GATEWAY_ASSISTANT_URL` and `FLOWBENCH_GATEWAY_ASSISTANT_TOKEN_FILE` are both set (one without the other is refused at start).

| # | Rule | Tests | Why not tested |
|---|---|---|---|
| GWA1 | The person is the one the Gateway signed in, never one the client names; the request goes on with the service token, the contract and the client's idempotency key. | `packages/gateway/test/assistant.test.ts` › acts as the signed-in person: their conversations only, their turns, their stream | — |
| GWA2 | Every answer is proven against `assistant-api/1.3` before it is passed on; a broken answer, or an Assistant that does not answer, is `unavailable` naming it; a conversation's stream is a view of the live hub's `assistant:<id>` topic (GW17): its events and deltas are proven and written in the Assistant's own form. | `packages/gateway/test/assistant.test.ts` › proves what it passes on, and names what it cannot reach; `packages/gateway/test/assistant-link.test.ts` › refuses answers the contract does not allow, and passes a proven refusal on; `packages/gateway/test/assistant-link.test.ts` › a stream that breaks is reported and ended; `packages/gateway/test/live.test.ts` › a single-topic stream is a view of the hub | — |
| GWA3 | A 401 from the Assistant is the Gateway's setup (`unavailable`), not the person's fault. A Gateway with no Assistant answers 404 saying so. The Assistant's readiness is one of the Gateway's. | `packages/gateway/test/assistant.test.ts` › fault; `packages/gateway/test/assistant.test.ts` › a Gateway with no Assistant says so | — |
| GWA5 | `GET` and `DELETE /v1/assistant/read-grants` pass on as the signed-in person; the answer is proven as `ReadGrants`. | `packages/gateway/test/assistant.test.ts` › proves what it passes on, and names what it cannot reach | — |
| GWA4 | Each new turn carries a grant the Gateway mints for the signed-in person (GW13): one hour, kept only as a digest, reaching only `draft.get`, `draft.save`, `proposal.open`, `proposal.get` and `proposal.save` at `POST /v1/registry` (ADR-0067). A grant header the client sends is never passed on. | `packages/gateway/test/assistant.test.ts` › gives each turn a grant of the person | — |

The workflow tools send that grant as their bearer token (`docs/workflow-tools-spec.md` §3), so an agent edits the project's draft as the person and can do nothing else with it.

## 7. Failure model

`docs/failure-modes/assistant.md`.
