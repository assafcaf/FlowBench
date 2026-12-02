# Failure modes: the workflow tools

Rules D3 and A6 of `docs/engineering-standard.md`, for `packages/workflow-tools` (`docs/workflow-tools-spec.md`). For each input the tool server takes, what happens when it is missing, malformed, duplicated, late or out of order; then its failure model.

## Inputs

### Tool calls (from the agent, over MCP)

| Case | What happens | Proven by |
|---|---|---|
| An unknown tool, or `diff` | Refused, naming the tools there are; nothing is read. | `tools.test.ts` › "leaves out the disk-only tools…" |
| Malformed arguments | The MCP SDK refuses them against the tool's input schema before the loop runs. | The SDK; `server.test.ts` lists each tool with its schema |
| A file other than `workflow.json` | Refused, naming the draft's file; nothing is saved. | `tools.test.ts` › "refuses any file but the draft…" |
| An edit while read-only | `READ_ONLY`; nothing is read or saved. | `tools.test.ts` › "read-only refuses every edit tool…" |
| Duplicated (the agent sends the same edit twice) | Each call reads the draft fresh. The second applies to the result of the first: an `add_step` with the same id is refused by the tool itself; an idempotent edit changes nothing and saves nothing. | `tools.test.ts` › "…edits that change nothing never save" |
| Two calls at once (out of order) | Both read the same revision; the first save wins, the second meets `conflict` and the agent is told to describe again. | `tools.test.ts` › "a draft that moved since it was read…" |
| Late (the draft moved since the agent last described it) | The call reads the draft as it is now; an edit that no longer applies is refused by the tool, with its reason. | `draft-tools.test.ts` (real tools) |

### The draft (from the Gateway)

| Case | What happens | Proven by |
|---|---|---|
| No such project, or one the person may not see | `not_found` as the tool's answer. | `tools.test.ts` › "a draft that cannot be read…" |
| Moved on between read and save | `conflict` → `DRAFT_MOVED`; nothing is overwritten. | `tools.test.ts`, `gateway.test.ts` › "maps 409 to conflict…" |
| Not a workflow (fails S0) | Refused before any tool runs, naming up to five findings; nothing is saved. | `tools.test.ts` › "a draft that is not a workflow…" |
| A malformed answer, a non-JSON body, a malformed refusal | `unavailable`, naming the Gateway and what was wrong. | `gateway.test.ts` › "proves every answer…" |
| An answer above 5 MiB (declared or streamed) | `unavailable`; never cut. | `gateway.test.ts` › "refuses an answer longer than its bound…" |
| The Gateway hangs up, does not answer, or takes longer than `TIMEOUT_MS` | `unavailable`, naming its URL; the agent may try again. | `gateway.test.ts` › "a Gateway that does not answer…" |
| The grant is refused (401: ended or revoked) | `refused`, telling the agent to tell the person; the grant is never shown. | `gateway.test.ts` › "a refused grant is refused…" |

### The grant file and the configuration

| Case | What happens | Proven by |
|---|---|---|
| Grant file missing, a link, empty, too long, readable by others | The call answers `unavailable` naming the file and the reason; nothing is sent. | `gateway.test.ts` › "reads the grant from its file on each call…" (and `service-node`'s secret tests) |
| Grant replaced while running | The next call reads the new one. | By construction (read on each call, ADR-0020) |
| A variable missing, misspelt, out of range | Refused by name, never by value; the process exits 78. | `config.test.ts`; `draft-tools.test.ts` › "exits 78…" |
| A stray command-line argument | Refused by its position, never echoed; exit 78. | `config.test.ts` › "refuses an unknown argument…" |

## Failure model (A6)

| Event | What happens | Built |
|---|---|---|
| **Crash** mid-call | The call in flight is lost. Its save reached the Registry or it did not; the agent sees an error either way and describes again. No state is kept in the process to lose. | Yes (stateless by design) |
| **Restart** | The Assistant starts a new server for the conversation; it reads the draft fresh on its first call. | Yes |
| **Two servers on one draft** (two conversations, or a conversation and a person in the editor) | Optimistic revisions: the later save meets `conflict`; nothing is merged or overwritten (WT5). | Yes |
| **Partition** from the Gateway | Every call that needs the draft is `unavailable`; tools that take no file still answer. | Yes |
| **Store full** | Not this server's: the Registry refuses the save, and the refusal is the tool's answer (WT8). | Yes |
