# Copies of a nested workflow on the run page

A workflow block reached by a `dispatch` connection with `forEach` runs its nested workflow once
per item of a list: one **copy** per item. The app's engine walks each copy itself (docs/engine.md); a terminal run still follows each with its own generated `workflow-runner`
agent. This page says how a run records copies and how the run page and the transcript show them.
Nothing here names a workflow: the rules hold for any list, any nested shape, any depth and any loop.

## Why

Before this, the copies were invisible. Each runner wrote its fb.sh keys as `<wf>.<n>.<step>`,
the run page only read `<wf>.<step>`, so a block building three items read "0 of 19 steps". The
agents of every copy were filed under the same step key, so each new one replaced the last ("An
earlier agent"), and the runner itself was not followed, so its agents fell into the
orchestrator's story as one flat list named by whatever the model typed.

## What leading tools do (2026-11-30)

| Tool | Pattern we took |
|---|---|
| Claude Code subagent panel | Nested agents as a tree; a closed parent shows `+N` |
| Temporal (compact view, child workflows) | A child opens in place in its parent, not on another page |
| Langfuse graph modes | Two lenses on the same data: by instance (expanded) and by step (aggregated) |
| LangSmith trajectory | A subagent is one entry in the parent's story; click in for its own view |
| n8n (open request) | Flat lists of sub-executions are the anti-pattern; users ask for a grouped tree with rolled-up status |

## How a run records copies (kit 2026-11-30)

- The parent marks each item before it starts its copy: `fb.sh step $RUN <wf>.<block>.<n> start "<the item>"`.
  log.md keeps the item's line on that start line.
- The runner's prompt carries `Copy <copy>`. A copy started by a copy gets `<outer>-<n>` (`3-2`).
- Every fb.sh key a runner writes carries its copy id after the workflow id: `<wf>.<copy>.<step>`
  (items `<wf>.<copy>.<step>.<n>`), for the keys of workflows it runs in place too.
- Every prompt a runner gives an agent starts `Run <run>. Copy <copy>.`

## How the studio reads them (`packages/studio/src/runs/copies.ts`)

- Everything comes from log.md, which keeps every pass (status files of an earlier pass are cleared
  when a loop runs the block again).
- Each `STEP <wf>.<block> start` opens a **pass**. In a pass, a copy exists from its item line or
  from any key with its copy id.
- A copy's events, with its id taken out (`scopeLog`), read like a run of the nested workflow
  alone, so its rows are `stepRows` of the nested workflow: any shape, any depth. Copies a copy
  started are found the same way, inside it.
- The item's line names the copy: a leading id (`T3:`, `#12 –`) is its label, the rest its title;
  without an id the label is the copy number. Runs from before the kit wrote item lines take the
  items from the list on disk for the latest pass.
- Agents: a runner's Agent call (`Skill: … Copy <c>`) becomes a lane keyed `<wf>.<c>`; the agents
  it starts are keyed `<wf>.<c>.<step>` and carry `parent` (the runner's lane) and `copy`. Any
  Agent call made by a followed agent becomes a lane under it, whatever its prompt.

## How the page shows them

- **Progress.** The block's row counts copies ("1 of 3 done"). Opened, it lists one row per copy:
  state glyph, label, title, a strip of its steps, where it is now. A copy opens to its own steps,
  drawn by the same rows as everywhere (`copyRun` gives the run as the copy sees it). "By step"
  shows each step of the nested workflow with every copy's mark. Earlier passes fold under the
  latest. Below 600 px the same rows, the time on a second line.
- **Transcript.** The left list is a tree: a copy's runner sits under the block that started it,
  named by its item; its agents sit under it, named by their step; `+N` on a closed one. The header
  says where the agent is ("Build › T3 Lists can be renamed"). A copy's row on the run page links
  to its runner's transcript.

## Each copy keeps its own files (kit 2026-11-30, fb.sh v8)

Parallel copies used to write the nested workflow's files at the same paths, so the last one to
finish won. Now:

- Every run-folder path of a dispatched workflow is in the copy's own folder: `copies/<copy>/tests.md`.
- When every copy is done, the parent merges them with `fb.sh gather` into one file at the path
  the block always had (`tests.md`): a `## <item>` section per copy, or a JSON array. Later steps
  and scripts keep reading one path.
- A file per item or per try stays in each copy's folder; readers are given `copies/*/…`.
- On the run page each copy's steps link to its own files.

![A block with three copies, one open](img/runs-copies.png)

![The transcript tree: copies under their block, agents under their copy](img/runs-copies-transcript.png)
