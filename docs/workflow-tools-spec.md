# The workflow tools over a shared draft (`packages/workflow-tools`)

An agent in a conversation edits a FlowBench workflow with the same tools the CLI and the studio run (`@flowbench/mcp`: `describe`, `add_step`, `connect`, `validate`, …). This package serves them as an MCP server that acts on a project's **shared draft in the Registry**, reached through the Gateway as the person the conversation belongs to. It replaces `packages/studio/src/tools-mcp.ts`, where the tools ran against a copy the browser sent. ADR-0030 records the decision; this file is the contract the code and its tests hold to (rule D1).

## 1. Inputs and outputs

| In | Out |
|---|---|
| MCP requests on the transport its composition root gives it (stdio): `tools/list`, `tools/call` | Each tool's answer as JSON text; `isError` when the answer is a refusal (`ok: false`) |
| The configuration: environment under `FLOWBENCH_TOOLS_`, or flags (§4) | `draft.get` and `draft.save` through the Gateway's Registry door (§3), as the person |
| The person's grant: a file, read on each call | Log lines on stderr (the process); stdout carries MCP only |

Who starts it: the Assistant service, once per conversation, from its profile configuration, filling the project id and the path of the conversation's grant file:

```
FLOWBENCH_TOOLS_GATEWAY_URL=http://127.0.0.1:7430 \
  tsx packages/mcp/src/draft-main.ts --project {ref} --grant-file {grantFile} [--mode-file {modeFile}] [--read-only]
```

The command lives in `packages/mcp` because the tools it binds are not under the strict compiler yet (ADR-0030). Everything it relies on is in this package, behind two ports:

- `Drafts` (`src/drafts.ts`): `read(project) → {doc, revision}` and `save(project, doc, expectedRevision, idempotencyKey) → {revision}`, with the Registry's semantics (`draft.get`, `draft.save` in `registry/1.1`). The HTTP adapter is `gatewayDrafts` (`src/gateway.ts`).
- `ToolSet` (`src/toolset.ts`): the tools, `call(ctx, name, args)`, and `parse(doc)` (the S0 shape check). The real binding is `DRAFT_TOOLSET` in `packages/mcp/src/draft-tools.ts`.

## 2. One tool call

```
tools/call name args
  │ not offered (diff, unknown) ─────────────────────────────► refusal, naming the tools there are
  │ edit tool and read-only ─────────────────────────────────► READ_ONLY (nothing read)
  │ takes no file (get_schema, examples, explain_rule) ──────► run it, no draft
  ▼
Drafts.read(project) ── refused ─────────────────────────────► its message and code
  ▼ {doc, revision}
ToolSet.parse(doc) ── not S0 ────────────────────────────────► refusal naming ≤5 findings
  ▼
ToolSet.call against a store holding only "workflow.json"
  │ read tool, refusal, or the document unchanged ───────────► the tool's answer (no save)
  ▼ changed
Drafts.save(project, doc, revision read, fresh key)
  │ ok ──────────────────────────────────────────────────────► the tool's answer + new revision
  │ conflict ────────────────────────────────────────────────► DRAFT_MOVED: run describe again
  └ other ───────────────────────────────────────────────────► "The edit was not saved: …"
```

## 3. The Gateway's Registry door (`POST /v1/registry`, GW9)

The adapter reaches the draft through the Gateway's Registry door, as the person. Each call is `POST {gateway}/v1/registry` with `authorization: Bearer <grant>`, `flowbench-contract` (`GATEWAY_CONTRACT`), `flowbench-client: assistant-tools` and a JSON body `RegistryCall`.

| Call | Body | 200 answer (proven, extra fields allowed) | Refusals |
|---|---|---|---|
| `draft.get` | `{type: 'draft.get', v: 1, body: {project}}` | The Registry's `Draft`: at least `{revision: int ≥ 1, doc: object}` | `404 not_found` (no such project, or the person may not see it); `401` (grant ended) |
| `draft.save` | `{type: 'draft.save', v: 1, body: {project, expectedRevision, doc}}`, header `idempotency-key` | The Registry's `ProjectSummary`: at least `{revision: int ≥ 1}` | `409 conflict` (the draft moved on since `expectedRevision`); `400 invalid`; `422 refused` (a bound, a reused key); `401` |

The Gateway scopes the idempotency key by person (GW6) and passes the call to the Registry with the person as who acts. A refusal is the `ServiceError` envelope at its status.

## 4. Configuration

| Variable | Flag | Meaning | Default |
|---|---|---|---|
| `FLOWBENCH_TOOLS_GATEWAY_URL` | `--gateway` | The Gateway's base URL: http(s), no path, query or credentials | required |
| `FLOWBENCH_TOOLS_PROJECT` | `--project` | The Registry's project id (1–64 lower-case letters, digits, `-`) | required |
| `FLOWBENCH_TOOLS_GRANT_FILE` | `--grant-file` | Absolute path of the file holding the person's grant for this conversation | required |
| `FLOWBENCH_TOOLS_READ_ONLY` | `--read-only` | `true`/`1`: every edit tool refuses | `false` |
| `FLOWBENCH_TOOLS_PROPOSAL` | `--proposal` | The proposal the tools act on instead of the draft (WT18, ADR-0067) | none: the draft |
| `FLOWBENCH_TOOLS_MODE_FILE` | `--mode-file` | Absolute path of the file holding the turn's mode (`ask` or `edit`), written by the Assistant (WT16) | none: edits follow `--read-only` alone |
| `FLOWBENCH_TOOLS_TIMEOUT_MS` | — | How long one Gateway request may take (WTA3) | `30000` |

## 5. Rules

| # | Rule | Tests | Why not tested |
|---|---|---|---|
| WT1 | The server lists every offered tool with its own input schema, title and read-only hint, and answers a call with the tool loop's answer as JSON text, `isError` when it is a refusal. | `packages/workflow-tools/test/server.test.ts` › lists every draft tool with its read-only hint; `packages/mcp/test/draft-tools.test.ts` › lists the tools through an MCP client and saves an edit through the Gateway as the person | — |
| WT2 | The draft is reached only through the `Drafts` port; the package never imports the Registry, and the Gateway is the adapter's only peer. | — | Architecture: `architecture.json` allows the package no Registry import (`check:standard architecture`) |
| WT3 | An edit tool that changed the document saves it from the revision it read, with a fresh idempotency key per save; the answer carries the new revision. | `packages/workflow-tools/test/tools.test.ts` › an edit saves the changed draft from the revision it read; `packages/workflow-tools/test/tools.test.ts` › each save gets its own random key; `packages/mcp/test/draft-tools.test.ts` › describe reads the draft and saves nothing | — |
| WT4 | Only the draft can be read or edited, by the name `workflow.json` (POSIX or Windows paths alike); any other file is refused, and the disk-only tools (`diff`) are not offered. | `packages/workflow-tools/test/tools.test.ts` › refuses any file but the draft; `packages/workflow-tools/test/tools.test.ts` › leaves out the disk-only tools; `packages/workflow-tools/test/tools.test.ts` › a draft path given the Windows way; `packages/mcp/test/draft-tools.test.ts` › refuses a draft that is not a workflow, any other file, and leaves diff out | — |
| WT5 | A save that meets `conflict` is answered as a tool error telling the agent the draft changed and to run `describe` again. Nothing is merged or overwritten. | `packages/workflow-tools/test/tools.test.ts` › a draft that moved since it was read; `packages/mcp/test/draft-tools.test.ts` › a draft someone else saved meanwhile is not overwritten | — |
| WT6 | Read-only refuses every edit tool with a plain message before anything is read; read tools still work, and the server's instructions say so. | `packages/workflow-tools/test/tools.test.ts` › read-only refuses every edit tool; `packages/workflow-tools/test/server.test.ts` › says in its instructions when it is read-only; `packages/mcp/test/draft-tools.test.ts` › read-only refuses the real edit tools | — |
| WT7 | Read tools, refused edits and edits that leave the document as it was never save; tools that take no file never read the draft. | `packages/workflow-tools/test/tools.test.ts` › read tools, refused edits and edits that change nothing never save; `packages/workflow-tools/test/tools.test.ts` › a tool that takes no file never reads the draft | — |
| WT8 | A draft that cannot be read, or an edit that cannot be saved for any reason but `conflict`, is the tool's answer, with the refusal's message and code. | `packages/workflow-tools/test/tools.test.ts` › a draft that cannot be read, or not saved | — |
| WT9 | A draft that is not a workflow the tools can read (S0) is refused before any tool runs, naming at most five findings. | `packages/workflow-tools/test/tools.test.ts` › a draft that is not a workflow the tools can read; `packages/mcp/test/draft-tools.test.ts` › refuses a draft that is not a workflow | — |
| WT10 | The adapter calls `POST {gateway}/v1/registry` with `draft.get` or `draft.save` for the project, with the grant, contract and client headers; a save sends `{project, expectedRevision, doc}` and its idempotency key. | `packages/workflow-tools/test/gateway.test.ts` › reads the draft as the person; `packages/workflow-tools/test/gateway.test.ts` › saves with the revision read and the idempotency key; `packages/workflow-tools/test/gateway.test.ts` › names the project in the call, as it is | — |
| WT11 | A refusal travels on with its code (409 is `conflict`); a refused grant (401) is `refused`, telling what to do, and never shows the grant. | `packages/workflow-tools/test/gateway.test.ts` › maps 409 to conflict; `packages/workflow-tools/test/gateway.test.ts` › a refused grant is refused | — |
| WT12 | Every answer is proven before it is used (R4) and read up to its bound (R5); a wrong shape, a body that is not JSON, a malformed refusal or an answer too long is `unavailable`, naming the Gateway. | `packages/workflow-tools/test/gateway.test.ts` › proves every answer; `packages/workflow-tools/test/gateway.test.ts` › refuses an answer longer than its bound | — |
| WT13 | The grant is read from its file on each call (ADR-0023); a file that cannot be used sends nothing. A Gateway that does not answer is `unavailable`. No answer or error holds the grant (SE2). | `packages/workflow-tools/test/gateway.test.ts` › reads the grant from its file on each call; `packages/workflow-tools/test/gateway.test.ts` › a Gateway that does not answer, or hangs up | — |
| WT14 | Starting proves the Node version and the configuration before anything connects; a problem is named by variable, never by value, and the process exits 78. | `packages/workflow-tools/test/server.test.ts` › refuses an old Node, a bad argument or a bad configuration; `packages/workflow-tools/test/server.test.ts` › serves the tools over the Gateway as the person; `packages/mcp/test/draft-tools.test.ts` › exits 78 on a bad configuration | — |
| WT15 | The configuration is read under `FLOWBENCH_TOOLS_` (a misspelt variable is refused); flags set their variables; an unknown argument is refused by its position, never echoed. | `packages/workflow-tools/test/config.test.ts` › fills every default; `packages/workflow-tools/test/config.test.ts` › refuses what is missing, misspelt; `packages/workflow-tools/test/config.test.ts` › sets the variables its flags name; `packages/workflow-tools/test/config.test.ts` › refuses an unknown argument by its position | — |
| WT16 | With a mode file, an edit tool reads it before anything else and runs only while it says `edit`; a missing or unreadable file, or any other text, refuses the edit with a plain message. Read tools run in any mode. | `packages/workflow-tools/test/tools.test.ts` › edits only while the turn's mode file says edit; `packages/workflow-tools/test/config.test.ts` › sets the variables its flags name | — |
| WT17 | `describe` names the parts a person protected (ADR-0066), in words, with a note to keep them; a save the Registry refuses for touching one (`protected-part`) is a tool error naming the parts to keep. A part of a kind the server does not know is left out of `describe`; the Registry still keeps it. | `packages/workflow-tools/test/tools.test.ts` › describe names the parts a person protected, and a save refused for touching one says which to keep (WT17); `packages/workflow-tools/test/gateway.test.ts` › reads the parts a person protected with the draft, leaving out a kind it does not know (WT17) | — |
| WT18 | With a proposal name (`--proposal`, `FLOWBENCH_TOOLS_PROPOSAL`), the tools read and save that proposal (`proposal.get`, `proposal.save`) instead of the draft (ADR-0067); a name outside the branch name rules is refused at start. | `packages/workflow-tools/test/gateway.test.ts` › reads and saves a named proposal instead of the draft when it is given one (WT18); `packages/workflow-tools/test/config.test.ts` › takes the proposal to act on instead of the draft, by name (WT18) | — |

## 6. Failure model

`docs/failure-modes/workflow-tools.md`. The server holds no state across calls (R11): every call reads the draft fresh, and a crash loses at most the call in flight, whose save either reached the Registry or did not (its idempotency key makes a retried save one save).
