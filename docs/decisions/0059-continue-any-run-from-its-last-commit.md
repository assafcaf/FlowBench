# ADR-0059: Continue any run from its last commit; carry a step only when its compiled step and inputs are unchanged

- **Status:** Accepted
- **Date:** 2026-12-07
- **Decided by:** the tech lead on assaf's delegation of 2026-12-06 (QA P17-3 and P17-4, 2026-12-07). Built by the "runs" stress-test thread.
- **Builds on:**
  - docs/runs-update.md: Continue on vN, a new linked run.
  - ADR-0017: Continue is an engine command.
  - ADR-0048: a run never writes the person's repository; the run starts from a commit the plan checked.
  - ADR-0035: the run kit, `fb.sh` in an engine run.

## Context

assaf wanted to continue run-3a283b11 of the matt-peacock workflow on v5. The run had ended, and the app refused: Continue was offered only for a run that had not finished. A finished run was left with Restart, which starts over from the base branch and throws away the work the run committed.

The carry rule had two more gaps:

- **What "unchanged" meant.** A step was compared field by field against a list (kind, agent, task, files…). A change outside the list, such as a model set in the run plan, was not seen, so the step carried though what runs it changed.
- **What a step read.** Only waking connections counted as inputs. A step that read an artifact over a `read` connection carried even when the step that wrote it ran again.

On top of that, the **Keep** box let the person carry a step the rule said had changed, on their word alone.

Two smaller gaps came with it. A run could only start from the folder's checked-out branch. A script could not tell where its own run started: `fb.sh default-branch` names where the work lands, not where it starts.

## Decision

1. **Continue on vN works on any run that is not running:** stopped, waiting on a person, done, failed, cancelled or abandoned. It starts a new run linked to the old one. The old run stays as it is.
   - Still refused: a working run (stop it first), a run continued already, a run with no branch, and a run that already works with that version.
2. **The new run starts from the old run's last commit:** the head of its run branch, as the repository's mirror holds it.
   - If that commit is gone, the plan refuses and says why.
   - Nothing falls back to the base branch or any other commit.
   - The engine still requires `place.base === continues.commit`.
3. **A finished step carries only when two things hold:**
   - Its **compiled step is unchanged**, compared whole. `stepIdentity` in `@flowbench/run-view` builds one canonical string per step from:
     - its run-plan step, without its name;
     - its manifest definition;
     - a gate's question and answers;
     - the text of its agent's file and its script;
     - the entries of the servers it binds.

     The words a row shows ("its instructions", …) only explain. When the identity differs and no word applies, the row says "its compiled step".
   - **Every input it read is a carried output.** That is every connection into the step of any kind (read included) except a loop back. A nested step reads what its block reads.

   Anything downstream of a step that runs again also runs again.
4. **The dialog lists every step as carried or rerun, with the reason.**
   - Each carried step has a ticked **Carry** box. Unticking it (`rerun` in the plan body) runs that step again, and everything after it.
   - A step the rule runs again has no box. Naming it in `rerun` changes nothing.
   - The **Keep** box, and the `force`/`keep` fields with it, are gone. In MCP, `continue_run` takes `rerun`.
5. **A carried step is recorded as carried and never replayed.** The engine records `InstanceCarried {inst, run, commit}`, naming the source run and commit, and marks the step done. This was already true (packages/engine/test/integrity.test.ts) and does not change.
6. **The Run dialog gets a "Start from" pick:**
   - the folder's checked-out branch (the default);
   - another of the folder's branches (not the platform's `flowbench/…` ones);
   - a past run of the same repository, starting from its last commit, under the same rule as item 2.

   The plan body carries `from: {branch} | {run}`.

   These are refused at Check, with the fix "Pick another place to start from.":
   - a branch that is not there;
   - a run of another repository;
   - a run that cannot be read;
   - a run whose branch is gone.

   `from` together with `continues` is a 400, because a continued run starts from the old run's work. A malformed start point is also a 400.
7. **`fb.sh base` and `fb.sh base --branch` (P17-4).**
   - The engine writes `base_commit` and `base_branch` into the run's `run.env`. `base_branch` is the branch whose head the run started from, and empty when it started from a commit: a past run's work, or a continued run.
   - `fb.sh base` prints the commit: **where this run's work starts**.
   - `fb.sh base --branch` prints the branch, or an empty line.
   - Both fail loudly when the line is missing. Anything else after `base` is a usage error.
   - `fb.sh default-branch` keeps its meaning: **where the work will land**.

## Consequences

- An ended run that a newer version can fix is continued, not restarted, and keeps the work it committed.
- A carried step means the same thing everywhere: nothing that compiles it changed, and nothing it read changed. The person can make the run do more work (untick a carry), never less.
- A change the old field list did not see now reruns the step. That makes the rule stricter, so a continue may carry fewer steps than before.
- Gateway `StartRequest.place.baseRef` is now set only when the run starts from a branch head. A continued run, or a run started from a past run's work, has none.
- Tests:
  - packages/run-view/test/carry.test.ts: the rule.
  - packages/studio/test/continue.test.ts CONT1–4 and START: every refusal and every start point, against real compiles and git.
  - packages/stack/test/start.test.ts and continue.test.ts: `baseRef`.
  - packages/engine-node/test/run-kit.test.ts: a fresh run, a run started from a commit and a continued run each print their own `base`.
  - apps/web/test/runs/update.test.ts and start-from.test.ts.

## Alternatives considered

- **Keep the Keep box.** Rejected. It let the person carry work whose definition changed, so the new run would rest on output the new version never produced. "What is defined is what runs" wins over saving a rerun.
- **Compare steps by a sha of their compiled files.** Rejected for run-view, which may use no Node builtins. A canonical string compares the same inputs exactly, without hashing.
- **Fall back to the base branch when the old run's commit is gone.** Rejected. The new run would silently lose the old run's work. A refusal with the reason lets the person choose Restart.
- **Offer only "done" runs, not "abandoned" ones.** Rejected. Abandoning stops a run; it does not make its committed work wrong. The person decides by looking at the plan.

## Amendment 1 (2026-12-07): carried files, the recorded head, and carry at every depth

- **Decided by:** the tech lead on assaf's delegation (QA P17-5). Built by the "runs" stress-test thread.
- **Why:** the first real Continue (run-82794298, continuing run-3a283b11 on matt-peacock v5) halted 25 ms in, started from the wrong commit, and carried nothing inside the nested block. Each had its own root cause:
  1. A carried step is recorded as done (`InstanceCarried`) and never runs, but nothing copied the run files it wrote. The first rerun step's start files effect found no `start-out.md`.
  2. "The run's last commit" was read as the run branch's head. A workflow that moves its work to a branch of its own (run-3a283b11 built on `feature/run-3a283b11…` at d596ffac) leaves its run branch behind (3096a173).
  3. The studio compared the old run's own plan, written by the compiler of its day, with today's compile. The compiler had since added a loop's `again` text to agent briefs (#187), so every agent step in a loop looked changed, grill included.

### Decisions

1. **Carried run files are laid down at the start, proven.**
   - `carriedFiles(events, carry)` (`@flowbench/engine`) reads, from the old run's log, every file under `.work/runs/<old>/` that a carried step wrote, including everything inside a carried block or copy. The last write of a path wins.
   - Each file carries what the log recorded: a turn's hashes; since this amendment also a script's stdout and report, a start files effect's copies and writes, and a gather (`hashes` on those results); the text the engine wrote; or nothing, for a log written before.
   - `layCarried` (`@flowbench/engine-node`) checks each file in the old run's folder, copies it into the new run's folder after `makeRunPlace`, and checks what landed.
   - The same check runs in `startCheck`, so the Run dialog's Check and the engine's admission both name a file that is gone or has changed: "Untick its carry to run it again, or restart the run from scratch." The run never starts and then halts.
   - The Check request (`StartCheck.continues`, Gateway `PreflightRequest.continues`) names the run and the carry.
2. **The head is a recorded fact.**
   - Workers return `head {commit, branch?}` after turns, scripts, checks, commits, integrates and the work reading.
   - The engine writes the instance's last one onto `InstanceDone.head` and the work reading's onto `RunEnded.head`. The fold keeps the last one as `RunState.head` (also from `WorkCommitted`).
   - Continue starts from `state.head`. For run-3a283b11's shape that is the feature branch's commit, not the run branch's head.
   - A run that recorded no head offers no default. Continue answers `update.pick`: the run's branch and every branch holding its first commit after its base. The dialog asks under **Start from**, and the launch sends `from: {branch}`. A branch outside that list is refused. A start point sent for a run that recorded its head is refused too.
   - `from: {run}` (Run dialog) uses the recorded head the same way. A run without one is refused with "Start from its branch instead".
   - Every plan carries `startsFrom {commit, branch?}`. The Run and Continue dialogs show "Starts from <branch> @ <short sha>".
3. **Carry per step at every depth, compiled now.**
   - Carry compares the two versions' step intent, compiled by one compiler; a compiler change alone never forces a rerun (the intent is the pin, ADR-0058). Both versions are compiled by the studio's own compiler before they are compared.
   - A nested workflow is not one unit. Each step inside carries by its own compiled identity and inputs.
   - A block that runs copies carries per copy only when its copy count (`copies`) and each copy's brief (its list producer) are unchanged. Otherwise every copy runs again, and the row says why ("how it runs its copies", or "<producer> changed").

### Tests

- packages/engine/test/engine.test.ts "records where the checkout stood…"; packages/engine/test/carry.test.ts.
- packages/engine-node/test/carry.test.ts; workers.test.ts (head on step and run end); workspace.test.ts (hashes of files and gather).
- packages/engine-server/test/carry.test.ts: a carried Start read by a rerun step; a carried middle step with reruns downstream; a gone or changed file refused at Check and at start.
- packages/studio/test/continue.test.ts "CARRY at every depth" (QA's v4 → v5 shape) and "FROM" (recorded head on a feature branch; an older run's pick).
- packages/run-view/test/carry.test.ts "copies carry per copy…" (a changed count reruns every copy).
- apps/web/test/runs/start-from.test.ts `startsFromText`.
