# ADR-0011: No dependency runs an install script

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the coordinator, on assaf's standing delegation of 2026-12-02 ("one session which has my approval to do whatever he see fit"); the independent review (PR #85) raised no objection

## Context

On PR #83, `npm ci` on Windows ran node-gyp for better-sqlite3 and failed for want of Visual Studio. The lockfile does not keep the package's `gypfile: false`, so npm treats any package with a `binding.gyp` as one to compile; on Linux it compiled from source silently. Install scripts are also the main way a compromised package runs code on a developer's machine or in CI.

## Decision

- The repository's `.npmrc` sets `ignore-scripts=true`. No dependency runs an install script, in CI or on a developer's machine.
- A package that needs one is a stack decision: a new ADR, with how its binary is obtained instead.
- `npm run check:standard` fails when `.npmrc` does not say so (rule TS4). Assumption W21 records it for engine-node.

## Consequences

- better-sqlite3 loads the prebuilt binary it ships in its package, on every platform we test.
- esbuild's install script only verifies its binary, and fsevents is macOS only; neither is needed.
- A future dependency whose install script does real work will fail visibly, and has to be decided.

## Alternatives considered

- **Install Visual Studio Build Tools on Windows runners and on every PC**: compiles native code we did not review, and makes installs slow and fragile.
- **`npm rebuild better-sqlite3` only**: still runs one package's scripts, and every other package's by default.
