# Drive runs from Claude (MCP)

The `flowbench` MCP server (`packages/mcp`, `npm run build` → `packages/mcp/dist/server.js`) has two groups of tools:

- **Authoring tools** work on a `workflow.json` file: `new_workflow`, `add_step`, `connect`, `validate`, `compile_preview` and the rest.
- **Run tools** drive runs in the FlowBench app running on this machine. They are listed below.

The run tools are a thin client of the app's own HTTP API (`/__flowbench/claude/runs…`). They don't start an agent of their own, so there is only ever one run:

- **One run on both sides.** A run started from Claude shows in the app's Runs at once, and a run started in the app is visible to Claude.
- **Answers carry over.** A gate answered in either place shows as answered in the other.
- **Same checks.** Starting a run goes through the app's checks and refusals, exactly as it does from the app.

```
Claude Code / Claude Desktop ──stdio──▶ flowbench-mcp ──HTTP (localhost)──▶ FlowBench app ──ACP──▶ orchestrator + agents
                                                                             (owns every run, fb.sh state on disk)
```

## Tools

| Tool | What it does | Annotations |
|---|---|---|
| `find_workflow` | Finds the workflows that fit a use case described in words, across every project in the app (newest saved version each), plus a `file`. Ranked by shared words and synonyms; each match has why, a summary, and the keys `start_run` needs. See [search.md](search.md). | read-only |
| `list_repos` | Lists the repos the app may run in. For each repo: dressed or not, harness, workflows ready to run (command and inputs), git branch and dirty files, and its newest unfinished run. | read-only |
| `list_runs` | Lists runs newest first, filtered by `state` (or `unfinished`) and search `q`. Uses the app's search. | read-only |
| `get_run` | Shows one run: the steps, who works inside them now, what waits on a person, its files and the last transcript lines. `detail: summary \| full`. | read-only |
| `list_needs` | Lists everything open that waits on a person: gates, halts, questions and permissions. Each item comes with its answer options. | read-only |
| `answer_need` | Answers one item with an option id. A question takes the reply as text. A wrong option is refused, and the refusal lists the valid ones. | write |
| `start_run` | Starts a run. In a dressed repo pass `repo` (+ `command`). From an app project pass `repo` + `project` + `workflow` (as `find_workflow` gives them). From a workflow file pass `repo` + `file`, and the app compiles, checks, dresses, commits, preflights and starts it. `dryRun` writes nothing and lists the repo `settings` the run asks for (a step's need lists its plugin choices and the one the repo points at); pass them as `settings` (e.g. `{"use_tracker": "jira"}`), saved to the repo's `.flowbench/config.env`, as the Run dialog does. | write |
| `wait_for_run` | Blocks until the run needs someone, stops or ends. With `until: change` it returns on any step change instead. Without `run`, it waits on every unfinished run. Default 90 s, up to 600 s. | read-only |
| `message_run` | Steers the orchestrator, or one agent inside a step (`agent` = a lane id from `get_run`). `now` interrupts the current turn. | write |
| `read_run_file` | Reads a file the run wrote (or lists a folder), in 30,000-character pages using `offset`. | read-only |
| `stop_run` / `resume_run` | Stops the current turn, or carries on from where it stopped. | idempotent |
| `restart_run` | Starts the run over from scratch as a new run, linked to the old one. | write |
| `continue_run` | Continues a run that is not running (stopped or ended) on a newer version of its workflow (its project's newest saved version): a linked run from its last commit that carries the finished steps that still hold (ADR-0059). `dryRun` lists each step as keep, again, new or gone; `rerun` runs kept steps again, and what follows; `settings` as for `start_run`. See docs/runs-update.md. | write |
| `abandon_run` | Ends the run for good, with a reason. | destructive |
| `record_result` | Records what a published version's harness achieved on one task: `trials`, `successes`, and optionally `tokens`, `usd`, a `note` and a `link`. Any run counts, on the engine or elsewhere. Kept under the version's harness pin (ADR-0064). Say what ran with `ran_form` and `ran_hash`: a `build` hash must be the pin; an `installed` hash (from the repository's harness lock file) is kept as said. `context` holds what the pin leaves out (runner, model, commit). `key` is required: the same key on a retry records once. | write |
| `withdraw_result` | Withdraws a result recorded by mistake, with a `reason`. It stays listed, marked, and no summary counts it. | write |
| `get_results` | A version's results per task (split by a `context` key with `by`) and over all tasks: trials, successes, rate and its 95% interval, costs, how many ran an installed harness, and the `newest` results. | read-only |

A run can be named by its rid, its fb.sh run id or `#n`. Every answer is short JSON with a `next` hint.

The usual loop is: `list_repos` → `start_run` → `wait_for_run` → `answer_need` → `wait_for_run` again, until the run is `done`.

### Why this shape

The research is in the project files at `flowbench/runs/mcp-research.md`. It looked at Temporal, Buildkite, CircleCI, Airflow and Prefect MCP servers, GitHub's MCP server, the MCP spec and Claude Code's limits.

- **One tool per action, named verb_noun.** Temporal, Buildkite, CircleCI and Airflow do this. Each tool then carries honest annotations, so a client can allow the read-only tools and ask before the others. GitHub's newer tools take a `method` argument (one tool for cancel and rerun), which mixes a harmless action with a destructive one under one permission.
- **A bounded blocking wait instead of polling.** Buildkite's `wait_for_build` is the precedent: it waits per call and the agent calls it again. Claude Code moves a call that runs past about 2 minutes to the background, so the default is 90 s. Progress notifications every 20 s keep a longer wait from hitting the idle timeout. MCP Tasks would do the same job, but the spec now keeps them in an optional extension that clients may not support, so they're left for later.
- **What waits on a person is data.** Each item lists its question, its options and what each option leads to. The answer is checked against those options. This follows Temporal's approve/reject signals and Buildkite's `unblock_job`.
- **Short answers.** Transcript lines are cut to one line each and files are paged, keeping each answer under Claude Code's 10k-token warning.
- **No side talks.** The calling Claude already is the conversation beside the run. It reads run files and steers with `message_run`, so opening another agent inside it would add nothing.
- **A stdio proxy to the local API, not a second server in the app.** The app's runs API answers only this machine (`isLocal`). Its POSTs require `application/json` and refuse cross-site browser requests. The proxy adds no new way in.

## Set it up

1. Build the server once in your FlowBench checkout (again after you pull changes to it):

   ```
   npm install
   npm run build
   ```

2. Run the app (`npm run dev`, usually <http://localhost:5173>). The tools find it on localhost ports 5173–5179. With more than one app running, pick one with `FLOWBENCH_URL`.

3. The app may only run in folders listed in `FLOWBENCH_READ_DIRS` (set when the app starts) or added in the Run dialog. `list_repos` shows which folders those are.

### Claude Code

Add the server to the repo's `.mcp.json` (shared) or to your user config. The command is `node`, and its argument is the absolute path to `dist/server.js`:

```json
{
  "mcpServers": {
    "flowbench": {
      "type": "stdio",
      "command": "node",
      "args": ["D:\\programing\\FlowBench\\compiler-app\\packages\\mcp\\dist\\server.js"],
      "env": { "FLOWBENCH_URL": "http://localhost:5175" }
    }
  }
}
```

Or run it from a terminal:

```
claude mcp add flowbench --scope user -e FLOWBENCH_URL=http://localhost:5175 -- node D:\programing\FlowBench\compiler-app\packages\mcp\dist\server.js
```

`/mcp` in Claude Code shows the server and its tools. To skip the prompts for the read-only tools, allow them in `.claude/settings.json`:

```json
{ "permissions": { "allow": ["mcp__flowbench__find_workflow", "mcp__flowbench__list_repos", "mcp__flowbench__list_runs", "mcp__flowbench__get_run", "mcp__flowbench__list_needs", "mcp__flowbench__wait_for_run", "mcp__flowbench__read_run_file"] } }
```

### Claude Desktop

Open Settings › Developer › Edit Config. That opens `%APPDATA%\Claude\claude_desktop_config.json` on Windows. Add the same block under `mcpServers` (without `"type"`), then restart Claude Desktop.

Claude Desktop has no working folder, so pass `file` to `start_run` as an absolute path.

## Dogfooding: feature work through FlowBench's own workflow

1. Dress a repo with the feature workflow from Claude. This compiles `examples/dogfood/feature.workflow.json`, dresses the repo, commits and starts the run:
   `start_run { repo: "FlowBench", file: "D:\\…\\examples\\dogfood\\feature.workflow.json", input: "<the feature request>" }`.
   After that the repo is dressed, so a later run only needs `start_run { repo: "FlowBench", command: "/feature", input: "…" }`.
2. `wait_for_run` until it needs you. Read the design with `read_run_file`, then `answer_need` the gate, or look at it in the app.
3. Each run works in its own worktree on its own branch (`flowbench/<run id>`), so several can run side by side.

## Limits

- **The app must be running** on the same machine. A cloud Claude session can reach it only through a session on that machine.
- **No project from a file.** A run started from a file has no app project, so it shows in every project. Pass `project` (the app's project id) to tie it to one. App projects and saved versions live in the browser, so the MCP server can't list them. It lists dressed repos instead.
- **No delete over MCP.** Deleting a run removes branches and worktrees. That stays in the app, where Delete shows what goes first.
