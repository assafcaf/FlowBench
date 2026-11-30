# Design: run workflows inside the FlowBench app

Run `feature-20261130-072230` · step Design · architect.
Inputs: `request.md` and `research.md` in this run folder. Sections that cite the research use its letter and bullet, for example (B, "waits as a state").

## 1 · The problem in one paragraph

A dressed repository runs a workflow from a terminal: `/feature …` starts an orchestrator session, which drives `fb.sh` and subagents. The app has no part in this. At a gate, the orchestrator asks in chat and waits, and **nothing on disk says a run is waiting, for what, or with which answers**. If you reload or restart, the question is gone. This is anti-pattern C2 in the research ("a gate that lives only in a chat turn").

We want three things:
- Start and follow a run from the app.
- Answer every "needs you" item where you see it.
- Keep runs across a reload or a server restart.

## 2 · Decision in short

1. **The run's waiting is a file, written by `fb.sh`** (kit 0.5, contract v5).
   - `fb.sh wait` writes `waits/<key>.wait`, and `fb.sh halt` writes one too.
   - `fb.sh state` prints a `WAIT` line for each.
   - `gate`, `step … start`, `reset-loop` and `abandon` clear it.
   - The compiled gate prose runs `fb.sh wait` before it asks.
   - Pattern: Argo `suspend`, Inngest `waitForEvent`, LangGraph `interrupt` (B, "the run waits as a state, not as an open chat"). The waiting state is persisted, so a restart still knows what the run is waiting for.
2. **The studio server runs the orchestrator as an ACP session in the dressed folder.** It reuses `acp.ts` and `agents.ts`. A run is a series of ACP *turns* on one session:
   - The first turn starts the orchestrator skill.
   - The run is **Needs you** when a turn ends with a `WAIT` on disk.
   - **Answering starts the next turn**: `session/resume` with a message that carries the answer.
   - No process lives between turns, so a restart loses nothing but a turn in flight. That turn's run is marked interrupted (Stopped) and can be resumed.
   - Pattern: Prefect "suspend tears down the infrastructure while it waits" and Inngest "costs no compute while it waits" (B).
3. **State is read, never kept twice.** The server reads the run's progress from `fb.sh state <run>`, `log.md` (timings) and the wait files. It keeps only what `fb.sh` cannot know, in its own run record:
   - the session id;
   - the transcript;
   - permission questions;
   - answers and who gave them;
   - whether a turn is in flight.
   - Pattern: Temporal's page rebuilt from history (A), and "the page rebuilds from `.work/runs/<id>/` on reload" (D).
4. **One "needs you" item shape for four kinds:** gate, halt, question, permission. Each item carries everything needed to answer it: question, evidence, the consequence of each answer, and time waiting. Each is answered in place, and after the answer it collapses to the outcome, with no live buttons.
   - Patterns: GitHub "Review deployments" and Prefect forms (B); n8n "Show outcome and remove buttons" (B, C5); ACP four permission answers (B); LangChain "an inbox for humans" (B). Anti-patterns avoided: C1 (approval without context) and C5 (buttons that still work).

Smallest reading taken where the request is open (I cannot ask):
- "An agent's question" means the orchestrator asking something that is not a gate. A subagent cannot ask mid-step, so its question arrives as BLOCKED, and then as a halt.
- "Dressed repository" means a folder in `FLOWBENCH_READ_DIRS` that has `.flowbench/manifest.json`.
- Workflows run with Claude Code only (see §9).

## 3 · Data model and protocol

### 3.1 Run folder additions (kit task)

**`waits/<key>.wait`** is one file per open wait, written atomically (temp file, then rename). It is `key=value` lines like `run.env`, one value per line, with newlines and tabs flattened to spaces:

```
kind=gate                       # gate | halt
question=Build this design?     # gate: the question; halt: the reason
answers=approve,reject          # gate: its decisions; halt: always retry,abandon
comment=reject                  # answers that need a comment (comma list, may be empty)
show=.work/runs/<run>/tasks.md,.work/runs/<run>/design.md   # repo-relative, comma list, may be empty
ask=tech-lead                   # who is asked (words), may be empty
since=2026-11-30T07:40:00Z      # UTC, the same clock as log.md
```

**New and changed `fb.sh` commands** (contract v5; `FB_KIT_VERSION` and `packages/kit/package.json` go to 0.5.0):

| Command | Does | Prints |
|---|---|---|
| `wait <run> <key> gate "<question>" --answers a,b[,…] [--comment-on a,…] [--show p,…] [--ask "<who>"]` | Writes `waits/<key>.wait` (`since` = now). Each `--show` path is a repo-relative path or a run relpath (the leading `.work/runs/<run>/` is optional), with no `..` and not absolute. It is stored repo-relative. Logs `WAIT <key> gate`. | `WAITING <key>` |
| `halt …` (changed) | Also writes `waits/<key>.wait` with `kind=halt`, `question=<reason>`, `answers=retry,abandon`, empty `comment`/`show`/`ask`. | unchanged |
| `gate <run> <key> …` (changed) | Also removes `waits/<key>.wait`. | unchanged |
| `step <run> <key> start` (changed) | When it removes `halted`, it also removes the halt's wait file. | unchanged |
| `reset-loop` (changed) | The same as `step … start`: removes the halt's wait together with `halted`. | unchanged |
| `abandon` (changed) | Removes every `waits/*.wait`. | unchanged |
| `state <run>` (changed) | Adds a `WAIT <key> <kind> "<question>"` line per wait file. Line order becomes `STEP, CHECK, GATE, LOOP, RETRY, HALTED, WAIT, BRANCH`. | |
| `run-start <command> --resume <id>` (new option) | Checks out the run's branch the same way as a RESUME (no dirty-tree check). It fails with exit 1 and a `fb.sh: …` message when the run does not exist, belongs to another command, or is finished. | `BRANCH <b>` (when it has one), then `RESUME <id>` |

`<kind>` is a word and never contains a space. `<question>` has `"` replaced by `'`, so the line parses with `/^WAIT (\S+) (gate|halt) "(.*)"$/`.

### 3.2 Compiled prose (compiler task)

`skills.ts` `gateStep` gets a new first line. The existing lines move down one.

```
1. `fb.sh wait $RUN <key> gate "<question>" --answers <d1>,<d2> --comment-on <looped decisions> --show <paths> [--ask "<approvers joined with ' or '>"]`
2. Show the user <paths> and ask: "<question>" The answers are … (unchanged)
3. Stop here and wait … (unchanged)
4. Record the answer and act: (unchanged table)
```

- `--comment-on` lists exactly the decisions for which the prose already says "also ask what must change". Leave the option out when there are none.
- `--show` uses the same paths the "Show the user" line names, written `.work/runs/$RUN/…`.
- The Resume section gets one more bullet under "`fb.sh state $RUN` also prints":
  `` - `WAIT <key> <kind> "<question>"`: the run was waiting for an answer at that step: ask again as its step (or "Halt") says; the answer may already be in the user's next message. ``
- Goldens under `fixtures/pad-like/golden*/` are regenerated. `fixtures/legacy-0.3/` is input and stays as it is.

### 3.3 Server: types (studio task; the web task mirrors them in `apps/web/src/runs/api.ts`, the way `claude/client.ts` mirrors `events.ts`)

```ts
// packages/studio/src/runs/types.ts
export type RunState = 'running' | 'needs-you' | 'stopped' | 'done' | 'failed' | 'abandoned';
export type StepStatus = 'start' | 'done' | 'failed' | 'rejected' | 'blocked' | 'skip';

export interface StepRow {
  key: string;                 // "main.design", "main.implement.2"
  name: string;                // manifest step name; items: "<name> · <n>"
  kind: string;                // manifest StepKind; "item" for <key>.<n>
  depth: number;               // 0 root workflow, 1 nested / item, …
  status?: StepStatus;         // absent = not started
  startedAt?: string;          // ISO, from log.md: last "STEP <key> start"
  endedAt?: string;            // ISO, from log.md: last end line for that key after startedAt
  tries?: { k: number; max: number; loop: string };     // from a RETRY line whose loop target is this key
  gate?: { decision: string; comment?: string };        // from GATE
}

export interface AnswerOption {
  id: string;                  // gate decision | "retry" | "abandon" | ACP optionId | "reply"
  label: string;               // "Approve", "Reject", "Retry", "Abandon…", ACP option name verbatim
  kind?: string;               // ACP option kind for permissions (allow_once, allow_always, reject_once, reject_always)
  needsComment?: boolean;      // gate: in wait.comment; halt abandon: true (the reason)
  consequence?: string;        // "Back to Design · try 2 of 3", "On to Implement", "Ends the run for good"
}

export interface NeedsItem {
  id: string;                  // `${rid}:${kind}:${key ?? n}:${since}`, stable, unique
  rid: string;
  kind: 'gate' | 'halt' | 'question' | 'permission';
  key?: string;                // step key (gate, halt)
  step?: string;               // step name
  asks?: string;               // gate: wait.ask; others: "the orchestrator" / the tool's agent
  question: string;            // one line (question: the agent's last message, which may be long; shown in full)
  answers: AnswerOption[];     // question: [{id:'reply', label:'Send', needsComment:true}]
  show: Array<{ path: string; name: string }>;   // repo-relative evidence files
  tool?: { title: string; kind?: string; detail?: string };  // permission: detail = rawInput command or path, verbatim
  since: string;               // ISO
  answered?: { answer: string; label: string; comment?: string; at: string; by: 'you' | 'elsewhere' };
  expired?: true;              // a permission whose turn ended (stop, restart) before an answer
}

export interface RunSummary {
  rid: string;                 // `${hash6(folder)}-${runId}`, the app's id for the run
  runId: string;               // fb.sh's id
  folder: string;              // absolute
  folderName: string;          // basename
  command: string;             // "/feature"
  workflow: string;            // manifest workflow name: "Feature"
  branch?: string;
  state: RunState;
  current?: string;            // name of the step with status start (first of them)
  note?: string;               // halt reason · "Interrupted when the server stopped" · abandon reason · last error
  startedAt: string;
  endedAt?: string;
  open: number;                // open NeedsItems (not answered, not expired)
  costUsd?: number;
}

export interface RunView extends RunSummary {
  steps: StepRow[];
  items: NeedsItem[];          // newest first, open ones first
  files: Array<{ path: string; size: number; mtime: string }>;  // under .work/runs/<runId>/, repo-relative, internals (steps/ loops/ gates/ waits/ seq/ checks/ run.env) left out
  lastEventAt?: string;
}

export interface TranscriptLine {
  at: string;
  kind: 'text' | 'tool' | 'notice' | 'you';
  text: string;                // text: one merged agent message; tool: its title; you: what was sent
  ok?: boolean;                // tool lines
}

/** On the SSE stream. */
export type RunEvent =
  | { type: 'summary'; run: RunSummary }
  | { type: 'line'; rid: string; line: TranscriptLine };
```

### 3.4 Server: endpoints (studio task)

All live under `BASE = /__flowbench/claude`. They are local-only, through the same `isLocal` check, and errors are `{ok:false, error}` in plain words.

| Method and path | Body or query | Answer |
|---|---|---|
| `GET /runs/folders` | | `{ok, folders: [{path, name, dressed, harness?: {name, version}, commands: [{command, skill, workflow, workflowName, inputs: [{port, artifact?, path, label}]}]}]}`. `folders` = readDirs. `inputs` = the root trigger's `outputs` from the manifest; `label` = the artifact name, or the port name. |
| `GET /runs` | | `{ok, runs: RunSummary[]}`, newest first |
| `POST /runs` | `{folder, command, inputs: {[port]: string}}` | `{ok, rid}` or `{ok:false, error, output?}` (preflight or run-start text) |
| `GET /runs/<rid>` | | `{ok, run: RunView, lines: TranscriptLine[]}` (the last 500 lines) |
| `GET /runs/<rid>/file` | `?path=<repo-relative>` | `text/plain`, at most 256 KB. 400 when the path is outside the folder, absolute, has `..`, or is under `.git/`. |
| `POST /runs/<rid>/answer` | `{item, answer, comment?}` | `{ok}`. 409 "That question is no longer open." 400 "Say what must change." when a comment is needed and missing. |
| `POST /runs/<rid>/stop` | | `{ok}`. Cancels the turn in flight (ACP `session/cancel`). The run becomes Stopped. |
| `POST /runs/<rid>/resume` | | `{ok}`. Starts a resume turn. 409 when it is running or finished. |
| `POST /runs/<rid>/abandon` | `{reason}` | `{ok}`. Stops any turn, then runs `fb.sh abandon <run> "<reason>"`. A reason is required. |
| `GET /runs/stream` | | `text/event-stream`: `data: <RunEvent JSON>\n\n`, with a `: ping` comment every 15 s |

### 3.5 Server: how a run moves

The server runs `fb.sh` as `bash .flowbench/bin/fb.sh …`, with `cwd = folder` and a 60 s timeout. Everything below goes through an injectable `Fb` runner, `(folder, args, stdin?) => Promise<{code, stdout, stderr}>`, so it can be tested.

- **Start** (`POST /runs`):
  1. Check that the folder is in readDirs and dressed, and that the command is in `manifest.entries`.
  2. Run `fb.sh preflight`. A last line of `PREFLIGHT FAILED` returns 409 with the output.
  3. Run `fb.sh run-start <cmd> --new`. With no `RUN <id>` line it returns 409 with the stderr.
  4. Write each input with `fb.sh put <id> <relpath>`, the text on stdin.
  5. Save the record, answer `{ok, rid}`, and start turn 1.
- **A turn** (at most one per folder at a time; a second one is refused with 409 "Another run is working in <folder>. Wait for it or stop it."):
  1. Run `fb.sh run-start <cmd> --resume <id>`, which puts the checkout on the run's branch. A failure stops here: the run becomes Stopped and `note` = the message.
  2. Call `runAcpTurn` with `cwd = folder`, no flowbench MCP server, `sessionMeta = agent.runMeta()` (Claude: `{claudeCode: {options: {settingSources: ['project']}}}`, so the harness's `.claude/settings.json`, agents and skills apply, with its own tools), the stored `resume` session, and `permissions: 'ask'` (every `session/request_permission` becomes a permission item, nothing is answered automatically). The instructions are this text:

     `You are the orchestrator of a FlowBench run started from the FlowBench app. The person answers in their next message; when the workflow says to ask the user, ask in one short message and end your turn.`

  3. The prompt has two lines:
     - Line 1 is always `Run <id>. If you are not already following the skill <skill> for this run, use the Skill tool on <skill> with the arguments <id> (it resumes from fb.sh state) and follow it until the run ends, halts or needs an answer.`
     - Line 2 depends on the turn:

       | Turn | Line 2 |
       |---|---|
       | First | `Its input is written.` |
       | Gate answer | `The person answered the gate <key>: <decision>.` and, with a comment, ` Their comment: "<comment>".` |
       | Halt retry | `The person chose Retry for the halt at <key>.` |
       | Question | `The person replies: <text>` |
       | Resume | `Resume it.` |

  4. While the turn runs, **refresh** after each `tool` event (debounced 300 ms), every 3 s, and at the end. Refreshing re-reads `fb.sh state`, `log.md`, `waits/*.wait` and the file list, re-derives the summary, and sends a `summary` event when it changed.
- **Derived state** is a pure function, `deriveRun(record, fbState, log, waits)`. The first rule that matches wins:
  1. `abandoned` exists: **abandoned**.
  2. A root End step is `done`: **done**, or **failed** when `log.md` has `Run finished: failure|cancelled`.
  3. A turn is in flight: **running**, or **needs-you** if it has an open permission item.
  4. Any item is open: **needs-you**.
  5. Otherwise: **stopped**.
- **Items from waits:** each `WAIT` creates an item, once per `(key, since)`.
  - Its answers and consequence come from the manifest gate's decisions plus loops, using the `LOOP` count. A decision whose loop has count c and max m reads "Back to <to step name> · try c+1 of m". With c = m it reads "Back to <to> · no tries left: the run halts". An advancing decision reads "On to <to step name>". Halt answers read "Retry: runs <step> again" and "Abandon: ends the run for good".
  - An item whose wait file is gone becomes answered. If it was answered from the app, `by` is `you`. Otherwise it is `by:'elsewhere'` with the decision from the `GATE` line ("Answered elsewhere").
- **Question items:** when a turn ends with `end_turn` while no wait file is open, the run is not finished and there is no open permission, the server makes a question item. The question is the agent's last message of the turn. This also catches a gate whose prose skipped `fb.sh wait`.
- **Answers:**
  - Gate or halt-retry: the server stores the answer on the item, then starts the turn. It does not run `fb.sh gate` itself, because the orchestrator's row does that next to the `attempt`.
  - Halt abandon: the server runs `fb.sh abandon` directly.
  - Question: starts the turn.
  - Permission: resolves the in-memory ACP request, with no new turn.
- **Restart:** on the first request after loading, a record with `turn` set loses the flag. Its state becomes stopped with `note = "Interrupted when the server stopped"`, and its open permission items get `expired`. Waits are on disk, so a waiting run shows Needs you again.
- **Vite reload guard:** while any turn is in flight, `globalThis.__flowbenchBusy` (a number) is above 0. `vite.config.ts` treats it like the panel's `running` count and does not reload the studio module.

### 3.6 Server: storage

The records live in `<FlowBench repo>/.flowbench/runs/` (already gitignored):
- `<rid>.json` holds `RunRecord = {v:1, rid, runId, folder, command, skill, workflowId, agent, model?, sessionId?, sessionKey?, startedAt, endedAt?, note?, items: NeedsItem[], turn?: {startedAt}, costUsd?}`. It is written atomically.
- `<rid>.ndjson` holds the transcript, one `TranscriptLine` per line, appended. Agent text chunks are merged into one line per message.

The run's own state stays in its folder. The record never copies step status.

### 3.7 ACP changes (studio task)

`acp.ts` `AcpTurn` gains three optional fields, and the defaults keep the panel exactly as it is:
- `mcpUrl?: string`: when absent, `mcpServers: []`.
- `sessionMeta?: Record<string, unknown>`: replaces `agent.sessionMeta(...)` when given.
- `permissions?: 'panel' | 'ask'`: `'ask'` skips the flowbench and read-guard auto answers and passes `toolCall.rawInput` (`command`, `file_path` or `path`) as `detail` on the `permission` event.

`agents.ts` `AgentSpec` gains `runMeta?: () => Record<string, unknown>`. Only Claude has it, and a folder can run workflows only when the chosen agent has it. Otherwise `POST /runs` answers "Running workflows needs Claude Code. Choose it on Settings · Agent."

## 4 · UI in words (web task)

Everything is minimal: one primary action per view, plain words, and state always shown as glyph + word. Reuse `apps/web/src/ui`: `PageHead`, `Card`, `Badge`/`Chip`, `Button`, `Tabs`, `Fold`, `TextArea`, `Picker`, `Menu`, `Markdown`, `Icon`, plus the shell's `toast`. These icons already exist: `running`, `check`, `error`, `stop`, `blocked`, `retry`, `loop`, `branch`, `folder`, `file`. Add one `needs` icon only if `message` reads wrong.

**State words** (one table in `apps/web/src/runs/words.ts`):

| State | Glyph + word |
|---|---|
| running | `running` Running |
| needs-you | `needs` Needs you |
| stopped | `stop` Stopped |
| done | `check` Done |
| failed | `error` Failed |
| abandoned | `blocked` Abandoned |

Step statuses use the same table plus Skipped, Rejected and Blocked. A loop shows "try 2 of 3".

**Sidebar:** a "Runs" row in the global part (visible inside and outside a project), with a badge counting open items only. It shows no badge when there are none. Pattern: Linear's inbox badge counts what needs you (B).

**`#/runs`** (Runs):
- The head is "Runs", with the primary "Start a run".
- The rows that need you come first. Each row shows:
  - the state glyph + word;
  - the workflow name and the folder name;
  - the question in one line (when it needs you), or else the current step or the outcome;
  - the time it started and its duration.
- A row opens the run.
- The empty state reads "No runs yet. Start one in a dressed folder."
- A quiet "Notify me when a run needs you" button appears only while `Notification.permission === 'default'`. It asks once, from that click (MDN: ask only from a gesture, never again after a denial).
- Pattern: n8n's few states and the list of executions (A).

**Start a run** (dialog):
- Folder picker: the dressed folders come first. An undressed folder shows "Not dressed" and cannot be picked.
- Command picker: shown only when there are two or more commands.
- One text area per input, labelled with the input's name.
- The primary is "Start run".
- Errors show inline in words, with preflight output folded under "Details", for example "Commit or stash your changes first: a run starts on its own branch."
- On success the dialog goes to the run.

**`#/runs/<rid>`** (the run page). Top to bottom:
1. **Header.**
   - It names the workflow name · folder name, the branch, the state glyph + word, the start time and the elapsed time.
   - While running it shows "Last update 4 s ago" (A, C6: no spinner without a last-event time).
   - The primary follows the state: Running → **Stop** (keeps the work; the run can be resumed); Stopped → **Resume**. Needs you, Done, Failed and Abandoned have none in the header.
   - The ⋯ menu holds "Abandon…" (a confirm that asks for a reason: "Ends the run for good. Its branch and files stay.") and "Copy run id". Pattern: Temporal's cancel vs terminate (B); anti-pattern C7.
2. **Needs-you card**, pinned while open.
   - It names the step and who asks ("Approve design · asks tech-lead"), the question, and the evidence files as links that open the file viewer.
   - Each answer is a button labelled with the decision, with its consequence under it in small text ("Reject → back to Design · try 2 of 3").
   - It shows "Waiting 12 min".
   - A comment field appears when an answer needs one. It is required for that answer: the button stays enabled, and pressing it focuses the field with "Say what must change."
   - Permission cards show the tool title and the command or path verbatim in mono, with the ACP option names as buttons ("Always allow" keeps the agent's own scoped name).
   - Question cards show the agent's message (Markdown), a text area and "Send".
   - After an answer the card collapses to one line, for example "Approved by you · 10:42 · 'looks good'" or "Answered elsewhere · approve". No buttons remain.
   - Patterns: GitHub/Prefect (B); anti-patterns C1, C5 and C8 avoided.
3. **Tabs: Steps · Transcript · Files.**
   - **Steps:** one row per step in stage order, with nested steps and items indented. Each row shows the status glyph + word, the name, "try k of max", the duration (or "running 3 min"), and the gate decision with its comment. Only the running step has the pulse.
   - **Transcript:** the agent's messages (Markdown), tool lines (✓ or ✗ + title), and your answers ("You: approve, 'looks good'").
   - **Files:** the files of the run folder (name, size, time). A click opens the viewer: Markdown rendered, other text in mono.
   - Patterns: Airflow's logs one click from the task (A); Copilot's session log (A).

**Notifications:** they fire only for a new open item (anti-pattern C4). All of it lives in `apps/web/src/runs/notify.ts`, around a pure `notifyPlan(item, {visible, onThatRun, permission})`:
- On that run's page: nothing (the card appears).
- The app is visible on another page: one toast, "<workflow> needs you: <question>", with "Open".
- The tab is hidden and permission was granted: `new Notification("Run needs you", {body: question, tag: item.id})`. A click focuses the tab and opens the run.
- The notification closes when the item is answered and when the page becomes visible.
- Done, Failed and Abandoned get a passive toast only when you are not on the run. Step changes and retries never notify.
- Patterns: Apple's honest urgency, MDN `tag` + `close()` (B).

**Live updates:** one `EventSource` on `/runs/stream`, opened when the app loads:
- It keeps a `runs` zustand store (summaries) and the open items.
- The run page fetches `GET /runs/<rid>` on open and on each `summary` event for that rid, and appends `line` events.
- On a stream error it shows "Reconnecting…" in the header meta and refetches when the stream comes back.

## 5 · Files that change

| Task | Files |
|---|---|
| Kit | `packages/kit/files/payload/flowbench/bin/fb.sh`, `packages/kit/src/kit.generated.ts` (regenerated by the kit build), `packages/kit/package.json` (0.5.0), `packages/kit/test/fbsh.test.ts`, `docs/fb-sh-contract.md` (v5 section), `package-lock.json` (the kit version line only) |
| Compiler | `packages/core/src/compile/skills.ts`, `packages/core/test/**`, `fixtures/pad-like/golden/**`, `golden-codex/**`, `golden-pi/**`, `golden-multi/**` |
| Studio | new: `packages/studio/src/runs/{types.ts, store.ts, fb.ts, derive.ts, manager.ts, routes.ts}` and `packages/studio/test/runs.test.ts`; changed: `acp.ts`, `agents.ts`, `http.ts` (mount `runsRoute` before the 404), `index.ts` (exports), and `docs/04-architecture.md` (§11.4 "Runs from the app") |
| Web | new: `apps/web/src/runs/{api.ts, store.ts, words.ts, notify.ts, RunsPage.tsx, RunPage.tsx, StartDialog.tsx, NeedsCard.tsx, FileViewer.tsx, runs.css}` and `apps/web/test/runs/*.test.ts`; changed: `apps/web/src/store/route.ts` (`{screen:'runs'}`, `{screen:'run', rid}`, unscoped `#/runs`, `#/runs/<rid>`, not `inProject`, not `isEditable`), `apps/web/src/routes.tsx`, `apps/web/src/shell/AppShell.tsx` (Runs row + badge), `apps/web/vite.config.ts` (`__flowbenchBusy` guard), `apps/web/src/ui/icons.ts` (only if a `needs` icon is added) |

`.claude/` and `.flowbench/` in this repo are generated and stay as they are. After merge, re-dress this repo so its own orchestrator writes waits.

## 6 · Tests

- **Kit** (`fbsh.test.ts`, temp git repo as today):
  - `wait` writes the file with every field, and `state` prints `WAIT main.approve-design gate "Build this design?"` in the right order.
  - A `"` in the question becomes `'`.
  - `--show` rejects `..` and absolute paths (exit 2).
  - `gate` removes the wait. `halt` writes `kind=halt` with `answers=retry,abandon`. `step … start` and `reset-loop` remove the halt's wait. `abandon` removes all.
  - `run-start x --resume <id>` prints `RESUME <id>` and checks out the branch, and fails on a finished or unknown run.
  - The version is 0.5.0.
- **Compiler:**
  - A gate's prose starts with the `fb.sh wait` line, with `--comment-on reject` only when `reject` loops and `--ask` only with approvers.
  - Resume lists the `WAIT` bullet.
  - The goldens are regenerated and the three-target equality test still passes.
- **Studio** (`runs.test.ts`, the fake in-process ACP agent from `acp.test.ts` and a fake `Fb` runner):
  - `fb.sh state` and `log.md` parse into `StepRow[]`, with timings and tries.
  - `deriveRun` covers each of the six states.
  - A wait becomes a gate item with consequences (try 2 of 3; no tries left), and a halt becomes retry/abandon.
  - A turn that ends with no wait becomes a question item.
  - A gate answer starts a turn whose prompt has the exact answer line. A halt abandon runs `fb.sh abandon` and starts no turn.
  - A permission becomes an item, and answering it resolves the ACP request.
  - A restart marks the run interrupted and expires the permission.
  - A wait gone from disk becomes "elsewhere".
  - A second turn in the same folder gets 409.
  - The routes return 403 off-machine, 400 for a folder outside readDirs, and 400 for a file path with `..`.
  - The SSE stream sends `summary` after a change.
  - `acp.test.ts` stays green, so the panel's behaviour is unchanged.
- **Web** (`apps/web/test/runs/*.test.ts`, node env as today):
  - The route parses and formats `#/runs` and `#/runs/<rid>`.
  - The words table covers every state and status.
  - The `notifyPlan` matrix: on the run, visible elsewhere, hidden with and without permission, and done.
  - The store reducer handles `summary` and `line`.
  - NeedsCard's view model: a required comment, the collapsed text after an answer, and no buttons.
- After the change: `npm test`, typecheck and lint, then open the app and look at Runs, a run that needs you, and a phone width (a Playwright screenshot is fine).

## 7 · How the pieces meet (for parallel work)

- **Kit and studio:** the `WAIT` line regex and the wait file format (§3.1), plus `run-start --resume`. Until the kit lands, the studio tests use the fake `Fb`.
- **Compiler and kit:** the `fb.sh wait` syntax (§3.1). The compiler only emits text.
- **Studio and web:** the §3.3 types (copied verbatim into `apps/web/src/runs/api.ts`), the §3.4 endpoints and the SSE `data:` lines. Until the studio lands, the web tests use fixtures of those types.
- **Web and studio:** `globalThis.__flowbenchBusy` (a number; studio increments and decrements it around each run turn).

## 8 · Not in this design (kept out on purpose)

- Timeouts and reminders on a wait (research B/C3). The wait file has room for a `timeout=` field later. No policy now, so no promise is made in the UI.
- Retrying on a newer workflow version (C9): a run always runs the harness its branch has.
- A cross-run grid (Airflow) and the Temporal raw-event view: the Steps tab and Transcript cover the POC.

## 9 · Limits of the FlowBench compiler and runtime this runs into

1. **Waiting is still prose-driven.** The orchestrator writes the wait only because the compiled prose tells it to run `fb.sh wait`. Nothing enforces it. The question-item fallback catches a turn that ends without one, but that item has no structured answers.
2. **Approvers are words.** "Ask tech-lead" is shown, but anyone at the app answers. No identity, no "prevent self-review" (C8).
3. **Subagents cannot ask.** A Claude subagent runs to its REPORT line, so an agent's question arrives as BLOCKED, then a halt, and the answer is Retry with the step run again. The feedback goes through a loop only when the step has one.
4. **The manifest has no End `result`.** `ManifestStep` drops `EndStep.result`, so the app reads `Run finished: <result>` from `log.md` to tell Failed from Done. The compiler could add `result` to the manifest later.
5. **One checkout, one run at a time.** A run owns the main checkout's branch, so the turns of runs in the same folder take turns (409), and a new run needs a clean tree (run-start v3).
6. **Claude Code only.** The orchestrator is an interactive Claude session using the Skill tool. Exec targets (Codex, Pi) use `fb.sh dispatch` from a Claude orchestrator anyway (§12a), so the app runs Claude as the orchestrator, and a folder dressed without the Claude target cannot be run from the app.
7. **Subagent detail is not streamed.** ACP shows the orchestrator's tool calls. A subagent is one tool line, and its transcript stays in Claude Code's own session files.
8. **Resume after a restart** first tries `session/resume`. If that fails, a fresh session rebuilds from `fb.sh state`, which the prose supports, but the chat memory of the old session is gone.
9. **Windows:** the server needs `bash` on PATH (Git Bash), as `fb.sh` does today.
