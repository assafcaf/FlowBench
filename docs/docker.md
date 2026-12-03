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
| `keys` (runs once) | `gateway` | `keys` (service tokens, 0600) | no |
| `engine` | `engine` | `engine` (run log, leases, run workspaces) | no |
| `assistant` | `assistant` | `assistant` (conversations, the editor's instructions); `/repos` read-only, which the editor reads without asking. Its editor profile runs the workflow tools, which edit a project's draft through the Gateway as the person | no |
| `gateway` | `gateway` | `gateway`, `registry`, `library` (one each) | 127.0.0.1:7430 |
| `web` | `web` | `web` (build cache) | 127.0.0.1:5180 |

## Start

1. Docker Desktop (Windows, macOS) or Docker Engine with compose v2 (Linux).
2. `cp .env.example .env`, then set:
   - `FLOWBENCH_REPOS_DIR`: the folder holding your repositories (Windows: `D:/programing/FlowBench/repos`).
   - `FLOWBENCH_ENGINE_REPOS`: each repository by name at `/repos/<folder>`, for example `{"mini-repo":"/repos/mini-repo"}`.
   - `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) or `ANTHROPIC_API_KEY`.
3. `docker compose up -d --build --wait`, then open http://127.0.0.1:5180.

`docker compose logs -f engine` follows one service; `docker compose restart engine` restarts one
without touching the others; `docker compose down` stops all and keeps every volume;
`docker compose down -v` also deletes the data.

## Dev mode: edits apply without a rebuild

```
docker compose -f compose.yaml -f compose.dev.yaml up --watch
```

(or `... watch` to watch without the logs). Same services, images and volumes, but:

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

## Notes

- **Ports.** 5180 and 7430 by default (`FLOWBENCH_WEB_PUBLISH`, `FLOWBENCH_GATEWAY_PUBLISH`), so the
  dev previews on 5175/5176 keep working beside it.
- **Repositories on Linux.** The containers run as uid 1000. If your user is another uid, give it
  write access: `chmod -R a+rwX <repos folder>` or `setfacl -R -m u:1000:rwX <repos folder>`.
  Docker Desktop (Windows, macOS) needs nothing.
- **Windows line endings.** The engine works in its own checkout inside its volume. Keep
  `core.autocrlf=false` in repositories whose scripts must stay LF, as for the dev previews.
- **Another agent.** `FLOWBENCH_ENGINE_AGENT` and `FLOWBENCH_ASSISTANT_AGENT` take any ACP agent
  (ADR-0026). Its program must be in the image (the lockfile's agents are).
- **Behind a TLS-inspecting proxy.** Build with the proxy's CA as a build secret:
  `docker build --secret id=ca,src=<ca.pem> ...` (npm trusts it while installing).
- **Smoke test.** `npm run docker:smoke` builds the images, runs one real run end to end through
  the Gateway on the mock agent, checks the web door, restarts everything keeping the volumes, and
  removes them. CI runs it on every PR (`docker` job).

## Base images

Pinned by digest in the `Dockerfile`; upgrade them in their own PR, with the Node version in
`.nvmrc`.

| Image | Used by | Why |
|---|---|---|
| `node:24.23.0-bookworm-slim` | gateway | The smallest glibc Node image; the Gateway runs no agent and no git. |
| `node:24.23.0-bookworm` | engine, assistant, web | The same Node with git, bash, Python 3 and OpenSSH already in it, so the build installs no system package. |
