# ADR-0031: The web app reaches the Gateway through a door on its own origin, and holds no credential

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the independent reviewer, on assaf's standing delegation, 2026-12-03. It meets the core principles: the browser holds no credential and nothing that must last; the door never reads or changes what it carries.

## Context

The web app moves from the studio's in-process runs and from browser storage to the Gateway and the Registry. The Gateway signs people in with access tokens and gives sessions (ADR-0021). The app must not keep anything that has to persist in the browser, and a credential in the browser can be read by any script on the page.

## Decision

- The dev server (and later any server that serves the app) mounts a door at `/__flowbench/gateway` (`packages/stack` `gatewayDoor`). It signs in with the person's access token, read from `FLOWBENCH_WEB_TOKEN_FILE` on use, keeps the session in memory only and passes each request on to `FLOWBENCH_GATEWAY_URL` with it.
- It passes only the method, path, query, a bounded body and the headers the Gateway's contract names, and streams answers back at the browser's pace. It never reads or changes what it carries.
- It takes only requests that carry `flowbench-client` and come from its own origin (or name none).
- The studio's run start uses the same session to start a published version through the Gateway, after dressing and committing the repository.
- MCP reads and steers runs through the same door (client `mcp`), so it needs no token of its own.

## Consequences

- The browser holds no token; closing the tab loses nothing.
- The door is the one place a person's session lives on a machine; a server deployment replaces the token file with a real sign-in (OIDC) at the same place, and the browser code does not change.
- Every request costs one more hop on the same machine.

## Alternatives considered

- **Session in `localStorage` or a cookie the Gateway sets**: the first is readable by scripts and is browser storage, which assaf ruled out; the second needs the Gateway on the app's origin and CSRF tokens on every route.
- **MCP with its own token file**: a second sign-in to set up on every machine, and MCP could see runs the app does not.
