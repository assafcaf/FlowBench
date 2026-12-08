# ADR-0062: The engine's clone is written durably and checked once at a run's first effect; damage halts, never repairs

- **Status:** Accepted (2026-12-08, tech lead review of FLOW-132)
- **Date:** 2026-12-08
- **Decided by:** the tech lead on assaf's delegation of 2026-12-06 (FLOW-132, the store half of FLOW-127; QA grill run, 2026-12-07).
- **Builds on:**
  - ADR-0054 item 2 and ADR-0056: the engine keeps its own bare clone of each repository; run checkouts and attempt worktrees are worktrees of it.
  - ADR-0018 and ADR-0051: the engine adds no retry or redo; a failing effect halts its step once, with one way on.
  - FLOW-126 (#247): a failed effect halts its step, item or copy once (`kind: worker`), with Retry.

## Context

After a hard reboot of the PC that hosts the engine, a run's clone can hold an empty object file or a torn ref. git writes loose objects and refs without flushing them to the disk unless told to, so a power cut can lose their bytes while the names stay.

At resume, the engine finds the run's checkout again and reads only the name of its branch. A broken object surfaced later, mid-step, as git's raw words ("bad object", "Use '--' to separate paths"), on whatever step happened to read it first.

## Decision

1. **Durable writes.** The engine's clone gets `core.fsync=committed,index` (W31): objects, refs and packs, and the index, are flushed before git says they are written. The checkout and every worktree share the clone's settings.
   - It is set by every `syncClone`, and at a run's resume when it is missing, in the clone's own queue (`keepDurable`), so it never meets a fetch.
   - A value already set (an operator's choice) is kept as it is.
   - git before 2.36 ignores the key. `core.fsyncObjectFiles`, its older form, warns from 2.36 and is not used.
2. **A bounded check before a run's first effect.** `storeHolds` (engine-node `store.ts`) runs once per run per process, on the first effect that needs the run's workers, and only for a run that works in the engine's clone. It reads:
   - **the base:** the run's base commit and its root tree, read in full (`cat-file commit`, `ls-tree`). `cat-file -e` only tests that a file is there, and an empty loose object is there;
   - **the tips:** the run branch, and the branch of each attempt worktree in the run's folder. Each ref must read (`rev-parse --verify --quiet`), and the commit it names must read (`<oid>^{commit}`). A torn ref is named as a ref, apart from a damaged object. A run branch that is not there is named too;
   - **the run's own objects:** `rev-list --objects --verify-objects --max-count=1000 <tips> --not <base>`. It parses and hashes what the run wrote and never walks the base's history. git up to 2.43 can report a broken object and still exit 0, so any `error:` or `fatal:` line counts.
   - **The bound** (W30): the newest 1,000 commits of the run are checked; older run commits are not. Each command is under W9's 120 s.
   - The check runs before the checkout is found again, so a torn run-branch ref is named as a ref, not as git's words about HEAD.
   - It runs again only after it failed: a failed first effect is asked again by the next one.
3. **Halt, never repair.** A failed check throws `StoreDamaged`, a named error. Its words name the part that does not read (the base, a ref, an object), the short object id and git's first line, by the repository's name only, then "FlowBench does not repair it. Retry checks it again."
   - It takes the FLOW-126 path unchanged: `EffectFailed`, then each asking step halts once (`worker`) with Retry. Retry runs the check again.
   - The engine does no fetch, gc, fsck or rewrite. The person's repository is never read by the check.
   - No change to `packages/engine`, the contracts or `runtime.ts`. No halt field.
4. **Retry is the one way on.** The words do not point to Continue (ADR-0059): Continue starts from the run's last mirrored commit, and `syncClone` fetches into the same clone, where git takes an object it already holds as present, even when it is empty. The new run would meet the same check. The session `continue` meets it too, and halts once again with the same words. How an operator puts the object back is a runbook line in `failure-modes/engine.md`, not product text.

## Consequences

- A power cut costs a few milliseconds per write in fsync, and a resume reads the run's newest 1,000 commits' objects once.
- Damage is met at the first effect, named in one place, instead of in a later step in git's own words.
- Retry only checks again: an object the run stands on that is truly lost is restored by the operator (runbook in `docs/failure-modes/engine.md`); the engine never repairs the clone itself.
- Damage in run commits older than the bound, or in objects only the base reaches, is not met here; a later git command names it in its own words.
- A torn index is not checked: the index is derived data, and with `index` in fsync it is rare. The next git command in that checkout halts its step in git's words ("index file corrupt").
- Known gap: the end-of-run `work` effect failing does not halt the run (`decide.ts`), so a store damaged at the very end ends the run with no branch line. It is engine work, serial in the engine lane: FLOW-130.

## Alternatives considered

- **`git fsck` at resume.** Refused: it walks every object the clone holds, the person's whole history included, with no bound.
- **Repair: fetch again, or drop the empty object.** Refused: the engine never repairs on its own (ADR-0018). A fetch would not even help: git takes an object it already holds as present.
- **`cat-file -e` on the base and tips.** Refused: it only tests that the file is there.
- **A `storeDamaged` halt field, so the run page offers only Retry.** Refused: it changes the engine contract, which is serial with FLOW-65, for no gain; `continue` meets the same check.

## Tests

- `engine-node/test/store.test.ts`: a whole store passes; an empty run-branch head object, a run-committed blob, an empty ref file, a gone run branch, a damaged worktree-branch head, an unreadable base commit or root tree are each named; past 1,000 commits only the newest are read; an object only the base reaches is never read; no local path in the words.
- `engine-node/test/clone.test.ts`: `core.fsync` on a new clone and on one made before, a value already set kept.
- `engine-server/test/laydown.test.ts`: after a reopen with the run branch's head object empty, the next step halts naming the branch, with Retry; put back, Retry goes on; the check runs once per run per process, and again after it failed.
