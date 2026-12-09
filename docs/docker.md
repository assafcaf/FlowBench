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

What you need: Docker Desktop 4.24 or later (Windows, macOS) or Docker Engine with compose v2.22+
(Linux), git, about 4 GB of free memory and 6 GB of disk for the images, and Node 24.11 or later
for the `npm run docker:*` helpers (without Node, use the plain `docker compose` lines below).

1. Get the code: `git clone https://github.com/assafcaf/FlowBench.git`, then `cd FlowBench`.
2. `cp .env.example .env` (Windows: `copy .env.example .env`), then set:
   - `FLOWBENCH_REPOS_DIR`: the folder holding your repositories (default `./repos`; Windows:
     `D:/programing/FlowBench/repos`, forward slashes). It may be empty: add repositories from the app.
   - Your agent's sign-in: `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) or
     `ANTHROPIC_API_KEY`. See "Sign in".
   - Optional, `FLOWBENCH_ENGINE_REPOS`: a repository under another name than its folder's, at `/repos/<folder>`, for example `{"org/app":"/repos/app"}`. Every git repository in the folder is already one by its folder's name (ADR-0044).
3. `npm run docker:up`. It checks the setup first (no `.env` stops it; a missing repositories
   folder or sign-in is said), then runs
   `docker compose up -d --build --wait` and removes old images (see "Old images"). The first build
   takes a few minutes. It ends with `FlowBench is running at http://127.0.0.1:5180`.
   Without Node, `docker compose up -d --build --wait` starts the same way.
4. Open http://127.0.0.1:5180. The example project opens; make your own with **New project** in the
   project menu, open a workflow and press **Run**.

CI runs the README's short version of these steps as written (`npm run docker:quickstart`).

**Is it up?** `docker compose ps` lists `engine`, `assistant`, `gateway` and `web` as `healthy`, and
`keys` as exited (0): it runs once. `curl http://127.0.0.1:7430/livez` answers `{"live":true}`.

`docker compose logs -f engine` follows one service; `docker compose restart engine` restarts one
without touching the others; `docker compose down` stops all and keeps every volume;
`docker compose down -v` also deletes the data. After you change `.env`, run `npm run docker:up`
(or `docker compose up -d`) again: `restart` keeps the old settings.

**Upgrade:** `npm run update`, the one supported way. It fetches the latest FlowBench and reads
the setup it needs before applying it: when the setup changes, or the stack is started, it first
waits for running steps to finish ("waiting for 2 running steps to finish…"). Then it
fast-forwards, builds the images, starts them and removes the old ones. When dev mode runs it
leaves the rest to it (see "Dev mode"). **A bare `git pull` on a running stack is unsupported:** if
it brings a new setup, FlowBench turns read-only (below) until `npm run update` applies it. Your projects, versions and runs live in the volumes and are kept; a run in
progress waits while the services restart and goes on. Compare `.env` with `.env.example` for new
settings.

## Sign in

Runs and the Assistant start Claude Code by default, which signs in with one of:

- `CLAUDE_CODE_OAUTH_TOKEN`: your Claude subscription. Run `claude setup-token` on any machine
  where Claude Code is installed and paste the token it prints.
- `ANTHROPIC_API_KEY`: a key from the Anthropic Console.

Put it in `.env` and run `npm run docker:up` again. To check: **Settings › Runs** (⚙ in the editor's
Assistant) lists every agent that runs workflow steps and says, for each, **Signed in**, **Not
signed in** or **Can't tell** (ADR-0046). The Run dialog and the engine judge a run by the same
answer, before anything is written. "Can't tell" is a warning: that agent does not say whether it
is signed in, so give it a readiness command there (one that exits 0 when signed in), or check its
sign-in yourself. An agent that does not say but can open and close a session (Codex) is checked
by opening one, with no prompt, so no model is called. Codex and Pi sign in as "Codex and Pi" says.

The secrets tool servers read as `${NAME}` (a tracker's token) can be set on the same page: the
engine keeps them in its data volume and never shows them again. A value in the engine's
environment (`FLOWBENCH_TOOLS_ENV`) still counts, and one set on the page wins over it.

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

- **Codex:** set `OPENAI_API_KEY` (or `CODEX_API_KEY`) in `.env`, or as a secret in Settings › Runs.
  Codex reads it only when asked to sign in with it (its ACP sign-in methods); FlowBench asks
  when Codex refuses a session for want of a sign-in, which writes Codex's own `auth.json` in
  `codex-home`. Settings › Runs then says **Signed in with OPENAI_API_KEY**: the key itself is
  proven by the first step that calls the model. To use your ChatGPT sign-in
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
Codex runs no hooks in a run (it runs one only after a person reviewed it in its own app), so an
agent with hooks cannot run on Codex (compile error T10): keep such a rule as a permission, which
Codex's `.codex/rules` enforce, or run that agent on Claude Code or Pi.

A run whose agents need a harness the engine does not run is refused in the Run dialog and at
start, naming the setting. To change the commands, set `FLOWBENCH_ENGINE_AGENTS` in `.env` (a JSON
object keyed by harness, each an ACP agent as in `FLOWBENCH_ENGINE_AGENT`, plus `options` set by
id); `{agent}`, `{cwd}`, `{role}` and `{roleFile}` are filled per turn, `{x|json}` as a JSON string.
An entry may also say `toolServers` (less than its agent announces, e.g. Pi's `"none"`, never more)
and `folderSlots` (its plugins' own names for the step's folder: Claude Code's default entry maps
`CLAUDE_PROJECT_DIR`; every harness gets `${FLOWBENCH_STEP_DIR}`), ADR-0047.

## Tool servers (a tracker, …)

A run's tool servers come from the workflow version: each Library plugin's server definition is
pinned in the version's plan (ADR-0047), and the engine fills only its `${NAME}`s from the
environment below. Nothing needs configuring on the engine for a plugin whose program or URL it can
reach. `FLOWBENCH_ENGINE_SERVERS` is an override only: an entry by a server's name replaces the
version's definition on this machine (a local build under `/tools`, a mock tracker):

A server is **Ready** in Settings › Runs only once FlowBench has connected to it as an MCP client
and it listed its tools (no tool is called, no model). One that reads a token of its own shows **Answers** instead:
it listed its tools, and the service checks its token on the first tool call. **Check again** connects to each, and a run's
start does too unless a check from the last 10 minutes is kept. A server that answers 401 or 403
**needs a sign-in** (its token is missing, wrong or expired) and one that does not answer **can't be
reached**: either stops a run before it starts, and stops a step before its turn, naming the server.
A remote server that signs in with OAuth in a browser (Atlassian's own `mcp.atlassian.com`, Linear,
Sentry, Notion) reads no token: it shows **Sign in**. The provider's consent page opens in a new
tab and returns to `http://127.0.0.1:5180/__flowbench/gateway/v1/engine/oauth/callback` (the
address you reach the app on); the engine registers FlowBench with the provider for that exact
address and keeps the token in its `setup.db`, never in a log or a run (ADR-0057). Reach the app
on the same address each time, or sign in again. A token-based server still works.

- `FLOWBENCH_ENGINE_SERVERS` (optional): the overrides as JSON, each keyed by the plugin's server
  name: `{"atlassian":{"type":"http","url":"https://tracker.example/mcp","headers":{}}}`, or a local
  one that runs in the engine container:
  `{"atlassian":{"type":"stdio","command":"node","args":["/tools/atlassian/server.js"],"env":{}}}`.
- `FLOWBENCH_TOOLS_DIR` (default `./docker/tools`): a folder mounted read-only at `/tools` in the
  engine, for what a local server needs that the image does not have: its script or build, a config
  file. It is never built into an image or committed.
- `FLOWBENCH_TOOLS_ENV` (default `./docker/tools.env`, optional): `KEY=value` lines the engine
  container gets in its environment (a tracker's site, user and token). Keep it out of git; it never
  enters an image. A plugin names a token in its server's `headers` or `env` as `${NAME}` and the engine
  fills it when a turn starts, so no definition holds a secret; the same goes for an override:
  `FLOWBENCH_ENGINE_SERVERS='{"github":{"type":"http","url":"https://api.githubcopilot.com/mcp/","headers":{"Authorization":"Bearer ${GITHUB_PERSONAL_ACCESS_TOKEN}"}}}'`
  in `.env` (single quotes, so compose leaves `${…}` for the engine) with
  `GITHUB_PERSONAL_ACCESS_TOKEN=…` in this file (or in Settings › Runs › Secrets). A variable named that way, and every
  `FLOWBENCH_*` variable, is kept out of the agents' environment, and every service (started as
  root, then becoming its user itself: `FLOWBENCH_RUN_AS`) keeps its own environment from them too
  (ADR-0040, ADR-0054). A variable
  no server names is still inherited, and so readable by agents.

A server a dressed repository names in its own `.mcp.json` runs the same way, in the engine
container: point its command at `/tools/…` or at a program the image has (`node`, `npx`, `python3`,
`uvx`, `bash`, `git`). `uvx` (uv 0.13.13, AC22) fetches a Python server's package from PyPI the
first time it starts, so the Library's "Jira with an API token" (`uvx mcp-atlassian`) runs as is. After changing any of these, `docker compose up -d` again.

## Dev mode: edits apply without a rebuild

```
npm run docker:dev
```

(`docker compose -f compose.yaml -f compose.dev.yaml up --build --watch`, plus removing the old images each
rebuild leaves: see "Old images"). Same services, images and volumes, but the services run from
their sources instead of the built JavaScript the images carry (`docker/build.mjs` bundles each
service at image build; the web image serves the built app, so no tsx, esbuild or Vite runs in a
plain `up`):

- `docker compose watch` copies every file you change under `packages/`, `apps/`, `skills/` and
  `examples/` into the running containers. It watches on your machine, so it works on Windows,
  where file events do not cross a bind mount, and the containers keep their own Linux
  `node_modules` (never synced).
- The engine, the Assistant and the Gateway run under `docker/dev-run.mjs`: a change to any file
  of a service's import graph (the same graph the images bundle, `docker/graph.mjs`, so a change to
  `packages/contracts` restarts every service that imports it) restarts just that service (a few
  seconds). It watches folders, not files: compose watch replaces a synced file, which left a
  per-file watch such as `tsx watch` blind after the first change (QA P14-1). The engine's runs survive its restart, as
  they survive any engine restart (leases and its volume).
- The web app is Vite's dev server: the page hot-reloads, and its server-side code (the Gateway
  door, the Run dialog, the agent panel) is loaded again before the next request after any package
  source changes, so it never runs code older than the services it talks to (ADR-0055). It waits
  while a run's turn is in flight in the studio.
- A change to `package.json`, `package-lock.json`, the `Dockerfile`, `docker/entrypoint.sh` or
  `docker/build.mjs` rebuilds the images. `docker:dev` does that itself (stop, build, start), so each
  image is labelled with the checkout's commit at that rebuild, which `/readyz` reports as `image`;
  compose watch's own rebuild would keep the commit compose started with. A plain
  `docker compose … up --watch` therefore syncs code but does not rebuild.
- `npm run update` brings the latest FlowBench in; a code-only update is an edit like any other:
  the changed files are copied and the services restart. A bare `git pull` is unsupported, since
  it can bring a new setup before anything waits for running steps.
- A change to the setup itself is something a running watch cannot take in: the compose files,
  `.env`, `docker/tools.env`, or the deployment version the code needs (ADR-0055). `docker:dev`
  watches those too and starts FlowBench again by itself from this checkout, saying so in its log:
  "the setup changed (compose.yaml): starting FlowBench again from this checkout." An update never
  interrupts a working run: a turn cut off mid-way would halt its step, so docker:dev first asks the
  engine's own `/readyz` (`working`, the steps whose turn or script is running; a stopped run counts
  none once its workers let go) and, while that is above 0, says
  "waiting for 2 running steps to finish before starting again" and waits. Runs waiting on a person
  go on once it is up. A setup that cannot start (no `.env`) is said, and FlowBench keeps
  running as it was. Code-only edits are synced as before, with no wait.
- A watch started some other way (`docker compose … up --watch`, or a `docker:dev` from before it
  could restart itself) keeps its old setup. The services see that (each knows the deployment
  version it needs) and turn **read-only, never down** (ADR-0055 amendment 2): every page, run and
  stream still shows, work in flight finishes, and only new work (starting or resuming a run, an
  Assistant turn) is refused with "An update is waiting: run npm run update in FlowBench's folder.",
  which the app also shows as one quiet line at the top. `npm run update` then takes the stack over
  in dev mode.
- It writes this checkout's commit to `packages/.flowbench-code` (synced, never committed or built
  in), so each service names on `/readyz` the code it runs (`code`) apart from its image (`image`).

Needs Docker Desktop 4.24 or later (compose 2.22+). `npm run docker:dev-smoke` proves it: an edit
to a Gateway file restarts the Gateway, reaches the web container and is loaded by the web app's
server code, with no rebuild. CI runs it.

## Which FlowBench is running

`npm run update`, `npm run docker:up` and `npm run docker:dev` always build, with this checkout's
commit: each image carries it (`io.flowbench.commit`), and each service names it in `/readyz` as
`image` (and, for older readers, `build`), with `code`: the commit of the code it runs. They are the
same, except in dev mode, where the synced code moves ahead of the image between rebuilds ("code
5d6e7f8 (image 1a2b3c4, dev sync)"). Before they start, they say what is stale in the FlowBench
already running: "The running images were built from 1a2b3c4; this checkout is 5d6e7f8: rebuilding
them.", or an older setup, which they start again with this checkout's. The Gateway's readiness
names a service that runs code from another commit than its own: one FlowBench runs one checkout.

A refusal says its cause in its body (`reason`: `deployment`, `deployment-pending`, `token`, `session`), and every client
explains a failure from that, never from the HTTP status (ADR-0055, `check:standard reasons`): a
service under another setup is never reported as a refused access token.

Services may still run different versions for a moment (one restarts before another). That is
safe within a contract's major: a reader drops fields and skips event types it does not know, and
`/readyz` names each service's contracts, so another major is reported in plain words with what to
restart (ADR-0055).

## Old images

A rebuild moves each tag (`flowbench/engine:local`…) to the new image and leaves the old one
untagged; Docker keeps it until told otherwise. Every FlowBench image carries the label
`io.flowbench.project=flowbench` (the Dockerfile sets it), and the repository removes exactly
FlowBench's untagged images that no container uses (ADR-0039):

| Command | What it does |
|---|---|
| `npm run update` | fetch; wait for running steps when the setup changes or the stack starts; `git merge --ff-only`; then what `npm run docker:up` does; when `docker:dev` runs, it syncs and restarts by itself, so nothing more |
| `npm run docker:up` | `docker compose up -d --build --wait` with this checkout's commit, then removes the old images |
| `npm run docker:dev` | dev mode (`up --build --watch`); after every rebuild, once compose has restarted the services, removes the old images; starts again by itself when the setup changes |
| `npm run docker:prune` | removes the old images now (`docker image prune -f --filter label=io.flowbench.project=flowbench`) |
| `npm run docker:prune -- --unlabelled` | also removes old images built before the label (they set `FLOWBENCH_` variables); once per machine |

Tagged images, other projects' images, any image a container still uses, containers, volumes and
the build cache are never touched. They need Node (24 or later) and the docker CLI on the machine;
no `npm ci` is needed. Extra arguments go to compose: `npm run docker:up -- engine`.

## How much runs may use

A workflow's fan-out says how many copies it wants. How many steps this machine runs at once is
FlowBench's, and you set it (ADR-0061):

- **Steps at once** (Settings › Runs). Unset, it is worked out from the engine container's cores
  and memory: half the cores, no more than one step per 2 GB, at least 1. Set a number there, or
  **Use N** to go back. A step beyond it waits, and the run page says why ("Waiting for a slot on
  this machine (5 of 5 busy)"). Nothing is dropped; waiting steps start in the order they asked.
- **Memory floor.** A step also waits while less than `FLOWBENCH_ENGINE_MEMORY_FLOOR_MB` (1024) is
  free. A running step is never stopped for it.
- **The engine container's limits.** `npm run docker:up`, `docker:dev` and `update` give the engine
  all cores but one and the memory less 15% (at least 1.5 GB), from `docker info`, and say so.
  Set `FLOWBENCH_ENGINE_CPUS` and `FLOWBENCH_ENGINE_MEMORY` in `.env` to choose (0: no limit). A
  plain `docker compose up` sets none. The Gateway, the web app and the Assistant get twice the
  engine's CPU share and a small memory reservation, so they keep answering while runs are busy.
- **Out of memory.** The kernel kills a step's process first (each raises its `oom_score_adj` to
  800), never the engine or the Gateway. The step halts as a crash mid-turn, and you resume it.

## Notes

- **Ports.** 5180 and 7430 by default (`FLOWBENCH_WEB_PUBLISH`, `FLOWBENCH_GATEWAY_PUBLISH`), so the
  dev previews on 5175/5176 keep working beside it.
- **Who the containers run as.** Every container starts as root, works out one user and becomes
  it (ADR-0054): the owner of your repositories folder, so what runs write there is yours. A folder
  that looks root's (Docker Desktop on Windows and macOS shows every folder so, and Docker makes a
  missing one as root) means the image's `node` user (uid 1000), and an empty one Docker made is
  given to it. Never root. Each container's log starts with the user and why ("Runs as 1000:1000:
  the owner of the repositories folder"). The app shows your folder's path (`FLOWBENCH_REPOS_DIR`),
  never the containers' `/repos`.
- **A worktree or a submodule** in the repositories folder: its `.git` points to a repository
  outside the folder, which the containers can't follow. The Run dialog says "Can't run here";
  put a full clone in the folder instead.
- **Ports in use.** Another program on 5180 or 7430 stops `up` with "port is already allocated":
  set `FLOWBENCH_WEB_PUBLISH` or `FLOWBENCH_GATEWAY_PUBLISH` in `.env` and run it again.
- **Windows line endings.** The engine works in its own checkout inside its volume. Keep
  `core.autocrlf=false` in repositories whose scripts must stay LF, as for the dev previews.
- **Another agent.** `FLOWBENCH_ENGINE_AGENT` and `FLOWBENCH_ASSISTANT_AGENT` take any ACP agent
  (ADR-0026). Name the harness the engine's agent reads with `"target"` (default `claude`). For
  more harnesses side by side use `FLOWBENCH_ENGINE_AGENTS` (see "Codex and Pi"). Its program must
  be in the image (the lockfiles' agents are).
- **Behind a company proxy.** If the build stops with `SELF_SIGNED_CERT_IN_CHAIN` or `unable to get
  local issuer certificate` while npm installs, or a run halts with "Self-signed certificate
  detected", your network inspects TLS. Set `FLOWBENCH_PROXY_CA` in `.env` to the proxy's CA
  certificate (a PEM file) and run `npm run docker:up` again: the build trusts it while npm installs
  (it is never kept in an image), and at start each container adds it to its system trust store and
  names it in `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS` and `GIT_SSL_CAINFO`, so git, Node and the
  agents all trust it. Docker itself needs the
  proxy set in Docker Desktop (Settings · Resources · Proxies) or the daemon's configuration.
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
