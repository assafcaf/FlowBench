# 01 · Goal

## The goal (assaf, 2026-11-29, restated)

A working app, not the full FlowBench platform. A user **defines a workflow** (blocks, connections,
Library entities) and **compiles** it into a **harness project** shaped like
[assafcaf/pad](https://github.com/assafcaf/pad): a repo whose `payload/` becomes a target's
`.claude/`, with an installer, a lock and a runtime kit. The user then **dresses** other repositories
with that harness, so Claude Code executes the workflow there. PAD's own workflow content does not
matter; PAD is the example of the generic *shell* (`docs/research/pad-target-shape.md` §6–7).
For this version the strict model rules (compiler agnostic to project, everything resolved
dynamically) are relaxed: values may be resolved at compile time and baked in.

## Gaps in the description, and how we close them

| # | Gap | Decision |
|---|---|---|
| G1 | What file is "a workflow"? | **Decision:** one self-contained JSON file, `flowbench.workflow/v1` (`packages/schema/src/types.ts`): harness meta, params, the Library (agents, skills, rules, artifact types, scripts) and every workflow (root + nested by id). It is copied into the harness as `harness.json`. |
| G2 | Where does the Library live? | **Decision:** inside the file. The web app also keeps a local Library (browser storage) that copies an entity into the file when picked. No shared registry server. |
| G3 | Which values are "baked in" and which differ per target repo (test command, tracker key)? | **Decision:** `params` with `scope: "compile"` are substituted at compile time; `scope: "target"` go into `.claude/flowbench/config.env` on dress (user-owned once written, `--set k=v` on the CLI) and are read at run time with `fb.sh config <name>`. |
| G4 | Who executes the control flow? | **Decision:** no engine. As in PAD, the main Claude Code session runs a generated **orchestrator skill** per workflow; the same graph is in `manifest.json`; loop counters, gate records and verdicts are kept by one kit script, `fb.sh`, so limits are counted by a script, not only by prose. |
| G5 | Agent vs Agent step: one agent used by three steps? | **Decision:** `agents/<agent>.md` is the Library agent as written (+ its rules + a fixed "how you are run" footer). Each Agent step gets a **job file** `.claude/flowbench/jobs/<wf>/<step>.md` (task, inputs, outputs, done-when, report line). The orchestrator dispatches the agent with the job path. |
| G6 | How do dispatch and nesting map to Claude Code? | **Decision:** dispatch = the `Agent` tool with a fixed instance name; an Agent step that dispatches gets `Agent` added to its tools. Claude Code allows subagents to spawn subagents up to 3 levels ([sub-agents docs](https://code.claude.com/docs/en/sub-agents)); rule F10 refuses deeper chains. A nested workflow is its own orchestrator skill, invoked inline by the parent orchestrator, or run by a generated runner agent when it is a dispatch target. |
| G7 | What is a Gate in a terminal session? | **Decision:** the orchestrator shows the input artifacts, asks the question, and waits for the human's answer in the session; `fb.sh gate` records it. Async gates (Slack, inbox) are out of scope. |
| G8 | Triggers other than manual (schedule, event)? | **Decision:** compiled as a manual slash command plus a warning (F16). No scheduler. |
| G9 | Messages between running agents? | **Decision:** `SendMessage` to the receiver's fixed name **and** an append-only run channel file (`fb.sh post/inbox`), as PAD does. A message never starts a step. |
| G10 | How does a harness reach a target repo? | **Decision:** the harness is a directory (commit it as a repo) or a zip. `install.sh` runs a self-contained `bin/dress.mjs` (bundled, no npm install); the target machine needs Node ≥ 20 and bash. `npx flowbench dress` does the same. |
| G11 | Name clashes with a target's own `.claude/` | **Decision:** optional `harness.namespace` prefix for every emitted agent and skill; dress never overwrites a file it did not write (conflict, or `.bak` + overwrite with `--force`). |
| G12 | Several harnesses in one repo? | **Decision:** one harness per target in v1 (the lock names it). Dressing a different harness refuses until `undress`. Same name, newer version = upgrade. |
| G13 | Upgrade when the user edited a dressed file | **Decision:** base copies of what we wrote live in `.claude/flowbench/base/<path>.base`; re-dress 3-way merges (clean → merge, else conflict, the new version beside it as `<file>.flowbench-new`). |
| G14 | Plugins and MCP servers | **Decision (assaf, 2026-11-29, replaces "out of scope"):** FlowBench ships its own MCP server, `@flowbench/mcp` (bin `flowbench-mcp`, stdio), plus an authoring skill (`skills/flowbench-author/`), so an AI agent can define a workflow without touching the app's code. The server edits the same workflow JSON file the web app and the CLI use, over the same core (`validate`, `compile`, `diffTrees`). Inside a compiled harness, agents may still list MCP tools by full name (`mcp__server__tool`). **Update (assaf, 2026-11-30):** Library **plugins** now carry MCP servers (e.g. Jira) into the harness: `.mcp.json` (merged), the agent's `mcpServers`, never a credential (docs/plugins.md). |
| G15 | Hooks | **Decision:** emitted only when a Library agent declares them; no global hooks. On Claude Code they go in `.claude/settings.json`, each run for its agent's calls and its subagents' (the hook input's `agent_type`, and for a subagent the session's agent as a SessionStart hook recorded it), not in the agent's frontmatter: Claude Code runs a project agent's frontmatter hooks only after a person accepts the folder's trust dialog, which no engine run does (QA P15-5, AC25). |
| G16 | "Works" — proven how? | **Decision:** static proof in CI (golden tree, dress e2e, `fb.sh preflight` → `PREFLIGHT OK`); one live run with `claude` on a sample repo as a manual, recorded smoke test. |
| G17 | The existing POC mock's export | **Decision:** importable later via `flowbench import-mock`; the mapping is in `04-architecture.md` §10. Not a v1 task. |
| G18 | OS support | **Decision:** Linux and macOS. Windows via Git Bash is best effort (PAD's launcher pattern), not tested. |

## Success criteria (each is a test or a recorded check)

1. **SC1 Validate.** `flowbench validate fixtures/pad-like/workflow.json` exits 0 with no errors;
   each file in `fixtures/invalid/` exits 1 and prints exactly the rule id its name states
   (`c22-gate-decision-unwired.json` → `C22`).
2. **SC2 Deterministic.** Compiling twice gives byte-identical trees with the same `FileTree.hash`;
   the web app's zip unpacks to the same bytes and hash as `flowbench compile`.
3. **SC3 Golden.** `flowbench compile fixtures/pad-like/workflow.json` equals
   `fixtures/pad-like/golden/` file for file for every generated file (reviewed by a human once,
   then frozen); kit files equal the kit's own copies.
4. **SC4 Origins.** Every line of every generated file has an origin (full coverage test); every
   step and Library entity used in the fixture is the origin of at least one line.
5. **SC5 Dress.** On a throwaway git repo that already has a `.claude/settings.json` with its own
   allow rules and a `CLAUDE.md`: dress creates the payload, keeps every pre-existing rule and line,
   adds one marked CLAUDE.md block, writes the lock last; `bash .claude/flowbench/bin/fb.sh preflight`
   prints `PREFLIGHT OK`.
6. **SC6 Idempotent.** A second dress with the same harness reports 0 changes and leaves
   `git status --porcelain` empty after the first dress was committed.
7. **SC7 Upgrade.** Dressing v2 over v1 where the user edited one managed file gives `merge` (or
   `conflict` + `.flowbench-new`), never a silent overwrite; untouched files update.
8. **SC8 Undress.** `flowbench undress` returns the repo to its pre-dress commit content
   (`git diff <pre-dress> --stat` empty), except files the user edited, which are reported and kept.
9. **SC9 Web.** Playwright: open the fixture, see 0 errors; break a gate wire, see the C22 row on
   the block and Compile disabled; fix it; preview shows a file with per-line origin chips; the
   download's hash equals the CLI's (SC2). Screenshots at 1440 and 768.
10. **SC10 Live smoke (manual, recorded).** In a dressed sample repo, `claude` runs the fixture's
    slash command to its End: both gates are asked, one loop is taken and counted, the run dir holds
    every declared artifact. The transcript is saved under `docs/smoke/`.

## Out of scope for this version

- Running workflows from the app: no runs, inbox, boards, schedulers, or a runtime beyond `fb.sh`.
- Project/personal override layers, publish/version history, governance groups, A/B, evaluations.
- Connectors and secrets management (target-scope params only; plugins name credentials as `${NAME}`, never hold them).
  FlowBench's own authoring MCP server is in scope (G14).
- Executors other than Claude Code. Async gates (Slack, inbox, timeouts).
- Dressing from the browser (the web app downloads a zip and shows a dry-run plan; the CLI writes).
- Multiple harnesses dressed in one repo; generated content tests in the harness (PAD's prose tests).
- AI generation of workflows inside the web app (an outside agent may author the file through the skill and MCP server, G14); multi-user editing; phone layouts (see `03-product-design.md` §5).
