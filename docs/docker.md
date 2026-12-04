# FlowBench on Docker

One container per service process, one compose file, one volume per service's data (ADR-0032).
The npm dev previews (`startApp`) are unchanged; this runs the same code in containers.

```
                    this machine (loopback only)
                 :5180                 :7430
                   │                     │
┌──────────────────▼──┐   ┌──────────────▼───────────────────┐
│ web                 │──▶│ gateway                          │
│ editor + door       │   │ + Compiler, Registry, Library    │
└──┬──────────────────┘   └──────┬──────────────┬────────────┘
   │ /repos                      │              │   (compose network only)
   │                    ┌────────▼──────┐  ┌────▼─────────┐
   │                    │ engine        │  │ assistant    │
   │                    │ + workers:    │  │ ACP agent    │
   └───── /repos ──────▶│ git, bash,    │  └──────────────┘
                        │ Python, agents│
                        └───────────────┘
volumes: engine · assistant · gateway · registry · library · web · keys · web-token
```

| Service | Image target | Data volume | Published |
|---|---|---|---|
| `keys` (runs once) | `gateway` | `keys` (service tokens and the launch key, 0600) | no |
| `engine` | `engine` | `engine` (run log, leases, run workspaces); `/tools` read-only, the tool servers' files | no |
| `assistant` | `assistant` | `assistant` (conversations, the editor's instructions); `/repos` read-only, which the editor reads without asking. Its editor profile runs the workflow tools, which edit a project's draft through the Gateway as the person | no |
| `gateway` | `gateway` | `gateway`, `registry`, `library` (one each) | 127.0.0.1:7430 |
| `web` | `web` | `web` (build cache) | 127.0.0.1:5180 |

## Start

1. Docker Desktop (Windows, macOS) or Docker Engine with compose v2 (Linux).
2. `cp .env.example .env`, then set:
   - `FLOWBENCH_REPOS_DIR`: the folder holding your repositories (Windows: `D:/programing/FlowBench/repos`).
   - Optional, `FLOWBENCH_ENGINE_REPOS`: a repository under another name than its folder's, at `/repos/<folder>`, for example `{"org/app":"/repos/app"}`. Every git repository in the folder is already one by its folder's name (ADR-0044).
   - `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) or `ANTHROPIC_API_KEY`.
3. `npm run docker:up` (`docker compose up -d --build --wait`, then the old images are removed:
   see "Old images"), then open http://127.0.0.1:5180.

`docker compose logs -f engine` follows one service; `docker compose restart engine` restarts one
without touching the others; `docker compose down` stops all and keeps every volume;
`docker compose down -v` also deletes the data.

## The Run dialog

The page asks the Gateway, and the Gateway passes each Run dialog request (the list of
repositories, a row's fix, the plan, the launch and its progress) to the web container's studio
server at `http://web:5173/__flowbench/claude`, with a grant for that one request signed with
`launcher.key` (ADR-0033). The studio answers nothing else from off its own loopback, so the
compose network cannot drive it.

The list shows every folder in `FLOWBENCH_REPOS_DIR` (mounted at `/repos`, `FLOWBENCH_REPOS_ROOT`
in the web container and `FLOWBENCH_ENGINE_REPOS_ROOT` in the engine), read each time the dialog
opens, plus any in `FLOWBENCH_ENGINE_REPOS` (ADR-0044). No restart is needed to add one:

- **Clone a repository…** takes a public https address (GitHub, GitLab…) and an optional folder
  name. The web container runs `git clone` into a hidden `.cloning-<name>` folder and moves it to
  `<name>` once it finished; the list shows it cloning, then the repository. A repository that asks
  to sign in fails with words that say so: put a private one in the folder yourself.
- **New repository…** makes `<name>` with git on main, a README and a first commit.
- A folder put in `FLOWBENCH_REPOS_DIR` by hand shows up the next time the dialog opens.

"Add a folder…" (the computer's folder picker) is not offered in containers: it opens a picker on
the machine the server runs on.
The dress commit is authored as `FlowBench <flowbench@localhost>` unless the repository names its
own author: `git config user.name …` and `git config user.email …` inside it (its own config wins).

## Codex and Pi

A Library agent says which harness it runs on ("Runs on" in its form: Claude Code, Codex or Pi;
ADR-0043). The engine image carries the ACP agents for both (`codex-acp`, `pi-acp` and Pi, pinned
in `docker/agents/`), and compose starts them with a default `FLOWBENCH_ENGINE_AGENTS`. They only
need a sign-in, kept in the `codex-home` and `pi-home` volumes:

- **Codex:** set `OPENAI_API_KEY` (or `CODEX_API_KEY`) in `.env`. To use your ChatGPT sign-in
  instead, sign in with Codex on your own machine (`codex login`) and copy its `auth.json` in once:
  `docker compose cp ~/.codex/auth.json engine:/home/node/.codex/auth.json`, then
  `docker compose exec -u root engine chown node:node /home/node/.codex/auth.json`. (The image
  carries `codex-acp`, which holds Codex itself, but not the `codex` command line.)
- **Pi:** set the key of the provider your agent's model uses (`ANTHROPIC_API_KEY`,
  `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`) in `.env`, or run
  `docker compose exec -it -u node engine pi` and `/login`.

The agent's model for that harness comes from its `models` (e.g. `{"codex": "gpt-5.2-codex"}`,
`{"pi": "anthropic/claude-sonnet-4-5"}`), set over ACP; a name the agent does not offer fails the
step and lists what it offers. Codex runs with its own sandbox off (`mode: full-access`): the
container is the sandbox, and Codex's sandbox needs bubblewrap, which the image does not carry.
Pi cannot be given tool servers yet, so a step with needs cannot run on Pi (compile error T9).

A run whose agents need a harness the engine does not run is refused in the Run dialog and at
start, naming the setting. To change the commands, set `FLOWBENCH_ENGINE_AGENTS` in `.env` (a JSON
object keyed by harness, each an ACP agent as in `FLOWBENCH_ENGINE_AGENT`, plus `options` set by
id); `{agent}`, `{cwd}`, `{role}` and `{roleFile}` are filled per turn, `{x|json}` as a JSON string.

## Tool servers (a tracker, …)

A step that needs an outside tool gets the MCP servers its run binds, as the engine knows them by
name (`FLOWBENCH_ENGINE_SERVERS`, ADR-0026). In compose that takes three settings in `.env`, for
any workflow:

- `FLOWBENCH_ENGINE_SERVERS`: the servers as JSON, each keyed by the server name its Library plugin
  gives (a plugin `jira` whose server is `atlassian` needs an `atlassian` entry; the repo's
  `use_<need>` picks the plugin). An HTTP server needs nothing more:
  `{"atlassian":{"type":"http","url":"https://tracker.example/mcp","headers":{}}}`.
  A local one runs in the engine container: `{"atlassian":{"type":"stdio","command":"node","args":["/tools/atlassian/server.js"],"env":{}}}`
  (`npx -y <package>` works too when the network allows it).
- `FLOWBENCH_TOOLS_DIR` (default `./docker/tools`): a folder mounted read-only at `/tools` in the
  engine, for what a local server needs that the image does not have: its script or build, a config
  file. It is never built into an image or committed.
- `FLOWBENCH_TOOLS_ENV` (default `./docker/tools.env`, optional): `KEY=value` lines the engine
  container gets in its environment (a tracker's site, user and token). Keep it out of git; it never
  enters an image. Name a token in a server's `headers` or `env` as `${NAME}` and the engine fills
  it when a turn starts, so the definition holds no secret:
  `FLOWBENCH_ENGINE_SERVERS='{"github":{"type":"http","url":"https://api.githubcopilot.com/mcp/","headers":{"Authorization":"Bearer ${GITHUB_PERSONAL_ACCESS_TOKEN}"}}}'`
  in `.env` (single quotes, so compose leaves `${…}` for the engine) with
  `GITHUB_PERSONAL_ACCESS_TOKEN=…` in this file. A variable named that way, and every
  `FLOWBENCH_*` variable, is kept out of the agents' environment, and the engine (started as root,
  then node: `FLOWBENCH_ENGINE_USER`) keeps its own environment from them too (ADR-0040). A variable
  no server names is still inherited, and so readable by agents.

A server a dressed repository names in its own `.mcp.json` runs the same way, in the engine
container: point its command at `/tools/…` or at a program the image has (`node`, `npx`, `python3`,
`bash`, `git`). After changing any of these, `docker compose up -d` again.

## Dev mode: edits apply without a rebuild

```
npm run docker:dev
```

(`docker compose -f compose.yaml -f compose.dev.yaml up --watch`, plus removing the old images each
rebuild leaves: see "Old images"). Same services, images and volumes, but:

- `docker compose watch` copies every file you change under `packages/`, `apps/`, `skills/` and
  `examples/` into the running containers. It watches on your machine, so it works on Windows,
  where file events do not cross a bind mount, and the containers keep their own Linux
  `node_modules` (never synced).
- The engine, the Assistant and the Gateway run under `tsx watch`: a change to a file one of them
  imports restarts just that service (a few seconds). The engine's runs survive its restart, as
  they survive any engine restart (leases and its volume).
- The web app is Vite's dev server: the page hot-reloads.
- A change to `package.json` or `package-lock.json` rebuilds the images (new dependencies).
- `git pull` is an edit like any other: the changed files are copied and the services restart.

Needs Docker Desktop 4.24 or later (compose 2.22+). `npm run docker:dev-smoke` proves it: an edit
to a Gateway file restarts the Gateway and reaches the web container, with no rebuild. CI runs it.

## Old images

A rebuild moves each tag (`flowbench/engine:local`…) to the new image and leaves the old one
untagged; Docker keeps it until told otherwise. Every FlowBench image carries the label
`io.flowbench.project=flowbench` (the Dockerfile sets it), and the repository removes exactly
FlowBench's untagged images that no container uses (ADR-0039):

| Command | What it does |
|---|---|
| `npm run docker:up` | `docker compose up -d --build --wait`, then removes the old images |
| `npm run docker:dev` | dev mode (`up --watch`); after every rebuild, once compose has restarted the services, removes the old images |
| `npm run docker:prune` | removes the old images now (`docker image prune -f --filter label=io.flowbench.project=flowbench`) |
| `npm run docker:prune -- --unlabelled` | also removes old images built before the label (they set `FLOWBENCH_` variables); once per machine |

Tagged images, other projects' images, any image a container still uses, containers, volumes and
the build cache are never touched. They need Node (24 or later) and the docker CLI on the machine;
no `npm ci` is needed. Extra arguments go to compose: `npm run docker:up -- engine`.

## Notes

- **Ports.** 5180 and 7430 by default (`FLOWBENCH_WEB_PUBLISH`, `FLOWBENCH_GATEWAY_PUBLISH`), so the
  dev previews on 5175/5176 keep working beside it.
- **Repositories on Linux.** The containers run as uid 1000. If your user is another uid, give it
  write access: `chmod -R a+rwX <repos folder>` or `setfacl -R -m u:1000:rwX <repos folder>`.
  Docker Desktop (Windows, macOS) needs nothing.
- **Windows line endings.** The engine works in its own checkout inside its volume. Keep
  `core.autocrlf=false` in repositories whose scripts must stay LF, as for the dev previews.
- **Another agent.** `FLOWBENCH_ENGINE_AGENT` and `FLOWBENCH_ASSISTANT_AGENT` take any ACP agent
  (ADR-0026). Name the harness the engine's agent reads with `"target"` (default `claude`). For
  more harnesses side by side use `FLOWBENCH_ENGINE_AGENTS` (see "Codex and Pi"). Its program must
  be in the image (the lockfiles' agents are).
- **Behind a TLS-inspecting proxy.** Build with the proxy's CA as a build secret:
  `docker build --secret id=ca,src=<ca.pem> ...` (npm trusts it while installing).
- **Harness test.** `npm run docker:harnesses` runs one run whose first step's agent runs on Codex
  and whose second runs on Pi, in the shipped compose with its shipped `FLOWBENCH_ENGINE_AGENTS`,
  through the Run dialog. A fake model inside the engine container plays the model for both, so
  it needs no key; it checks each agent got its own role, model and tools and wrote its output.
  CI runs it in the `docker` job.
- **Smoke test.** `npm run docker:smoke` builds the images, runs one real run end to end through
  the Gateway on the mock agent, checks the web door, restarts everything keeping the volumes, and
  removes them. CI runs it on every PR (`docker` job).
- **Screens test.** `npm run docker:screens` brings the stack up, makes a project and one run
  through the Gateway, then opens every screen in Chromium (projects, home, editor with its
  Assistant, library, compile, dress, project settings, versions, runs with the Run dialog and the
  Inbox, the run, its review, Assistant settings, Find with "Ask the assistant"). It fails on a
  console error, a failed request, any same-origin answer of 400 or more, or any text that points
  at a dev server. It needs Playwright through `NODE_PATH`, as `npm run ui` does. Screenshots land
  in `tests/docker/screens/`. `FB_SCREENS_NO_BUILD=1` skips the build, `FB_SCREENS_KEEP=1` leaves
  the stack up. CI runs it in the `docker` job.

## Base images

Pinned by digest in the `Dockerfile`; upgrade them in their own PR, with the Node version in
`.nvmrc`.

| Image | Used by | Why |
|---|---|---|
| `node:24.23.0-bookworm-slim` | gateway | The smallest glibc Node image; the Gateway runs no agent and no git. |
| `node:24.23.0-bookworm` | engine, assistant, web | The same Node with git, bash, Python 3 and OpenSSH already in it, so the build installs no system package. |
