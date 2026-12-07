# Plugins: outside tools for agents (Jira, GitHub, Linear…)

A **plugin** is a Library primitive (compiler model §3) that brings an outside system's tools to the
agents that list it. In this version a plugin is one or more **MCP servers**. Example: give the
ticket agent the `jira` plugin and it can find, create and move Jira issues.

## In the app

- **Library › Plugins › Add plugin** opens a short catalogue: Jira & Confluence (Atlassian's own
  server, sign in with your account), Jira with an API token (mcp-atlassian, for runs nobody signs
  in to, or Jira Data Center), GitHub, Linear, Sentry, and *Another MCP server*. Picking one adds it
  filled in; nothing to type.
- **An agent's page › Plugins** picks which plugins it uses. The block's card and inspector list
  them with the agent's skills.
- The plugin page says how it **signs in**: once per machine with `/mcp` in Claude Code (OAuth), or
  from named environment variables. **Compile** shows `.mcp.json` with each line's origin.

## What it compiles to (Claude Code)

| File | What |
|---|---|
| `.mcp.json` (json-merge, your servers kept, undress removes ours) | each used plugin's servers |
| `.claude/agents/<agent>.md` | `mcpServers: [<server>]`; with a `tools` list, `mcp__<server>__*` is added (and said in the body) |
| `.claude/settings.json` | `enabledMcpjsonServers` so the harness's own servers need no extra approval |
| `CLAUDE.md` block, harness `README.md` | how each plugin signs in |
| `manifest.json` | `plugins[]` (server names, variable names); `fb.sh preflight` checks the servers are in `.mcp.json` and warns about unset variables |

In engine runs (ADR-0047) the version's plan pins each used plugin's server definition and the engine
hands it to every harness through ACP `mcpServers`, filling only `${NAME}`; no `.mcp.json` is written.
A harness that cannot take tool servers (Pi today) cannot run an agent with plugins or a step with
needs (error T9, from the machine's readiness, else the harness's declared default).

## Credentials never live in a workflow

A workflow is versioned, shared and copied into every repo it dresses, so a token in it leaks.
**F23** refuses one: a header or variable whose name says token, key, secret, password or auth may
only be `${NAME}` (e.g. `Bearer ${GITHUB_TOKEN}`), and no value may have the shape of a known token
(`ghp_…`, `ATATT…`, `xoxb-…`, `user:pass@`…). Claude Code expands `${NAME}` from the environment it
starts in. In Claude Code on your own machine, a remote server with OAuth (Atlassian, Linear,
Sentry) signs in once with `/mcp`. In engine runs (Docker) the engine is the OAuth client
(ADR-0057): a server that answers HTTP 401/403 and reads no token shows **Sign in** in Settings ›
Runs. It opens the provider's consent page in a new tab; the provider returns to FlowBench, and the
engine keeps the token for that server's address and gives it only there, refreshing it as it
nears expiry. **Sign out** forgets it. A plugin whose definition sets its own `Authorization`
header keeps it, and no sign-in is offered for it. A token-based server (for Jira, the
`mcp-atlassian` plugin with `JIRA_API_TOKEN`) still works as before.

## What a run's agents act as (ADR-0047 amendment 1)

A tool server acts as its token, on everything that token reaches. FlowBench cannot narrow a token,
so it says what each one reaches and gives a server that can limit itself the run's repository:

- **The Run dialog lists every credential** under its stages, one line per tool server, e.g.
  "github (the run's tracker): acts as the token in GITHUB_TOKEN, on whatever that token can reach".
  Starting the run consents to that list; the values never leave the engine.
- **`${FLOWBENCH_REPOSITORY}`** is filled per run with the run's repository: the one its branch is
  made in, as that repository's `origin` names it (`owner/name`). Write it where a server takes a
  repository filter, e.g. `--repository ${FLOWBENCH_REPOSITORY}`. A run whose repository has no
  hosted origin is refused when it gives such a server; nothing else is filled in its place.
  github-mcp-server has no repository allowlist (its toolsets, read-only mode and lockdown limit
  what it does, not where), so for it the token is the boundary.
- **Use a fine-grained token** limited to the repositories runs need (on GitHub, a fine-grained
  personal access token or a GitHub App installation on those repositories). A token whose shape
  says it reaches everything its owner can reach (a classic `ghp_` GitHub token, a GitLab `glpat-`,
  an Atlassian `ATATT` or Linear `lin_api_` key) shows "Reaches …" in Settings › Runs and warning
  **M8** before a run. The shapes are one table, `TOKEN_SHAPES` in `@flowbench/contracts`, which F23
  reads too; a new vendor is one row.

## Where a run can push (ADR-0048 amendment 5)

A run may push to its repository's own `origin` and open a pull request when its workflow says so.
Pushing, the branch name and the pull request are the workflow's; the engine does not judge them.

- **The Run dialog says where the run can push**, under the credentials: "Can push to
  https://github.com/acme/shop.git as the token in GH_PUSH". **Push as** lists the secrets the
  machine holds (Settings › Runs); none is picked until you pick one. With none, a push that needs
  a credential fails in git's own words. With no origin, there is nowhere to push. An SSH origin
  takes no token from FlowBench: the dialog says "This origin uses SSH; FlowBench pushes only over
  https with a granted token. Change the origin to https to grant one." FlowBench never converts the
  URL; git uses the machine's own SSH setup, if any.
- **Only git is given the token**, through the engine's own credential helper, for that origin's
  host and for that run only. It is never written to a file, a prompt or the repository, the run's
  agents never inherit it, and it is redacted from the run's log. A wide token is marked as above:
  the engine does not limit what a token reaches, so grant a fine-grained one limited to the
  repositories runs push to.

## Why this shape (research, 2026-11-30)

- **Claude Code**: project servers live in `.mcp.json` with `${VAR}` / `${VAR:-default}` expansion
  in `command`, `args`, `env`, `url`, `headers`; subagents take `mcpServers` (a name reuses the
  session's connection, so one `/mcp` sign-in serves every agent); tools are `mcp__<server>__<tool>`;
  `-p` and Agent SDK sessions (the app's runs) load project servers without asking.
- **Atlassian Rovo MCP server**: `https://mcp.atlassian.com/v2/mcp`, streamable HTTP, OAuth 2.1 by
  default; API tokens only where an admin enables them. The community `mcp-atlassian` server takes
  `JIRA_URL`, `JIRA_USERNAME`, `JIRA_API_TOKEN` from the environment.
- **n8n**: credentials are a separate entity a node references; exported workflows carry no secret.
  **GitHub Actions**: `${{ secrets.X }}` names a secret, never holds it. **Cursor / Claude
  connectors**: integrations are picked from a directory, with "custom server" as the way out.

## Needs: a kind of tool, picked per repo

A workflow stays generic when a step asks for a **kind** of tool instead of a vendor. The ticket
step `needs: ["tracker"]`; one repo files tickets in Jira, another in Linear, with the same workflow
version and hash.

| Where | What |
|---|---|
| Plugin | `provides: ["tracker"]` (free words; the catalogue fills them: Jira, GitHub, Linear → tracker, Sentry → errors) |
| Agent step | `needs: ["tracker"]`, or `[{ "capability": "tracker", "optional": true }]`. The canvas shows a hollow `tracker` chip; the inspector's **Needs** field picks it |
| Repo | `use_tracker=linear` in `.flowbench/config.env` (yours once written). Dress writes it: one choice → picked; several → `flowbench dress … --use tracker=linear`, else left empty |
| Run dialog | An empty required pick is asked as a choice of the plugins that provide it. Only the plugin picked at the project's last start on that repository is preselected; the engine keeps it, with every other setting's value (P17-1, AC29). Nothing is written into the repository |
| Engine | The step's own ACP session gets the picked plugin's servers, and its agent's own plugins' servers, in `session/new` `mcpServers`, as the version's plan pins them (ADR-0047): stdio for every agent, http/sse only where the agent says it takes them. `${NAME}` (and `${NAME:-default}`) is filled from the machine's secrets and never written; `${FLOWBENCH_STEP_DIR}` is the step's folder, and a harness's own name for it (Claude Code's `CLAUDE_PROJECT_DIR`) is mapped in that harness's agent configuration (`folderSlots`). Nothing is added to the prompt |

Before a run starts, the engine checks the version against the machine (ADR-0046): a server's
program that is not there, a `${NAME}` it reads that the machine has no value for, or a harness
that takes no tool servers refuses the start naming it, instead of failing the step that needs it after the steps before it did their
work. `start_run` and `continue_run` (MCP) take the pick as `settings`, like the Run dialog.

Dressing a repo whose own `.mcp.json` already has a server by a plugin server's name stops the dress
when the two differ (theirs is never merged into: the agents meant to use the plugin would reach the
repo's server). Rename or remove theirs, or make it the same.

The pick is a repo setting, so switching a repo from Jira to Linear is one line and needs no
re-dress. The repo's `.mcp.json` does not get the picked server (plugins an agent names directly
still compile there as before). With a tool list, an agent is allowed every choice's tools.

Checks: **F27** (error) an agent that denies a whole server it is given (`mcp__tracker`, `mcp__tracker__*`,
in its disallowed tools or permissions' deny) for a step's need or one of its plugins: the platform never
overrides a denial, so the step could not use it (one denied tool is the person's choice); **F24** a need no Library plugin provides (or whose `use_<need>` clashes with a param);
**F25** (warning) a step that needs a tracker names one vendor of it in its task, agent or skills,
which would be wrong in the other repos: say "the tracker".

Patterns behind it: Kubernetes storage classes (a claim names a class, each cluster maps it to a
provisioner), Dapr components (an app calls "pubsub", each environment picks Kafka or Redis),
Terraform providers (modules require, the root configures), Backstage annotations (per-repo facts in
a file in the repo).
