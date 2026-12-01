# What runs inside a step

The run page shows each block's state. While a block runs, its **Activity** list shows who works in it and what each one is doing. Every step kind uses the same shape, so the UI draws one list for all of them.

## The model: lanes

A **lane** is one worker inside a step. It is an agent the orchestrator started, an item of a fan-out, or a script or check.

| Field | Meaning |
|---|---|
| `key` | The step key it works for: `main.implement`, an item `main.implement.2`, or a check `main.implement.lint` |
| `kind`, `who` | `agent` or `script`, and its name (`implementer`, `run-tests`) |
| `title` | What it was asked: the item's line, the Agent call's description, or the script's arguments |
| `now` | What it is doing right now: its latest tool call (`Edit src/a.ts`) or the script's last output line |
| `state` | `running`, `done` or `failed` |
| `startedAt`, `endedAt`, `seenAt` | `seenAt` is its last sign of life. A running lane that has been silent for 2 minutes reads "quiet 4 min". |
| `tools` | The tool calls it has made so far |
| `result` | Its REPORT line after the name (`DONE branch=x`), or the check's verdict |
| `tally` | A count it reports as it goes: `{unit, done, total?, passed?, failed?, skipped?}` |

The studio server builds the lanes; nothing new is stored on disk.

- **Scripts and checks** come from log.md (`CHECK|SCRIPT <key> started: <name> [args]` and its end line) and from the tail of `output/<key>.log`.
- **Agents run headless** (`fb.sh dispatch`) come from the `DISPATCH` line, its `REPORT` line, and the item's line in `sessions/<key>/prompt.md`.
- **Agents started with the Agent tool** come live over ACP:
  - The Agent call's prompt names the job (`Job: .flowbench/jobs/<wf>/<step>.md[. Item <n>: …]`), which gives the step key.
  - The subagent's own tool calls carry `_meta.claudeCode.parentToolUseId`. They set `now` and count `tools`.
  - These lanes are kept in the run record, so a finished run still shows them.

The run page gets a lane change as an `activity` event on the stream (`{rid, steps, lanes}`). The run summary does not need to change for it.

## Tallies: how a script reports its count

A script can print its own count, in the style of a GitHub Actions workflow command:

```
::progress 236/412 tests passed=234 failed=2
```

The total is optional (`::progress 3 files`). Without such a line, the server reads the output of common test runners: Vitest, Jest, pytest, Mocha, node:test, TAP (`ok` / `not ok` lines, live, with the `1..N` plan as the total) and go test (`--- PASS` / `--- FAIL` lines, live).

## How it is drawn

These choices follow `/mnt/project-files/flowbench/runs/activity-research.md`, which looked at TeamCity service messages, Temporal heartbeats, Claude Code todos, Copilot agent sessions and Buildkite.

- **One row per lane.** A row shows the state as a glyph and a word, then what the lane was asked, its time and its tool count. Under that sits one line in monospace: what it does now while it runs, or what it reported once it ends.
- **One agent fanned out** is named once in the caption ("implementer on 3 tasks · 2 running · 1 done"), not on every row.
- **Tallies are words, failures first** ("2 failed · 234 passed · 176 to go"). A thin bar appears only when the total is known. There are no guessed percentages.
- **The tile badge** on the graph shows the tally (`236/412`), else the items done, else "3 running".
- **Rule proofs are marks, not rows.** Before it reports, an agent proves each rule with a script (`fb.sh script <run> <its key>.<rule> …`). Each proof is a lane keyed under the agent's own lane, and it shows as a mark on that agent's row ("✓ no main branch"). A proof that fails keeps its own row as well (`foldProofs`).
- **Liveness is a heartbeat, not a spinner.** A running lane that goes silent says "quiet 4 min".

## The transcript, one agent at a time

Every transcript line says whose it is (`lane`, plus `by`, such as "implementer · 2").

- A subagent's words and tool calls come with `_meta.claudeCode.parentToolUseId` over ACP. They become that agent's own lines and are never merged into the orchestrator's message.
- The orchestrator's line for an Agent call carries `opens`, the lane whose transcript that call started.

The Transcript tab shows one voice at a time. Beside it, a list of who spoke (a mail or chat sidebar, not a row of chips, so many agents stay orderly):

- **Orchestrator** is pinned on top.
- **Then one group per step**, in the order the steps started, named by the step. A fan-out of one agent is one group, named once ("implementer on 5 tasks"); its rows show only the item number and task.
- **Finished items fold away** in a group of 4 or more, behind "3 done", so the agents at work stay in view. The one being read never folds.
- Below 760 px the list becomes one picker, grouped the same way.

- **The default voice** is the one running agent. When several agents run at once, it is their parent, the orchestrator.
- **Switching:** the orchestrator's "implementer · 1: …" line opens that agent's transcript. An agent's row in Activity does the same.

## Reading a transcript

A transcript shows what a person needs: what the agents say, what you said, the questions and the run's milestones. Everything else folds away (`apps/web/src/runs/readable.ts`; patterns from Claude Code's "Read 3 files", Cursor's "Explored", Linear's typed agent activity and GitHub Actions log groups).

- **A stretch of tool calls is one line:** "6 actions · Changed 2 files, ran 3 commands, read 1 file". It opens to each call, so the targets stay one click away. A failure shows in the summary ("· 1 failed").
- **The engine's moves are milestone lines** (`kind: 'milestone'` with `verb`, `key` and `fields`, the fb.sh contract's words; the engine never logs shell commands it did not run). They and, in older transcripts, **the run script's calls are milestones,** not shell commands. `fb.sh step <run> <key> start|done|failed|…`, `wait … gate "<question>" --ask "<who>"`, `gate`, `dispatch`, `halt`, `attempt`, `abandon`, `commit` and `integrate` each read as one line ("Write spec done", "Asked the tech lead: Build this spec?"). A command that chains several gives one line each. Housekeeping calls (`state`, `log`, `put`, `config`, …) fold with the other actions, in words ("Read the run's state").
- **Paths inside an agent's own worktree** (`.claude/worktrees/agent-*`) read from the repo root, and a leading `cd <worktree> &&` is dropped.
- **Agents' messages render as Markdown,** tables and rules included. Two messages with work between them never run together: the next one starts a new paragraph.
- Tool lines carry `tool`, the tool's own name (Bash, Read, Edit…), to word them.
- **A failed call says why.** It carries `error`, the last lines of its output, shown in red under it.
- **An agent's transcript opens with its task.** It shows the agent and its step, then a short title cut from its item line (`taskOf`). "The task" opens the full brief and the files it owns.
- **Only the flowbench MCP tools are the studio's own** (`isFlowbench` matches the tool name `mcp__flowbench__…`). A call that merely mentions flowbench, such as reading `.flowbench/jobs/…` or running `fb.sh`, is ordinary work. It is shown with its command or file, and never auto-approved.

### The orchestrator's story

The orchestrator's transcript says only what nothing else on the page says. The graph and Activity already show each step's state and its agents, the gate card shows the question, and the files hold the spec and the summary. So the orchestrator's lines read as a story by step (`story()` in readable.ts):

- **One section per step it started** (a gate is its own step), in order. The header shows the step's state, name, decision and time, and its arrow selects that block in the graph. The running or waiting step is open; the others fold to their header.
- **No start and done lines:** the header and the graph say them. End markers (`WORKFLOW build DONE`), the run script's housekeeping, skill loads and the pre-step commit are left out. Merging reads "Merged 4 branches".
- **A gate is one row:** "Asked the tech lead: Build this spec? · You: approve". The long message that came with it folds behind "The message".
- **Agents it started** sit on one row ("owner · 1, 2, 3"), each a link to that agent's transcript.
- **A message shows its first paragraph;** "More" opens the rest.

## Expected files

The workflow says which files a step writes (`StepRow.outputs`). The server adds `made`, the ones this run has written: a file in the run folder that exists, or a file elsewhere in the checkout changed since the run began. A file that was there before the run is not counted. `apps/web/src/runs/outputs.ts` compares the two:

- A written file is a link.
- A file not written yet is a ghost: quiet, dashed and never a link. It says "to come" before its step starts, "being written" while the step runs, and "missing" (a warning) once the step ended without it.
- The step panel shows them in place. The Files tab adds "Still to come" under the written files, each with its step. A block that ended without one says "1 file missing" on its tile.

## Liveness and ends

- A running lane is called quiet only when something gives a heartbeat. For a script that is its output file. For an agent run headless, it is the files in its session folder. For a live agent, it is its tool calls. A lane with no heartbeat is never called quiet.
- `REPORT … ASK` makes the lane `waiting`, shown as "Needs you" with the question. The agent's next tool calls make it run again.
- When no turn is working, or the run has ended, a disk lane with no end line reads "Stopped before it ended". The same holds for a live agent when its turn ends.
- A retry of a step replaces its earlier, finished lanes, so the latest try is the one shown.
- A background Agent call is not ended by its "launched" reply.
