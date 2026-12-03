# ADR-0032: Each service process is its own container image; one compose file runs them all

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** the independent reviewer, on assaf's standing delegation, 2026-12-03. It meets the core principles: Docker is one more way to run the same code (the npm previews stay, so it adds no required dependency); each service keeps its own volume, so no service reaches another's data; only the Gateway and the web door are published, so the engine and the Assistant still answer only the Gateway; images are pinned by digest and built from the lockfile; nothing in it touches what a workflow defines or what an agent is told.

## Context

FlowBench runs today as Node processes started by `startApp` (the dev previews on 5175/5176) or by each service's `main.ts`. It must later deploy to a server, every service owns its data (ADR-0008), and the engine answers only the Gateway (ADR-0024). The processes today are:

| Process | Holds | Data |
|---|---|---|
| engine (with its workers, ADR-0025) | runs, leases, agent turns, scripts, git | engine log store, run workspaces |
| assistant | a person's conversations with an agent | assistant store |
| gateway, with the Compiler, Registry and Library as modules (ADR-0004) | sign-in, sessions, runs started, projects, versions, shared entities | gateway, registry and library stores |
| web | the editor's server and its door to the Gateway (ADR-0031) | a build cache |

The engine's workers need git, bash, Python, the ACP agent programs, the person's repositories and an agent sign-in. The person's PC is Windows.

Leading practice ([Docker: multi-container applications](https://docs.docker.com/get-started/docker-concepts/running-containers/multi-container-applications/), the twelve-factor app, every orchestrator) is one concern per container: each scales, restarts, updates and is limited on its own, and its logs and health are its own. A single image running several processes under a supervisor is used where one artifact matters more than isolation (small self-hosted tools), and gives up per-service restart, health and limits.

## Decision

- **One image per service process**, built from one `Dockerfile` with one target each: `gateway`, `engine`, `assistant`, `web`. Modules that share a process today (Compiler, Registry, Library in the Gateway) share its image; when one moves to its own process (ADR-0004), it gets its own target.
- **One `compose.yaml` runs them all**: `docker compose up -d --build --wait`. **One named volume per service's data** (`engine`, `assistant`, `gateway`, `registry`, `library`, `web`), so no service can reach another's database and each can be backed up, moved or reset alone.
- **The engine's workers stay in the engine's container.** They are in its process today; the engine image carries their tools (git, bash, Python, OpenSSH and the ACP agents from the lockfile). More capacity is more engine containers, which leases already allow (ADR-0021). A separate worker image comes with the node agent, when `worker/1` (ADR-0025) crosses a process boundary; nothing in this layout blocks it.
- **Only the web app and the Gateway are published**, on the host's loopback (127.0.0.1:5180, 127.0.0.1:7430). The engine and the Assistant answer only inside the compose network (ADR-0024). Their service tokens are made once, 0600, by the `keys` job into their own volume, and read on use (ADR-0023).
- **Repositories are bind-mounted** from one host folder (`FLOWBENCH_REPOS_DIR`) at `/repos`, named in `FLOWBENCH_ENGINE_REPOS` as today. Engine and web see the same paths. Each run's checkout lives in the engine's volume (ADR-0022), so a run's git work is on a Linux file system even when the host is Windows.
- **Agent sign-in** is `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` in `.env`, passed only to the containers that run agents, and only when set. The agent itself is configuration (ADR-0026), as today.
- **Hermetic, pinned images.** Base images are pinned by digest (`node:24.23.0-bookworm-slim`, and the full `node:24.23.0-bookworm` for the images that run agents, which already has git, Python and OpenSSH, so the build installs no system package). Dependencies come from `package-lock.json` with `npm ci` and no install scripts (ADR-0011). Every image runs as the unprivileged `node` user (uid 1000) under an init process (`init: true`), with a health check on `/livez`.
- **The images run the TypeScript sources with tsx**, as the dev previews do, so the containers run the code the gate tests, not a second build of it.
- **CI builds the images and runs a compose smoke test** (`tests/docker/smoke.ts`): one real run end to end through the Gateway on the mock ACP agent, the web door, and a restart keeping every volume.
- **The npm dev previews stay** as they are. Docker is another way to run the same code, not a replacement.

## Consequences

- `docker compose up` gives the whole app on any machine with Docker, Windows included, with no Node, Git Bash or Python to install, and the same layout moves to a server (Compose, Swarm or Kubernetes) service by service.
- A crash, a restart or an upgrade of one service leaves the others running; the engine's restart keeps its runs (its volume), and the Gateway's restart keeps sessions and projects.
- The images are large (about 0.5 GB compressed for the Gateway, 0.85 GB for the others), because each carries the whole workspace's `node_modules`. Per-service bundles are the next step once packages ship built JavaScript; they change no interface.
- On a Linux host, the repositories folder must be writable by uid 1000 (Docker Desktop on Windows and macOS maps ownership itself). `docs/docker.md` says how.
- On Windows, bind-mounted repositories are slower than a Linux file system. Only the first clone of a run reads them; the run then works in the engine's volume.

## Alternatives considered

- **All services in one container** (a supervisor running every process): one image to ship, but one crash, upgrade or memory limit for all, one health check that cannot say which service is down, and the Gateway (the only public service) would carry the agents' tools and the repositories.
- **One image for every service, started with a different command**: one build and one tag, but the Gateway image would carry git, Python and the agent programs it never runs. The single Dockerfile keeps one build while each image carries only what its process needs.
- **A separate worker image now**: the workers would need the engine's in-process interface across a network that `worker/1` does not carry yet; it waits for the node agent.
- **Compose `secrets:` from host files for the service tokens**: on Windows those files have no POSIX owner or mode, and `readSecretFile` refuses a token others can read. The `keys` job makes them inside a volume with the right owner and mode, and needs no step from the person.
- **Alpine (musl) base images**: smaller, but the agents' native binaries and better-sqlite3's prebuilt binaries target glibc first.
