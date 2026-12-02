---
id: S15
title: A run's page shows the run's own project, workflow and version, whatever project is selected
area: app
found: iteration 5 #1, iteration 6 Low 3
severity: High
old_engine: graph and steps fixed in PR #78; the breadcrumb, sidebar and URL still show the selected project
workflow: workflows/doc-pass-v2.json run, while feature-lab (or ship) is selected
repo: any
needs: two projects; a finished or waiting run of one of them
---

## Steps a person takes

1. Select project feature-lab.
2. Open a doc-pass run from the Inbox, from the runs list, or by its link `#/runs/<rid>`.

## What went wrong

- **Iteration 5:** the doc-pass run appeared under "feature-lab / Runs" with feature-lab's graph, and its gate card had no Approve or Reject. With ship selected, it said "v2 is no longer kept here".
- **Iteration 6:** the graph, steps and cards were right, but the breadcrumb and sidebar said feature-lab, and the URL became `#/p/feature-lab/runs/<rid>`.

## What should happen

- The page routes to the run's own project (`#/p/<run.project>/runs/<rid>`).
- It shows `workflowId@version` as it ran, with working answer buttons.
- The breadcrumb and sidebar name the run's project.
