# The run as a plan

The run page shows a run top to bottom, as a short plan. The workflow's graph is one press away, under **Show workflow**. This replaced a fitted mini graph that shrank as workflows grew: a 23-block nested workflow drew 22 px tiles with no names.

The choice follows Buildkite's list view (2026), Temporal's Compact view, and agent tools such as Jules, which show progress as a plan list. Research and the two options compared: `/mnt/project-files/flowbench/runs/run-view/run-view.html`.

## Shape

- **Phases.** The root workflow's blocks, in stage order, are cut after each Gate. A sub-workflow is a phase of its own. A phase is named after its first agent step, or else its first step. A phase strip on top shows one segment per phase, as wide as its steps, filled as far as it got.
- **Phases fold.** The phases at work or in trouble open on their own. When none is, the last finished one opens. A finished phase folds to one line: the files it wrote and how its gate was decided.
- **A step is a row.** It shows its state glyph, name, who does it (the agent, or the kind) and its time. A second line shows only what happened:
  - each check that judges it, as a mark;
  - the running check's tally;
  - a loop that fired ("try 2 of 3 · sent back by Tests pass?", then "took 2 tries");
  - the gate's decision;
  - the files it wrote or missed;
  - its items as a thin bar.
- **Opening a row** shows what runs inside it: Activity (its agents and its checks' scripts), files still to come, items no worker covers, and a sub-workflow's own steps as indented rows. It never shows a second graph. A row opens only when there is more to see.
- **Checks are marks.** A check (Script · pass/fail) belongs to the step whose work reaches it, through a waking connection, or through other checks when they are chained (`judgedBy`). A check that reaches no such step stays a row.
- **Not shown:** Triggers and Ends (the header says when the run started and how it ended), and loop arcs that never fired.
- **The same layout at every width.** Below 600 px the "who" column and the folded summaries drop out.

## State

- `progress.ts` holds the pure parts: `phasesOf`, `judgedBy`, `phaseState`, `phaseShare`, `retryWord`, `openPhases`.
- `RunGraph.tsx` draws them.
- `graph.ts` `settle()` marks the started steps of a run that no longer works (stopped, failed, abandoned) as `stopped`: "Stopped during this step", with the time they ran.
