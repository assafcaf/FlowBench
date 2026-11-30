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
- **Liveness is a heartbeat, not a spinner.** A running lane that goes silent says "quiet 4 min".
