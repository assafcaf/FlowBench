# Worker guide: start here

You have a ticket from Jira project **FLOW**. This guide gets you from the ticket to working code with as little searching as possible. Status lives in Jira, not here. These pages hold what Jira can't: what is built, why it is built that way, and how to work in this repo.

## From ticket to code

1. **Read the ticket and its epic.** The epic names the domain. Linked tickets show what blocks it and what it blocks.
2. **Read the domain** in [domains.md](domains.md): what is built, the code, the spec to read, the decisions that shape it, and the traps.
3. **Read the spec and the ADRs it names.** A spec says what the code must do, and each rule names its test. An ADR says why, and what was rejected. Don't reopen an Accepted ADR in a PR: propose a new one.
4. **Check the principles** in [principles.md](principles.md). A change that breaks one is wrong, however small.
5. **Build, test and ship** as [working-in-the-repo.md](working-in-the-repo.md) says.
6. **Close the loop** as [ways-of-working.md](ways-of-working.md) says. The PR names its ticket, and the ticket moves.

## The map

| Need | Where |
|---|---|
| How the services fit together | [../services.md](../services.md) (one page), [../04-architecture.md](../04-architecture.md) |
| Why a thing is the way it is | [../decisions/](../decisions/) (ADRs), [../assumptions.md](../assumptions.md) |
| The quality bar | [../engineering-standard.md](../engineering-standard.md) |
| Each service's exact rules | `docs/*-spec.md`, and `docs/failure-modes/` for what happens when things break |
| The workflow format | [`packages/schema`](../../packages/schema) |
| Running the app | [../docker.md](../docker.md) |
| Live status, bugs, who has what | Jira FLOW ([board](https://assafcaf-s-workspace.atlassian.net/jira/software/projects/FLOW/boards/34?groupBy=epic)) |
