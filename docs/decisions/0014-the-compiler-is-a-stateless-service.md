# ADR-0014: The Compiler is a stateless service with a versioned contract, and dressing is a plan of effects

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the independent reviewer, on assaf's standing delegation, 2026-12-02. It meets the core principles: the service keeps no state and owns no data, its answer depends only on the request and the platform's own versions, and the applier carries out the effects without deciding anything. Written by the Compiler service piece, on the coordinator's brief (2026-12-02).

## Context

The compiler core (`packages/core`) is called directly by the CLI, the MCP server, the studio and the web app, each with its own copy of the kit and its own idea of what a harness hash is. The Registry reaches a compiler only through its `Definitions` port, and nothing served that port yet. Dressing is planned in core but applied by the kit's `applyPlan`, which reads and writes the repository and decides modes, base copies and legacy moves itself. A dress that stopped part way (found by this piece's tests) lost track of the entries it had merged into the person's `.claude/settings.json` and the files it had created, so a later undress left them behind.

## Decision

- **One service, one contract.** `@flowbench/compiler` serves `compiler/1.0`: `plan.compile`, `harness.compile`, `dress.reads`, `dress.plan`, `undress.plan`. Every request is a query. Clients reach it only through the contract (ADR-0003); the Registry through `definitionsOf(compiler)`.
- **Stateless and deterministic.** It keeps nothing and reads no clock. The answer is a function of the request, the core's version and the kit's version, which the answer names. There is no database (ADR-0008 is met trivially).
- **A harness is named by its hash.** `harness.compile` and `plan.compile` give the same `sha256:` hash; the Registry keeps it with a version (registry/1.1); a dress pins it and is refused when the compiler would make another harness.
- **Dressing is a plan of effects.** The applier reads what `dress.reads` names, sends a snapshot, and applies the ordered `effects` (`write` with a mode, `remove`, `removeTree`) without deciding anything. The effects leave a repository equal, file for file and mode for mode, to what `applyPlan` leaves.
- **A dress survives a crash.** The effects write the intent (the lock about to be written) first, then writes, then removals, then the lock, then remove the intent. A plan that finds an intent finishes that dress.
- **The kit is passed in.** The composition root passes `@flowbench/kit`'s `KIT`; the service proves it at startup.
- **In process first.** It is a module in its caller's process (ADR-0004), and moves out on the shared HTTP door when a remote caller needs it.

## Consequences

- The Registry can be started with a real compiler, and every version it keeps names the harness it runs with.
- The Repos service (later) is a thin applier; the CLI can move onto the same effects, so there is one dress behaviour.
- A kit or core change changes harness hashes: the golden harnesses fail until rewritten on purpose, and a dress of an older version is refused until it is published again.
- One more file appears in a repository while a dress is applied (`.flowbench/dress.pending.json`), and is gone when it finishes.

## Alternatives considered

- **Keep calling core directly from every client:** no new code, but four callers with four kits and no contract, and the Registry's port stays unserved.
- **Keep the compiled harnesses in a store, addressed by hash:** answers without compiling again, but a second copy of what the Registry's versions already determine, and a store to run. Compiling is fast and deterministic; revisit if it is not.
- **Let the applier keep deciding (send `DressPlan`, apply with `applyPlan`):** less new code, but every applier would carry the kit's rules, and a crash still loses merges.
- **Journal the whole dress (every effect done) instead of the intent:** finer recovery, but the planner already recognises files by their content; only merges and created flags were lost, and the intent carries those.
