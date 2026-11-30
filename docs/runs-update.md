# Continue a run on a newer version

assaf, 2026-11-30: "we need an option to recompile during a run". He changed a workflow while a run of it was on ticket 1 of 11; the run kept its own copy of the old harness, and the only way to the new steps was a new run from the start.

## What it does

A run keeps the version it started with. When a newer version of its workflow is saved, the run page shows **vN available · Continue on it** next to the run's version (and **Continue on vN…** in ⋯). The dialog compares the two versions before anything changes:

| Fate | When | In the new run |
|---|---|---|
| ✓ Kept | Finished, unchanged, and every step it waits on is kept | Carried over: not done again |
| ↺ Runs again | Finished, but it changed (with why: its instructions, its agent's definition, its script, its question…) or a step before it changed | Done again |
| + New | Not in the old version | Done when the run gets there |
| − Removed | Had progress, not in the new version | Dropped |

It says where the new run picks up ("Picks up at Build · 4 finished steps carried over"). A step that changed *itself* has a **Keep** box: the person can say the change does not touch the work it already did, and then what follows it holds too.

**Continue on vN** dresses the repo with vN and commits it (the Run stages: compile, check, dress, commit, preflight), then starts a **new run, linked to the old one**:

1. `fb.sh run-start --new --worktree` makes its worktree and branch from the repo, now on vN.
2. The old run's branch is merged into it, so the work it committed comes along. A conflict stops here and removes the new run again.
3. The kept steps' state is copied into the new run's folder (statuses, gate answers, checks, loop counters whose target is kept, feedback, attempt numbers, the channel, and the run's own files). Items of a fan-out carry one by one, so finished tickets of a step under way are kept.
   Records a harness keeps **in git under the run id** carry too: every ref outside branches, tags and remotes with a path segment equal to the old run id (e.g. PAD's `refs/pad/spec/<run>`, `refs/pad/failed/<run>/<child>`) is copied with that segment renamed to the new id. Whole segments only, so a child run's own `<run>-w1-T1` records stay with it. A record that named the old branch's last commit (a "tip") names the new branch's head, the old work plus the merge. A name the new run already has is left alone. (Found when a Trello2 run continued on v7: its carried "Write the spec" and "Plan" steps had saved their records as refs under the old id, so "Prepare the next wave" could not find them.)
4. Its first turn is a fresh session (the old one has the old skill in its context), told that it continues the old run and that fb.sh state holds what still holds.

The old run is not touched: it stays stopped and can still resume on its own version. The two link both ways ("Continues #3" / "Continued as #4"). Uncommitted changes in the old run's worktree stay there; the dialog says how many.

It is refused while the run is working (stop it first), when it is finished, already continued, has no branch or no checkout left, or already works with this version.

MCP: `continue_run` (dry run first; `keep` takes the step keys to keep). See docs/runs-mcp.md.

## Why this shape (research)

- **Temporal** (Worker Versioning): a workflow is *pinned* to the code version it started on, or *auto-upgraded*; replaying old history on new code breaks determinism unless the code is patched by hand. Its answer for long-running work is **Upgrade on Continue-as-New**: the run ends its current execution and a new one starts on the new version, carrying the state it chooses. FlowBench's runs are pinned by default (a run's worktree holds its harness), and continuing is continue-as-new. [Worker Versioning](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning), [Upgrade on Continue-as-New](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning/upgrade-on-continue-as-new)
- **Camunda** (process instance migration): an operator builds a *migration plan* that maps each active element of the old model to the new one, sees it before it runs, and the engine refuses elements it cannot map. Completed work is not done again. FlowBench shows the plan per step (keep / again / new / removed) and refuses what it cannot carry. [Camunda 8 migration](https://docs.camunda.io/docs/components/concepts/process-instance-migration)
- **Airflow 3** (DAG versioning): a run keeps the DAG version it started with; clearing a task re-runs it, optionally with the latest version, and *clear downstream* re-runs what follows. FlowBench runs again every step after a change, never only the changed one. [DAG versioning](https://www.astronomer.io/docs/learn/airflow-dag-versioning)
- **Argo Workflows**: `retry` resets chosen nodes and what depends on them; `resubmit --memoized` reuses the outputs of nodes whose inputs are unchanged. FlowBench keeps a finished step only when it and everything it waits on are unchanged (memoization by definition, not by name). [argo retry](https://argo-workflows.readthedocs.io/en/latest/cli/argo_retry/), [argo resubmit](https://argo-workflows.readthedocs.io/en/latest/cli/argo_resubmit/)

Two things none of them do and FlowBench avoids: rewriting a running run's harness in place (its saved progress is keyed by step ids, and an id can mean different work in the new version), and keeping a gate's approval for work that changed (an approval carries only with the steps it approved).

## How "unchanged" is decided (`packages/studio/src/runs/carry.ts`)

A step is compared by its manifest definition (kind, agent, nested workflow, script, inputs, outputs, report line) and by the text of the files it runs: its job file, its agent's file, its script, and for a gate its question and answers. Names and stages may change freely. A step inherits a change from any step before it over a waking connection (handoff, dispatch, message, after; loops are not "before"), and a nested step from what its workflow step waits on. A workflow step whose inside changed is not done as a whole any more.

## Also in this change

- The run page reads a run's steps from **its own checkout's** manifest (`runManifest`), not the repo's, so a run on v5 still draws v5 after the repo moved to v6.
- Restart from scratch only keeps the old run's version label when the repo still has that harness (it takes the repo's harness, which may be newer).
- A launch plan's token also names the project and version asked for, so two plans of one repo never share one.
