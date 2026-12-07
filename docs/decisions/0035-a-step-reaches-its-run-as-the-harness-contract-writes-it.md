# ADR-0035: A step reaches its run as the harness contract writes it

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** the coordinator, on assaf's standing delegation (2026-12-02), after a real run of a dressed harness on the engine in Docker halted at its first Build script. It meets the core principles: the engine runs exactly what the workflow defines (a script's arguments are no longer rewritten), the same rule holds for every workflow and nothing in it is tuned to one, and it adds no words of the platform's own to any agent call. Confirmed by the independent reviewer, 2026-12-03.
- **Supersedes:** the part of ADR-0022 that rewrote run paths in a script's arguments.
- **Superseded in part by:** ADR-0041 (agents no longer read repository values with `fb.sh config`; only scripts do).

## Context

A compiled harness and the scripts people write for it rely on a contract the compiler and the authoring reference promise (`skills/flowbench-author/reference.md`, `docs/fb-sh-contract.md`):

- an artifact's path is `.work/runs/{run}/…`, and a script gets it as an argument (`{{in.x}}`, `{{out.x}}`);
- a script or an agent reads a repository value with `bash .flowbench/bin/fb.sh config <name>` (the compiler writes that line into agent definitions itself), and a script may ask for the default branch, a run file's path, or write a run file with `fb.sh default-branch`, `fb.sh path <run> <rel>` and `fb.sh put <run> <rel>`;
- the run's facts (its branch and base) are in `run.env` in the run's folder.

ADR-0022 moved a run's files out of every checkout, into the engine's own `<data>/runs/<run>/files`, and rewrote run paths in prompts and script arguments to a path relative to where the step works (`../files/x`). A script that checks its argument is a run path (`case "$1" in *.work/runs/*/*)`) then refused every call, so every Build script of a real harness halted. And `.flowbench/bin/fb.sh` hands its calls to `<main checkout>/.work/engine/fb.sh`, which no engine run put in place: the clone's `.work/engine/` is the person's folder, and the run checkout had none.

Both are contract mismatches between what the compiler emits and what the engine provides, so they are the platform's to fix, never the workflow's.

## Decision

1. **A script's and a check's arguments are passed exactly as the plan gives them.** The engine rewrites nothing.
2. **`.work/runs/<run>/` names the run's own files from every folder a step works in.** The engine puts a link `.work/runs/<run>` → `<data>/runs/<run>/files` in the run checkout and in each worktree it makes (a junction on Windows, which needs no rights; a symbolic link elsewhere). The files stay where ADR-0022 put them. A commit the engine makes never takes `.work/` (it is reset out of the index after `git add -A`), so the link never enters the run branch, also in a repository that does not ignore `.work/`.
3. **The run kit.** The engine writes a small platform script to `<run checkout>/.work/engine/fb.sh` and gives every script and agent process of the run `FLOWBENCH_ROOT` (the run checkout) and `FLOWBENCH_RUN` (the run id). The dressed entry point already prefers `FLOWBENCH_ROOT` over the clone, so `bash .flowbench/bin/fb.sh …` reaches the kit from the checkout and from any worktree. The kit answers only what a step's own code may ask of its run: `config`, `default-branch`, `path`, `put`. Anything else (`step`, `gate`, `check`, `attempt`, …) is refused with exit 2 and a sentence saying the engine does it: in an engine run the engine starts steps, records answers and keeps loops. `path` and `put` refuse another run and any path outside the run.
4. **`run.env`** in the run's files holds `run`, `repo`, `branch`, `base` and `base_commit`, one `key=value` per line, written before the run's first effect. As the harness contract says (`docs/fb-sh-contract.md`), `base` is the **branch** the run started from, its name, so a script compares it with a branch name. When the run started on no branch (a detached HEAD, or a run that continues another and keeps that run's base commit), `base` is the commit id. `base_commit` (2026-12-04) is always the full commit id the run is pinned to. The engine pins every run to a commit, so before `base_commit` existed it wrote the id into `base`, and every script written to the contract that compared `base` with the target branch refused to merge.
5. (Superseded by ADR-0038: prompts are passed as written too.) Agent prompts keep ADR-0022's relative run paths: the agent is told the file by a path relative to where it works, which needs no link and no absolute path. Either path names the same file.

## Consequences

- A dressed harness's scripts run unchanged on the engine; a regression e2e (`tests/e2e/engine-run.test.ts`) dresses a repository, publishes the workflow through the Registry, runs it through the Gateway and the engine with an agent process, and passes Build.
- The person's clone still gains nothing but the run's branch refs: the kit and the links live in the engine's run folder.
- `fb.sh feedback` is refused in an engine run: the engine gives a retried step its feedback in its prompt (docs/engine-spec.md). The authoring reference says so.
- Removing a run folder removes the links with it; they never point anywhere but that run's own files.

## Alternatives considered

- **Keep rewriting and ask authors to accept `../files/x`**: it breaks every harness written to the documented contract, and it is the platform changing what the workflow passes.
- **Run files back inside the checkout (`<checkout>/.work/runs/<run>/`)**: works from the checkout, not from a worktree, and moves files of runs already on disk.
- **Install the old bash engine as the kit**: it would answer `step`, `gate` and the rest by writing state no one reads, so a script calling them would seem to work and do nothing.

## Amendment 1 (2026-12-07): the kit finds its run by where it sits (QA P15-5)

Decision 3 gave every script and agent process `FLOWBENCH_ROOT` and `FLOWBENCH_RUN`. Those are platform plumbing, and they leaked into the workflow's processes: a repository whose own tests read those names (FlowBench itself) behaved as if inside a run, and lost tries to it. No engine variable reaches a process the workflow defines (agents, scripts, checks, test commands). One function, `workflowEnv`, makes each such environment and drops every `FLOWBENCH_*` name, with no exception. Pi's harness has a launcher per agent (`.pi/flowbench-agents/<agent>`) that pi-acp runs as `PI_ACP_PI_COMMAND` and that passes trust, the role file and `--flowbench-agent` on Pi's own command line. Codex compiles no hooks, which were the only thing that read `FLOWBENCH_AGENT`: it runs none in an engine run, so an agent with hooks does not compile for it (T10, AC25; QA P15-5 part 2). Instead, the engine puts the kit at `.work/engine/fb.sh` of the run checkout and of every worktree of the run, with `run.env` (`run=<id>`, `root=<run checkout>`) beside it. The dressed entry point uses the kit of the folder it sits in, and the kit reads its run and run checkout from that file beside itself, so `path` answers the run checkout's path from every folder.

Part 3 (tech lead): whether a harness runs hooks in a run is proven per harness, not assumed (`HOOKS_HEADLESS`, `tests/docker/harnesses.ts`). The proof found Claude Code's compiled hooks never ran: frontmatter hooks of a project agent wait for the folder's trust dialog. They are compiled into `.claude/settings.json` as calls of the platform's runner `.flowbench/bin/claude-hook.mjs`, which parses each hook input, runs an agent's hook for its own calls and its subagents' (the session's agent recorded by session id at SessionStart), and lets other agents' calls through. What they are for, written down so nobody reads more into them: hooks run as the agent's own user and hold the workflow's rules against mistakes; they are no boundary against an agent that sets out to defeat them. Permissions, the container and the run's own clone are the boundaries (AC25).

