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
