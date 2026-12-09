# Continue a run on a newer version

assaf, 2026-11-30: "we need an option to recompile during a run". He changed a workflow while a run of it was on ticket 1 of 11; the run kept its own copy of the old harness, and the only way to the new steps was a new run from the start.

## What it does

A run keeps the version it started with. When a newer version of its workflow is saved, the run page shows **vN available · Continue on it** next to the run's version (and **Continue on vN…** in ⋯). The dialog compares the two versions before anything changes:

| Fate | When | In the new run |
|---|---|---|
| ✓ Kept | Finished, its compiled step unchanged, and every input it read carried | Carried over: not done again |
| ↺ Runs again | Finished, but its compiled step changed (with why: its instructions, its agent's definition, its script, its question…, or "its compiled step"), an input it read is not carried, or the person chose to run it again | Done again |
| + New | Not in the old version | Done when the run gets there |
| − Removed | Had progress, not in the new version | Dropped |

It says where the new run picks up ("Picks up at Build · 4 finished steps carried over"). **ADR-0059 (2026-12-07):** every kept step has a ticked **Carry** box. Unticking it runs that step again, and every step after it. A step the rule runs again has no box: nobody can carry a step whose compiled step changed or whose inputs are not carried (the old **Keep** box, which carried a changed step on the person's word, is gone).

**Continue on vN** checks the repository as Run does (the stages compile, check, start; nothing is written there), then starts a **new run, linked to the old one**, from the old run's work with vN's harness laid on its branch:

1. `fb.sh run-start --new --worktree` makes its worktree and branch from the repo, now on vN.
2. The old run's branch is merged into it, so the work it committed comes along. A conflict stops here and removes the new run again.
3. The kept steps' state is copied into the new run's folder (statuses, gate answers, checks, loop counters whose target is kept, feedback, attempt numbers, the channel, and the run's own files). Items of a fan-out carry one by one, so finished tickets of a step under way are kept.
   Records a harness keeps **in git under the run id** carry too: every ref outside branches, tags and remotes with a path segment equal to the old run id (e.g. PAD's `refs/pad/spec/<run>`, `refs/pad/failed/<run>/<child>`) is copied with that segment renamed to the new id. Whole segments only, so a child run's own `<run>-w1-T1` records stay with it. A record that named the old branch's last commit (a "tip") names the new branch's head, the old work plus the merge. A name the new run already has is left alone. (Found when a Trello2 run continued on v7: its carried "Write the spec" and "Plan" steps had saved their records as refs under the old id, so "Prepare the next wave" could not find them.)
4. Its first turn is a fresh session (the old one has the old skill in its context), told that it continues the old run and that fb.sh state holds what still holds.

The old run is not touched: it stays as it is (stopped, or ended). The two link both ways ("Continues #3" / "Continued as #4"). Uncommitted changes in the old run's worktree stay there; the dialog says how many.

**Any run that is not running continues (ADR-0059):** stopped, waiting on a person, done, failed, cancelled or abandoned. It is refused while the run is working (stop it first), when it is already continued, has no branch, or when it already works with this version. **ADR-0059 amendment 1:** it starts from where the old run's checkout last stood, as the engine recorded it at a step's end or the run's end (`head`), which may be a branch the workflow moved to. A run from before that record offers no default: the dialog asks under **Start from**, listing the run's branch and the branches holding its commits. The dialog names the start in every case: "Starts from <branch> @ <short sha>". The carried steps' run files are copied into the new run's folder before it starts, each checked against what the old log recorded; one that is gone or changed is named at Check.

MCP: `continue_run` (dry run first; `rerun` takes the step keys of kept steps to run again). See docs/runs-mcp.md.

## Start from (ADR-0059 item 6)

The Run dialog's **Start from** picks the commit a new run starts from:

| Pick | The run starts from | `fb.sh base` / `base --branch` |
|---|---|---|
| The checked-out branch (default) | its head | that commit / the branch |
| Another of the folder's branches (not `flowbench/…`) | that branch's head | that commit / that branch |
| A past run of the same repository | where its checkout last stood, as the engine recorded it (ADR-0059 amendment 1); a run without that record is refused: pick its branch | that commit / empty |

A branch that is not there, a run of another repository, a run that cannot be read, or a run whose branch is gone is refused at Check with the reason ("Pick another place to start from."); nothing falls back to another commit. A past run as the start point together with a run to continue is a 400; a branch is sent only for a run from before the recorded head, from the branches Continue offers. `fb.sh default-branch` keeps its meaning (where the work will land); `fb.sh base` says where this run's work starts.

## On the engine service (2026-12-03)

The run's state is the engine's log now, so the carry is computed from it and the engine does the carrying (ADR-0016). Where each part runs:

- **The rule** is `planContinue` in `@flowbench/run-view` (`src/carry.ts`), pure: the two versions (each its run plan and compiled harness) and the old run's instances as the engine folds them. It answers the dialog's rows and the instances to carry, `StartRun.continues.carry`.
- **It runs in the studio's launch** (`/runs/launch/plan` with `continues`), the same place that compiles, dresses and preflights the new version, so the Run dialog's "Continue on vN" and the MCP `continue_run` share it. The studio reads the old run's log and the old version's document through the Gateway (`@flowbench/stack` `engineRuns`) and compiles the old version here with the same compiler, as the editor does. Not a Compiler query: the compiler has no run state, and the old run's log is the Gateway's.
- **The start** dresses and commits vN in the repository, then makes the run's base commit: the repository's head with the old run's branch merged in, built with `git merge-tree` and `git commit-tree`, so the person's checkout is never touched. The engine starts the new run from that commit (`place.base`) on a new branch, with `continues {run, commit: the old branch's head, carry}`, and records each carried step as `InstanceCarried` when its turn comes. The base is not the old branch's head alone: the run must work on vN's harness files, which only the dress has.

| Rule | What | Test |
|---|---|---|
| CARRY1 | A step carries only when it is in the new version and its compiled step is unchanged: its run-plan step (all but its name), its manifest definition, a gate's question and answers, its agent's and script's text, and its servers' entries, compared whole (`stepIdentity`) | packages/run-view/test/carry.test.ts "names each kind of change", "a change only in the run plan…", "a renamed step is the same step" |
| CARRY2 | Every input it read is carried: every connection into it of any kind (read included) but a loop back; a nested step reads what its block reads | carry.test.ts "a read connection counts as an input", "a change inside makes the block run again…" |
| CARRY3 | `rerun` (an unticked Carry) runs a kept step again, and what follows; it never carries a step the rule runs again | carry.test.ts "untick…"; packages/studio/test/continue.test.ts CONT1 |
| CARRY4 | Only done (not a failed script) or skipped work carries; items one by one; a block that carries takes what is inside it | carry.test.ts "only finished work carries" |
| CARRY5 | Rows keep / again / new / todo / gone and where the run picks up | carry.test.ts "steps added and removed" |
| CONT1 | The same rule against real compiles, through the launch plan | packages/studio/test/continue.test.ts CONT1 |
| CONT2 | Refused while working, continued already, on this version, without the engine, last commit gone, old version not compiling, nothing finished; an ended run (done, failed, cancelled, abandoned) continues | continue.test.ts CONT2 |
| START | Start from the checked-out branch, another branch, or a past run's last commit; each refusal (branch missing, run of another repository, run unreadable, branch gone, with `continues`, a malformed start point) | continue.test.ts START; packages/stack/test/start.test.ts; packages/engine-node/test/run-kit.test.ts (`fb.sh base`) |
| CONT3 | The start: base = vN's dress + the old branch merged, old run's input, `continues` with the old branch head and the carry | continue.test.ts CONT3–4; packages/stack/test/continue.test.ts START4 |
| CONT4 | A conflict between the run's work and vN stops the start, naming the files | continue.test.ts CONT3–4 |
| RUNS1–4 | The studio reads the run's log and folder, a newer run that continues it, a version's document, and the harness the engine's agent reads, through the Gateway | packages/stack/test/continue.test.ts |
| LINK | A run continued by another shows "Continued as" (`continuedAs`) | packages/runs-client/test/source.test.ts |

What differs from the fb.sh version:

- Not carried any more: loop counters, gate answers and comments, feedback, attempt numbers, the run's own files and git records under its id (`refs/pad/...`). The engine's `InstanceCarried` marks a step done and nothing else; a carried check or gate does not replay its route.
- The dialog no longer counts uncommitted files in the old run's worktree (`dirty` is always 0): that worktree is the engine's.
- A cancelled item (`join: first`) does not carry.
- A nested workflow two blocks run carries only under the block that holds (the old rule judged it once for both).
- A block that changed itself now marks what is inside it as changed in the rows, not only in what carries.
- The finished trigger carries too, so a run whose only finished step is its trigger still continues, linked. A run with nothing finished at all is refused (the engine needs one carried step); Restart starts it over.

## Why this shape (research)

- **Temporal** (Worker Versioning): a workflow is *pinned* to the code version it started on, or *auto-upgraded*; replaying old history on new code breaks determinism unless the code is patched by hand. Its answer for long-running work is **Upgrade on Continue-as-New**: the run ends its current execution and a new one starts on the new version, carrying the state it chooses. FlowBench's runs are pinned by default (a run's worktree holds its harness), and continuing is continue-as-new. [Worker Versioning](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning), [Upgrade on Continue-as-New](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning/upgrade-on-continue-as-new)
- **Camunda** (process instance migration): an operator builds a *migration plan* that maps each active element of the old model to the new one, sees it before it runs, and the engine refuses elements it cannot map. Completed work is not done again. FlowBench shows the plan per step (keep / again / new / removed) and refuses what it cannot carry. [Camunda 8 migration](https://docs.camunda.io/docs/components/concepts/process-instance-migration)
- **Airflow 3** (DAG versioning): a run keeps the DAG version it started with; clearing a task re-runs it, optionally with the latest version, and *clear downstream* re-runs what follows. FlowBench runs again every step after a change, never only the changed one. [DAG versioning](https://www.astronomer.io/docs/learn/airflow-dag-versioning)
- **Argo Workflows**: `retry` resets chosen nodes and what depends on them; `resubmit --memoized` reuses the outputs of nodes whose inputs are unchanged. FlowBench keeps a finished step only when it and everything it waits on are unchanged (memoization by definition, not by name). [argo retry](https://argo-workflows.readthedocs.io/en/latest/cli/argo_retry/), [argo resubmit](https://argo-workflows.readthedocs.io/en/latest/cli/argo_resubmit/)

Two things none of them do and FlowBench avoids: rewriting a running run's harness in place (its saved progress is keyed by step ids, and an id can mean different work in the new version), and keeping a gate's approval for work that changed (an approval carries only with the steps it approved).

## How "unchanged" is decided (`packages/run-view/src/carry.ts`)

ADR-0059: a step is compared whole, by one canonical string of what compiles it (`stepIdentity`): its run-plan step without its name, its manifest definition, a gate's question and answers, the text of its agent's file and its script, and the entries of the servers it binds. The words in the row ("its instructions", "its agent's definition"…) only explain; when the identity differs and no word applies, the row says "its compiled step". Names may change freely. A step runs again when any step it reads from runs again, over any connection but a loop back (handoff, dispatch, message, after, read), and a nested step when its workflow step does. A workflow step whose inside changed is not done as a whole any more.

## Also in this change

- The run page reads a run's steps from **its own checkout's** manifest (`runManifest`), not the repo's, so a run on v5 still draws v5 after the repo moved to v6.
- Restart from scratch only keeps the old run's version label when the repo still has that harness (it takes the repo's harness, which may be newer).
- A launch plan's token also names the project and version asked for, so two plans of one repo never share one.
