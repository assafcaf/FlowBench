# FlowBench compiler

FlowBench turns a workflow you draw (steps, agents, gates, loops, typed artifacts) into a
**Claude Code harness**: subagents in `.claude/agents/`, entry and runner skills in
`.claude/skills/`, job prompts, permissions for `settings.json`, a `CLAUDE.md` block and a small
runtime (`fb.sh`) that counts loops and records gate decisions. The compiler is deterministic
(same workflow, same bytes, same hash). It **dresses** a repository with the harness safely: your
own files are merged, never silently overwritten, and `undress` puts the repo back as it was.

![The workflow editor: the PAD-like example with a block selected](apps/web/screenshots/canvas-selected-light.png)

## Setup

### 1. What you need

| Tool | Version | Why |
|---|---|---|
| [Node.js](https://nodejs.org) | 20 or newer (22 recommended) | builds and runs everything |
| git | any recent version | dressing works on git repos |
| bash | macOS/Linux bash, or Git Bash on Windows ([Git for Windows](https://git-scm.com/download/win)) | the harness runtime `fb.sh` |
| An AI agent, signed in | [Claude Code](https://docs.claude.com/en/docs/claude-code) (or Codex / Gemini CLI) | the editor's agent panel, and running a dressed repo |

### 2. Install and build

```sh
git clone https://github.com/assafcaf/FlowBench.git
cd FlowBench
npm install
npm run build
```

`npm run build` builds the kit, the `flowbench` CLI and the MCP server. Check it worked:

```sh
npm run flowbench -- validate fixtures/pad-like/workflow.json    # prints the check results
```

### 3. Open the editor

```sh
npm run dev
```

Open <http://localhost:5173>. The PAD-like example loads; **Open…** opens your own workflow file.

### 4. Set up the agent panel (optional)

1. Sign in to your agent once, in a normal terminal: `claude`, then `/login` (Claude Pro/Max), or set
   `ANTHROPIC_API_KEY`. For Codex or Gemini CLI, install and sign in as shown in the table under
   [Or ask an AI agent inside the editor](#or-ask-an-ai-agent-inside-the-editor).
2. In the editor, open the ✦ Agent panel, then ⚙ **Settings · Agent**. Pick the agent, press
   **Test** (it checks sign-in without spending tokens), pick a model and **Save**.
3. To let the agent read files on your disk, start the editor with their folders:

   ```sh
   FLOWBENCH_READ_DIRS=/path/to/folder npm run dev                 # macOS / Linux / Git Bash
   $env:FLOWBENCH_READ_DIRS='D:\path\to\folder'; npm run dev       # Windows PowerShell
   ```

### 5. Dress a repository with your workflow

```sh
npm run flowbench -- compile my.workflow.json --out .work/my-harness
npm run flowbench -- dress   .work/my-harness ../my-repo            # dry run: shows the plan
npm run flowbench -- dress   .work/my-harness ../my-repo --apply    # writes it
```

The target must be a git repo with no uncommitted changes in the files the harness touches. In the
dressed repo, run `bash .claude/flowbench/bin/fb.sh preflight` (it prints `PREFLIGHT OK`), commit,
start `claude` and type the workflow's entry command, e.g. `/ship <request>`.
`npm run flowbench -- undress ../my-repo --apply` puts the repo back as it was.

### 6. Let Claude Code build workflows from the terminal (optional)

From the FlowBench folder: `claude mcp add --scope project flowbench -- node packages/mcp/dist/server.js`.
See [Let an agent build a workflow](#let-an-agent-build-a-workflow).

### Troubleshooting

- **Port 5173 is busy:** Vite picks the next free port and prints it.
- **`npm run gate` on Windows:** set `FLOWBENCH_SKIP_E2E=1` first; the end-to-end tests need a Unix shell.
- **The panel says there is no server:** you opened a static build. Use `npm run dev`.
- **Test says "not signed in":** run the agent's own login command in a terminal, then press Test again.

## Quick start

Needs Node 20+, git and bash.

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
```

Then, in the dressed repo: `bash .claude/flowbench/bin/fb.sh preflight` (prints `PREFLIGHT OK`),
commit, start `claude` and type the entry command, e.g. `/ship <request>`.

`npm run gate` runs typecheck, lint, unit tests, the golden tree and the e2e tests.

## Setup guide

A step-by-step install on a fresh machine (Windows, macOS or Linux). Quick start above is the short
version.

### 1. Install the prerequisites

| Tool | Version | Check | Get it |
|---|---|---|---|
| Node.js | 20 or newer (22.13+ recommended) | `node -v` | [nodejs.org](https://nodejs.org) or nvm / nvm-windows |
| npm | comes with Node | `npm -v` | |
| Git | 2.28 or newer | `git --version` | [git-scm.com](https://git-scm.com); on Windows, Git for Windows (it includes Git Bash) |
| bash | any | `bash --version` | macOS/Linux: built in. Windows: Git Bash, from Git for Windows |

On Windows, run the `npm run demo` and `bash …/fb.sh` commands from **Git Bash**. Everything else
works in PowerShell too.

### 2. Get the code

```sh
git clone https://github.com/assafcaf/FlowBench compiler-app
cd compiler-app
git checkout claude/project-thread-tqr82t     # the branch this README describes, until it is merged
```

### 3. Install and build

```sh
npm install        # all workspaces, including the Claude Code ACP agent for the agent panel
npm run build      # the runtime kit, the flowbench CLI and the flowbench MCP server
```

`npm run build` writes `packages/cli/dist/cli.js` and `packages/mcp/dist/server.js`. Run it again after
pulling changes to `packages/core`, `packages/kit`, `packages/cli` or `packages/mcp`.

### 4. Check it works

```sh
npm run flowbench -- validate fixtures/pad-like/workflow.json   # prints "… valid, no problems."
npm run demo                                                    # ends with PREFLIGHT OK
```

### 5. Start the editor

```sh
npm run dev
```

Open the address Vite prints (usually http://localhost:5173). Your workflow is kept in the browser.
Use **Save .json** and **Open…** in the sidebar to move it to and from a file.

### 6. Set up the agent panel (optional)

The ✦ **Agent** button opens a chat with an AI coding agent that edits the open workflow. It runs on
your machine with **your own** sign-in, and FlowBench never asks for or stores keys.

1. **Sign in to at least one agent** in a terminal, once:

   | Agent | Install | Sign in with a subscription | Or an API key in the environment |
   |---|---|---|---|
   | Claude Code | included by `npm install` | `claude`, then `/login` (needs the [Claude Code CLI](https://docs.claude.com/en/docs/claude-code)) | `ANTHROPIC_API_KEY` |
   | Codex | `npm install -g @zed-industries/codex-acp@0.16.0 @openai/codex` | `codex login` | `OPENAI_API_KEY` |
   | Gemini CLI | `npm install -g @google/gemini-cli@0.71.1` | `gemini`, then "Login with Google" | `GEMINI_API_KEY` |

2. In the editor, open **⚙ Settings · Agent** (in the panel header, or http://localhost:5173/#/settings).
   Pick the agent and press **Test**: it should say "✓ Works" and list the models. Choose a model and
   press **Save**. The choice is stored in `.flowbench/config.json`, which is not committed.
3. **Optional, to let the agent read documents by path:** start the editor with the folders it may
   read. Reads anywhere else are refused, and the agent never writes files.

   ```powershell
   $env:FLOWBENCH_READ_DIRS = 'D:\docs\my-process'; npm run dev     # PowerShell
   ```

   ```sh
   FLOWBENCH_READ_DIRS=~/docs/my-process npm run dev                # bash; separate folders with : (; on Windows)
   ```

   You can always attach a file to a message with 📎 instead.

Other switches: `FLOWBENCH_CLAUDE_MODEL=sonnet` sets the default Claude model, and
`FLOWBENCH_CLAUDE=off` turns the panel's server off.

### 7. Use the flowbench tools from Claude Code (optional)

To let a Claude Code session in a terminal build workflows with the same tools, register the MCP
server from the repo root, after `npm run build`:

```sh
claude mcp add --scope project flowbench -- node packages/mcp/dist/server.js
```

Or copy [`docs/mcp.example.json`](docs/mcp.example.json) to `.mcp.json`. The `flowbench-author` skill in
`.claude/skills/` is picked up automatically.

### Troubleshooting

| Symptom | Fix |
|---|---|
| `npm run dev` says the port is in use | Another dev server is running. Stop it, or use the address Vite prints. |
| The panel says it needs the local server | You opened a static build. Start the editor with `npm run dev`. |
| Test says the agent is not signed in | Run the sign-in command from step 6 in a terminal, then press Test again. |
| Test says the agent is not installed | Install it with the command shown on the settings page, then reload the page. |
| The panel was cleared after you pulled or edited code | The dev server reloaded the page. Your chat is saved and comes back. An answer that was running is stopped. |
| `npm run demo` fails on Windows | Run it from Git Bash, not PowerShell. |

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

## What a compiled harness looks like

`flowbench compile` writes this folder; the web app's **Download .zip** holds the same files and
the same tree hash. `payload/` is what lands in a repo (`payload/claude/` becomes `.claude/`).

```text
ship-0.1.0/
├── README.md                 what it does, its commands, agents and per-repo values
├── harness.json              the workflow it was compiled from
├── harness.lock.json         name, version, compiler and kit versions
├── manifest.json             steps, connections, artifacts and entries, for fb.sh
├── origins.json              which step or Library entity wrote each line
├── install.sh, uninstall.sh  dress / undress without the CLI (node bin/dress.mjs)
├── bin/dress.mjs
└── payload/
    ├── claude/
    │   ├── agents/           spec-writer.md, planner.md, test-designer.md, owner.md
    │   ├── skills/           ship/ (the /ship entry), ship-run/, build-run/, write-plan/
    │   └── flowbench/        bin/fb.sh, manifest.json, jobs/, rules/, scripts/, artifacts/
    ├── settings.json         permissions, merged into .claude/settings.json
    ├── claude-md-block.md    one marked block for CLAUDE.md
    ├── gitignore.lines       lines for .gitignore
    └── config.env            per-repo values, written once
```

## How dressing works

Dress is a dry run unless you pass `--apply`. Nothing is written when there is a blocker: the target
is not a git repo, a file it would touch has uncommitted changes, it is dressed with another
harness, or `settings.json` is not valid JSON. The lock (`.claude/flowbench.lock.json`) is written
last; base copies of what was written live in `.claude/flowbench/base/<path>.base` (the suffix keeps Claude Code from loading them).

| File | First dress | Re-dress / upgrade | Undress |
|---|---|---|---|
| Harness files (agents, skills, `.claude/flowbench/`) | created; an existing file of yours is a conflict | unchanged → skip; untouched → update; you edited it → 3-way merge, or a conflict with `<file>.flowbench-new` beside it | removed if unedited; edited files are kept and reported |
| `.claude/settings.json` | our entries added after yours; your values never changed | entries the new version dropped are removed | our entries removed; your original bytes come back |
| `CLAUDE.md` | one marked block appended; your text kept | the block is replaced | the block is removed |
| `.gitignore` | missing lines appended | missing lines appended | our lines removed |
| `.claude/flowbench/config.env` | written once, with `--set name=value` | never changed: it is yours | removed if unedited |

A second dress with the same harness changes nothing (not even the lock). `--force` turns conflicts
into a `.bak` copy plus overwrite.

### Or ask an AI agent inside the editor

`npm run dev` also starts the local server behind the editor's **agent panel** (the ✦ Agent button in
the header). Type what you want ("add a human approval gate before the end, with a retry loop"): the
agent works on the open workflow with the same flowbench tools, each change shows on the canvas as it
happens, and one **Undo** takes back a whole answer. The conversation carries on until **New chat**;
the agent is told what is selected on the canvas.

**Pick the agent and model** on **Settings · Agent** (⚙ in the panel, or `#/settings`). The panel is an
[Agent Client Protocol](https://agentclientprotocol.com) client, so it runs any ACP agent with its own
sign-in, and the work counts against that subscription:

| Agent | Sign in (subscription) | Install |
|---|---|---|
| Claude Code | `claude`, then `/login` (Claude Pro/Max), or `ANTHROPIC_API_KEY` | included (`@agentclientprotocol/claude-agent-acp` 0.113.0) |
| Codex | `codex login` (ChatGPT plans), or `OPENAI_API_KEY` | `npm i -g @zed-industries/codex-acp@0.16.0 @openai/codex` |
| Gemini CLI | `gemini`, then Login with Google, or `GEMINI_API_KEY` | `npm i -g @google/gemini-cli@0.71.1` |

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
