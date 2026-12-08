# ADR-0049: A run's files live inside its checkout, so an agent sees one folder

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decided by:** the tech-lead thread, in assaf's name (2026-12-06), after real-agent runs on assaf's machine (runs (e)).
- **Supersedes:** the `files/` folder of ADR-0022 and item 2 of ADR-0035 (the link from the checkout to it). ADR-0038 (prompts as written) stays.

## Context

A run's files live in `<data>/runs/<run>/files`, reached from the checkout by a link and given to the agent as an extra allowed folder. Real agents saw that outside folder and its `runs/<run>` path, joined the workflow's `.work/runs/<run>/x.md` onto it, wrote to the wrong place, and the step halted "ended without writing x". The prompt was right; the agent's view of the disk was not. Two roots for one set of files is the flaw.

## Decision

- A run's files are a real folder at `<run checkout>/.work/runs/<run>/`. `.work/` is excluded by a self-ignoring `.work/.gitignore` holding `*`, written in the checkout and in every worktree when absent, so no commit takes it. (A linked worktree has no exclude file of its own; git reads only the clone's.)
- Each per-instance worktree gets a link `.work/runs/<run>` to the checkout's folder (a junction on Windows). A worktree agent sees the same relative path, which names the same files.
- An agent in the checkout gets no extra allowed folder. A worktree agent gets exactly one, `<run checkout>/.work/runs/<run>`, where its link resolves (its harness checks the resolved path), never the whole checkout.
- `RunStarted` records the layout version. Runs started on the old layout keep reading it; new runs use this one.

## Consequences

- An agent's working folder is the only one it needs to know.
- Proven by rerunning, with real agents on assaf's machine, the QA scenario that failed; a test checks that no agent session is given an extra folder for run files.

## Amendment 1 (2026-12-06): layout 3, an opaque run folder

**Principle: no absolute path an agent sees shares a segment with a plan path.**

- **Why.** Layout 2 was still not enough. The fidelity-triage rerun on assaf's machine failed: a nested-workflow fixer ran in the run checkout, `<data>/runs/<run>/checkout`, with no extra folder, and still wrote `<data>/runs/<run>/copies/N/fix.md`. The agent took the `runs/<run>` in its own working folder for the `.work/runs/<run>/` of the plan path and joined the rest onto it. Any segment the two paths share invites that join.
- **Layout 3.** A run lives in `<data>/places/<id>/`, where `<id>` is the first 12 hex digits of the SHA-256 of the run id. The folder name has no `runs` and no run id, so the checkout (`…/places/<id>/checkout`), the worktrees (`…/places/<id>/wt/…`) and the run's files (`…/checkout/.work/runs/<run>`) share no segment with `.work/runs/<run>/…` before the `.work`. `RunStarted.layout` is 3 for new runs; runs started on layout 2 or none keep their folders (`<data>/runs/<run>/`). `layout` is must-understand (ADR-0055 item 1): a reader that meets a layout it does not know refuses the run ("This run was started by a newer engine (layout N): update FlowBench.") and never looks for it in the folder of a layout it does know.
- **Proven before every turn.** Before an agent turn, the engine checks that the agent's working folder and every allowed folder lie inside the run's checkout or worktrees (`proveAgentFolders`). If one does not, that is a platform fault: the turn is not run and the step halts naming the folder.
- **Operators still find a run.** The engine's run summary names the run's folder (`folder`, `engine-api/1.12`). The Gateway passes it on, and the run page's details show it. When a restarted engine picks a run up, it logs `Run <run> goes on in <folder>`.
- **Proven by tests.**
  - The fidelity UI scenarios cover a single step (split), a worktree instance (release) and a nested copy (triage). Each checks that no folder any agent session was given carries `runs` or the run id before `.work/runs/` (`expectNoSharedSegment`).
  - `workspace.test.ts` checks the layout-3 name.
  - `agent.test.ts` checks the assertion.
- **Not taken: copy in, collect out** (run agents in a scratch folder and copy files back). It adds a second copy of the run's files and a step that can lose work. An opaque name removes the cause.
- **Contract bumps (ADR-0055).** `engine/1.5` (layout 3, `layout` must-understand), `worker/1.5`, `engine-api/1.12` (`folder`), `gateway/1.9` (it embeds the summary).

## Amendment 2 (2026-12-07): the run's files never travel on a branch (QA P15-4)

**Principle: the engine does not police what agents do. It guarantees its own files never travel, and it says so where it happened.**

- **Why.** Ignoring `.work/` keeps it out of an ordinary commit, and this ADR assumed that was enough. In the grill run an agent ran `git add -f .work; git commit`. It force-added the engine's run files (`fb.sh`, the plan, `run.env`, …) to the run's branch. A later worktree checked `.work/runs/<run>` out as a real folder, the engine refused to lay its link there, and Retry could not help. `-f` beats an ignore file. This is plumbing colliding with intent.
- **One invariant, one function.** No path under `.work/` is tracked on a branch of the run that the run's base did not track. A repository's own `.work/` files in its base are its own, not FlowBench's. `runFilesOn` in engine-node is the one check. The engine runs it at four points:
  - after each agent turn, on the branch where it worked;
  - before it integrates a branch;
  - before it adds a worktree;
  - before it mirrors the run branch to the person's repository.
- **Where it breaks, the step halts (worker halt), naming it.** When a turn put the files there, it is that step: "<agent> committed FlowBench's run files to the run's branch (commit 7c1b094: .work/engine/fb.sh, …)". Otherwise it is the step whose effect met them, and the message names the branch. The halt carries `tracked {branch, commit, paths, more?}`. Retry is not offered, because it would meet the files again.
- **The one way on: "Remove them from the branch and continue"** (`resumeHalt {action: 'untrack', author?}`).
  - The engine asks a worker for a forward commit on that branch: `git rm -r --cached` of the files, so they stay on disk under the ignored `.work/`.
  - The person is the author: as given (the browser's saved commit author), else as the repository's own git settings name them; never made up. The committer is FlowBench.
  - `HaltResumed` records the commit.
  - History is never rewritten.
  - The step then goes on where it stood. Its turn stands and is not asked again. An effect that stopped on the files is asked again.
- **The mirror never pushes a branch that breaks the invariant.** The effect that moved the branch stops instead, as above.
- **Nothing goes into briefs, and there are no git hooks.** The engine adds no words to the agent's prompt and installs nothing in the repository.
- **Proven by tests.**
  - `engine-node/test/runfiles.test.ts`:
    - A force-adding agent halts at its own step, and the removal restores the invariant.
    - A later worktree lays its link.
    - The worktree and the integration each refuse a branch that tracks the files.
    - The mirror refuses in between, and pushes once they are off.
    - The base's own `.work/` files are not counted.
  - `engine/test/engine.test.ts` covers the halt, the one way on, and the refusals.
  - `run-view/test/engine1.test.ts` (RV31) covers the button and the command it sends.
- **Contract bumps.** `engine/1.10`:
  - `tracked` on a turn's result, `EffectFailed` and `Halted`;
  - `HaltAction` `untrack`, now must-understand, so an older reader refuses such a log by name instead of misreading it;
  - `ResumeHalt.author`;
  - `HaltResumed.commit` and `HaltResumed.author`;
  - a `work` effect's `untrack {branch, author?}`, which the engine asks of a worker directly. Its reading names the commit. It is not a new effect kind, so older workers are not refused.

  `worker/1.9` covers the same, from the worker's side.

## Amendment 3 (2026-12-08): the run checkout stays on the run branch (FLOW-127)

**Principle: the run checkout is on the run branch, and each worktree on its own. The engine does not police what agents do; it checks where they left it, before it writes, and says so where it happened.**

- **Why.** In the QA grill run (2026-12-07) the run checkout was on a branch an agent made (`tests/…`), not the run branch. `integrate` checked only that HEAD was on *a* branch, so the run's merges landed there, and a conflict's files were left uncommitted on it. Only a restart compared HEAD with the run branch.
- **Checked after each turn, script and check.** Their results already carry `head` (ADR-0059 amendment 1); the worker also names `offBranch {expected, on?, commits?}` when the run checkout is not on the run branch. The engine (`decide`) halts that step (`kind: worker`) when either says so: "<step> ended with the run checkout on <on>, not on the run branch <expected>.", plus how many commits `<on>` holds that the run branch does not. Nothing of its work is read or merged first. A log with no `head` halts nothing. With parallel turns, every turn that ends after the switch halts: they all ran on a checkout that moved under them, so the words blame none.
- **Checked before every git write.** One function, `holdBranch(dir, branch)`, next to `holdRunFiles`, before:
  - a commit in the run checkout (also the person's commit of the run's work);
  - a worktree add (made from HEAD);
  - a save in a worktree (on the worktree's own branch);
  - an integration (the run checkout, and each worktree whose branch it merges, else that worktree's stray commits would be silently left out);
  - the mirror of the run branch.

  It throws `CheckoutOffBranch`; the effect fails with `offBranch` and its step halts.
- **The one way on: "Put the checkout back on the run branch and run <step> again"** (`resumeHalt {action: 'rebranch'}`).
  - The engine asks a worker for `work {rebranch: {branch}}`: `git switch <branch>` in the checkout meant to be on it. Never forced, stashed or reset.
  - A checkout with uncommitted changes (`git status`, the run's own `.work/` left out) is refused, naming them: `git switch` would otherwise carry the stray turn's edits onto the branch unseen. The person clears them, and presses again.
  - Already on the branch: nothing happens (each parallel step resumes by its own action).
  - The step then goes again as `retry` does: a fresh turn from its brief; a stopped effect is asked again. Its turn does not stand: its commits are on the other branch, and standing it would record work as done that is not on the run branch. This differs from `untrack` on purpose (there nothing is lost).
  - Retry is not offered: it would meet the same checkout.
  - The other branch is never deleted, merged or moved; the halt names it and what it holds.
- **Nothing goes into briefs, and there are no git hooks or deny rules.**
- **2026-12-08 (FLOW-133): a worktree step's own worktree is checked after its turn and its check too.** A turn's and a check's result that ran in a worktree of the run carry `worktree {head, offBranch?}`, read from that worktree (only once the worker is not stopped); `head` and `offBranch` beside it still say where the run checkout stood. The engine applies one rule to both (a branch other than the expected one, or none, is off): the run checkout is read first, so with both off its halt is the one, and a step halts once. The words: "<step> ended with its worktree on <on>, not on its branch <expected>." A log with no `worktree` halts nothing. The way on is `rebranch`, as above: the worktree is switched back, or refused while it holds uncommitted changes, naming them and its folder (the person commits or discards them there, or abandons). The late checks stay: a save in a switched worktree and the integration of its branch still refuse it, for logs and workers that do not read the worktree. The same attempt's worktree asked for again on a switched folder fails with `offBranch` (`holdBranch`), not a plain error, so that halt offers `rebranch` too. Starting the step again in a new worktree is a separate action (amendment 4), not part of Retry.
- **Proven by tests.**
  - `engine-node/test/branch.test.ts`: an agent that runs `git checkout -b` halts its own step naming both branches; `rebranch` refuses a dirty checkout, then switches back and the step runs again; a check that switches halts; a commit, a worktree, an integration and the person's commit each refuse; a switched worktree's save and the integration of its branch refuse; the mirror refuses; `rebranch` is a no-op on the branch and never stashes.
  - `engine/test/engine.test.ts`: the halt from the worker's `offBranch` and from `head` alone, `rebranch` as the only action and the step asked again afresh, `EffectFailed {offBranch}` halting the effect's step and the effect asked again, a log with no `head`, and refusals that write nothing.
  - `run-view/test/engine1.test.ts` (RV31): the button and the command it sends.
- **Contract bumps.** `engine/1` minor: `OffBranch` on a turn's, a script's and a check's result, on `EffectFailed` and `Halted`; `HaltAction` `rebranch` (must-understand); a `work` effect's `rebranch {branch}`. `worker/1` minor, the same from the worker's side.

## Amendment 4 (2026-12-08, Proposed): or start the step again in a new worktree (FLOW-136)

**Principle: a step's own worktree that its agent switched and left dirty need not block the run. The person may leave it as it is and have the step start again in a new one. The engine never chooses this, and nothing is discarded or merged on the quiet.**

- **Why.** `rebranch` refuses a worktree with uncommitted changes, and a worktree step's edits stay uncommitted until its save, so a switched worktree is usually dirty and the step is stuck. Retry cannot help: it keeps the attempt, so it asks for the same `wt/<inst>-a<n>` and meets the same switched folder.
- **The second way on: "Start <step> again in a new worktree"** (`resumeHalt {action: 'newWorktree'}`).
  - Offered (`haltActions`) beside `rebranch`, only for a halt with `offBranch` whose `expected` is the halted step's own worktree branch (`st.branch`). A halt of the run checkout still offers only `rebranch`, and so does the run's own halt.
  - Not offered on a parent step's integrate halt about an item's worktree. There the halted instance is the parent, and a new worktree would be for another instance (the item): that needs a redo plus a new attempt on that instance, a second mechanism. The item has finished and saved by then, so its worktree is normally clean and `rebranch` works. If QA meets a dirty item worktree at integrate, that is a new ticket.
  - It takes a note as `retry` does: optional where one agent that takes turns works next. The agent starts over from its brief, which is when the person may want to say "stay on your branch". `rebranch` stays note-less.
- **What it does.** The fold (`resume`, pure) does what `retry` does: a fresh turn from the brief, no session, no worktree, no turn or check standing. On top of that it moves the instance to the next attempt (`st.attempt` = the highest attempt so far + 1, recorded in the run's attempts, so attempt numbers only grow and a later loop goes on from there) and forgets its branch. The scheduler then asks for `worktree(inst, n+1)`, a new `wt/<inst>-a<n+1>` on `flowbench/<run>-<inst>-a<n+1>` made from the run branch, as any new worktree is. Integration takes only the new try's branch. No worker effect runs before `HaltResumed`, and there is no new event or field.
- **Left behind, untouched and never integrated:** try n's folder with its uncommitted files, its branch, and the branch the agent switched to. The halt and the button say so. Deleting the run removes the folder. "Delete · with branches" deletes try n's branch (it is in the log) but never the agent's own branch (it is not); the delete dialog already lists only the branches it will delete.
- **Proven by tests.**
  - `engine-node/test/branch.test.ts` (a real repo): with try 1's worktree switched and dirty, `rebranch` is refused; `newWorktree` runs try 2 in a new folder on a new branch from the run branch, the run ends, and try 1's folder keeps its branch, HEAD and uncommitted files, none of them on the run branch; putting it back is still refused.
  - `engine/test/engine.test.ts`: offered beside `rebranch` for the step's own worktree only; the next worktree is attempt n+1, only its branch is integrated, the note reaches its fresh turn, and a loop after it is attempt n+2; an item of a step over items does the same and its parent integrates only the item's new branch; on a run checkout halt or any other halt the command is `invalid`. `engine/test/integrity.test.ts`: such a log is broken.
  - `contracts/test/readers.test.ts`: the event is read; a reader from before it refuses the log by name.
  - `run-view/test/engine1.test.ts` (RV31): the label, the consequence, the optional note and the command.
- **Contract bumps.** `engine/1` minor: `HaltAction` `newWorktree` (must-understand).

## Alternatives considered

- **Keep files outside and tell the agent where they are**: words of the platform's own in the prompt (against the no-injection rule).
- **Absolute paths in prompts**: machine paths in every prompt (rejected in ADR-0038).
