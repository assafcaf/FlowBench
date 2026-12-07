# Start here

Read this first in a new session. It tells you where FlowBench development stands and where each kind of fact lives.

**FlowBench** is one place to define, run and manage a fully agentic software lifecycle. You draw a workflow (agents, scripts, gates, loops, typed artifacts). The compiler turns it into a harness for Claude Code, Codex or Pi. The platform's own engine runs it on a repository, and people watch and steer the run from the web app.

## Where things live

| You need | Look in |
|---|---|
| Live status: what is done, in progress, planned, and every open bug | Jira project **FLOW** ([board](https://assafcaf-s-workspace.atlassian.net/jira/software/projects/FLOW/boards/34?groupBy=epic), [open work](https://assafcaf-s-workspace.atlassian.net/issues/?filter=10035), [open bugs](https://assafcaf-s-workspace.atlassian.net/issues/?filter=10036)) |
| The status as of the last update, in one page | [now.md](now.md) |
| How we got here | [history.md](history.md) |
| Which PR delivered what | [pr-map.md](pr-map.md) |
| The product principles every change must keep | [principles.md](principles.md) |
| How work is organised: tickets, reviews, merges, the PC app | [ways-of-working.md](ways-of-working.md) |
| How the platform is built | [../services.md](../services.md), [../04-architecture.md](../04-architecture.md) |
| Why it is built that way | [../decisions/](../decisions/) (ADRs) and [../assumptions.md](../assumptions.md) |
| The quality bar | [../engineering-standard.md](../engineering-standard.md) |
| Running it | [../docker.md](../docker.md) |

Jira is the source of truth for status. These pages hold what Jira can't: the reasons, the rules and the history. When the two disagree, Jira wins, and the page gets fixed.
