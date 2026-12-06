# Change: Resources tests (branch flowbench/run-785ba28d56ad)

Tests only, no production code. They fail until slices land.

Files:
- packages/contracts/test/worker.test.ts: minor now 8; new case for login env, `limited`, per-call `n`.
- packages/contracts/test/fleet-api.test.ts, node-link.test.ts: new contract tests (both readers).
- packages/fleet/test/{placement,queue,usage,enrol}.test.ts: pure-logic unit tests.

Names (place, nextPlaceable, matchLimit, FLEET_API_CONTRACT, NodeHandshake...) are assumed from the spec; adjust to the implemented API.
Not written: one-host integration, subscription rig, web tests (need the rig/packages that don't exist yet).
