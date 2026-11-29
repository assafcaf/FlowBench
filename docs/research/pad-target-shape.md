# PAD as the target shape: the harness shell

Source: `/home/user/assafcaf/pad` (clone of `github.com/assafcaf/pad`, packaged as
`dispatch-skills` 0.4.0). Read 2026-11-29. Nothing in that repo was modified.

**Scope (per product owner).** PAD is studied here as a **harness shell**: how a repo packages
Claude Code agents, skills, rules, settings and scripts as a payload, and installs ("dresses")
it onto any other repo, keeps it upgradable and proves it works. PAD's own workflow content
(spec → tickets → pad-run, merge strategies, ledger semantics) is out of scope except where it
shows *how* control flow is encoded in a shell (section 4, kept short).

**Bottom line.** The shell is small and generic: one bash installer with two file policies
(track-upstream vs. write-once), a `payload/` mirror of `.claude/`, a single templated config
file, a lock file for 3-way upgrades, numbered migration notes, a rules folder with a
loader script, a plugins folder the upgrader never touches, a preflight checker and a
rehearsal. Everything workflow-specific is prose in `agents/*.md` and `skills/*/SKILL.md` plus
the scripts those prose files call. A compiler can emit the prose and the per-workflow scripts
and ship the rest as a fixed runtime kit.

---

## 1. PAD in five lines (workflow content, for orientation only)

- Commands (user-invoked skills): `/setup-workflow`, `/knowledge-layer`, `/spec`, `/tickets`,
  `/pad-run`, `/pad-update`, `/merge-strategy`; `/batch-implement` is a one-version alias.
- Agents: `owner`, `test-designer`, `evaluator`, `tracker`, `memory-curator`,
  `knowledge-scanner`. The orchestrator is not an agent file: it is the main session running
  the `/pad-run` skill.
- Four human approval points: scope, ticket list, waves + epic branch, the final PR.
- Run state is files under `.work/runs/<id>/` plus git, so a killed run resumes.
- Tracker integration (jira / github / local) is behind an adapter doc + a `tracker` agent +
  `ledger.sh`. That is the only per-target *choice* the installer asks for.

## 2. Repository layout (the harness project itself)

| Path | Role in the shell |
|---|---|
| `install.sh` (319 lines) | **The one installer.** Bash, flag-driven, interactive only on a TTY |
| `bin/cli.mjs`, `dispatch_skills/cli.py` | Thin launchers (npx / uvx / pipx) that find a bash (Git Bash on Windows, never WSL), set `MSYS_NO_PATHCONV=1`, forward argv, return the exit code. Deliberately no second implementation |
| `package.json`, `pyproject.toml` | Packaging only. `files:` ships `bin/ payload/ install.sh vendor/`; the wheel force-includes `install.sh` and `payload/` under the package |
| `payload/` | **The product**: what lands in a target repo. `payload/claude/` → `<target>/.claude/` |
| `payload/migrations/NNNN-*.md` | Upgrade notes copying files cannot do (shipped in the payload, read from the PAD clone, never installed) |
| `payload/docs/decisions/README.md` | Seed for the target's `docs/decisions/` (write-once) |
| `.claude/` | PAD's *own* installed copy (dogfood). Rule in `CLAUDE.md`: edit `payload/`, refresh `.claude/` by re-running `install.sh` only after the epic merges. It is currently stale (lock `migration: 0003`, missing `merge-*`), i.e. dogfooding lags |
| `docs/decisions/0002–0006` | Why the shell looks as it does (0003 plugins, 0004 rules, 0006 strategies are shell-level) |
| `tests/` (83 files, pytest) | Content tests on prose + behaviour tests on scripts + installer/updater tests |
| `.gitattributes` | Pins `*.sh *.md *.json *.py *.mjs` to `eol=lf` (CRLF scripts break on Linux) |
| `vendor/superpowers/LICENSE`, `NOTICE` | Attribution for borrowed skill text |

## 3. What is installed into a target repo

### 3.1 File tree after `install.sh --tracker local`

```
<target>/
├── .claude/
│   ├── agents/                       track-upstream (except tracker.md)
│   │   ├── owner.md  test-designer.md  evaluator.md
│   │   ├── memory-curator.md  knowledge-scanner.md
│   │   └── tracker.md                WRITE-ONCE, rendered per tracker (tools: line)
│   ├── skills/<name>/SKILL.md        track-upstream; some skills carry sibling docs
│   │   ├── setup-workflow/{SKILL.md, tracker-agent-template.md}
│   │   ├── knowledge-layer/{SKILL.md, CONTEXT-FORMAT.md, PROJECT-FORMAT.md, project.example.md}
│   │   ├── merge-strategy/{SKILL.md, STRATEGY-FORMAT.md}
│   │   ├── spec/ tickets/ pad-run/ pad-update/ batch-implement/
│   │   └── writing-for-readers/{SKILL.md, references/*.md}   OPTIONAL (--no-writing-skill)
│   ├── workflow/                     the runtime kit + workflow docs, all track-upstream
│   │   ├── VERSION                   "0.4.0"
│   │   ├── pad.lock                  source/commit/version/migration (only from a git checkout)
│   │   ├── config.example.md         template, refreshed every install
│   │   ├── config.md                 WRITE-ONCE, rendered from config.example.md
│   │   ├── definition-of-done.md ticket-template.md brief-template.md testing.md
│   │   ├── writing-files.md agent-memory.md plugins.md claude-md-snippet.md
│   │   ├── trackers/{jira,github,local}.md     adapter docs
│   │   ├── bin/*.sh                  37 scripts, chmod +x on install
│   │   ├── rules/<name>.md [+ <name>.sh]       PAD rules; target adds its own beside them
│   │   └── merge-strategies/<name>.{md,sh}     named pluggable strategies
│   ├── statusline.py                 committed; wired per machine by /setup-workflow
│   ├── settings.json                 WRITE-ONCE (copied from settings.example.json)
│   └── settings.example.json         only written when settings.json already exists
├── docs/decisions/README.md          WRITE-ONCE
└── .gitignore                        appended: .work/ .claude/worktrees/ CLAUDE.local.md
                                                .claude/settings.local.json
Created later, not by the installer:
  .claude/settings.local.json   statusLine (absolute path) — /setup-workflow, gitignored
  .claude/agent-memory/<agent>/MEMORY.md   agents with memory: project; committed
  .claude/agent-memory/orchestrator/HALTS.md   halt-log.sh
  .claude/pad-plugins/<name>.md  project-owned extensions; never shipped/touched by PAD
  .claude/worktrees/<name>/      per-agent and epic worktrees (gitignored)
  .work/{specs,plans,runs/<id>,tickets,secrets,progress.json}   run state (gitignored)
  CLAUDE.local.md                per-machine facts (gitignored)
  CONTEXT.md, .claude/workflow/project.md   optional knowledge layer
```

Notable absences: **no `.claude/commands/`** (every command is a skill), **no Claude Code
hooks** anywhere (no `hooks` key in settings, no `PreToolUse`/`SessionStart`), **no
`CLAUDE.md` write** by the installer, **no `.mcp.json`**, **no uninstall**.

### 3.2 Frontmatter per file type (verbatim)

**Agent** (`payload/claude/agents/owner.md`):
```yaml
---
name: owner
description: Owns one ticket from start to merged - writes its tests and code (...). Dispatched by /pad-run, one per ticket.
tools: Read, Edit, Write, Bash, Grep, Glob, Agent, SendMessage
isolation: worktree
model: sonnet
memory: project
---
```
Fields seen across agents: `name`, `description`, `tools` (comma list; `Agent` + `SendMessage`
for agents that dispatch/peer-message; MCP tools by full name, e.g.
`mcp__atlassian__getJiraIssue`), `isolation: worktree`, `model` (`sonnet`/`haiku`),
`memory: project`, `effort: medium` (`memory-curator.md`). No `color`, no `permissionMode`.

**Skill** (`payload/claude/skills/pad-run/SKILL.md`):
```yaml
---
name: pad-run
description: Run an epic's tickets to merged code. (...) Run as /pad-run <epic key | task keys | plan path | outcomes>.
argument-hint: "<epic key | task keys… | plan path | outcomes in quotes> [--gate full|affected] [--merge <name> [opt=val…]]"
disable-model-invocation: true
---
```
`disable-model-invocation: true` on every workflow skill (user-only trigger). Omitted on
`knowledge-layer` (other skills call it via the Skill tool) and `writing-for-readers` (model
self-invokes). Body reads `$ARGUMENTS`.

**Rule** (`payload/claude/workflow/rules/no-fixed-sleeps.md`, PAD's own format, not a Claude
Code feature):
```yaml
---
name: no-fixed-sleeps
kind: test-authoring          # test-removal | test-authoring | practice
applies-to: test-designer, owner
check: no-fixed-sleeps.sh     # optional sibling script; required for test-removal
---
A test never waits a fixed time for something to happen: (...)
```
Every Bash-capable agent's body begins: *"Before anything else, run `bash
.claude/workflow/bin/rules.sh for <agent>` and follow every rule it prints."* So rules are
*distributed* by a loader script and *enforced* by named gate scripts per `kind`.

**Merge strategy** (`workflow/merge-strategies/single.md`): `name`, `script`, `description`,
optional `options`, then prose "when to use". Same pattern: named file pair, a validator
(`merge-strategies.sh validate`), repo additions beside shipped ones.

**Plugin** (`.claude/pad-plugins/<name>.md`, format in `workflow/plugins.md`): headings
`Extends:`, `## Adds`, `## How`, `## Scripts` (+ allow rule each needs), `## Failures`. In
force only when listed in config `## Plugins`. "Add, never override."

**Config** (`workflow/config.md`): Markdown, not YAML. `## ` headings are a section manifest
that `preflight.sh check_version` compares against `config.example.md`. Values are table rows
and bold-key bullets parsed by the scripts (e.g. `| Run named tests | python -m pytest -q {tests} |`).
Placeholders in the template: `<TRACKER> <JIRA_SITE> <JIRA_CLOUD_ID> <GH_REPO> <KEY>
<PAD_VERSION>`. Sections: Tracker, Agents (role → agent → **model**), Protected paths, Tracker
updates, Plugins, Paths, Project knowledge, Commands, Git moves, Serial resources, Surfaces,
Review, Execution.

**Settings** (`settings.example.json`): only `worktree.baseRef: "head"` and
`permissions.allow`/`deny`. Allow list = specific git verbs + one
`Bash(bash .claude/workflow/bin/<script>.sh *)` per script; deny = `checkout`, `switch`,
`stash`, `reset --hard`, force-push, `branch -D`, push to main/master.

**Lock** (`workflow/pad.lock`):
```
# The PAD commit this project's harness came from. Written by the installer and /pad-update; commit it.
source: https://github.com/assafcaf/pad.git
commit: aaf7adb3d52136ab6693cddc20c5297e7ba536f0
version: 0.4.0
migration: 0003
```

**Status line**: `statusline.py` reads Claude Code's stdin JSON (model, worktree, transcript
path) and `.work/runs/*/board.md` / `.work/progress.json`; prints one line. Wired as
`{"statusLine":{"type":"command","command":"python3 /abs/path/.claude/statusline.py"}}` in the
gitignored `settings.local.json` because the path is machine-specific.

## 4. How dressing works

### 4.1 `install.sh` steps (in order)

1. Parse flags: `--project --tracker --key --jira-site --jira-cloud-id --gh-repo
   --writing-skill/--no-writing-skill --no-config --force --dry-run`. Every question has a flag;
   without a TTY defaults are taken (`tracker=jira`, writing skill = yes).
2. Copy `payload/claude/skills/**` (minus the optional skill if declined), `agents/**` minus
   `tracker.md`, `workflow/**`, `statusline.py` with `install_file`.
3. `write_lock`: only if the PAD source is a **clean git checkout** (payload has no
   uncommitted changes). Records remote URL, HEAD, VERSION, highest migration number. From a
   packaged copy (npx tarball) it writes no lock and **deletes a stale one**.
4. `install_once docs/decisions/README.md`.
5. Config: ask tracker (+ key/site/cloud-id or gh repo), then `install_once config.md`
   (= `sed` of the placeholders over `config.example.md`) and `install_once tracker.md`
   (= `sed` of the `tools:` line per tracker).
6. Settings: identical → skip; exists and differs → write `settings.example.json` beside it and
   leave the merge to `/setup-workflow`; absent → write it once.
7. Append 4 gitignore patterns if absent (`grep -qxF`).
8. Print counts and "Next: restart Claude Code, run /setup-workflow".

### 4.2 Two file policies (the whole merge strategy)

| Policy | Files | On re-install |
|---|---|---|
| `install_file` (tracks upstream) | skills, agents except tracker, all of `workflow/`, statusline | identical → skip; differs → keep one `.bak` (only the first time; `--force` skips the backup) then overwrite; `.sh` → `chmod +x` |
| `install_once` (yours once written) | `config.md`, `settings.json`, `agents/tracker.md`, `docs/decisions/README.md` | never touched; "delete it to regenerate" |
| append-if-missing | `.gitignore` | line-exact idempotent append |
| offered, never written | `CLAUDE.md` | `/setup-workflow` step 7 shows `claude-md-snippet.md`, adds only accepted sections |
| merged by an agent with approval | existing `settings.json` | `/setup-workflow` step 5 merges `worktree` + permission rules, shows the diff |

Idempotency: a second run with the same payload reports `Installed: 0`. `--dry-run` prints
`would …` per action. There is **no manifest of installed files** (the lock + payload at that
commit plays that role for the updater) and therefore **no uninstall**.

### 4.3 Second phase: `/setup-workflow` (an agent-run installer)

What a bash script cannot know is discovered by a skill inside Claude Code, each step a
re-runnable sub-run (`moves`, `surfaces`, `load`, `capabilities`, `rehearse`, `upgrade`):
machine facts → `CLAUDE.local.md`; stack detection → config Commands (incl. writing a runner
wrapper like `bin/vitest-gate.sh` when exit codes don't split "failed" from "never ran");
tracker discovery via MCP (status names, transition ids, epic linking) → config;
status line → `settings.local.json`; harness checks (`check-moves.sh` proves every config
"Git move" against the merged effective settings); CLAUDE.md snippet; surfaces scan; load
probe; `.gitattributes` proposal; capability probe (Workflow tool, push notifications);
finally `rehearse.sh`, which runs the mechanical path in throwaway worktrees and must end
`REHEARSAL OK`. **Permission rules are never written without the operator's approval**; the
scripts print the exact allow rule that is missing.

### 4.4 Upgrade: `/pad-update` + `bin/pad-update.sh`

- Refuses if `.claude/` is dirty or a run is live. Clones PAD fresh and runs **the clone's**
  updater (the installed one is old).
- Per file under `payload/claude/`, 3-way with old = PAD@lock, new = PAD@target,
  mine = project: `REPLACE | KEEP | MERGE (git merge-file) | CONFLICT | ADD | DELETE | GONE`.
  Project-owned files are excluded by name (`config.md`, `settings.json`, `tracker.md`,
  `docs/decisions/`); files PAD never shipped (repo rules, repo strategies,
  `.claude/pad-plugins/`) are untouched by construction. LF-normalised comparison.
- No lock → `--find-base` scores PAD commits by matching files, asks the operator to confirm.
- Emits `SETTINGS …` when `settings.example.json` changed (diff goes into the PR, never
  applied), `MIGRATION <path>` per note above the lock's number.
- Migration note format: `# NNNN — …`, `Applies when:`, `## Steps`, `## Check`; never edited
  after release, safe where it doesn't apply, never writes settings.
- Config upgrade = `/setup-workflow upgrade`: add missing `## ` sections/rows from
  `config.example.md`, bump `PAD version:`.
- Commit on branch `pad-update/<sha>`, `preflight.sh` + `rehearse.sh` must pass, then
  `--record` writes the lock, then a PR. The lock is the last write, so a half update is never
  recorded.

### 4.5 Proving a dressed repo: `preflight.sh`

Checks, each its own function: `moves`, `commands` (every command run unattended is allowed
and not denied, incl. one rule per `bin/*.sh`), `knowledge-paths`, `version` (config version
= `VERSION` and has every section), `dependency-directory`, `lockfile`, `models` (agent file
`model:` = config Agents table), `plugins`, `rules` (`rules.sh validate`), `render`,
`merge-strategy`, `executable` (mode `100755` in the index), `gitignore`, `line-endings`. Ends
`PREFLIGHT FAILED <n>` naming the sub-run that fixes it.

### 4.6 Per-target parameters

| Parameter | Where it ends up | Set by |
|---|---|---|
| tracker kind, key, site, cloud id, repo | `config.md` Tracker; `tracker.md` `tools:` | installer flags / prompts |
| optional skill on/off | presence of `skills/writing-for-readers/` (the updater keys off it) | installer |
| test/lint/typecheck/setup commands, exit-code contract | `config.md` Commands (+ wrapper script) | `/setup-workflow` |
| model per agent | `config.md` Agents table **and** agent `model:` (preflight keeps them equal) | operator |
| protected paths, surfaces, serial resources, review cadence, parallelism | `config.md` | `/setup-workflow` + operator |
| git command forms | `config.md` Git moves (capability → command) | operator; proven by `check-moves.sh` |
| permissions | `settings.json` | operator only |
| machine facts, status-line path | `CLAUDE.local.md`, `settings.local.json` | `/setup-workflow` |

### 4.7 How the installer is tested

`tests/conftest.py` builds throwaway git repos (+ bare origin, worktrees) under `tmp_path`,
reads only `payload/`, finds Git Bash on Windows, tiers slow tests. Installer/updater tests:
`test_install.py` (ships every agent/script/skill, scripts executable, `PAD version:` rendered,
no `<PAD_VERSION>` left; config.example refreshed while config.md kept; lock from a git
checkout; no lock and stale lock removed from a packaged copy; optional skill in/out),
`test_pad_update.py` (one test per REPLACE/KEEP/MERGE/CONFLICT/ADD/DELETE/GONE, own files
never touched, CRLF not an edit, second run no-op, dry run, migrations in order, find-base,
record), `test_merge_install.py`, `test_upgrade_030.py` (old config fails preflight naming the
sub-run; migration note shape; notes leave settings alone), `test_line_endings.py`,
`test_payload_smoke.py`. About 39 modules are **content tests** that regex the prose
(`payload_text` fixture), e.g. `test_owner_content.py` asserts `owner.md` has a `## Report`
section with exactly the three report lines. Prose is treated as an API.

## 5. How control flow is encoded (mapping to the FlowBench model)

PAD has **no run manifest and no engine**: the graph lives in the orchestrator skill's prose,
the agents' report protocol, and scripts that return parsable lines.

| Graph concept | PAD encoding | File evidence |
|---|---|---|
| **Trigger** | A user-invoked skill (`disable-model-invocation: true`), input in `$ARGUMENTS`, `argument-hint` documents it | `skills/pad-run/SKILL.md` |
| **Agent step** | `agents/<name>.md` (role prompt + tools/model/isolation/memory) dispatched with a **fixed name** (`<KEY>-owner`) and a prompt carrying only file paths | `owner.md`; rule `addressed-dispatch.md` |
| **Script** | `bash .claude/workflow/bin/<x>.sh …`, with a matching allow rule; prints result lines | `run-log.sh`, `channel.sh` |
| **Script · pass/fail** | Script whose last line/exit code is the verdict (`RED OK`, `SUBMIT FAIL`, `PLAN FAIL`, `MERGED|REJECTED|CONFLICT`, `PREFLIGHT FAILED <n>`); the prose has a table "report → you do" | `pad-run` §3c table |
| **Gate (human)** | A sentence "Wait for yes" / "stop for approval" in the skill; or asynchronous: push notification + `run-log.sh "QUESTION …"`, park one ticket, the answer typed into the session resumes it | `pad-run` §2.2, "A question parks one ticket" |
| **Loop + max_attempts** | Prose counters: "at most three rounds" (render/compare), "A second `REJECTED` … is `FAILED`", "a ticket that fails twice is replanned" (stall rule) | `owner.md` Procedure 3, After READY |
| **Nested workflow** | A skill invoking another skill (`/knowledge-layer` via Skill tool; `/pad-run` reuses `/tickets` §1–2) or an agent dispatching a blocking child (`owner` → `test-designer`) | `pad-run` §4.3, `owner.md` strict |
| **End** | Skill's final section: PR + one report line; cleanup script after a human says "merged" | `pad-run` §4–5 |
| **handoff** | Artifact *file path* passed in the dispatch; agent writes a file/commit, reports a sha | ticket file, brief, `READY <KEY> <HEAD> <RED>` |
| **dispatch (N parallel)** | "Dispatch one `owner` per ticket, in one message, so they run in parallel", up to a config cap; worktree isolation per agent | `pad-run` §3a–b |
| **message** | `SendMessage` to an agent id (peer-to-peer, recorded in the brief's roster) + an append-only file channel `channel.sh post/read` | `owner.md`, `brief-template.md` |
| **after** | "Depends on" lists; ready = deps merged; "start whatever is ready now" | `tickets` + `pad-run` §3a |
| **Artifacts** | Files with fixed paths and templates: `.work/runs/<id>/{scope,brief,board,channel,progress}.md`, `tickets/<KEY>.md`, `evidence/<KEY>/`; git commits as typed artifacts (`[red]` commit, `PAD-Role:` trailer) | `config.example.md` Paths |
| **Run state / resume** | Files + git only; a new session re-reads them; "ownership belongs to the ticket, not the agent" | `pad-run` §1 Resuming |

The cheapest-orchestrator principle is load-bearing: the orchestrator "pays per hand-off", so
every bookkeeping step is a script and every agent reports **one line**.

## 6. Generic vs generated vs content

| Layer | Examples in PAD | Compiler action |
|---|---|---|
| **Runtime kit (fixed, versioned, ship as-is)** | `install.sh`, launchers, `pad-update.sh`, `rules.sh`, `run-log.sh`, `channel.sh`, `halt-log.sh`, `preflight.sh` (check framework), `check-moves.sh`, `rehearse.sh` (framework), `cleanup-run.sh`, `statusline.py`, migrations mechanism, plugin format, rules format, lock format, `writing-files.md`, `agent-memory.md`, `.gitattributes` | Copy from a `flowbench-runtime` kit; version it independently of workflows |
| **Generated from the graph** | `agents/<name>.md` frontmatter (tools, model, isolation, memory, effort) from Agent fields; a skill per Trigger with its `argument-hint`; the orchestrator skill's step list, report→action tables, loop counters, gate sentences; the report protocol per agent (one line per outgoing connection/outcome); `settings.example.json` allow list (one rule per emitted script + tool permissions); config sections + placeholders the workflow needs; artifact path table + templates per artifact type; the `rules/` files (from Governance groups with `applies-to` = blocks); preflight checks for the bindings used; content tests asserting each generated prompt keeps its protocol | Emit per workflow version |
| **Adapters (pick from a library)** | `trackers/{jira,github,local}.md`, `ledger.sh` adapters, `tracker.md` tools table, merge strategies, `vitest-gate.sh` wrapper | Resource/connector catalog entries; compiler includes the chosen one |
| **Workflow content (authored, not generated)** | role prompts (`owner.md` body), `definition-of-done.md`, `ticket-template.md`, `brief-template.md`, `testing.md`, gate scripts with domain logic (`verify-red.sh`, `task-submit.sh`, `weakened-tests.sh`, `merge-*.sh`, `plan-check.sh`) | Carried as Agent `role.md`, Skill files, Script blocks' bodies |

## 7. Proposed output layout for a compiled harness

Keep PAD's conventions (payload mirror, two file policies, Markdown config, lock, migrations,
rules loader) and rename the PAD-specific folder to a neutral one.

```
<harness-project>/                      what `flowbench compile` emits
├── install.sh                          from the runtime kit, parameterised by harness.json
├── bin/cli.mjs  py/cli.py              kit launchers
├── harness.json                        name, version, workflow version + hash, kit version,
│                                       install questions (→ placeholders), file policies
├── payload/
│   ├── claude/
│   │   ├── agents/<agent>.md           GENERATED frontmatter + role.md body (+ rules preamble)
│   │   ├── skills/<trigger>/SKILL.md   GENERATED: one per Trigger (user-invoked)
│   │   ├── skills/<workflow>/SKILL.md  GENERATED orchestrator for each (nested) workflow
│   │   ├── skills/<skill>/…            library Skills, copied
│   │   ├── settings.example.json       GENERATED allow/deny + worktree.baseRef when isolation used
│   │   ├── statusline.py               kit (reads run/board.md)
│   │   └── flowbench/                  (= PAD's workflow/)
│   │       ├── VERSION  config.example.md (GENERATED sections + <PLACEHOLDERS>)
│   │       ├── manifest.json           GENERATED: blocks, connections, loops, gates, artifacts
│   │       │                           (machine-readable twin of the prose; for preflight,
│   │       │                           status line and a future thin runtime)
│   │       ├── artifacts/<type>.md     GENERATED templates + path per artifact type
│   │       ├── rules/<name>.md[.sh]    GENERATED from governance groups
│   │       ├── bin/kit/*.sh            kit: run-log, channel, halt-log, rules, preflight, rehearse, cleanup
│   │       ├── bin/<script>.sh         Script blocks' bodies
│   │       └── claude-md-snippet.md    GENERATED: how to start each trigger
│   ├── migrations/NNNN-*.md            GENERATED from version diffs where copying is not enough
│   └── docs/decisions/README.md
└── tests/                              GENERATED content tests (protocol lines, sections) +
                                        kit's installer/updater tests
```
Target after dressing: `.claude/{agents,skills,flowbench,statusline.py,settings.json}`,
`.claude/flowbench/{config.md,flowbench.lock}`, `.work/runs/<id>/…`, `CLAUDE.local.md`,
gitignore lines. Same write-once list as PAD plus any agent whose tools depend on an install
answer.

Compile rules this suggests:
- One `CONCEPTS` field ↔ one frontmatter key or config row; nothing in prompts that the
  manifest does not also carry.
- Each pass/fail Script emits a fixed verdict line grammar; the orchestrator prose is generated
  as a "line → action" table from its outgoing connections.
- Each loop edge's `max_attempts` becomes a sentence *and* a counter the kit can check (PAD's
  counters are prose-only).
- Every emitted script gets exactly one allow rule; preflight `commands` check verifies it.

## 8. Risks and unknowns

1. **Control flow is prose.** Loops, retries, gates and parallelism are obeyed by an LLM
   reading markdown; nothing enforces "at most 3 rounds". A compiled harness inherits this
   unless the kit adds a manifest-driven checker or a thin runtime.
2. **PAD itself is unverified end to end** (README "Not yet verified": no epic through
   `/pad-run`, subagent MCP access, worktree base from orchestrator HEAD, memory in worktrees).
3. **Claude Code feature assumptions**: `isolation: worktree`, `memory: project`, `effort`,
   `SendMessage` between subagents, `worktree.baseRef: head`, `disable-model-invocation`. Any
   change upstream breaks the shell silently; preflight checks only some.
4. **No uninstall and no installed-file manifest.** Removal or a workflow switch on a dressed
   repo is manual. A compiler should emit a manifest so uninstall and orphan detection are
   possible.
5. **Two sources of truth** for models (agent `model:` vs config table) and for tracker tools
   (`install.sh` renders `tools: Read, mcp__atlassian` while `tracker-agent-template.md` says
   list the eight Jira tools, never the whole server). A compiler should derive both from one
   field.
6. **Settings never written automatically.** Good for trust, but an unattended first run is
   impossible until the operator merges permissions; dressing UX must surface the diff.
7. **`.bak` once only**: a second local edit before reinstall is overwritten without backup;
   `install.sh` does not 3-way merge (only `/pad-update` does).
8. **Lock only from a clean git checkout**; npx installs have none and rely on `--find-base`
   heuristics. A compiled harness should always embed its version + hash.
9. **No Claude Code hooks are used.** Whether FlowBench should use hooks (e.g. to enforce a
   gate or record artifacts) is an open design choice with no PAD precedent.
10. **Content tests are regex over prose**; generated prompts make them cheap to emit but they
    pin wording, so prompt edits by users become test failures.
11. **Merging with an existing `.claude/`** is only namespace-safe by convention: a target
    that already has `agents/owner.md` or a `skills/spec/` gets it overwritten (with `.bak`).
    A compiler should namespace generated agent/skill names or detect collisions.
12. **Dogfood drift**: PAD's own `.claude/` lags `payload/`; the "never edit the harness you
    run on" rule needs tooling, not just a CLAUDE.md sentence.
