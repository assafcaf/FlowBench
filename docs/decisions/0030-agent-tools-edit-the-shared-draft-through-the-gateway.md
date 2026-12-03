# ADR-0030: An agent's workflow tools edit the project's shared draft through the Gateway, as one person

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the independent reviewer, on assaf's standing delegation, 2026-12-03. It meets the core principles: an agent edits only through the Registry's contract as the person, and a conflict is never merged or overwritten.

## Context

Today an agent edits a workflow with the tools of `@flowbench/mcp` (`TOOLS`, `callTool`) run by the studio against an in-memory copy the browser sent (`packages/studio/src/tools-mcp.ts`), and every change streams back to that browser as a `doc` event. With the Registry, a project has one shared draft that everyone edits, with a revision and optimistic saves (`draft.get`, `draft.save` with `expectedRevision`, `registry/1.1`). The Assistant service starts one tool server per conversation and must not hold the workflow itself (R11).

Two facts constrain where the code lives:

- The tools are older code. `@flowbench/mcp` and what it imports (`schema`, `core`, `cli`, `studio`) do not compile under the strict compiler (R1): about 225 errors under `exactOptionalPropertyTypes` and `noPropertyAccessFromIndexSignature`. A standard package that imports them fails its own typecheck, because TypeScript checks every source file it reaches.
- The Registry is a service; only the Gateway knows who the person is (ADR-0024).

## Decision

- `packages/workflow-tools` (under the standard) is the tool server: each tool call reads the draft through a `Drafts` port, runs the tool against an in-memory store holding it, and, when an edit tool changed the document, saves it from the revision it read, with a fresh idempotency key.
- A save that meets `conflict` is answered to the agent as a tool error telling it to run `describe` again. The server never merges and never overwrites.
- The `Drafts` adapter calls the Gateway (its Registry door, `POST /v1/registry` with `draft.get` and `draft.save`) with the person's grant for this conversation, read from a file on each call (ADR-0023). It never reaches the Registry directly.
- The tools reach the server through a `ToolSet` port (tools, `call`, `parse`). The binding of `@flowbench/mcp`'s tools to that port (`packages/mcp/src/draft-tools.ts`), and the stdio composition root (`packages/mcp/src/draft-main.ts`), live in `packages/mcp`, which is not under the standard. The standard package depends only on `contracts`, `service-node`, the MCP SDK and zod.

## Consequences

- Every rule of the loop, the adapter and the configuration is proven under R1, R2 and R9 in the standard package, with a test double for the tools. The real tools and the real process are proven by `packages/mcp/test/draft-tools.test.ts`.
- The command the Assistant starts is `tsx packages/mcp/src/draft-main.ts` (`npm run draft-tools -w @flowbench/mcp`), not a file of the standard package. When `@flowbench/mcp` comes under the standard, the binding and `draft-main.ts` move into `packages/workflow-tools` and the port stays.
- Two agents, or an agent and a person, editing at once each see `conflict` on the later save. The agent reads again and retries; no edit is lost and none is merged silently.
- The studio's `tools-mcp.ts` can be retired once the web app edits the Registry's draft.

## Alternatives considered

- **Import `@flowbench/mcp` directly in the standard package** (the first plan). Refused by R1: the package's typecheck fails on the older code it reaches. Relaxing the strict compiler for this package would weaken the standard.
- **Bring `@flowbench/mcp`, `schema`, `core` and `cli` under the strict compiler first.** This is the right end state, but it is a large change to shared code that other threads are editing.
- **Declaration files for `@flowbench/mcp`** (a build step that emits `.d.ts`, so `skipLibCheck` hides the older code). This adds a build to every typecheck and hides type errors instead of fixing them.
- **Merge on conflict** (three-way merge of the agent's edit into the newer draft). Silent merges of a graph can join edits that are each valid into a result that is not. Reading again costs one call.
- **Call the Registry directly with a service token.** Then the server acts as nobody, and the Gateway's check of who may edit what is bypassed (ADR-0024).
