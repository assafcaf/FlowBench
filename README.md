# FlowBench compiler

FlowBench turns a workflow you draw (steps, agents, gates, loops, typed artifacts) into a **harness
for a coding agent**: Claude Code, Codex or Pi, one or several at once. For Claude Code that is
subagents in `.claude/agents/`, entry and runner skills in `.claude/skills/`, job prompts,
permissions for `settings.json` and a `CLAUDE.md` block; Codex and Pi get their own files plus
`AGENTS.md`. Every target shares a small runtime (`fb.sh`, in `.flowbench/`) that counts loops and
records gate decisions. The compiler is deterministic
(same workflow, same bytes, same hash). It **dresses** a repository with the harness safely: your
own files are merged, never silently overwritten, and `undress` puts the repo back as it was.

**Contributing:** [docs/guide/README.md](docs/guide/README.md) takes you from a ticket (Jira project FLOW) to the code, the decisions behind it and how to ship.

**How the platform is built:** [docs/services.md](docs/services.md) is a one-page map of the services, what each owns, how they talk, and the principles they follow.

![The workflow editor: the PAD-like example with a block selected](apps/web/screenshots/canvas-selected-light.png)

![The agent panel beside the canvas: an AI agent explains or changes the open workflow](apps/web/screenshots/agent-panel-light.png)

## Setup

Pick one way to run it:

| Way | What you get | Start here |
|---|---|---|
| **Docker** (recommended) | Everything: projects, the editor, runs, the Assistant. Works the same on Windows, macOS and Linux. | [docs/docker.md](docs/docker.md), "Start" (below in short) |
| `npm run app` | The same services as one process, no containers | [`.env.app.example`](.env.app.example) |
| `npm run dev` | The editor, the compiler and the CLI only: **Run** needs one of the two above | the steps below |

### With Docker, in short

```sh
git clone https://github.com/assafcaf/FlowBench.git
cd FlowBench
cp .env.example .env        # Windows: copy .env.example .env
#   in .env: CLAUDE_CODE_OAUTH_TOKEN=<from `claude setup-token`> (or ANTHROPIC_API_KEY=...)
npm run docker:up           # checks the setup, builds, starts; ends with "FlowBench is running at http://127.0.0.1:5180"
```

Needs Docker Desktop 4.24+ (or Docker Engine with compose 2.22+) and Node 24.11+ for `npm run
docker:up` (without Node, `docker compose up -d --build --wait` starts the same way). Open
<http://127.0.0.1:5180>, make a project (**New project** in the project menu), open a workflow and
press **Run**: the dialog clones or creates a repository for you. CI runs this block as written
(`npm run docker:quickstart`), so it stays true. Sign-in, ports, a company proxy, Linux
folder permissions and upgrades: [docs/docker.md](docs/docker.md).

The rest of this section sets up the editor and CLI from source.

### 1. What you need

| Tool | Version | Check | Why |
|---|---|---|---|
| [Node.js](https://nodejs.org) (with npm) | 24.11 or newer (`.nvmrc`) | `node -v` | builds and runs everything |
| git | 2.28 or newer | `git --version` | dressing works on git repos |
| bash | macOS/Linux bash, or Git Bash on Windows ([Git for Windows](https://git-scm.com/download/win)) | `bash --version` | the harness runtime `fb.sh`, `npm run demo` |
| An AI agent, signed in | [Claude Code](https://docs.claude.com/en/docs/claude-code), Codex, Pi or Gemini CLI | | the editor's agent panel, and running a dressed repo (Claude Code, Codex or Pi) |

On Windows, run `npm run demo` and `bash …/fb.sh` from **Git Bash**. Everything else also works in
PowerShell.

### 2. Install and build

```sh
git clone https://github.com/assafcaf/FlowBench.git
cd FlowBench
npm install                                   # all workspaces, incl. the Claude Code ACP agent
npm run build                                 # the kit, the flowbench CLI and the MCP server
```

Run `npm run build` again after pulling changes to `packages/core`, `kit`, `cli` or `mcp`. Check it
worked:

```sh
npm run flowbench -- validate fixtures/pad-like/workflow.json    # "… valid, no problems."
npm run demo                                                     # ends with PREFLIGHT OK
```

### 3. Open the editor

```sh
npm run dev
```

Open the address Vite prints (usually <http://localhost:5173>). The PAD-like example loads; **Open…**
opens your own workflow file and **Save .json** saves one. The workflow is also kept in the browser.

What to know about the editor:

- **Projects:** each project has its own Library and workflows (switch them at the top of the
  sidebar). Harness name, version, **Targets** (Claude Code / Codex / Pi) and params are the
  project's settings, on the **Project** page.
- **Locked until ✎ Edit:** the workflow is read-only until you press ✎ Edit. Changes, yours or the
  agent's, go into a draft; **Update workflow** keeps it as a new version, **Discard** drops it.
  **Versions** lists earlier ones.
- **Workflows:** each workflow starts at one Trigger. Workflows people start (a slash command each)
  are at the top of the sidebar, and the sub-workflows they use as blocks are nested under them.
  A workflow with two Triggers is an error (C26) with a **Move to its own workflow** fix.
- **Compile:** shows every file the harness would write, with each line's origin. The **Targets**
  toggles and the **All · Claude Code · Codex · Pi** switcher show what each target gets, and
  **Degrades** lists what a target cannot carry as written.
- **Agent panel** (✦ Agent): see [Ask an AI agent inside the editor](#ask-an-ai-agent-inside-the-editor).

![Compile preview for two targets: Shared files once, then each target's own, and what degrades on Codex](tests/e2e/screenshots/1440-compile-targets.png)

### 4. Set up the agent panel (optional)

The ✦ **Agent** panel is a chat with an AI coding agent that edits the open workflow. It runs on your
machine with **your own** sign-in; FlowBench never asks for or stores keys.

1. Install and sign in to at least one agent, once, in a normal terminal:

   | Agent | Install | Sign in with a subscription | Or an API key in the environment |
   |---|---|---|---|
   | Claude Code | included by `npm install` | `claude`, then `/login` (Claude Pro/Max) | `ANTHROPIC_API_KEY` |
   | Codex | `npm install -g @zed-industries/codex-acp@0.16.0 @openai/codex` | `codex login` (ChatGPT plans) | `OPENAI_API_KEY` |
   | Gemini CLI | `npm install -g @google/gemini-cli@0.71.1` | `gemini`, then "Login with Google" | `GEMINI_API_KEY` |
   | Pi | `npm install -g pi-acp@0.0.35 @earendil-works/pi-coding-agent@1.7.0` | `pi`, then `/login` | a provider's key, e.g. `ANTHROPIC_API_KEY` |

2. In the editor, open the panel, then ⚙ **Settings · Agent** (or <http://localhost:5173/#/settings>).
   Pick the agent and press **Test**: it checks the sign-in without spending tokens and loads the
   models. Pick a model and **Save** (stored in `.flowbench/config.json`, not committed).
3. To let the agent read documents on your disk, start the editor with their folders. Reads anywhere
   else are refused, and the agent never writes files. You can also attach a file with 📎.

   ```sh
   FLOWBENCH_READ_DIRS=/path/to/folder npm run dev                 # macOS / Linux / Git Bash (: between folders)
   $env:FLOWBENCH_READ_DIRS='D:\path\to\folder'; npm run dev       # Windows PowerShell (; between folders)
   ```

Also: `FLOWBENCH_CLAUDE_MODEL=sonnet` sets the default Claude model; `FLOWBENCH_CLAUDE=off` turns the
panel's server off.

### 5. Dress a repository with your workflow

```sh
npm run flowbench -- compile my.workflow.json --out .work/my-harness
npm run flowbench -- dress   .work/my-harness ../my-repo            # dry run: shows the plan
npm run flowbench -- dress   .work/my-harness ../my-repo --apply    # writes it
```

The target must be a git repo with no uncommitted changes in the files the harness touches. In the
dressed repo, run `bash .flowbench/bin/fb.sh preflight` (it prints `PREFLIGHT OK`), commit,
start `claude` and type the workflow's entry command, e.g. `/ship <request>`.
`npm run flowbench -- undress ../my-repo --apply` puts the repo back as it was.

### 5a. Run a workflow from the app

With FlowBench running (Docker or `npm run app`; see [Setup](#setup)), open a workflow and press
**Run**. In Docker the list is the repositories folder, and **Clone a repository…** and **New
repository…** add to it ([docs/docker.md](docs/docker.md), "The Run dialog"). Without containers, under the repository list,
**Add a folder…** opens your computer's folder picker, and **New repository…** makes an empty one
(git on main, a README, a first commit) beside your other repos or where you choose. Added repos are
kept in `.flowbench/config.json` (`runs.repos`). You can also list repos when the app starts:

```sh
FLOWBENCH_READ_DIRS=../my-repo npm run dev        # PowerShell: $env:FLOWBENCH_READ_DIRS="..\my-repo"; npm run dev
```

Open a workflow and press **Run** in its header. Pick a repo (a clean git checkout) and give the
workflow its input; the dialog shows what will happen before anything is written: compile the
version, check the repo, dress it (the files listed), commit them on the current branch as
"Dress with <name> <version> (#<hash>)", preflight, start. Confirm, and the app does all six and
opens the run. A repo already dressed with the same harness skips the dress and the commit.
When the harness needs a repo setting (`.flowbench/config.env`) the repo leaves empty, the dialog
asks for it and commits it before preflight; a new version's settings that have defaults are added
to the file by the dress, and the lines you have are never changed.

Each run works in its own git worktree, `.work/run-wt/<run id>` inside the repo, on its own branch
`flowbench/<run id>` made from the commit you are on, so you can start the same workflow (or another
one of the same harness) several times at once in one repo: your own checkout stays where it is.
The repo's checkout has to be on your own branch, not a run's `flowbench/…` branch, because the
dress commits there. The dialog says how many runs are still open in a repo.

Runs live in the project, under **Runs** next to Home and Library. The run page leads with the
workflow's graph from the version the run pinned: done blocks are marked done, the running one
pulses, and the one waiting on you is marked "Needs you". Below it are the Transcript and the run's
Files. When the run needs you (a Gate, a halt asking retry or abandon, a question, or a tool
permission the harness does not allow), a **Needs you** card shows the question and its evidence,
and the sidebar badge counts it; an OS notification fires only when the tab is hidden. **Stop**
keeps the work and the run can be resumed; **Abandon…** ends it for good. Runs survive a reload and
a restart.

![A run waiting on a gate, with its evidence inline](apps/web/screenshots/runs-run-needs-light.png)

### 6. Let Claude Code build workflows from the terminal (optional)

From the FlowBench folder, after `npm run build`:
`claude mcp add --scope project flowbench -- node packages/mcp/dist/server.js` (or copy
[`docs/mcp.example.json`](docs/mcp.example.json) to `.mcp.json`). The `flowbench-author` skill in
`.claude/skills/` is picked up automatically. See [Let an agent build a workflow](#let-an-agent-build-a-workflow).

### Troubleshooting

- **Port 5173 is busy:** Vite picks the next free port and prints it.
- **`npm run demo` fails on Windows:** run it from Git Bash, not PowerShell.
- **`npm run gate` on Windows:** set `FLOWBENCH_SKIP_E2E=1` first; the end-to-end tests need a Unix shell.
- **The panel says there is no server:** you opened a static build. Use `npm run dev`.
- **Test says "not signed in" or "not installed":** run the agent's login or install command from step 4, then press Test again.
- **The chat went blank after you pulled or edited code:** the dev server reloaded the page. The chat is saved and comes back; an answer that was running is stopped.

## Quick start

Needs Node 24.11 or later (see `.nvmrc`), git and bash.

```sh
npm install
npm run build                 # the kit and the flowbench CLI (packages/cli/dist/cli.js)
npm run dev                   # the web app: Library, canvas, Compile preview, Download / dress plan
npm run demo                  # dress a throwaway sample project end to end (examples/demo/)
```

The CLI (`npm run flowbench -- <command>`):

```sh
npm run flowbench -- validate fixtures/pad-like/workflow.json
npm run flowbench -- compile  fixtures/pad-like/workflow.json --out .work/ship
npm run flowbench -- dress    .work/ship ../my-repo            # dry run: prints the plan
npm run flowbench -- dress    .work/ship ../my-repo --apply    # writes it, lock last
npm run flowbench -- undress  ../my-repo --apply
npm run flowbench -- diff     fixtures/pad-like/workflow.json fixtures/pad-like/workflow.v2.json
npm run flowbench -- doctor   ../my-repo                       # each target's CLI, then fb.sh preflight
```

`--target claude,codex,pi` picks the coding agents to compile and dress for (`validate`,
`compile`, `dress`, `diff`); the default is the workflow's `harness.targets`, else Claude Code:

```sh
npm run flowbench -- compile  fixtures/pad-like/workflow.targets.json --out .work/ship --target claude,codex
npm run flowbench -- dress    fixtures/pad-like/workflow.targets.json ../my-repo --target claude,codex --apply
npm run flowbench -- dress    fixtures/pad-like/workflow.targets.json ../my-repo --target claude --apply   # drops Codex again
```

Then, in the dressed repo: `bash .flowbench/bin/fb.sh preflight` (prints `PREFLIGHT OK`),
commit, and start the agent there: `claude` and `/ship <request>`, `codex` and
`$ship <request>`, or `pi` and `/ship <request>`.

`npm run gate` runs typecheck, lint, unit tests, the golden tree and the e2e tests.

## Let an agent build a workflow

An AI agent can define a workflow without touching the app's code: it edits the same workflow JSON
file the web app opens and the CLI compiles. Two layers:

- **The skill** [`skills/flowbench-author/`](skills/flowbench-author/SKILL.md) teaches the format
  (blocks, agents vs agent steps, connections, loops, gates, artifacts, the Library) and the loop:
  edit the file → `flowbench validate <file> --json` → fix → `flowbench compile` and `diff` to
  preview. It is already installed for this repo in `.claude/skills/flowbench-author/`; copy the
  folder into another repo's `.claude/skills/` to use it there.
- **The MCP server** `@flowbench/mcp` (`npm run build`, then `npm run mcp`, or the `flowbench-mcp`
  bin) gives the agent tools over the same core as the CLI: `describe`, `new_workflow`,
  `add_library_entry`, `add_step`, `connect`, `set_loop`, `validate`, `compile_preview`, `diff` and
  more. Each edit checks names (an unknown agent comes back with the valid ones, under
  `validNames`), refuses anything that would not parse, keeps the layout and key order, writes
  atomically and returns the checks: totals plus only the diagnostics it made new or changed
  (`allDiagnostics: true` for all). `explain_rule` explains a rule id, `get_schema` says what each
  field means, and `add_step` can wire the new block in the same call (`connectFrom`/`connectTo`).

What agents got wrong in live trials, and what the skill now says about it (see
[`docs/review/authoring-trials.md`](docs/review/authoring-trials.md)): a retry loop goes back into
the step's existing work input (the failure report travels along as feedback); a dispatch
`forEach` names the source's output port, and whatever the dispatched step writes needs `{item}` in
its artifact path (F18 warns otherwise); a check passes its failure report on when its `args`
include `{{out.fail}}`.

Register it in Claude Code from the repo root (paths resolve against the folder Claude runs in):

```sh
claude mcp add --scope project flowbench -- node packages/mcp/dist/server.js
```

or put [`docs/mcp.example.json`](docs/mcp.example.json) in a `.mcp.json`. Then ask, for example,
"Use the flowbench tools to build `flows/review.workflow.json`: a request goes to a coder, the tests
retry up to 3 times, then a human approves." Open the result in the web app with **Open…**.

The same server also **drives runs** in the FlowBench app running on your machine: list repos, start a
run (from a dressed repo or straight from a workflow file), wait until it needs you, answer gates and
questions, message, stop, resume, restart. The app and Claude see the same runs. Setup for Claude Code
and Claude Desktop: [`docs/runs-mcp.md`](docs/runs-mcp.md).

### Ask an AI agent inside the editor

`npm run dev` also starts the local server behind the editor's **agent panel** (the ✦ Agent button in
the header). Type what you want ("add a human approval gate before the end, with a retry loop"): the
agent works on the open workflow with the same flowbench tools, each change shows on the canvas as it
happens, and one **Undo** takes back a whole answer. The conversation carries on until **New chat**;
the agent is told what is selected on the canvas. While the workflow is locked, the agent can look
and answer; when it needs to change something, the panel asks **Open edit mode and continue?** and the
same answer goes on in a draft if you say yes.

**Pick the agent and model** on **Settings · Agent** (⚙ in the panel, or `#/settings`). The panel is an
[Agent Client Protocol](https://agentclientprotocol.com) client, so it runs any ACP agent with its own
sign-in, and the work counts against that subscription:

| Agent | Sign in (subscription) | Install |
|---|---|---|
| Claude Code | `claude`, then `/login` (Claude Pro/Max), or `ANTHROPIC_API_KEY` | included (`@agentclientprotocol/claude-agent-acp` 0.113.0) |
| Codex | `codex login` (ChatGPT plans), or `OPENAI_API_KEY` | `npm i -g @zed-industries/codex-acp@0.16.0 @openai/codex` |
| Gemini CLI | `gemini`, then Login with Google, or `GEMINI_API_KEY` | `npm i -g @google/gemini-cli@0.71.1` |
| Pi | `pi`, then `/login`, or a provider's API key | `npm i -g pi-acp@0.0.35 @earendil-works/pi-coding-agent@1.7.0` |

**Running workflows.** Claude Code, Codex and Pi run a workflow's steps; Gemini CLI is the
Assistant only (its harness files can still be compiled). A run uses the agent chosen here, and the
workflow must list it among its harnesses (Project settings · Targets), so the repo has its files.
Each step's agent gets its definition as that harness's own system prompt: Claude Code's agent
file, Codex's developer instructions, Pi's `--append-system-prompt`. Pi takes no MCP servers, so a
step that needs an outside tool (a tracker) cannot run on it.

**Test** starts the agent and opens a session (no tokens spent): it reports sign-in problems in plain
words and loads the models the agent offers you. The choice is saved in `.flowbench/config.json`
(gitignored); FlowBench never asks for or stores keys.

Files: attach them with 📎 or drop them on the panel (text, code, Markdown, JSON, YAML, HTML as its
text, images if the agent takes them; 256 KB of text per file). To let the agent open files by path,
name their folders: `FLOWBENCH_READ_DIRS=D:\programing\pad npm run dev` (path-separated). Reads
outside those folders are refused; the agent runs in an empty folder otherwise.

When the agent asks before running a tool, the question shows in the panel with its options. Chats
are saved per workflow in `.flowbench/chat/<harness>.json` (gitignored) and in localStorage; a reload
restores the conversation, and the next message resumes the same agent session when the agent, model,
folder and instructions are unchanged (otherwise it starts a fresh one). **History** reopens an
earlier chat. Each answer shows one summary row of its tool calls ("✎ 14 edits · 0 errors left"),
which opens to the list, and its cost when the agent reports one. ◧ and ◨ in the header hide the
Blocks panel and the Inspector, and ⤢ in the panel shows the agent only. `FLOWBENCH_CLAUDE=off`
leaves the server out; a static build (`vite build`) has none, and the panel says so.

## What a compiled harness looks like

`flowbench compile` writes this folder; the web app's **Download .zip** holds the same files and
the same tree hash. `payload/` is what lands in a repo: `payload/flowbench/` becomes
`.flowbench/`, `payload/claude/` `.claude/`, `payload/agents/` `.agents/`, `payload/codex/`
`.codex/` and `payload/pi/` `.pi/`. Compiled for `claude,codex,pi`:

```text
ship-0.1.0/
├── README.md                 what it does, its targets, commands, agents and per-repo values
├── harness.json              the workflow it was compiled from
├── harness.lock.json         name, version, compiler and kit versions, targets
├── manifest.json             steps, connections, artifacts and entries, for fb.sh
├── origins.json              which step or Library entity wrote each line
├── install.sh, uninstall.sh  dress / undress without the CLI (node bin/dress.mjs)
├── bin/dress.mjs
└── payload/
    ├── flowbench/            shared: bin/fb.sh, manifest.json, jobs/, rules/, scripts/, artifacts/
    │   ├── agents/           shared by Codex and Pi: each agent's role (its system prompt)
    │   └── targets/          codex/launch.sh, pi/launch.sh: how fb.sh dispatch starts an agent step
    ├── claude/               Claude Code only
    │   ├── agents/           spec-writer.md, planner.md, test-designer.md, owner.md (native subagents)
    │   └── skills/           ship/ (the /ship entry), ship-run/, build-run/, write-plan/
    ├── agents/skills/        Codex and Pi: ship/, ship-run/, build-run/ (exec prose), write-plan/;
    │                         Codex adds agents/openai.yaml (only when named: $ship)
    ├── codex/rules/          flowbench.rules: the Bash permissions as Codex command rules
    ├── pi/                   prompts/ship.md (the /ship entry), extensions/flowbench-guard.ts
    ├── settings.json         Claude permissions, merged into .claude/settings.json
    ├── codex-hooks.json      agent hooks, merged into .codex/hooks.json
    ├── claude-md-block.md    one marked block for CLAUDE.md
    ├── agents-md-block.md    one marked block for AGENTS.md (Codex, Pi)
    ├── gitignore.lines       lines for .gitignore
    ├── gitattributes.lines   lines for .gitattributes: LF for every folder of harness files
    └── config.env            per-repo values, written once
```

Claude Code runs each agent step as a native subagent. Codex and Pi run in **exec mode**: the
orchestrator (your interactive session) runs `fb.sh dispatch`, which starts the step headless
through the target's launcher (`codex exec`, `pi -p`) with that agent's role, model, tools and
sandbox, and prints its `REPORT` line. Gates always ask in your session.

## How dressing works

Dress is a dry run unless you pass `--apply`. Nothing is written when there is a blocker: the target
is not a git repo, a file it would touch has uncommitted changes, it is dressed with another
harness, or `settings.json` is not valid JSON. The lock (`.flowbench/lock.json`) is written
last; base copies of what was written live in `.flowbench/base/<path>.base` (the suffix keeps Claude Code from loading them).

| File | First dress | Re-dress / upgrade | Undress |
|---|---|---|---|
| Harness files (agents, skills, `.flowbench/`) | created; an existing file of yours is a conflict | unchanged → skip; untouched → update; you edited it → 3-way merge, or a conflict with `<file>.flowbench-new` beside it | removed if unedited; edited files are kept and reported |
| `.claude/settings.json`, `.codex/hooks.json` | our entries added after yours; your values never changed | entries the new version dropped are removed | our entries removed; your original bytes come back |
| `CLAUDE.md`, `AGENTS.md` | one marked block appended; your text kept | the block is replaced | the block is removed |
| `.gitignore`, `.gitattributes` | missing lines appended | missing lines appended | our lines removed |
| `.flowbench/config.env` | written once, with `--set name=value` | never changed: it is yours | removed if unedited |

A second dress with the same harness changes nothing (not even the lock). `--force` turns conflicts
into a `.bak` copy plus overwrite.

The `.gitattributes` lines (`.flowbench/** text eol=lf`, `.claude/agents/** text eol=lf`, … one per
folder of harness files) keep a clone or worktree LF under `core.autocrlf=true` (Git for Windows):
`fb.sh` checks those files' sha256 against the lock, and bash cannot run a script with CRLF.

One repo can be dressed for several targets at once, with one lock: it lists the targets, the
target each file belongs to (`shared` = all of them), and every merge it made. Dressing again with
fewer targets is an upgrade: the dropped target's files are removed (edited ones are kept and
reported) and its merges taken out, so its files come back to your bytes. A repo dressed by kit
0.3 (runtime in `.claude/flowbench/`) moves to `.flowbench/` on its next dress.

## Repo layout

| Path | What |
|---|---|
| `packages/schema` | the workflow format (`flowbench.workflow/v1`): types, zod schema, JSON Schema |
| `packages/core` | pure: validate (rules C*/F*), compile to a FileTree with origins, plan dress / undress |
| `packages/kit` | the runtime shipped in every harness: `fb.sh`, `install.sh`, `uninstall.sh`, `bin/dress.mjs` |
| `packages/cli` | the `flowbench` command, the only package that touches disk |
| `packages/mcp` | the `flowbench-mcp` server: tools an AI agent uses to build and check a workflow file |
| `packages/studio` | the local server behind the editor's agent panel: an ACP client that runs Claude Code, Codex or Gemini CLI with the flowbench tools on the open workflow |
| `skills/flowbench-author` | the authoring skill (installed for this repo in `.claude/skills/`) |
| `apps/web` | the web app (Vite + React + React Flow); core runs in the browser |
| `fixtures/` | `pad-like/` (the example, v2 and the golden harness), `invalid/` (one file per rule) |
| `tests/e2e` | dress on throwaway git repos, and the Playwright web flow (screenshots in `tests/e2e/screenshots/`) |
| `examples/demo` | `npm run demo` and a captured transcript |

## Docs

- [01 · Goal](docs/01-goal.md): scope, decisions and the success criteria SC1–SC10
- [02 · Dev workflow](docs/02-dev-workflow.md)
- [03 · Product design](docs/03-product-design.md): the screens
- [04 · Architecture](docs/04-architecture.md): format, rules, compile, dress, CLI, tests
- [05 · Tasks](docs/05-tasks.json)
- [fb.sh contract](docs/fb-sh-contract.md)

## License

FlowBench is **source-available** under the [PolyForm Noncommercial License 1.0.0](LICENSE.md).

- **Free for non-commercial use:** personal projects, study, research, hobby work, and use by
  schools, charities, public bodies and other non-profits. You may use, change and share it for
  those purposes, keeping the license and its `Required Notice` line.
- **Commercial use** (inside a company, in a paid product or service) needs a separate commercial
  license. To ask for one, open an issue or contact the owner through
  [github.com/assafcaf](https://github.com/assafcaf).

This is not an OSI "open source" license, because it does not allow commercial use. The copyright
holder keeps the right to offer commercial licenses, and to license future versions differently.

**Contributing:** by sending a contribution (a pull request, a patch), you agree that it can be
distributed under this license and under the commercial licenses the owner offers.
