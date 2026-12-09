# Failure modes: Fleet

Rules D3 and A6 of `docs/engineering-standard.md`. This page covers Fleet as a service (`packages/fleet-server`, ADR-0057): what happens when its configuration, its token files, its store or a request is not right, and its failure model. Fleet's domain routes (machines, placement, slots, usage) arrive with later slices, and each adds its rows here.

## Inputs

### Configuration and files

| Case | What happens | Proven by |
|---|---|---|
| A variable missing, misspelt, out of range, or a relative path | Refused by name, never by value; exit 78. | `config.test.ts`; `process.test.ts` › "refuses a configuration it cannot use…" |
| A token file missing, too large, readable by others, empty, or not a regular file | Refused at start naming its variable (`FLOWBENCH_FLEET_GATEWAY_TOKEN_FILE` or `FLOWBENCH_FLEET_ENGINE_TOKEN_FILE`), never its text; exit 78. | `process.test.ts` › "refuses a missing token file…", "refuses a token file that is too large…" |
| The same token for the Gateway and the engine | Refused at start (FL2); exit 78. | `auth.test.ts`; `process.test.ts` › "refuses one token for both clients…" |
| `fleet.db` at a newer schema version | Refused at start, naming the version (FL4); exit 70, nothing written. | `store.test.ts` › "refuses a database stamped with a newer schema…" |
| `fleet.db` with a schema version it cannot read | Refused at start, saying so. | `store.test.ts` › "refuses a schema version it cannot read" |
| The port is taken | Start fails with the system's error (`EADDRINUSE`), the store is closed again; exit 70. | `http.test.ts` › "fails when its port is taken…" |

### Requests

| Case | What happens | Proven by |
|---|---|---|
| No token or an unknown one | 401 `refused`, before the contract or the route is looked at. | `http.test.ts` › "the token" |
| No contract header, or another major | `incompatible` in plain words, before any route is looked up (ADR-0055). | `http.test.ts` › "door order" |
| An unknown path / the wrong method | 404 `not_found` / 405 with `allow`. | `http.test.ts` › "answers an unknown path with 404…" |
| A known token on the other client's route, or a hello as the other client | 403 `refused`, naming whose route or token it is (FL3). | `http.test.ts` › "each route answers its own clients", "refuses a hello as the other client…" |
| A body over 1 MiB | 413, unread. | `http.test.ts` › "bounds" |
| A handler that fails | 500 `unavailable`, reported in the log; the service stays up. | `http.test.ts` › "a failing handler" |

## Failure model (A6)

| Event | What happens | Built |
|---|---|---|
| **Crash** | Nothing is held in memory but the token digests; the store is SQLite with WAL and synchronous FULL. | Yes |
| **Restart** | The store opens at its version, and migrations already run are not run again. | Yes (`store.test.ts`) |
| **Shutdown** (SIGTERM) | Stops listening, closes the store, within `SHUTDOWN_MS`; exit 0, or 70 when late. | Yes (`process.test.ts`) |
| **Partition** from a client | That client's requests do not arrive; the clients' own handling arrives with FLOW-7 and FLOW-24. | Open |
| **Two Fleets on one data folder** | Not supported: one process owns its database. | Recorded |

Readiness (`/readyz`): the store answers. It names `fleet-api/1.0` and the image's build.
