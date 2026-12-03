# ADR-0029: What a conversation gets is a profile in configuration

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the independent reviewer, on assaf's standing delegation, 2026-12-03. It meets the core principles: what a conversation gets is configuration, not code. Its instructions are the platform's own chat agent's, not added to any workflow's run.

## Context

The editor's Assistant edits the shared draft; Ask on a run reads a run; a run's review reads a run and changes nothing. They differ in their instructions and their tool servers. The platform must not know any one workflow or tool by name (assaf, 2026-11-30).

## Decision

- A **profile** is configuration (`FLOWBENCH_ASSISTANT_PROFILES`): a description, an optional instructions file, how they are given (`prompt`, prepended to a new session's first message, or `meta`, into the agent's `_meta`), the tool servers it binds by name (`FLOWBENCH_ASSISTANT_SERVERS`), and whether a conversation needs a `ref`.
- A conversation names a profile and an opaque `ref` (a project, a run). The Assistant never reads the ref; it fills `{param:ref}`, `{param:person}`, `{param:conversation}` and `{param:grantFile}` into the tool servers' configuration. Any other param is refused at start.
- The profiles are checked at start (exit 78): servers that exist, `{instructions}` only in the agent's meta.

## Consequences

- A new kind of chat is a configuration change, with no code. The service holds no knowledge of runs, drafts or reviews.
- The tool servers do the domain work (the workflow tools, ADR-0030; a run reader). They are reached as the person through the Gateway, never directly.

## Alternatives considered

- **Profiles in code.** Each new chat would need a release, and the service would know every feature.
- **The client sends instructions and servers.** A person could give an agent any tool server; the service would run commands a client chose.
