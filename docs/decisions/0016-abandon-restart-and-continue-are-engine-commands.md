# ADR-0016: Abandon, Restart and Continue are engine commands, and every command takes an idempotency key

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the coordinator, on assaf's standing delegation of 2026-12-02 (P8 card 4, review finding F6); keys asked for by the engine process piece (P4)

## Context

The old app abandoned, restarted and continued runs by editing its own records beside the run. The engine's log did not say a run was given up, which run a restart repeats, or which steps a continued run did not run again. Separately, a client that sends a command and loses the answer must be able to send it again without writing it twice.

## Decision

- **Abandon** is a command. It ends the run with `RunEnded` result `abandoned`, recording `why` and `by`. Effects in flight are given up, and their workers are told to stop.
- **Restart** is a start that names the run it restarts (`StartRun.restartOf`). Nothing of that run is carried.
- **Continue** is a start that names the run it goes on from, the commit its work is on, and the steps to carry (`StartRun.continues`). When the scheduler reaches a carried step, it records `InstanceCarried`, naming the source run and commit, in place of running the step. A carried step that a loop resets runs for real. The start is refused when it names both a restart and a continuation, names itself, or carries a step the plan lacks. Which steps are unchanged is the caller's decision, from the Registry's versions.
- Every command takes an optional `key` (1 to 200 characters), recorded on the event it writes. The same command again with that key is answered ok and writes nothing. A key that another command used is refused as a conflict. The fold refuses a key used twice.

## Consequences

- The log alone says how a run ended and where a continued run's work came from.
- A crash between the engine's write and the caller's answer is safe: the caller sends the command again with its key.

## Alternatives considered

- **Keep these in the app's records**: two places would say what happened to a run.
- **Copy the carried steps' events from the old run**: the new log would hold events of another run's plan.
- **Keys kept only in the engine process**: a crash between the append and the key table loses the key.
