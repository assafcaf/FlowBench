# The run engine belongs to the platform

> **Superseded.** The studio's in-process engine and the terminal walker described here are retired: runs are the engine service's, reached through the Gateway (docs/engine-service-spec.md, docs/cutover-spec.md §6). This page stays as the history of that design.

How a run behaves depends only on the FlowBench app that runs it. A workflow or a dressed repo
never changes it (design and plan: the "Platform owns the run engine" doc, 2026-11-30).

## What lives where

| | Lives in | Versioned with |
| --- | --- | --- |
| The compiled workflow: manifest, agents, step tasks, scripts, rules, `config.env` | The dressed repo | The harness (its hash in the lock) |
| The entry point `.flowbench/bin/fb.sh`: finds the engine and hands each call on | The dressed repo | Never changes |
| The engine (`packages/kit/engine/fb.sh`, exported as `ENGINE`) | The app and the CLI; written to `<main checkout>/.work/engine/fb.sh` | The app (`ENGINE.version`) |

The harness never carries the engine (kit 0.7.0 on). `KIT` holds only the entry point.

## How a call reaches the engine

1. **The app** (`studio/runs/engine.ts`, `installEngine` from `@flowbench/kit/node`) writes its
   engine to `<main checkout>/.work/engine/fb.sh` before every call (only when the bytes differ)
   and runs it with `FLOWBENCH_HARNESS=<checkout>/.flowbench`. `.work/` is git-ignored.
2. **The entry point** in a repo hands every call to that file, so every
   agent (which call `bash .flowbench/bin/fb.sh`) get the app's engine. With no engine in place it
   stops and says how to start a run: from the app, or `flowbench run <repo> <command>`.
3. **A terminal run**: `flowbench run <repo> [<command> [<input>…]]` puts the CLI's engine in
   place, then walks the run with the same engine the app runs, in the terminal
   (`packages/studio/src/runs/terminal.ts`): no orchestrator agent, no protocol for the agents.
   The terminal prints what the agents say and asks what the app's cards would ask (a gate, an
   agent's question, a halt, a permission). The record is kept where the app keeps its records, so
   the app lists the run too. `flowbench doctor` puts the engine in place as well.
4. **Repos dressed before** carry an older copy of fb.sh. When the app resumes a run whose own
   worktree has one, it writes the entry point over it, marked `skip-worktree` so git never commits
   it (`adoptLegacyCopy`). The person's own checkout is never touched; the next dress replaces it.

`FLOWBENCH_HARNESS` is for one call: the engine unsets it after reading it, so the agents and
scripts it starts find their own harness.

## The orchestration text is the app's too

A run is pinned to the workflow definition it started with: the launch writes it to
`.work/runs/<id>/definition.json` (a restart of the same harness keeps it). A run started without
the app's dialog (MCP `start_run` on a dressed repo, `POST /runs`, a restart with nothing pinned)
takes the workflow dressed into the repo, `.flowbench/workflow.json` (the canonical source the
compiler emits as `payload/flowbench/workflow.json`), so the app walks it as well. A repo dressed
before that file existed has nothing to walk: the start is refused with a plain message, "dress it
again, then start the run" (`NEEDS_DRESS`), before anything is written. At every drive the app
compiles that definition with its own compiler (`packages/studio/src/runs/protocol.ts`) and gives
the run's own worktree the result: the agent files and the workflow's own skills, which carry the
workflow's words only. A repo dressed by an older FlowBench also holds protocol text the platform no
longer has (orchestrator skills, job files, launchers, a block in CLAUDE.md or AGENTS.md): it is
taken out of the run's worktree, so no agent of the run reads it. Only files the dressed harness has
are touched, each marked `skip-worktree`, so the run never commits the change. The workflow's own
files (manifest, scripts, rules) stay as dressed, since fb.sh checks them against the lock.

So how a run is walked (halts, loops, instance names) is the app's at every drive, whatever day the
repo was dressed, and no agent reads a word of it. A run started before pinning keeps its dressed
text; a definition this app cannot compile does too, with a notice in the transcript.

### The harness carries the workflow, never a protocol

The compiler emits the workflow and nothing about how it is run: agent files (role, rules, tools),
library skills, permissions, MCP servers, scripts, rules, artifacts, the manifest and
`.flowbench/workflow.json`. No orchestrator skill, no job files, no launchers, no "How you are run"
section, no block in CLAUDE.md or AGENTS.md. (A harness installed for use outside FlowBench may
carry a suggested way of working, a skill only a person loads (ADR-0068); the form a run dresses never
does.) Every word an agent reads is the workflow's (its agent
file and the step's brief, `packages/core/src/compile/brief.ts`) or the person's. Whether a step is
done, asks or is stuck comes from the session (its stop reason), the files it wrote and the checks
the engine runs, so this holds for any ACP harness. A run's agent processes also get only the tools
the workflow gives them: each agent's `runEnv` (`packages/studio/src/agents.ts`) shuts out what the
person's account would add, e.g. Claude Code's claude.ai connectors (`ENABLE_CLAUDEAI_MCP_SERVERS=false`). A run started in a terminal goes through the
same engine (`flowbench run <repo> <command>`, `packages/studio/src/runs/terminal.ts`).

The End step no longer assumes a hosting tool: it names the run branch, the branch it is meant for
and the description file, and leaves publishing to the person.

### Which harness runs a step

In the engine service each Library agent names its harness and the engine runs one ACP agent per
harness (ADR-0043, docs/docker.md "Codex and Pi"). What follows is the studio's own local path.

Every agent step is an ACP session of the agent chosen on Settings · Agent
(`packages/studio/src/agents.ts`, `step`), run as one agent of the workflow. Its definition is the
harness's own system prompt, never a message of ours:

| Agent | How it becomes the workflow's agent | Its harness files |
| --- | --- | --- |
| Claude Code | `_meta.claudeCode.options.agent`: `.claude/agents/<agent>.md`; its hooks are in `.claude/settings.json` as calls of `.flowbench/bin/claude-hook.mjs` (node), each run for the agent's calls and its subagents' (the hook input's `agent_type`; for a subagent, the session's agent as the runner's SessionStart hook recorded it). Frontmatter hooks of a project agent wait for a trust dialog no run accepts | the `claude` target |
| Codex | `codex-acp -c developer_instructions=<the agent's role>`, its folder trusted (`.codex/` rules load; Codex runs no hooks in a run, so an agent with hooks does not compile for it, T10) | the `codex` target (`.flowbench/agents/<agent>.md`) |
| Pi | pi-acp starts the harness's launcher for the agent (`PI_ACP_PI_COMMAND={cwd}/.pi/flowbench-agents/{agent}`): `pi -a --append-system-prompt <role file> --flowbench-agent=<agent>`; the guard gives the agent its tools and hooks by that flag | the `pi` target (`.flowbench/agents/<agent>.md`, `.pi/extensions/flowbench-guard.ts`, `.pi/flowbench-agents/<agent>`) |

A run whose workflow does not target the chosen agent is refused at launch; a step on a repo with no
role file for it halts with a plain message. Codex and Pi start through node (their npm entry), never
a shell, so the role reaches them as one argument. A step's needs (outside tools) reach Codex and
Claude Code as session MCP servers named after the need (`tracker`, so the agent's tools read
`mcp__tracker__…` whichever plugin the repo picked, and its tool list allows that pick only); Pi
takes no MCP servers, so such a step cannot run on it. Gemini CLI has no `step`: the Assistant only.

## The app walks the run (no orchestrator)

Every run is walked by the app itself (`packages/studio/src/runs/drive.ts`); the orchestrator agent
is retired. The record says so with `driver: 'engine'`.

1. **The run plan.** `runPlan(definition)` (`packages/core/src/compile/plan.ts`,
   format `flowbench.runplan/v1`) is how the run is walked, as data: per workflow its stages in
   order; per step its kind, brief, instance name, items, worktree, script/check command and
   verdicts, gate answers and their routes (go, loop with its budget and resets, halt), nested
   workflows and their copies, and the End's result. The app builds it from the pinned definition
   at every drive, so the protocol is the app's, never the repo's.
2. **The walk.** Stage by stage, steps of a stage at once. Every move is a run-state command
   (`step`, `wait`, `gate`, `attempt`, `reset-loop`, `next-path`, `gather`, `halt`, `put`,
   `abandon`, `state`…) answered in-process by `state.ts`, or an fb.sh call for what needs git or
   the harness lock (`run-start`, `preflight`, `check`, `script`, `commit`, `integrate`). The
   run folder keeps fb.sh's files and format, so every reader (Activity, derive, copies, continue on
   a new version, a terminal `fb.sh state`) works unchanged. Each move is a milestone line in the
   run's own voice ("Run").
3. **One session per agent step.** Each agent step (each item of a fanned-out step, each copy of a
   dispatched nested workflow) is its own ACP session, started as that agent
   (`_meta.claudeCode.options.agent`, with `settingSources: ['project']`), so its role, tools and
   model come from `.claude/agents/<name>.md` (rendered for the engine: its definition only). Its
   first message is its step's brief (below). It works in the run's worktree (or its step's own);
   the brief names run files by their absolute path in the main checkout, which is one of its
   readable folders.
4. **Talking to an agent goes straight to it.**
   - A turn that ends with a question and without its outputs puts the whole last message on the
     agent's own card (`lane` = its transcript). The answer goes into the same session, word for
     word; nothing relays it.
   - A message to an agent that is working reaches it mid-turn (ACP `_session/steering`), as typed.
     If the steer call fails after it may have been delivered, the app
     says "delivery not confirmed" and never sends it twice.
   - A message to an idle agent (the run waits on a gate, or it finished) is a turn on its own
     session; it does not answer a gate or move the run.
   - A message to "the run" goes to the one agent at work; with several, the person picks one.
5. **Waiting on the person.** Gates and questions pause only their branch. When every branch
   waits, the drive ends; an answer starts it again from fb.sh state.
6. **Halts.** A refusal, a turn or output limit, a harness error, an output check that still
   fails after two tries, an exhausted loop or a failed integrate halt the run on the step. Retry
   gives an exhausted loop a fresh budget, or sends the person's note as typed into the agent's
   session (no note: a fresh session from its brief).

## No words of our own

A run must not change what a workflow's agents are told (assaf, 2026-12-01): the platform adds no
tokens to an agent's calls, for any ACP harness. What reaches an agent:

- **Its definition**, as the workflow wrote it: the engine renders agent files with
  `CompileOptions.engine` (no "How you are run", no report protocol, no fb.sh).
- **Its brief**, the first message (`PlanAgent.brief`, `core/compile/brief.ts`): the step's task,
  the files it reads and writes (`Reads:` / `Writes:`), its done-when, step rules and skills, the
  item of a fanned-out step (`Item <n>: <line>`), repository values filled in. A repository
  setting its definition names (agent system text, rules, skills) is `{param:<name>}` in that file,
  and the worker puts the run's value there before the turn, kept out of the run's commits
  (`fills`, ADR-0041); nothing is added to the brief, and no file tells an agent to run `fb.sh`. A try a loop sent
  back also gets the brief's `again` for that loop (engine/1.11, QA P9). The compiler writes it from the plan:
  "This is try {attempt}: <step> sent this step back", what the loop's edge carries by its path for the try that
  sent it (`{back}`), and "Your outputs so far", each with the try of this run that last wrote it (`{wrote:<i>}`).
  The engine fills those two numbers and leaves out a line whose output no try of this run wrote. A gate's words,
  a check's output when it writes no report, and a Retry note follow as written. A check's report is named by
  its path and never pasted.
- **The person's words, as typed**: an answer, a message while it works, a Retry note.
- **A failed output check's own output**, as is, at most twice (`CHECK_TRIES`).

Nothing else: no session instructions, no steering frame, no nudges, no "Retry k/max" lines.

How a turn ended comes from the harness and the step's files:

| The turn | The engine |
| --- | --- |
| `end_turn`, every output written since the try began, every check passes | Done (a worktree's leftovers committed, the branch read from git) |
| `end_turn`, an output missing, the last message asks something | The message on the agent's card; the answer into its session |
| `end_turn`, an output missing, no question | A halt that states the turn's facts from the log, and only those: "<agent> ended its turn after 4 s with no tool calls and without writing write-out.md. Its reply: “…”" (a longer reply goes under the line). No cause is guessed and no harness is named (QA P12-1). The person retries, continues or stops |
| `end_turn`, a check fails | Its output back to the agent, twice at most, then a halt |
| `refusal`, `max_tokens`, `max_turn_requests`, an error | A halt with the reason |

The engine runs the checks that prove outputs (an artifact's validator, a rule's check) itself
after the turn, as `fb.sh script <run> <key>.<name> …`. A merge conflict halts for the person.
A step another agent step dispatches is started by the engine after that step.

**Copies of a nested workflow** (a dispatch connection runs a workflow block per item) are walked
by the engine like any workflow, at most `fanOut` at once (`copies`, `scoped` in drive.ts): no
runner agent. A copy keeps the keys and folders docs/runs-copies.md describes (`<wf>.<copy>.<step>`,
`copies/<copy>/`, `<outer>-<n>` for a copy a copy starts), so every reader works unchanged. Inside
a copy per item, the parent's item list holds only that item, and its agents get the item after
their brief (`Item <n>: <line>`), as an item step's do. When the copies are done, each copy's files
are merged into the block's outputs (`fb.sh gather`).

**The repo's CLAUDE.md and AGENTS.md** keep the person's text; in the run's worktree the harness
block between the FlowBench markers is rendered empty (skip-worktree), so an agent never reads the
terminal commands, `fb.sh` or the run folder in it.

Still to move: the dressed harness a terminal orchestrator reads (`flowbench run` in a terminal).

## Run state in TypeScript (`state.ts`)

`stateCall(whereOf(checkout), args, stdin)` answers fb.sh's state verbs (`STATE_VERBS`) with the
same files, the same output lines and the same exit codes (`fb.sh: <message>` on stderr, code 2).
Writes are atomic (a temp file, then rename) and every command of one run holds a per-run mutex
(`withRunLock`), so two agents' moves on one run never interleave. The run folder is the main
checkout's (`<repo>/.work/runs/<id>/`); a run's record names its repo, so no git call is needed.
`packages/studio/test/state.test.ts` runs every verb through both fb.sh and `state.ts` on twin
folders and compares output, exit code and files.

## Old runs

- Records and transcripts of runs the orchestrator walked read as before: the voice is named
  "Orchestrator", its `DISPATCH` and Agent lanes still read from log.md.
- An unfinished run of the orchestrator is adopted when the person answers, messages or resumes
  it: if it has its pinned definition the app walks it from its state (no step done again), with a
  notice line; without one it is refused (`OLD_RUN`): restart it once the repo is dressed again, or
  abandon it.

## Next

- Retire the root orchestration skill from the compiler (it is no longer read at run time).
