# ADR-0033: The Run dialog goes through the Gateway, which passes each request on with a launch grant

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** assaf chose the approach (route the Run dialog through the Gateway, keep "only this machine" for everything else, no upload or cloning); the independent reviewer accepted the record on his standing delegation, 2026-12-03. It meets the core principles: the browser holds no credential (ADR-0031), the launcher keeps no state and answers only requests the Gateway proved, nothing outside is fetched or unpacked, and nothing reaches what a workflow defines or what an agent is told.

## Context

The Run dialog lists repositories, fixes a blocked one, dresses, commits, preflights and starts a run. Until a Repos service exists, the studio server inside the web app's server does that work (the "launcher"). The studio answers only requests from its own machine's loopback, because it spends the person's agent usage and writes to repositories.

That check is about where a request comes from, not who sends it. In containers (ADR-0032), the page's requests reach the web container through Docker's port forward, from Docker's network, so the studio refuses all of them and no run can start, even on repositories the engine already mounts. A server deployment has the same problem. assaf wants to keep the protection.

The Gateway already proves who is asking (ADR-0024), and the page already reaches it through the door on its own origin (ADR-0031).

## Decision

- The page sends the Run dialog's requests to the Gateway, through the door: `/v1/launch/folders`, `/stream` (GET) and `/folders/fix`, `/folders/remove`, `/launch/plan`, `/launch` (POST), in `gateway/1.2` (GW14). No other route passes.
- The Gateway passes each one to the launcher (`FLOWBENCH_GATEWAY_LAUNCHER_URL`, the web app's `/__flowbench/claude`) as `/runs/<route>`, with a **launch grant**: the person it proved, the method, the exact path and query, and an end one minute away, signed with HMAC-SHA256 under a launch key that only the Gateway and the web app's server read (a service secret, ADR-0023; the `keys` job makes `launcher.key`, `startApp` keeps it beside the Gateway's data).
- The studio still answers its own machine as before. From anywhere else it answers only a request with a grant signed with its key, made for exactly that request, still alive, naming the person its own session is; anything else is 403 as before. It checks with no call back and keeps no state.
- Adding a new folder (the computer's folder picker, a new repository) stays with the page on the launcher's own machine; the list says so by leaving out `canAdd` when it comes through the Gateway.
- Nothing is uploaded, downloaded or unpacked: the launcher works only on the repositories it already has (in compose, the engine's `/repos`).

## Consequences

- The Run dialog works the same on one machine (`npm run app`), in containers and on a server: wherever the page reaches the Gateway.
- The launcher answers nobody the Gateway has not signed in. A copied grant is useless after a minute and for any other request.
- One more hop for the Run dialog (page → door → Gateway → launcher), all on one machine or one network.
- The Gateway must reach the launcher by name; Vite answers only host names it allows, so compose sets `FLOWBENCH_WEB_ALLOWED_HOSTS=web`.
- When a Repos service replaces the studio, it takes the same grants at the same routes, and the page does not change.

## Alternatives considered

- **Trust Docker's network address as "this machine"**: every other container on the network (the engine runs agents) would pass, and a server has no such address.
- **A static service token from the Gateway, as the engine's**: it works, but proves nothing about the request it rides on; a grant per request names the person and the exact request, at the same cost.
- **A grant handed to the browser**: the browser would hold a credential (ADR-0031 rules that out).
- **Upload or clone repositories into the container**: out of scope; it fetches and unpacks outside content.
