# ADR-0027: The Assistant is its own service, with its own database, reached through the Gateway

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the independent reviewer, on assaf's standing delegation, 2026-12-03. It meets the core principles: the Assistant owns its data (ADR-0008), reaches any agent through ACP, and answers no permission for the person.

## Context

Today the editor's Assistant, Ask on a run and the run review are chat agents the studio dev server spawns itself (`packages/studio`), holding sessions in memory and in browser storage. They die with the dev server, they cannot be deployed apart from it, and each one knows its agent by name. The direction (assaf, 2026-12-02) is decoupled services, each owning its own database, with defined APIs, deployable to a server, and harness-agnostic through ACP (ADR-0026).

## Decision

- `packages/assistant` is a service process with its own SQLite database (`assistant.db`): conversations, their event logs (gap-free per conversation), and idempotency keys. Nothing is kept in the browser.
- Its API is `assistant-api/1.0` in `@flowbench/contracts`. It answers only the Gateway (ADR-0028); people reach it at the Gateway's `/v1/assistant/...`.
- It reaches every agent through ACP, as the engine's turn runner does: the agent is a program named in configuration (`FLOWBENCH_ASSISTANT_AGENT`, the engine's `AgentCommand`), reused from `@flowbench/agent-acp`.
- One turn at a time per conversation, at most `MAX_TURNS` in the service; every permission the agent asks is a question to the person; Stop, deadlines and a bound on events per turn end a turn; a restart marks turns left running as interrupted.

## Consequences

- The Assistant can be restarted, deployed and scaled apart from the engine, the Registry and the web app; a conversation survives a restart, and the agent's session resumes when the agent can.
- The web app moves from the studio's chat routes to the Gateway's; the studio's chat code can be retired after that cut-over.
- One Assistant per data folder (AA11). Several on a server need a shared store first; the store is behind one class so Postgres can replace it, as for the engine.

## Alternatives considered

- **Keep chats in the studio dev server.** Refused by the direction above: no own database, not deployable apart, browser state.
- **Run chats as engine runs.** A conversation is not a workflow: no plan, no steps, no version. Forcing it into the engine's log mixes two lifecycles and puts the person's free chat into run records.
- **Each feature (editor, Ask, review) its own service.** They differ only in instructions and tool servers; three copies of the same turn loop would drift. They are profiles of one service (ADR-0029).
