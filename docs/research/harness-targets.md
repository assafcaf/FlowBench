# Harness targets: one workflow, several coding agents

Research and design, 2026-11-29. Status: phases 0–2 built except the web UI (2.3); see §5 for
what was decided and §6 for what was verified against the real CLIs. Today FlowBench compiles a
workflow only into a Claude Code harness (`04-architecture.md` §4–6). This doc covers how to also
compile it for OpenAI Codex CLI, Pi and others, and how to dress one repo with several of them at
once. Sources are listed at the end ([n]). An item marked *verify* was not confirmed in the docs
and needs a live check before it is built on.

**Bottom line.**
- Most of a harness is already agent-neutral: job files, scripts, rules, artifacts, the manifest,
  `fb.sh` and run state. Only a thin layer is specific to each target: agent definitions, the entry
  command, permissions, hooks, MCP config and the instructions block.
- Several cross-tool standards now cover much of that thin layer:
  - `AGENTS.md`, read by Codex, Pi, OpenCode and Cursor. Claude Code reads it only when no
    CLAUDE.md applies.
  - Agent Skills (`SKILL.md` under `.agents/skills/`), read by Codex, Pi, Gemini, OpenCode and Cursor.
  - MCP.
- The hard difference is subagents. Claude, Codex, Gemini, OpenCode and Cursor have them, with
  different powers. Pi has none by design.
- Recommendation: add an **exec mode**, in which `fb.sh dispatch` launches each agent step as a
  headless CLI process (`codex exec`, `pi -p`, …) with that step's own role, model, tools and
  sandbox. The orchestrator prose then reads the same for every target. Claude keeps its native
  subagents.

## 1 · What each target offers (2026-11)

**Claude Code (today's target).**
- Agents: `.claude/agents/*.md` with frontmatter for model, tools, skills, hooks, isolation and
  maxTurns. Nesting goes up to 3 levels, and SendMessage reaches a running agent.
- Skills: `.claude/skills/`. Permissions: `.claude/settings.json` allow/ask/deny.
- Instructions: CLAUDE.md. It reads AGENTS.md only when no CLAUDE.md applies, or when the
  "Project instructions" setting asks for both. `@AGENTS.md` imports it [C1].
- Headless: `claude -p`.

**OpenAI Codex CLI.** The docs moved from developers.openai.com/codex to learn.chatgpt.com/docs.
- Instructions: `AGENTS.md`, concatenated from the git root down to the cwd, with
  `AGENTS.override.md` taking precedence and a 32 KiB cap (`project_doc_max_bytes`) [X1].
- Config: user `~/.codex/config.toml`; project `.codex/config.toml`, loaded only when the
  project is trusted [X2].
- Keys used here:
  - `model` and `model_reasoning_effort`.
  - `approval_policy`: `on-request` or `never`.
  - `sandbox_mode`: `read-only`, `workspace-write` or `danger-full-access`.
  - `[mcp_servers.<id>]` for MCP.
  - `[agents]` for subagent limits [X2].
- Custom prompts (`~/.codex/prompts`, `/prompts:name`) are deprecated and user-level only. Use
  skills instead [X3].
- Skills: `.agents/skills/` from the cwd up to the repo root, invoked as `$name` or `/skills`.
  `agents/openai.yaml` with `policy.allow_implicit_invocation: false` keeps a skill explicit-only [X4].
- Subagents are on by default [X5]:
  - One TOML file per agent in `.codex/agents/<name>.toml`, with `name`, `description`,
    `developer_instructions`, `model` and `model_reasoning_effort`.
  - There is **no per-agent tool list**; only `features.*` switches turn capabilities off.
  - Sandbox, approvals and MCP **cannot be set per agent**.
  - They are spawned by asking in natural language. No messaging between agents is documented.
- Command rules: `.codex/rules/*.rules`, written in Starlark as
  `prefix_rule(pattern=[…], decision="allow"|"prompt"|"forbidden")`. They load only in a trusted
  project, and when several rules match, `forbidden > prompt > allow` [X6].
- Permission profiles (beta): `[permissions.<name>.filesystem]` with read, write and deny globs [X7].
- Hooks: `.codex/hooks.json` (trusted, and reviewed once with `/hooks`) [X8]:
  - Events: `SessionStart`, `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop`,
    `SubagentStart`/`SubagentStop`, and more.
  - Exit 2 blocks.
  - `apply_patch` can be matched as `Edit` or `Write`.
- Headless [X9][X10]:
  - `codex exec`, with the prompt as an argument or from stdin (`-`).
  - `--json` JSONL events, `-o <file>` for the last message, `--output-schema`, `--ephemeral`.
  - `exec resume <id>|--last`.
  - Global flags `-m`, `-c key=value`, `-s`, `-a`, `-C`, `--add-dir`.

**Pi.** The right project is Mario Zechner's pi. Its repo moved from `badlogic/pi-mono` to
`github.com/earendil-works/pi`, and the npm package from `@mariozechner/pi-coding-agent`
(deprecated, last release 0.73.1) to `@earendil-works/pi-coding-agent` (1.7.0 now; 1.0 shipped
2026-10-01) [P1][P2]. Config dirs did not change.
- Instructions: `AGENTS.md` or `CLAUDE.md` from `~/.pi/agent/`, the parent directories and the
  cwd. `.pi/SYSTEM.md` replaces the system prompt and `APPEND_SYSTEM.md` appends to it [P3].
- Skills: `.pi/skills/` or `.agents/skills/` (cwd and parents), in Agent Skills format, invoked as
  `/skill:name` [P3].
- Prompt templates: `.pi/prompts/<name>.md` is `/name`. Frontmatter takes `description` and
  `argument-hint`; arguments are `$1`, `$@`/`$ARGUMENTS` and `${1:-default}` [P4].
- Extensions: TypeScript files in `.pi/extensions/*.ts` [P5].
  - `pi.on("tool_call")` can return `{block:true, reason}`.
  - `ctx.ui.confirm()` asks the user, and `ctx.hasUI` is false in print and JSON modes.
  - `registerCommand` and `registerTool` add commands and tools.
- No subagents and no permission prompts, by design [P3][P2].
- Settings: `~/.pi/agent/settings.json` and `.pi/settings.json`, merged key by key. Keys:
  `defaultProvider`, `defaultModel`, `defaultThinkingLevel`, `skills`, `prompts`, `extensions`,
  `packages` [P6].
- MCP (since 0.99): `.pi/mcp.json` with `mcpServers`, exposed as `codemode`, `deferred`, `direct`
  or `hidden` [P7].
- Project trust: everything under `.pi/` loads only in a trusted project. In non-interactive modes
  it is ignored unless `-a/--approve` is passed [P6][P8].
- Headless [P8]:
  - `-p`, `--mode json|rpc`, `--no-session`.
  - `--model provider/id[:thinking]`, `--thinking`.
  - `--tools read,bash,…` as an allowlist, `--exclude-tools`.
  - `--append-system-prompt <text|path>`, `--skill`, `-e <ext>`.
  - Piped stdin is prepended to the prompt.

**Gemini CLI.**
- Instructions: GEMINI.md.
- Settings: `.gemini/settings.json`.
- Commands: `.gemini/commands/<name>.toml` with `prompt`, `description` and `{{args}}`;
  subfolders become `/a:b` [G1].
- Skills: `.gemini/skills/` or `.agents/skills/` (`.agents` wins), activated by the
  `activate_skill` tool after a consent prompt [G2].
- Subagents: `.gemini/agents/*.md` with `name`, `description`, `tools`, `model`, `max_turns`,
  `timeout_mins` and `mcpServers`. Each is exposed as a tool of the same name, and a subagent
  **cannot call another subagent** [G3].
- Policies: TOML `[[rule]]` with `decision = "allow"|"deny"|"ask_user"`. Workspace
  `.gemini/policies` is **currently disabled**, so only user and admin policies count, and
  `ask_user` counts as deny when headless [G4].
- Headless: `gemini -p`, with JSON or JSONL output and exit codes 0, 1, 42 and 53 [G5].

**OpenCode.**
- Agents: `.opencode/agents/<name>.md` with `mode: primary|subagent|all`, `model: provider/model`,
  ordered `allow`/`ask`/`deny` permission rules and `steps`. Subagents start through the
  `subagent` tool [O1].
- Skills: `.opencode/skills/`, plus `.claude/skills/` and `.agents/skills/` for compatibility [O2].
- Commands: `.opencode/commands/*.md` with `agent`, `model`, `subtask` and `$ARGUMENTS`. That page
  is in the V1 docs, and current V2 docs changed the config shape (*verify*) [O3].
- Headless: `opencode run --agent --model --command --format json` [O4].

**Cursor CLI.**
- Subagents: `.cursor/agents/`. It also reads `.claude/agents/` and `.codex/agents/`, with
  `.cursor` taking precedence. Fields: `name`, `description`, `model`, `readonly`,
  `is_background` [U1].
- Skills: `.cursor/skills/` and `.agents/skills/`, plus `.claude/skills/` and `.codex/skills/` [U2].
- Permissions: `.cursor/cli.json` with allow and deny lists such as `Shell(cmd)`. There is no
  "ask" list [U3].
- Because it reads the other tools' folders, Cursor half-works on a Claude or Codex harness
  already, and it would load the same agent twice.

**Standards.**
- The Agentic AI Foundation (Linux Foundation, 2025-12) holds MCP and AGENTS.md [S1].
- Agent Skills joined it on 2026-10-27 [S2].
- `.agents/skills/` is the de-facto shared skills folder. Of the tools above, only Claude Code
  does not read it.

## 2 · Feature matrix

Paths are target-relative. "Shared" means the file is emitted once and every target uses it.
`fb` stands for `bash .flowbench/bin/fb.sh` (see §3.2 for the move out of `.claude/`).

| FlowBench concept | Claude Code | Codex CLI | Pi |
|---|---|---|---|
| Shared runtime | `.flowbench/{bin/fb.sh, manifest.json, jobs/, scripts/, rules/, artifacts/, files/, config.env}`, the same for all three targets | (same) | (same) |
| Agent (Library) | `.claude/agents/<a>.md` (native) | **exec**: `.flowbench/agents/<a>.md` (role, neutral) + launcher args; *optional native*: `.codex/agents/<a>.toml` (`developer_instructions`, `model`, `model_reasoning_effort`) | `.flowbench/agents/<a>.md` passed with `--append-system-prompt` |
| Agent step dispatch | Agent tool, name `<step>` | `fb dispatch` → `codex exec -m … -s … -a never -` | `fb dispatch` → `pi -a -p --no-session --model … --tools …` |
| ASK (`canAskHuman`) | SendMessage | `codex exec resume <id>` with the answer (fb.sh stores the session id) | resume the saved session (*verify* flag); else re-dispatch with the Q&A appended |
| Entry command (root Trigger) | `.claude/skills/<cmd>/SKILL.md`, `/cmd` | `.agents/skills/<cmd>/SKILL.md` + `agents/openai.yaml` (implicit off), `$cmd …`; headless `codex exec '$cmd …'` (*verify*) | `.pi/prompts/<cmd>.md`, `/cmd …` (`$ARGUMENTS`) |
| Orchestrator (per workflow) | `.claude/skills/<wf>-run/SKILL.md` (native prose) | `.agents/skills/<wf>-run/SKILL.md` (neutral prose, shared with Pi, Gemini, Cursor) | same file as Codex |
| Library skill | `.claude/skills/<s>/` | `.agents/skills/<s>/` (shared) | `.agents/skills/<s>/` (shared) |
| Rules | baked into the agent body + `.flowbench/rules/` | baked into the role file | same as Codex |
| Instructions block | `CLAUDE.md` md-block | `AGENTS.md` md-block (shared) | `AGENTS.md` md-block (shared) |
| Permissions allow/ask/deny | `.claude/settings.json` json-merge | `.codex/rules/flowbench.rules`: Bash(x) → `prefix_rule` allow/prompt/forbidden; Edit/Write path denies → advisory (fb.sh's lock-hash check still guards `.flowbench/`); per-step sandbox `-s read-only/workspace-write` | `.pi/extensions/flowbench-guard.ts`: `tool_call` blocks deny and asks via `ctx.ui.confirm`; in print mode ask = deny; per-step `--tools` allowlist |
| Hooks | agent frontmatter `hooks:` | `.codex/hooks.json` json-merge, project-wide; scoped to one agent by `FLOWBENCH_AGENT` (set by fb dispatch) | the guard extension maps `PreToolUse` → `tool_call`, `PostToolUse` → `tool_result` |
| MCP servers (future `library.mcpServers`) | `.mcp.json` json-merge | `.codex/config.toml` `[mcp_servers.*]`, toml-block | `.pi/mcp.json` json-merge |
| Model | `sonnet`/`opus`/`haiku`/`claude-…` | `gpt-…` via the target alias map; `effort` → `model_reasoning_effort` | `provider/id`; `effort` → `--thinking` |
| Tools list | frontmatter `tools` | not per agent; `workspace: readonly` → `-s read-only` | `Read→read, Edit→edit, Write→write, Bash→bash, Grep→grep, Glob→find, LS→ls`; others dropped (W) |
| `workspace: worktree` | `isolation: worktree` | fb dispatch makes the worktree, runs `-C <wt>` | fb dispatch makes the worktree, runs with cwd `<wt>` |
| `memory` | frontmatter | none (W) | none (W) |
| Loops, gates, checks, scripts | prose + fb.sh (unchanged) | same | same |
| Dispatch depth | 3 (F10) | exec: any (an agent can call `fb dispatch`); native: *verify* | exec: any |
| Preflight | settings literal match | rules file + lock hash; warns if the project is not trusted | extension present; reminds that headless runs need `-a` |

Other targets, in brief:

| Concept | Gemini CLI | OpenCode | Cursor CLI |
|---|---|---|---|
| Agent | exec, or native `.gemini/agents/<a>.md` (no nesting) | native `.opencode/agents/<a>.md` `mode: subagent`, or exec `opencode run --agent` | reads `.claude/agents` already; `.cursor/agents/<a>.md` |
| Entry | `.gemini/commands/<cmd>.toml` (`{{args}}`) | `.opencode/commands/<cmd>.md` | `.agents/skills/<cmd>` with `disable-model-invocation` |
| Orchestrator, skills | `.agents/skills/` (shared) | `.agents/skills/` (shared; it also reads `.claude/skills`, so names repeat) | `.agents/skills/` (same duplicate caveat) |
| Instructions | `GEMINI.md` md-block | `AGENTS.md` (shared) | `AGENTS.md` (shared) |
| Permissions | **degrades**: workspace policies are disabled, so prose only plus `--approval-mode` per step | `opencode.json` `permission` json-merge (allow/ask/deny with globs) | `.cursor/cli.json` allow/deny (ask → left to the default prompt) |
| Headless | `gemini -p -m … --output-format json` | `opencode run --format json` | `cursor-agent -p` (*verify*) |

What degrades, in one line per target:
- **Codex:** no per-agent tool list (sandbox only), no messages between agents, path write-denies
  are advisory, project config needs trust.
- **Pi:** no native subagents (exec mode covers this), no permissions without our extension,
  `.pi/` resources need `-a` when headless, no memory.
- **Gemini:** no repo-level permission enforcement.
- **OpenCode and Cursor:** duplicate skills or agents when `.claude/` is also dressed.

## 3 · Recommended design

### 3.1 Target adapters in core compile

```ts
// packages/core/src/compile/targets/types.ts
type TargetId = 'claude' | 'codex' | 'pi' | 'gemini' | 'opencode';
interface TargetAdapter {
  id: TargetId;
  orchestration: 'native' | 'exec';
  /** Emit this target's files from the neutral model; paths under payload/<id>/ or shared roots. */
  emit(m: Model, ctx: TargetCtx): FileEntry[];
  /** Diagnostics for features this target cannot carry (T-rules, §3.5). */
  check(m: Model): Diagnostic[];
  /** Launcher script for exec mode: .flowbench/targets/<id>/launch.sh. */
  launcher?(m: Model): FileEntry;
  mapModel(a: AgentDef): string | undefined;
  mapTools(a: AgentDef): { tools?: string[]; dropped: string[] };
  builtins: { agents: string[]; commands: string[] };   // F4 per target
}
```

`compile(file, {kit, targets?})` emits in this order:
1. **Shared parts, once:** `.flowbench/` (jobs, scripts, rules, artifacts, files, the neutral
   role files `.flowbench/agents/<a>.md`, the manifest with a new `targets` section, and `fb.sh`
   from the kit), `.agents/skills/` (library skills and, when an `.agents`-family target is on,
   the neutral orchestrators and entries), the `AGENTS.md` block, `.gitignore` lines and
   `config.env`.
2. **Each selected adapter's `emit`.**

Job files are already neutral. Only the dispatch verb in the orchestrator differs, so the
orchestrator emitter takes a `Dispatcher` strategy:
- `native-claude`: today's "Agent tool, name `x`" prose.
- `exec`: "run `fb dispatch $RUN <key> <agent> <job>` and act on the REPORT line it prints".

The Claude adapter is today's code moved behind the interface, so the golden output is unchanged
apart from the `.flowbench/` move.

**Selecting targets.**
- The workflow gets `harness.targets?: TargetConfig[]` (default `[{id:'claude'}]`).
- The CLI gets `--target claude,codex`, which overrides the workflow's list for `compile`, `dress`
  and `diff`.
- The lock records the set.

`TargetConfig` is `{id, orchestration?, models?: Record<alias,string>, effort?: Record<Effort,string>}`.
The `models` map translates the existing Claude aliases per target, for example
`{codex: {sonnet: 'gpt-5.5', opus: 'gpt-5.5-pro'}}`, so most workflows set models once per target,
not once per agent.

**Schema changes** (additive, `flowbench.workflow/v1` stays):
- `HarnessMeta.targets` (above).
- `AgentDef.models?: Partial<Record<TargetId, string>>` overrides per target. Lookup order:
  `models[t]`, then the target's alias map applied to `model`, then the target's default. When
  only the default is left, a W diagnostic says so.
- `AgentDef.runtime?: TargetId` (phase 3): run this agent's steps on another CLI than the
  orchestrator's, for example a Claude orchestrator with a Codex reviewer.
- Later: `library.mcpServers[]` (`name, command, args, env, url`), emitted per target.
- F14 becomes per target: `claude-…` ids only for Claude, and free strings with a known-prefix
  warning for the others.

### 3.2 fb.sh becomes agent-neutral

1. **Move the runtime to `.flowbench/`** and the lock to `.flowbench/lock.json`. `.claude/` then
   holds only Claude's files.
   - fb.sh already derives its paths from `FB_SELF`; the literal `.claude/flowbench` strings in
     messages, `same_harness` and preflight become `$FB_REL`.
   - Kit 0.4. `planDress` upgrades a legacy lock at `.claude/flowbench.lock.json`: it moves the
     files and deletes the old ones by the usual rules.
2. **New `fb.sh dispatch <run> <key> <agent> <job> [--each <items> --max <n>] [--answer "<text>"]`**:
   - Marks the step `start`.
   - Builds the prompt (`Run <run>. Job: <job>`, plus the Retry line when `state` has one).
   - Runs `.flowbench/targets/<t>/launch.sh <agent> <prompt-file> <out-dir>` in its own process
     group, with the timeout taken from the agent's limits.
   - Exports `FLOWBENCH_RUN`, `FLOWBENCH_STEP` and `FLOWBENCH_AGENT`, so hooks and the guard
     extension know which step is running.
   - Keeps the transcript in `.work/runs/<run>/sessions/<key>[.<n>].jsonl` and the session id
     beside it.
   - Prints the last `REPORT …` line of the final message. When there is none, it prints
     `REPORT <key> BLOCKED no REPORT line`.
   - `--each` runs one instance per item, at most `--max` at once, and prints one REPORT per
     instance.
   - `--answer` resumes the stored session for ASK.
   - `workspace: worktree`: dispatch creates `git worktree add .work/wt/<run>/<key>` on branch
     `flowbench/<run>-<key>` and runs the launcher there. The existing `put`, `path` and
     `integrate` commands are unchanged.
3. **Launchers are compiled, not part of the kit.** Each target owns one small bash file holding
   the agent table (role file, model, tools, sandbox), so fb.sh holds no knowledge of any agent CLI:
   - `codex`: `codex exec -m "$M" -c model_reasoning_effort="$E" -s "$SANDBOX" -a never --json -o "$OUT/last.md" - < <(cat "$ROLE" "$PROMPT")`
   - `pi`: `pi -a -p --no-session --mode json --model "$M" --thinking "$E" --tools "$T" --append-system-prompt "$ROLE" "$(cat "$PROMPT")"`
   - `claude` (exec mode, optional): `claude -p --agent <a>` (*verify* the flag); the default
     stays native.
4. **`preflight` checks each target in the lock:**
   - its launcher and permission files are present and their lock hashes match;
   - the CLI is on PATH (`codex --version`, `pi --version`), as a WARN;
   - a WARN reminds the user to trust the project for Codex and Pi. FlowBench never writes user
     config.

Gates stay in the interactive session: the orchestrator asks in chat on every target. A fully
headless top-level run halts at a gate, and running the entry command again resumes it.

### 3.3 Dress, undress and lock with several targets

- **One harness, several targets, one lock.**
  - `DressLock` gains `targets: TargetId[]`, and each managed file records its `owner`
    (`shared` or a target id).
  - `settings` and `claudeMd` become a list `merges: [{path, policy, added|block}]`, so each
    target's config merge is undone separately.
  - Changing the target set is an upgrade: a dropped target's files fall out of the new tree and
    are deleted by the existing rules (an edited file is kept and reported).
- **Instruction files.** Use md-blocks with the same markers:
  - `AGENTS.md` (shared, neutral: commands per target, run state, preflight).
  - `CLAUDE.md` when Claude is a target. It holds its own short copy, not an `@AGENTS.md` import,
    because an import would also pull the user's Codex-only AGENTS.md text into Claude.
  - `GEMINI.md` for Gemini.
- **Config merges by format:**
  - `json-merge` is unchanged and is reused for `.codex/hooks.json`, `.pi/mcp.json`,
    `opencode.json` and `.cursor/cli.json`.
  - New policy `toml-block` for `.codex/config.toml`: a `# flowbench:begin <name>` …
    `# flowbench:end` block appended at the end, holding whole tables only (`[mcp_servers.x]`).
    After merging, the planner parses the result (smol-toml) and blocks on a duplicate table or
    key.
  - Prefer files FlowBench owns outright over merges: `.codex/rules/flowbench.rules`,
    `.codex/agents/*.toml`, `.pi/extensions/flowbench-guard.ts`.
- **Ownership collisions.** These are the generalised F3 rule, found at compile time:
  - Shared roots: `.agents/skills/<name>` is written once. Two targets that want different
    content at the same path are a compiler bug, caught by a test.
  - Duplicate loading: OpenCode and Cursor read `.claude/skills` and `.agents/skills`, and Cursor
    also reads `.claude/agents`. When Claude and one of these are both targets, the library
    skills go only in `.agents/skills`, and the Claude adapter writes stubs (*verify* that Claude
    follows them) or full copies under the same name. A W diagnostic names the overlap.
  - A foreign file at any of these paths is a dress conflict, as today.
- **Undress** reverses each merge from the lock, then the shared parts.

### 3.4 Validation rules per target (new T rules)

| Id | Rule | Severity |
|---|---|---|
| T1 | `targets` names a known target, without repeats; `runtime` names a target in `targets` | error |
| T2 | An agent has no model for target t, so the CLI default is used | W |
| T3 | A tool name has no mapping on t (e.g. `WebFetch` on Pi) and is dropped | W |
| T4 | A permission rule cannot be enforced on t (Edit/Write path rules on Codex, anything on Gemini) and is advisory there | W |
| T5 | A feature is not supported on t: `memory` (Codex, Pi), agent `hooks` events without a mapping, `effort` on Gemini | W |
| T6 | Native orchestration asked where it cannot work: Pi (no subagents), Gemini with dispatch depth > 1 | error |
| T7 | An emitted name shadows a built-in of t (Codex agents `default`, `worker`, `explorer`; built-in slash commands) | W (F4 per target) |
| T8 | Two targets write different bytes to one shared path, or a target dir is also read by another target (OpenCode or Cursor with Claude) | error / W |

### 3.5 Web editor

- **Workflow settings: Targets.** Chips to tick targets, each target's model alias table and its
  orchestration mode (read-only "exec" for Pi).
- **Agent inspector.** One "Model on <target>" row per enabled target, showing the resolved value
  and where it came from (agent, alias map or CLI default).
- **Compile preview.** A target switcher (All · Claude · Codex · Pi). The tree is grouped into
  **Shared** and **<target>** sections, the origins gutter is unchanged, and a "Degrades on
  <target>" panel lists that target's T-rule findings with links to the block. The dress plan
  groups its steps by owner the same way.
- **Validate drawer.** Filters by target, and the status pill counts all targets.

## 4 · Phased plan

**Which targets first.**
1. **Codex**: largest user base after Claude, a solid `codex exec`, and AGENTS.md and skills
   carry most of it.
2. **Pi**: forces the exec-mode design, because it has no subagents and no permissions. It is
   also the cleanest proof that FlowBench is agent-neutral.
3. Gemini and OpenCode.
4. Cursor last: it already reads the Claude files, so ship a compatibility note first.

| # | Task (one implementation agent each) | Size | Tests |
|---|---|---|---|
| 0.1 | `TargetAdapter` interface; move today's emitters into `targets/claude/`; `Dispatcher` strategy in skills.ts | M | golden unchanged byte for byte |
| 0.2 | Schema: `harness.targets`, `AgentDef.models`, `runtime`; zod + JSON Schema; CLI `--target` | S | schema tests, parse fixtures |
| 1.1 | Kit 0.4: runtime and lock at `.flowbench/`; legacy-lock upgrade in planDress | M | e2e: dress v0.3 repo, then upgrade → files moved, undress = identity |
| 1.2 | `fb.sh dispatch` (+ `--each/--max`, `--answer`, timeout, worktree, sessions dir, REPORT extraction) | L | kit tests with stub `codex` and `pi` on PATH: DONE, BLOCKED, missing REPORT, fan-out of 3 with max 2, timeout 124, ASK resume |
| 1.3 | Shared emitters: `.flowbench/agents/<a>.md` roles, `.agents/skills` orchestrator (exec prose) + entries, `AGENTS.md` block | M | golden-shared |
| 1.4 | Codex adapter: launcher, `openai.yaml`, `.codex/rules/flowbench.rules`, `.codex/hooks.json`, model and effort map, T2–T7 | M | `fixtures/pad-like/golden/codex/`; rules file passes `codex execpolicy check` when installed |
| 1.5 | Dress: `owner` per file, `merges[]` list in the lock, target-set change as upgrade | M | unit per row; e2e two targets (below) |
| 2.1 | Pi adapter: `.pi/prompts/<cmd>.md`, launcher, tool map, `flowbench-guard.ts` extension (allow/ask/deny, hooks) | M | golden pi; the extension type-checks against the pi package; guard unit test with a fake `pi` API |
| 2.2 | Preflight per target + `doctor` CLI check | S | kit tests |
| 2.3 | Web: Targets settings, per-target model rows, preview switcher, Degrades panel | M | Playwright: switch target, file list, screenshot 1440/768 |
| 3.1 | `toml-block` policy + `library.mcpServers` → `.mcp.json`, `.codex/config.toml`, `.pi/mcp.json` | M | round-trip tests, duplicate-table blocker |
| 3.2 | Gemini and OpenCode adapters; native mode for Codex/OpenCode as opt-in | L | goldens |
| 3.3 | `AgentDef.runtime` (cross-target steps) | M | e2e with stub CLIs |

**Golden trees.** Keep `fixtures/pad-like/golden/`, compiled for `targets: [claude]` (the tree
changes once, for the `.flowbench/` move). Add `golden-multi/`, compiled with
`targets: [claude, codex, pi]`. A test checks that every shared file in `golden-multi` is
byte-identical to the one-target goldens, which proves "emitted once".

**End-to-end dress with two targets.**
1. Start from a temp git repo that has its own `CLAUDE.md`, `AGENTS.md`, `.claude/settings.json`
   and a `.codex/config.toml`.
2. Dress with claude and codex. Assert:
   - both md-blocks are in place and the user text is unchanged;
   - the settings and toml merges are made;
   - the lock lists `targets` and the owners;
   - preflight prints `PREFLIGHT OK`.
3. Commit, then re-dress: nothing changes.
4. Dress again with claude only: the Codex files are removed and the user's `config.toml` is
   back to its original bytes.
5. Undress: the repo equals the commit before the first dress.
6. Run the same flow with stub CLIs: `fb.sh dispatch` on each target ends a two-step run to
   `done`.

**Live smoke (manual, `docs/smoke/`).** One real run each of `codex` → `$ship …` and
`pi -a` → `/ship …` on the demo repo.

## 5 · Decisions

**Decided 2026-11-29** (assaf):
1. The runtime and lock move from `.claude/flowbench/` to `.flowbench/` (kit 0.4), with a
   migration: a repo dressed by kit 0.3 upgrades on its next dress and undresses clean.
2. Non-Claude targets use exec mode: `fb.sh dispatch` launches each agent step headless through
   the target's launcher. Claude keeps native subagents. Asking for another orchestration is T6.
3. Models: a per-target alias map (`harness.targets[].models`, `effort`) plus an optional per-agent
   override (`AgentDef.models[<target>]`). On Pi a Claude alias with no mapping is passed as a model
   pattern; on Codex it falls back to the CLI default with T2.
4. Cross-target steps (`AgentDef.runtime`) are out of scope.
5. A permission a target cannot enforce is a warning (T4), not an error.
6. The orchestrator stays an interactive session; there is no headless `flowbench run`.

**Decided while building** (2026-11-29, the implementation):
- Target rules are T1–T7 as in §3.4 (T8 is a test, not a rule: the golden "emitted once" check).
  F4 (Claude built-in names) runs only when Claude is a target.
- Codex agents all run in the `workspace-write` sandbox with `.work/runs` and the git dir added as
  writable roots, because every agent writes run files (`fb.sh log`, `put`) and worktree agents
  commit. `workspace: readonly` is therefore advisory on Codex (T4), not `-s read-only`.
- Codex has no system-prompt flag in `codex exec`; the role goes first in the prompt on stdin.
- The Pi guard blocks deny rules and asks for ask rules (blocking them when there is no UI, as in
  `pi -p`); a command no rule names runs, as Pi always does. Edit/Write/Read path rules are
  matched by glob, so the harness's own `Edit(.flowbench/**)` deny holds on Pi.
- Job files stay Claude-worded and shared; the exec role's "How you are run" maps "Agent tool",
  "Skill tool" and "SendMessage" onto `fb.sh dispatch`, a SKILL.md read and `fb.sh post`.
- In exec mode the steps of one stage run one after another; `--each` fans out with `--max`.
- The AGENTS.md block is the same bytes for every set of exec targets (it names both `$cmd` and
  `/cmd`), so it is emitted once.
- Lock v2 keeps `gitignore`; `settings` and `claudeMd` become entries of `merges[]` (a v1 lock is
  read as v2). The Codex `toml-block` policy (§3.3) is not needed yet: nothing is merged into
  `.codex/config.toml`, so a user's own file is never touched.

## 6 · Verified against the CLIs (2026-11-29, codex-cli 0.172.0, pi 1.7.0)

Both CLIs were installed in the build container; neither could reach a model (no credentials),
so a full agent turn was not run. Checked live:
- `codex exec --json -o <file> -c approval_policy="never" -c sandbox_mode=… -c
  sandbox_workspace_write.writable_roots=[…] -m … -` parses; the first JSONL event is
  `{"type":"thread.started","thread_id":…}` (the session id `--answer` uses);
  `codex exec resume <id> -` takes the answer on stdin. `-a` is not an `exec` flag (the doc's
  `-a never` is `-c approval_policy="never"`). `--trust` exists but writes user config, so it is
  not used.
- `.codex/rules/flowbench.rules` passes `codex execpolicy check` (a test runs it when codex is
  installed); `forbidden` / `allow` decisions come back as expected.
- `agents/openai.yaml` with `policy: allow_implicit_invocation: false` is the format Codex's own
  bundled skills use.
- Pi: `-a -p --session-dir --session-id --append-system-prompt <file> --model --thinking --tools`
  parse; with `-a` the project's `.pi/extensions/flowbench-guard.ts` loads, without it (`-na`) it
  does not. The guard type-checks against `@earendil-works/pi-coding-agent` 1.7.0.

Not verified, kept behind the launchers (`.flowbench/targets/<t>/launch.sh`, the only place that
knows a CLI's flags):
- That a Codex model follows the role-first stdin prompt and the `$ship` skill, and that
  `codex exec '$ship …'` starts a skill headless (not used: the orchestrator is interactive).
- That `.codex/hooks.json` hooks see `FLOWBENCH_AGENT` from the `codex exec` environment.
- That the interactive Codex orchestrator lets `fb.sh dispatch` start `codex exec` with network
  access (a sandboxed command has none); preflight warns about it.
- That Pi resumes a step's session by `--session-id` with an answer prompt in print mode.

The rest of this doc is the proposal as written before the build. Superseded items: the open
questions below, `-a never` for Codex, `-s read-only` for read-only agents, `--no-session` for Pi.

## Open decisions as proposed (answered above)

1. **Move the runtime from `.claude/flowbench/` to `.flowbench/`.** Recommended: one layout, with
   a migration. The alternative keeps `.claude/` for Claude-only harnesses, at the cost of two
   layouts to test.
2. **Default orchestration for non-Claude targets.** Exec mode (fb.sh launches each step
   headless) is recommended: per-step model and sandbox, one neutral orchestrator, Pi works. The
   alternative is native subagents per target, which gives warmer context but uneven powers and
   no tool limits on Codex.
3. **How models are named per target.** A target alias map plus a per-agent override is
   recommended. The alternative is per-agent only.
4. **Cross-target steps (`runtime`)** in scope for this round or later.
5. **Tolerated degradations.** Should a permission that cannot be enforced (T4) be a warning or
   an error for a team harness? Gemini has no repo-level enforcement today.
6. **Where the orchestrator runs.** It could always be an interactive session, or there could
   also be a headless `flowbench run` that drives the orchestrator (closer to the roadmap's thin
   runtime).

## Sources

- [C1] Claude Code memory, AGENTS.md handling: <https://code.claude.com/docs/en/memory>
- [X1] Codex AGENTS.md: <https://learn.chatgpt.com/docs/agent-configuration/agents-md.md>
- [X2] Codex config reference: <https://learn.chatgpt.com/docs/config-file/config-reference.md>
- [X3] Codex custom prompts (deprecated): <https://learn.chatgpt.com/docs/custom-prompts.md>
- [X4] Codex skills: <https://learn.chatgpt.com/docs/build-skills.md>
- [X5] Codex subagents: <https://learn.chatgpt.com/docs/agent-configuration/subagents.md>
- [X6] Codex rules: <https://learn.chatgpt.com/docs/agent-configuration/rules.md>
- [X7] Codex permission profiles: <https://learn.chatgpt.com/docs/permissions.md>
- [X8] Codex hooks: <https://learn.chatgpt.com/docs/hooks.md>
- [X9] Codex non-interactive mode: <https://learn.chatgpt.com/docs/non-interactive-mode.md>
- [X10] Codex CLI reference: <https://learn.chatgpt.com/docs/cli/reference>
- [P1] Pi has a new home: <https://pi.dev/news/2026/5/7/pi-has-a-new-home>
- [P2] Pi 1.0 overview: <https://www.eesel.ai/blog/pi-coding-agent>
- [P3] Pi README 0.83.0: <https://unpkg.com/@earendil-works/pi-coding-agent@0.83.0/README.md>
- [P4] Pi prompt templates: <https://unpkg.com/@earendil-works/pi-coding-agent@0.83.0/docs/prompt-templates.md>
- [P5] Pi extensions: <https://unpkg.com/@earendil-works/pi-coding-agent@0.83.0/docs/extensions.md>
- [P6] Pi settings: <https://unpkg.com/@earendil-works/pi-coding-agent@0.83.0/docs/settings.md>
- [P7] Pi MCP (1.7.0): <https://unpkg.com/@earendil-works/pi-coding-agent@1.7.0/docs/mcp.md>
- [P8] Pi CLI (1.7.0): <https://unpkg.com/@earendil-works/pi-coding-agent@1.7.0/docs/cli.md>
- [G1] Gemini custom commands: <https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/custom-commands.md>
- [G2] Gemini skills: <https://geminicli.com/docs/cli/skills/>
- [G3] Gemini subagents: <https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/core/subagents.md>
- [G4] Gemini policy engine: <https://geminicli.com/docs/reference/policy-engine.md>
- [G5] Gemini headless: <https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/headless.md>
- [O1] OpenCode agents: <https://opencode.ai/docs/agents/>
- [O2] OpenCode skills: <https://opencode.ai/docs/skills.md>
- [O3] OpenCode commands (V1 docs): <https://opencode.ai/v1/docs/commands/>
- [O4] OpenCode CLI (V1 docs): <https://opencode.ai/v1/docs/cli/>
- [U1] Cursor subagents: <https://cursor.com/docs/subagents>
- [U2] Cursor skills: <https://cursor.com/docs/skills>
- [U3] Cursor CLI configuration: <https://cursor.com/docs/cli/reference/configuration>
- [S1] Agentic AI Foundation: <https://www.linuxfoundation.org/press/linux-foundation-announces-the-formation-of-the-agentic-ai-foundation>
- [S2] Agent Skills joins the Linux Foundation: <https://winbuzzer.com/2026/10/27/anthropics-ai-workflow-standard-joins-the-linux-foundation-xcxwbn/>
