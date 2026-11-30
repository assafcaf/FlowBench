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

Codex and Pi do not get plugins yet (warning T8).

## Credentials never live in a workflow

A workflow is versioned, shared and copied into every repo it dresses, so a token in it leaks.
**F23** refuses one: a header or variable whose name says token, key, secret, password or auth may
only be `${NAME}` (e.g. `Bearer ${GITHUB_TOKEN}`), and no value may have the shape of a known token
(`ghp_…`, `ATATT…`, `xoxb-…`, `user:pass@`…). Claude Code expands `${NAME}` from the environment it
starts in. Remote servers with OAuth (Atlassian, Linear, Sentry) need nothing at all.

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
