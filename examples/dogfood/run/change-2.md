# Change 2 · Compiler: gate prose writes its wait

## What changed

- `packages/core/src/compile/skills.ts`
  - `gateStep` now emits as its first line
    `fb.sh wait $RUN <key> gate "<question>" --answers <d1>,<d2> [--comment-on <looped decisions>] [--show <paths>] [--ask "<approvers joined with ' or '>"]`
    (design.md §3.2). The old lines 1-3 move down to 2-4.
    - `--comment-on` lists exactly the decisions that loop (the ones the prose already says "also ask what must change" for); left out when none.
    - `--show` uses the paths the "Show the user" line names, as `.work/runs/$RUN/…`. A per-item path (`changes/{item}.diff`) is written as its folder (`.work/runs/$RUN/changes`), since `<n>` on a shell line would be a redirect. Same for a per-try `{attempt}` path.
    - `--ask` only when the gate has approvers.
    - New exported `shellQuote()`: wraps in double quotes; `"` and backticks become `'` (a backtick would also end the Markdown code span); `\` and `$` are backslash-escaped. Used for the question and `--ask`.
  - Resume: one more bullet under "`fb.sh state $RUN` also prints": `` - `WAIT <key> <kind> "<question>"`: the run was waiting for an answer at that step: ask again as its step (or "Halt") says; the answer may already be in the user's next message. ``
- Codex / Pi / multi targets: gates compile through the same `gateStep` (the exec targets only change the dispatcher), so every target writes the wait. Confirmed in the regenerated goldens (each `ship-run/SKILL.md` has both wait lines).
- Goldens regenerated (`npm run golden:update`): `fixtures/pad-like/golden`, `golden-codex`, `golden-pi`, `golden-multi` (ship-run and build-run SKILL.md, origins.json, harness.lock.json). `fixtures/legacy-0.3/` untouched.

## Tests

- `packages/core/test/compile/compile.test.ts`, new describe "gates write their wait (contract v5)":
  - the exact wait line for `ship.approve-spec` (with `--comment-on reject`, `--ask "the tech lead"`) and the 1-4 order; `ship.approve-change` shows its item folder and has no `--ask`.
  - a gate with no looping answer has no `--comment-on`; a question with `"`, backticks, `$HOME` and `\` is quoted, and bash `printf` reads it back literally (no expansion).
  - Resume lists the `WAIT` bullet in both orchestrators.
- `npm test`: 51 files passed (761 tests). `npm run golden`: 161 passed (three-target equality included). `npm run typecheck`: clean. Lint: 0 errors (12 existing warnings in apps/web).

## Readings taken

- Item paths in `--show` are given as their folder; the kit must accept a directory path there (it is repo-relative, no `..`).

## Retry 1 (loop main.c11)

No code change. What the review says about the compiler:

- MAJOR "a re-asked gate duplicates the item": the Resume bullet "ask again as its step (or "Halt") says" makes the orchestrator re-run the gate's step 1, `fb.sh wait`. The fix is in the kit (`write_wait` keeps the original `since` when the same wait is written again, another item's files), so re-running it becomes idempotent and the bullet's wording stays right: asking again is what the step says, and re-writing the wait is now harmless. Nothing to change in `skills.ts`.
- MAJOR "folder evidence cannot be opened": the compiler emitting an item's folder in `--show` (`.work/runs/$RUN/changes`) is the reading taken in try 1, and the review's fixes are on the app side (list the folder in the viewer, or expand it on the card). Left as is.
- No other finding touches `packages/core/src/compile/skills.ts`, its tests or the goldens.

Tests: not re-run, since nothing in this item's files changed (try 1: `npm test` 761 passed, `npm run golden` 161 passed).
