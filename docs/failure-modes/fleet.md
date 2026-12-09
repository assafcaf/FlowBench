# Failure modes: Fleet

Rules D3 and A6 of `docs/engineering-standard.md`. This page covers Fleet as a service (`packages/fleet-server`, ADR-0064): what happens when its configuration, its token files, its store or a request is not right, and its failure model; enrolment and the node handshake (ADR-0065), and the node link and liveness (ADR-0066), on Fleet's side and the node's (`packages/node-agent`). Fleet's other domain routes (placement, slots, usage) arrive with later slices, and each adds its rows here.

## Inputs

### Configuration and files

| Case | What happens | Proven by |
|---|---|---|
| A variable missing, misspelt, out of range, or a relative path | Refused by name, never by value; exit 78. | `config.test.ts`; `process.test.ts` › "refuses a configuration it cannot use…" |
| A token file missing, too large, readable by others, empty, or not a regular file | Refused at start naming its variable (`FLOWBENCH_FLEET_GATEWAY_TOKEN_FILE` or `FLOWBENCH_FLEET_ENGINE_TOKEN_FILE`), never its text; exit 78. | `process.test.ts` › "refuses a missing token file…", "refuses a token file that is too large…" |
| The same token for the Gateway and the engine | Refused at start (FL2); exit 78. | `auth.test.ts`; `process.test.ts` › "refuses one token for both clients…" |
| `fleet.db` at a newer schema version | Refused at start, naming the version (FL4); exit 70, nothing written. | `store.test.ts` › "refuses a database stamped with a newer schema…" |
| `fleet.db` with a schema version it cannot read | Refused at start, saying so. | `store.test.ts` › "refuses a schema version it cannot read" |
| `fleet.key` that does not parse | Refused at start by name; the file is left as it was, never replaced (every node pinned it). | `fleet-key.test.ts` › "refuses a key file that does not parse…" |
| `fleet.key` missing | Made at first start (0600); two starts at once end with one key. | `fleet-key.test.ts` › "is made once…", "ends with one key when two starts race" |
| A machine or code row Fleet cannot read back | A named `StoreFault`; the row is never served. | `store.test.ts` › "names a row it holds but cannot read…" |
| The port is taken | Start fails with the system's error (`EADDRINUSE`), the store is closed again; exit 70. | `http.test.ts` › "fails when its port is taken…" |

### Requests

| Case | What happens | Proven by |
|---|---|---|
| No token or an unknown one | 401 `refused`, before the contract or the route is looked at. | `http.test.ts` › "the token" |
| No contract header, or another major | `incompatible` in plain words, before any route is looked up (ADR-0055). | `http.test.ts` › "door order" |
| An unknown path / the wrong method | 404 `not_found` / 405 with `allow`. | `http.test.ts` › "answers an unknown path with 404…" |
| A known token on the other client's route, or a hello as the other client | 403 `refused`, naming whose route or token it is (FL3). | `http.test.ts` › "each route answers its own clients", "refuses a hello as the other client…" |
| A body over 1 MiB | 413, unread. | `http.test.ts` › "bounds" |
| `POST /v1/enrol` without a token | Taken: the code is the credential (FL5). Without the contract header, or at another major: `incompatible`. | `http.test.ts` › "the open route" |
| Any other request without a token, known path or not (`GET /v1/enrol`, `/v1/enrol/code`, an unknown path), or an upgrade to any other path | 401, never 404 (FL5). | `http.test.ts` › "answers any other request without a token with 401…"; `nodelink-socket.test.ts` › "upgrades, in the door's order" |
| An upgrade without a token to another path, a known route or a probe (`/livez`, `/readyz`) | Exactly 401 `refused` (not 422), the door's words, `flowbench-contract: fleet-api/1.2`. | `nodelink-socket.test.ts` › "answers a tokenless upgrade…" (two tests) |
| An upgrade with a known token to another path | Its contract first (400 `incompatible`), then 404 `not_found`: no route takes an upgrade. | `nodelink-socket.test.ts` › "answers an upgrade with a known token…" |
| A link upgrade with no contract header, another major, or another contract | 400 `incompatible`, `flowbench-contract: node-link/2.0`; no socket opens. | `nodelink-socket.test.ts` › "refuses a link upgrade with no contract…" |
| A peer resets during a refused upgrade (tokenless to another path, or a link upgrade with no contract) | The socket is destroyed, nothing is reported, and Fleet keeps serving: every upgrade's socket gets an error listener first. | `nodelink-socket.test.ts` › "keeps serving when a peer resets during a refused upgrade…" |
| `GET /v1/machines` or `POST /v1/machines/settings` from the engine, or without a token | 403 / 401. | `machines.test.ts` › "is the Gateway's…" |
| Settings: slots above what the node offers | 400 `invalid`, naming the node's number; nothing is changed. | `machines.test.ts` › "refuses slots above what the node offers…" |
| Settings: slots of 0, grace outside 0–3600 s, an unknown field, a body that is not JSON or over 4 KiB, an unknown machine | 400 `invalid` (413 over 4 KiB; 404 for the machine). | `machines.test.ts` › "refuses slots of 0…" |
| `POST /v1/enrol/code` from the engine | 403 `refused`: it is the Gateway's route. | `http.test.ts` › "keeps the code route for the Gateway…" |
| An enrolment code that is wrong, used, expired, or not `<secret>.<fingerprint>` | 403 `refused`, the same bytes for each; the reason is logged, never the code. | `enrol.test.ts` › "answers wrong, used, expired and malformed codes with the same bytes…" |
| A code redeemed twice, or twice at once | The first is taken; the second is refused (the `used = 0` guard). | `enrol.test.ts` › "takes a code once…", "lets exactly one of two concurrent redeems…" |
| A code late by 1 ms | Taken at exactly 15 minutes, refused after. | `enrol.test.ts` › "takes a code at exactly 15 minutes…" |
| A code for another Fleet's fingerprint | 403 naming "another Fleet"; the code is not spent. | `enrol.test.ts` › "refuses a code for another Fleet's fingerprint…" |
| An enrol body that is not JSON, has an unknown field, a missing or bad nonce, a key that is not Ed25519 PEM, or is over 8 KiB | 400 `invalid` (413 over 8 KiB); the code is not spent. | `enrol.test.ts` › "refuses a key that is not Ed25519…" |
| The same key enrolled again | Same id, the first enrolment time, the new name (FL8). | `enrol.test.ts` › "keeps the id when the same key enrols again…" |
| A handler that fails | 500 `unavailable`, reported in the log; the service stays up. | `http.test.ts` › "a failing handler" |

### The handshake (`node-link/2`)

| Case | What happens | Proven by |
|---|---|---|
| A hello from a key that is not enrolled, or not Ed25519 | Fleet sends `refused` and closes. | `nodelink.test.ts` › "refuses a key that is not enrolled…" |
| A hello without a nonce, or any message that is not `node-link/2` | Refused by the schema, and closed. | `nodelink.test.ts` › "refuses a hello without a nonce by the schema" |
| A reply signed by another key, over another challenge, or over Fleet's text | Refused and closed. | `nodelink.test.ts` › "refuses a reply signed by another key…" |
| Out of order: a reply or heartbeat before hello, a second hello, a heartbeat before welcome, a replayed reply once linked | Refused and closed; each challenge is used once. | `nodelink.test.ts` › "refuses messages out of order…", "uses each challenge once…" |
| Anything after a refusal | Nothing more is sent; the link stays closed. | `nodelink.test.ts` › "stays refused…" |
| Late: no answer within the handshake's time | Closed with 4001 after 10 s (FL13); a welcomed link is not. | `nodelink-socket.test.ts` › "closes a link not welcomed within the handshake time" |
| A frame that is not JSON, or binary | `refused`, then closed (1008). | `nodelink-socket.test.ts` › "refuses a frame that is not JSON…" |
| A frame over 64 KiB | Closed by its bound (1009, FL17). | `nodelink-socket.test.ts` › "refuses a frame that is not JSON…" |
| A second link for the same machine | The older is closed with 4000; the newer stays registered after the older's close (FL15). | `nodelink-socket.test.ts` › "keeps one link per machine…" |
| A heartbeat Fleet cannot keep | Reported in the log; the link is closed (1011). | `nodelink-socket.test.ts` › "reports and closes a link whose record cannot be kept" |
| A node gone silent | Offline once more than 30 s pass after its last heartbeat, `offlineSince` when the window ran out; derived on read (FL14). | `machines.test.ts` › "derives status on read…"; `fleet/test/liveness.test.ts` |
| (node) A challenge with no `fleetSignature`, or signed over another nonce (a replay) or another challenge | The node refuses and closes, signing nothing. | `node-agent/test/link.test.ts` › "refuses a challenge with no fleetSignature", "refuses a fleetSignature over another nonce…" |
| (node) A Fleet whose key is not the one pinned | The node refuses it; it never signs the challenge. | `node-agent/test/link.test.ts` › "refuses an impostor Fleet…" |
| (node) A welcome for another machine, or anything once linked | Refused and closed. | `node-agent/test/link.test.ts` › "refuses Fleet out of order…" |

### `flowbench-node run` (the node)

| Case | What happens | Proven by |
|---|---|---|
| Not enrolled, a pin it cannot read, or a key that is not the enrolled one | Exit 1, naming what to do; nothing is dialled. | `cli.test.ts` › "flowbench-node run" |
| A bad `--slots` (not 1 to 1000) or an unknown option | Usage, exit 2. | `cli.test.ts` › "prints usage and exits 2 for a bad --slots…" |
| Fleet refuses the machine, or is not the pinned Fleet | Exit 1 with the reason; it does not try again. | `socket.test.ts` › "stops without retrying when Fleet refuses it…" |
| Fleet unreachable, or refusing the upgrade (an older Fleet) | Logged with Fleet's words; dialled again after 1 s doubling to 30 s, with jitter. | `socket.test.ts` › "retries a Fleet it cannot reach…", "says what a refused upgrade said…" |
| Replaced by a newer link for the same machine | Logged (4000); dialled again with the backoff. | `socket.test.ts` › "is told when a newer link for its machine replaced it…" |
| The machine's figures cannot be read | The heartbeat goes without them. | `socket.test.ts` › "still beats when the machine's figures cannot be read" |
| SIGINT / SIGTERM | The link is closed, nothing more is dialled; exit 0. | `socket.test.ts` › "links after enrol…" |

### `flowbench-node enrol` (the node)

| Case | What happens | Proven by |
|---|---|---|
| Missing arguments, an unknown command or option | Usage on stderr, exit 2, no request. | `cli.test.ts` › "prints usage and exits 2…"; `bin.test.ts` |
| A malformed code or URL | Exit 1 before any request or key is made. | `cli.test.ts` › "refuses a malformed code or URL before any request…" |
| `node.key` that does not parse, or a data folder that cannot be written | Exit 1 naming the file; the key is left byte for byte, never replaced. | `identity.test.ts` › "refuses a corrupt key file…"; `cli.test.ts` › "names a key file it cannot use…" |
| Two runs making the key at once | One key. | `identity.test.ts` › "ends with one key when two runs make it at once" |
| Fleet unreachable, refuses, or answers something that is not JSON or not `FleetEnrolAnswer` | Exit 1 naming the step and Fleet's words; no pin is written. | `cli.test.ts` › "says why Fleet refused…", "saves nothing when Fleet's answer is not one it understands…" |
| Fleet's key not the code's fingerprint, its signature not over this nonce, or the id not this machine's | Exit 1; no pin is written. | `cli.test.ts` › "saves nothing when…" (three tests) |
| `fleet.json` that does not parse, or whose key does not match its fingerprint | A named fault: enrol again. | `identity.test.ts` › "refuses to keep or read a pin…" |
| The code in any output | Never printed. | `cli.test.ts` › "never prints the code…"; `bin.test.ts` |

## Failure model (A6)

| Event | What happens | Built |
|---|---|---|
| **Crash** | Nothing is held in memory but the token digests and Fleet's key (read from `fleet.key`); the store is SQLite with WAL and synchronous FULL. A crash during redemption leaves the code unused and no machine, or both written (one transaction). The node writes its key and its pin whole, by link or rename, so a crash leaves the old file or the new one. | Yes |
| **Restart** | The store opens at its version, and migrations already run are not run again (a version 2 database gains migration 3 and keeps its machines). Nodes dial again with their backoff and link to the restarted Fleet; their status is derived from the last heartbeat, so nothing is lost. | Yes (`store.test.ts`; `node-agent/test/socket.test.ts` › "links again after Fleet restarts…") |
| **Shutdown** (SIGTERM) | Ends every node link, stops listening, closes the store, within `SHUTDOWN_MS`; exit 0, or 70 when late. | Yes (`process.test.ts`; `nodelink-socket.test.ts` › "ends open links when Fleet closes") |
| **Partition** from a client | That client's requests do not arrive; the clients' own handling arrives with FLOW-7 and FLOW-24. | Open |
| **Two Fleets on one data folder** | Not supported: one process owns its database. | Recorded |

Readiness (`/readyz`): the store answers. It names `fleet-api/1.2`, `node-link/2.0` and the image's build.
