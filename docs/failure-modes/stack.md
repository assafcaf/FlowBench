# Failure modes: FlowBench on one machine (`startApp`)

Rules D3 and A6 of `docs/engineering-standard.md`, for `packages/stack` `app.ts` (`docs/cutover-spec.md`, "One command", APP1–APP5). It starts the Registry, the Library, the engine, the Assistant and the Gateway in its own process, and the web app's dev server (Vite in `apps/web`) as a child process. This file lists what can go wrong while the web server starts.

## Inputs

### The web server's start (APP5)

| Case | What happens | Proven by |
|---|---|---|
| `FLOWBENCH_WEB_PORT=0` (the UI tests, several stacks at once) | Vite gets `--port 0` and binds a port itself; the `listening` line `apps/web/vite.config.ts` writes names it, and `urls.web` is that URL. Nothing picks a port, frees it and hands it over. | `app.test.ts` › "APP5: on port 0 two stacks started at once…" |
| A port asked for is held by another server | Vite (`--strictPort`) exits at once; the start fails with "The web app's server ended (exit code 1) before it answered", and its last lines hold Vite's "Port n is already in use". | `app.test.ts` › "APP5: a port asked for that another server holds…" |
| The web server ends before it answers (a config that throws, a missing module) | The start fails at once, naming the exit code or signal, with the server's last lines (WEB24); everything started is stopped. | `app.test.ts` › "APP5: a web server that ends before it answers…" |
| The server cannot be spawned (its folder is missing) | The start fails at once: "The web app's server could not start in <folder>: …". | `app.test.ts` › APP1 |
| The server runs and never writes its `listening` line | `FLOWBENCH_WEB_WAIT_MS` (default 120 s) bounds the hang: "The web app did not answer within n ms", with its last lines. It is the only wait, never a retry. | `app.test.ts` › "APP5: a server that never reports it listens…" |
| The page at `/` answers a status that is not ok | One GET, no polling: the start fails naming the status and the URL. | the same |
| The server ends after the start | Reported (`web: the dev server ended (exit code n).` with its last lines); the stack keeps running and `close()` still stops the rest. | `app.test.ts` › "APP5 (WEB24): a web server that ends after it answered…" |
| A request reaches the door before `web.token` is written (the web server starts before the Gateway) | The door reads the token file on each sign-in: a 503 that names the missing file; the next request, once it is written, signs in. A failed sign-in is not kept. | `door.test.ts` › APP5 |
| The server writes long or many lines | Every line is read (a full pipe never stalls it); only the last 20, each cut at 500 characters, are kept for a message (WEB24). | `app.test.ts` › "APP5 (WEB24)…" |

### The Gateway's port

| Case | What happens | Proven by |
|---|---|---|
| `FLOWBENCH_GATEWAY_PORT` unset or 0 | A port is held open on the Gateway's host before the Assistant and the web server start (both are told the Gateway's URL); the Gateway takes that very socket over in this process (`startGateway` `listenOn`), so no other server can take it in between. Until it does, `close()` frees it. | `packages/gateway/test/http.test.ts` › "takes over a server already listening…"; `app.test.ts` › APP1–3, APP5 |
| A fixed `FLOWBENCH_GATEWAY_PORT` | The Gateway binds it as configured; one in use fails the start with the Gateway's own error. | — (the services' own listen) |

## Failure model

| Event | What happens | Built |
|---|---|---|
| **Crash** of the app's process | The web server's stdin closes (`with-parent.mjs`) and it exits, so no orphan holds its port. The services are in this process and end with it. | Yes |
| **Two stacks on one machine** | Each has its own ports (bound by each server), data folders and Vite cache. | Yes |
| **Vite's own port 0** | Vite 8 (`httpServerStart`) answers port 0 by probing a free ephemeral port and binding it within the same process a moment later; a port taken in that moment ends the server with "Port n is already in use", which fails the start at once with that line (not a 120 s hang). | Recorded (FLOW-131) |
