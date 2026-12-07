# Status now

Snapshot of **2026-12-07**. For the live state, use the [FLOW board](https://assafcaf-s-workspace.atlassian.net/jira/software/projects/FLOW/boards/34?groupBy=epic). Each domain below is a Jira epic.

## In one line

The platform runs real multi-agent workflows end to end on Docker. Stress tests found 107 bugs, and all but a handful are fixed. Current work makes long parallel runs safe on one machine: machine capacity, live run controls, and Continue on a newer version. After that comes the next feature, Resources, which FlowBench is building on itself.

## By domain

| Domain (Jira epic) | State | Now | Next |
|---|---|---|---|
| Bugs (FLOW-122) | 8 open, 2 high | High: Continue on vN (#230), fan-out freezing Docker (#233) | Slow Run dialog, stale tabs, Windows test timeouts, fb.sh default branch |
| Engine and run execution (FLOW-32) | Core done | #230 Continue fixes, #233 machine capacity (ADR-0061), #234/#236 live run controls (ADR-0060) | Wire run controls into machine admission; keep a session on loop re-entry |
| Compiler and harness (FLOW-31) | Done | | Fold the meaning hash into the version pin (ADR-0058 debt) |
| Web app and run experience (FLOW-34) | Done | | Bugs only |
| Integrations and harnesses (FLOW-35) | Done | OAuth checked end to end on the PC | Codex/Pi transcripts (needs an API key); upstream acp issues |
| Platform: services, contracts, Docker (FLOW-36) | Done | | Update the PC app to deployment v6 after #233 |
| QA and stress testing (FLOW-37) | Stress tests done | The grill-spec-TDD run (building Resources) is paused after it froze Docker | Finish it with at most 2 slices at once and open its PR |
| Architecture and ways of working (FLOW-38) | ADRs 0001–0061 | Open assumptions waiting on the tech lead; Jira adopted | Settle ADRs 0039, 0040, 0043–0045, still Proposed |
| Registry, Library and authoring (FLOW-33) | Done | | |
| Roadmap (FLOW-39) | Planned | | Self-fix pilot; Resources (machines and subscriptions); remote machines over ACP; hosted deployment |

## What blocks what

```mermaid
flowchart LR
  C233["#233 machine capacity"] --> ADM[run controls ↔ admission]
  C234["#234 run controls 1"] --> C236["#236 run controls 2"]
  C234 --> ADM
  C233 --> V6[PC on deployment v6]
  C233 --> GR[grill run finishes]
  C230["#230 Continue fixes"] --> GR
  GR --> RES[Resources feature]
  KEY[OpenAI or Anthropic API key] --> TR[Codex/Pi transcripts]
```

## How to update this page

When a PR merges that changes a row, change the row in the same PR or the next one. Keep each cell short. Detail goes in Jira.
