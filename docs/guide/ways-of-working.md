# Ways of working

## Tickets

- Every piece of work has a ticket in Jira project **FLOW** with the label `dev`, under its domain epic. A thread starts from a ticket, and creates one if none fits.
- Statuses: To Do, In Progress, Done. An open PR shows as In Progress with the label `pr-open` and the PR link. The ticket moves to Done when the PR merges.
- Bugs are issue type **Bug** under the epic **Bugs** (FLOW-122), the top row of the board. Each bug has a domain label (engine, web, compiler, authoring, integrations, platform, qa) and `high` when severe, and it links to the task that fixes it.
- The session that owns a ticket adds the label `thread-<name>` (for example `thread-runs`, `thread-techlead`) when it starts. A board card then shows who has it, and a label filter shows one session's work.
- Other labels: `assaf-action` (waits on the owner), `blocked`, `pc` (needs the owner's PC).
- Dependencies are Blocks links. Follow-ups become To Do tickets.
- Before starting work, check the [open work](https://assafcaf-s-workspace.atlassian.net/issues/?filter=10035) so nothing is done twice.
- **Every PR names its ticket** in the first line of its body (`**Jira:** FLOW-n`, from the PR template) and says why in one line. The ticket's description lists its PRs. So any PR leads to its ticket, and any ticket to its PRs.
- The grill run's own tracker tickets (the "Spec: Resources" epic and its slices) belong to that run. Leave them alone.

## Threads

- One feature per thread, for clean context. Closely related features may share a thread.
- Work in parallel wherever the parts don't depend on each other.
- The coordinator decides and merges on the owner's behalf. Threads take their recommended option and report to the coordinator. The owner is asked only about changes to goals or principles, and about actions on his PC.

## Who does what

| Role | Does | Reports to |
|---|---|---|
| Owner (assaf) | Sets goals and principles; acts on his PC; approves anything that changes a principle | |
| Coordinator | Talks with the owner, opens one thread per feature, decides and merges on his behalf, keeps Jira honest | Owner |
| Tech lead | Rules on design questions and bugs (ADRs, verdicts), reviews every PR that implements an ADR, approves assumptions | Coordinator |
| Worker threads | Build one ticket each: branch, PR, merge on green, Jira status | Tech lead (design), coordinator (status) |
| QA on the PC | Runs real agents on the owner's Docker app, verifies merges there, files bugs | Tech lead |


## Decisions and reviews

- A **tech lead** thread rules on design questions in the owner's name. Every PR that implements an ADR passes its review before merge.
- ADR numbers and assumption ids are taken from main right before merging. If two PRs collide, the second one renumbers.
- Contract changes add a change file under `packages/contracts/changes/`, never a typed version ([../engineering-standard.md](../engineering-standard.md), "How to change a contract").
- PRs merge on green once the gate and CI pass, with no extra approval needed.

## The owner's PC

- The Docker app on the owner's PC (port 5180) is the reference install. It runs under `npm run update`, which updates itself after every merge to main and waits for running steps first. Old FlowBench images are pruned by their label only.
- Real-agent QA runs there. A step that restarts or stops services on the PC needs the owner's own typed words.
