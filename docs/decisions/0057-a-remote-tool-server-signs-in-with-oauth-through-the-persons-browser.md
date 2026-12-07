# ADR-0057: A remote tool server signs in with OAuth, through the person's browser, and the engine keeps its token

- **Status:** Accepted
- **Built in:** #235 (2026-12-07)
- **Date:** 2026-12-07
- **Decided by:** proposed by the integrations thread (P14-2); the tech-lead thread reviewed it and accepted it on assaf's delegation of 2026-12-06, with the conditions under "Tech-lead review".
- **Builds on:** ADR-0046 (the engine owns the machine's setup and its secrets), ADR-0047 (a plugin's servers are defined once in the Library; amendment 2: what a run's agents act as), ADR-0040 (secrets fill `${NAME}` and never reach an agent's files), ADR-0024 (the Gateway), ADR-0026 (the engine never recognises a server by name).

## Context

Many remote MCP servers sign in only with OAuth: Atlassian's Rovo server, Linear, Sentry, Notion. In Claude Code on a person's own machine, `/mcp` opens a browser once and the client keeps the token. In engine runs nobody is at the agent's terminal, and the engine runs in Docker with no browser. Today such a server answers HTTP 401 to the engine's check (P7-3), Settings says the machine can't sign in to it yet, and the person must find a token-based server instead (P14-2, docs/plugins.md).

The MCP authorization specification (2026-07-28; the 2025-11-25 one is the same in substance) makes a protected server an OAuth 2.1 resource server:
- The server answers 401 with `WWW-Authenticate: Bearer resource_metadata=…`. Its Protected Resource Metadata (RFC 9728) names its authorization servers. The client discovers each one by RFC 8414 or OpenID Connect discovery.
- The client gets a client id by one of three means, in order: a Client ID Metadata Document (an HTTPS URL as the client id, which the authorization server fetches), a pre-registered id, or Dynamic Client Registration (RFC 7591). The 2026-07-28 revision deprecates Dynamic Client Registration and keeps it for servers without metadata-document support.
- Authorization code with PKCE (S256), the `resource` parameter (RFC 8707) on both the authorization and token requests, scopes from the 401 challenge else `scopes_supported`, and `iss` checked against the recorded issuer (RFC 9207).
- Tokens go only in the `Authorization` header, to the server they were issued for. Refresh tokens are kept confidential and may not be issued.

## Decision

1. **The engine is the OAuth client; the person's browser consents; the Gateway takes the callback.** The engine is the only process that holds secrets (ADR-0046), so it holds the code verifier, the client id, the tokens and the expected issuer. The person's browser is the only place a person can consent. The Gateway is the only service with an address the browser already reaches, so the redirect URI is the Gateway's: `<gateway>/v1/engine/oauth/callback`. The Gateway hands the code and `state` to the engine and never keeps them.
2. **The flow, started from Settings › Runs ("Sign in" beside a server that needs one):**
   1. The engine asks the server unauthenticated, reads the 401 challenge, and fetches the Protected Resource Metadata and the authorization server metadata. It refuses a server whose metadata does not support S256 PKCE.
   2. It gets a client id by these fallbacks, in this order:
      1. a Client ID Metadata Document, which the Gateway serves at a fixed HTTPS path, where FlowBench has a public HTTPS address;
      2. else Dynamic Client Registration, where the server still supports it;
      3. else a client id the person registers with the provider and enters in Settings › Runs for that authorization server.
      With none of these it says which one the person can set up.
   3. It makes the PKCE pair, a `state`, and the authorization URL with `resource` = the server's canonical URI and the challenged scopes. It records issuer, verifier and state in one pending sign-in that expires in 10 minutes. It answers only the URL.
   4. The web app opens the URL in the person's browser. The authorization server redirects to the Gateway's callback. The Gateway passes `code`, `state` and `iss` to the engine (`POST /v1/oauth/callback`, engine-api minor).
   5. The engine checks `state` and `iss` (RFC 9207) before it sends the code anywhere. It exchanges the code with the verifier and `resource`, and stores the access token, refresh token, expiry, scopes and issuer as one secret bound to that server's canonical URI.
3. **The token is a secret bound to its server, never a `${NAME}`.** A plugin's definition is unchanged: an OAuth server has no `Authorization` header in the Library. When a turn is given that server (by its canonical URI), the engine adds `Authorization: Bearer <token>` to the ACP `McpServer` it hands the agent. It never adds that header to another server, and never to a server reached on another URI. Readiness shows "Signed in as …, until …" and never the token. The P7-3 check uses the same token, so a signed-in server is Ready.
4. **Refresh is the engine's.** Before a turn, a token within 5 minutes of expiry is refreshed with its refresh token. A refresh that fails, or a server with no refresh token whose token expired, makes the server "Needs sign-in" again (M7). A run that needs it halts before the turn with that reason; it does not fail mid-turn. Refresh tokens are rotated as the server issues them.
5. **Whose token it is.** A sign-in is the machine's, as every secret is (ADR-0046), and Settings and the Run dialog's credential list (ADR-0047 amendment 2) say whose account it is ("acts as <account> on Linear"). Per-person tokens on a shared engine wait for per-person secrets; this ADR does not add them.
6. **Nothing here applies to stdio servers.** The specification says a stdio server takes its credentials from the environment, which is `${NAME}` today.

## Consequences

- Atlassian Rovo, Linear, Sentry and Notion's hosted servers work in engine runs, signed in once from Settings.
- New surface:
  - a Gateway route that takes a callback without a session (it carries only `code`, `state` and `iss`, and the engine refuses any `state` it did not make);
  - an engine-api minor (start a sign-in, finish it, forget it);
  - a gateway minor;
  - the metadata document, where the install has a public address.
- A local install (`http://127.0.0.1:5180`) has no public HTTPS address, so it cannot serve a Client ID Metadata Document. There it falls back to Dynamic Client Registration (deprecated in the specification) where the server still offers it, then to a client id the person registers. Which of these Atlassian, Linear, Sentry and Notion accept is checked before the build.
- Redirect URIs on `127.0.0.1` with any port are allowed for native clients by OAuth 2.1. Whether each server accepts the Gateway's port is part of the same check.
- No new dependency: the MCP SDK the engine already uses (P7-3) has the client-side OAuth helpers. Whether to use them or write the flow on `fetch` is a build-time choice, to be recorded then.

## Tech-lead review (2026-12-07)

Accepted. The design keeps every secret in the engine, needs no token in an agent's files or prompt, and recognises a server by its URI only, never by name. Building it is bound by these conditions:

1. **The provider check comes first and is recorded here.** Before any code, check Atlassian, Linear, Sentry and Notion for a Client ID Metadata Document, Dynamic Client Registration and a `127.0.0.1` redirect on any port, and add the results to this ADR as a table. If none of the three routes works for a provider on a local install, that provider stays on the token-based answer and the ADR says so; nothing is built around it.
2. **The callback is the only route without a session, so it is narrow.** It accepts only `code`, `state`, `iss` and `error`, is rate limited, answers one fixed page that never echoes what it was sent, and the engine refuses a `state` it did not make, one that expired, or one already used (a pending sign-in is single-use).
3. **The token is kept as ADR-0046 keeps secrets.** It lives in the engine's setup store, and is never written to the event log, a readiness answer, an export, a log line or an error message. The log records that a sign-in started, finished, refreshed or lapsed, with the server's URI and the account, never a token.
4. **The person's definition wins over plumbing.** If a plugin's definition already sets an `Authorization` header for that server, the engine does not replace it: Settings shows the conflict and the sign-in is not offered for it (ADR-0041/0042).
5. **Use the MCP SDK's OAuth client helpers where they fit;** write no cryptography of our own. The choice, and why, is recorded here at build time.
6. **Contract changes go through change files** (ADR-0055 item 7), and the build ships with a test that a refused `state`, a wrong `iss` and an expired token each end in "Needs sign-in" without a turn.

## Provider check (2026-12-07, condition 1)

Checked before any code, from each provider's published metadata and documentation. The Gateway's callback on a local install is `http://127.0.0.1:<port>/v1/engine/oauth/callback`, on the port the browser reaches the Gateway on; with Dynamic Client Registration that exact URI, port included, is what the engine registers, so a provider never has to match a port it was not told.

| Provider (server) | Client ID Metadata Document | Dynamic Client Registration | `127.0.0.1` redirect on any port | Route on a local install |
|---|---|---|---|---|
| Atlassian (`mcp.atlassian.com`) | Not advertised (no `client_id_metadata_document_supported` in its metadata) | Yes (`registration_endpoint` `/v1/register`) | Allowed by default: its support page lists `http://localhost:*/**` and `http://127.0.0.1:*/**`. A site admin can remove them; then the sign-in is refused and Settings says so. | Registration |
| Linear (`mcp.linear.app`) | Advertised (per its authorization server metadata, as reported Oct 2026; the metadata itself was not reachable from the build machine) | Yes ("OAuth 2.1 with dynamic client registration", linear.app/docs/mcp) | Not published. Registration registers the exact URI, and published client examples use `http://127.0.0.1:<port>/callback`. | Registration |
| Sentry (`mcp.sentry.dev`) | Advertised; a reported "Invalid redirect URI" with a metadata-document client id (Claude Code issue 81643) | Yes (`/oauth/register`) | Not published; registration registers the exact URI. | Registration |
| Notion (`mcp.notion.com`) | Advertised; it rejects a document whose redirect URI has no port or another port (Claude Code issues 52896, 52961), so a document cannot cover a loopback port it does not list | Yes (`/register`; its guide: "Register once and store the result per issuer") | HTTP allowed for localhost only ("Never use HTTP except for localhost development"); registration registers the exact URI. | Registration |

Result: on a local install every one of the four signs in through Dynamic Client Registration with the Gateway's exact loopback URI; none needs the person to register a client. A metadata document is the route only where the install has a public HTTPS address, and Notion's exact-match rule means that document must list the callback URI exactly. All four require S256 PKCE. A provider that stops offering registration falls to the person-registered client id (decision 2.2.3). The registration is kept per issuer and reused, as Notion asks; registering again would orphan earlier grants.

## Build notes (2026-12-07, conditions 2 to 6)

- **Condition 5, the SDK's helpers.** The engine (`packages/agent-acp/src/oauth.ts`, `SignIns`) uses the MCP TypeScript SDK's client helpers as they are: `discoverOAuthServerInfo` (protected-resource metadata, else the authorization server at the server's own origin), `registerClient` (Dynamic Client Registration, once per issuer and redirect URI, kept in `setup.db` and reused), `startAuthorization` (PKCE S256: the SDK makes the verifier and challenge and refuses a server that does not offer S256), `exchangeAuthorization` and `refreshAuthorization`. The SDK's `auth()` orchestrator is not used: it assumes one client in one process that holds its own redirect, while here the browser leaves and returns through the Gateway, possibly long after, so the engine keeps each pending sign-in itself. No cryptography is our own: the `state` is 32 random bytes from `node:crypto` (`randomBytes`, base64url), compared as a map key, never parsed.
- **Condition 2.** A pending sign-in lives 10 minutes, at most 50 wait at once (the oldest goes), and it is deleted before anything else is checked, so a `state` is used once even when the rest is refused. `iss` is checked against the issuer when the server says it sends one (RFC 9207). The Gateway takes `GET /v1/engine/oauth/callback` without a session, at most 30 times a minute, reads only the four fields and answers one fixed page with `no-store`, `no-referrer` and `default-src 'none'`; the web door passes only those four fields on, with no session.
- **Condition 3.** The tokens table is in `setup.db`; sign-in events (started, finished, refreshed, lapsed, refused, forgotten) carry the server's address and a reason, never a token, a refresh token or a code (`oauth.test.ts` checks every event).
- **Condition 4.** A definition with its own `Authorization` header gets no token and no offer; Settings › Runs shows the conflict.
- **Condition 6.** A refused `state`, a wrong `iss` and an expired token each leave the server unsigned, so its check before a step answers "Needs sign-in" and the step stops before its turn (`oauth.test.ts`, `machine.test.ts`).
- A pending sign-in is kept in the engine's memory, not in `setup.db`: an engine restart drops every sign-in in progress, and the person starts it again. At 10 minutes' life that costs at most one click, and nothing that can finish a sign-in is ever written to disk.
- The token is given to the exact address it was issued for, and refreshed when it is within 5 minutes of its expiry; an expired token without a refresh token, a failed refresh, or a changed authorization server lapses it.

## Alternatives considered

- **Sign in in the engine container with a headless browser:** no person to consent, and it would type a person's password where they cannot see it.
- **Copy a token from the person's Claude Code (`~/.claude` credentials):** another client's token, bound to its client id; using it breaks the server's audience rules and the person's agreement with that client.
- **The web app as the OAuth client (tokens in the browser):** the browser would hold a secret the engine needs while nobody is there, against ADR-0046.
- **Ask the person for a token-based server instead (today's answer):** keeps working and stays the fallback, but some services offer no token route, and an admin may have turned API tokens off.
