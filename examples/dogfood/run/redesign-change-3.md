# Change 3 · Web (the run's graph) — retry 1, loop main.c13

Branch `flowbench/feature-20261130-072230-r2-implement-3`, commit 9cd7200. Built to design-2.md §3 and §4.3.

## What changed
- `apps/web/src/runs/graph.ts` (new, pure): `blockStates(doc, workflowId, run)` → `Map<Slug, BlockRun>` exactly as §4.3.
  - `<wf>.<step>` maps to a block, `<wf>.<step>.<n>` to its items, and a `workflow` block gathers every row of its sub-workflow and any workflow nested inside that.
  - A Trigger reads done once its workflow has started: always for a manual one, after the first row for a `called` one.
  - Precedence: needs-you (an open, unanswered, unexpired item on the block or inside it, or a waiting row), then failed, rejected, blocked, running, done (own row done, every item done, or the nested End done), skipped, idle.
  - Progress: done items out of the larger of items seen and the dispatch `fanOut` ("2 of 4"). For a nested block, done steps out of the sub-workflow's steps, not counting its Trigger ("1 of 4 steps").
  - Helpers: `progressWord`, `blockWord`, `inStageOrder`, `pulseOf` (the first running block in stage order), `defaultPick` (needs you, else running, else the last finished), `blockOfKey`, `summaryParts`, `badgeOf`.
- `words.ts`: `BLOCK_STATE`, the glyph and word for each block state, reusing the run and step words.
- `home/MiniGraph.tsx`: the pinned props `states`, `selected` and `onPick`, plus two internal optional props, `pulse` (Slug or null) and `node` (tile size).
  - Each tile shows a glyph badge on its corner, the state's tile style, and the word in its `<title>` and `aria-label`.
  - Needs you gets a static ring. Selected gets a ring. Only the `pulse` tile animates, and reduced motion is respected.
  - "2 of 4" sits under the name. With `onPick`, tiles are `role=button` (tabbable, Enter or Space, `aria-pressed`).
  - Without the new props it draws as before. The home and version diffs are unchanged.
- `runs/RunGraph.tsx` (new), root `data-run-graph`. It draws the hero graph from `versionOf(useVersions(), run.version).doc`, workflow `run.workflowId` (falling back to `doc.root`), with 30 px tiles at the page width × 200 px. Below it:
  - the summary line in glyph + word ("3 done · Write docs needs you · Build running · 3 not started");
  - the selected block's facts: glyph + word, kind, progress, try k of m, duration or "running n min", gate decision and comment, output files (opening the file viewer), item rows, and for a nested block its own smaller graph with states, where a click selects inside it. The nested graph has no pulse, so the page keeps one.
  - `Steps` and `stepTime` moved here, and `RunPage` re-exports `stepTime`. List rows open their block, and only the first running row pulses.
- `RunPage.tsx`: the graph sits between the needs-you cards and the tabs. The tabs are now Transcript · Files (default Transcript). The header shows a "vN" token linking to `href({screen:'version', n}, run.project ?? projectScope())`.
- `runs.css`: the run-state tile styles, the badge, the pulse, the summary line, the block detail, and the narrow list. Below 600 px the hero (and a nested block's graph) is hidden and the step list shows: one form per width, done with CSS, so `[data-run-graph]` exists at every width. Tokens only; the CSS gate passes.

## Readings and deviations
- `api.ts` belongs to task 2. Until it lands, `graph.ts` types the new fields locally: `RunWithVersion = RunView & {project?, workflowId?, version?, harnessHash?}` and `RowWithOutputs = StepRow & {outputs?}`. Both are compatible with the §4.1 mirror once it is merged.
- When `run.version` is absent (a run from before launch) or `run.workflowId` is not in the doc, the step list shows with no note. When the version is set but not kept, the note reads "vN is no longer kept here, so its steps show as a list."
- Inside a nested block only, a failed, rejected or blocked inner row that a later start went past (a loop went back) does not fail the block, so the block reads Running while the loop retries. A root block keeps its last status.
- `RunPage` keeps its signature `({rid})`. The project for the version link comes from `run.project`, else the open project.

## How it was tested
- `apps/web/test/runs/graph.test.ts` (13 tests) on fixtures/pad-like (ship › build, with dispatch fanOut 3). It covers:
  - main, item and nested keys, including the nested and root Triggers;
  - each precedence step, and that answered or expired items do not count;
  - an open item inside a nested block;
  - a loop superseding a failure;
  - progress "2 of 4", fanOut beating items seen, and "1 of 4 steps";
  - the default pick, the single pulse, the summary parts, `blockOfKey` and `blockTime`.
- Results:
  - `npm run typecheck` is green.
  - `npm run lint` has 0 errors. It has 12 warnings, the same count as before; one is the MiniGraph badge's 10 px glyph, which replaces the old literal 12 px tile icon warning.
  - Web vitest: 26 files, 211 tests pass.
  - `tests/e2e/web.test.ts`: 6 of 6 pass. The runs e2e, a run with no version, gets the plain step list.
- Screenshots: `apps/web/screenshots/runs-graph-*.png`, made with Playwright. The script route-stubs `/__flowbench/claude/runs*` with fixture JSON, keeps the stream open and silent, and seeds `flowbench.history.p1.v1` with v4 = pad-like plus a parallel "Write docs" step. The shots:
  - mid-run (`mid-light`/`mid-dark`): 3 done, Write docs needs you (ring, card above), Build running "1 of 4 steps";
  - selected Build (`selected-light`/`selected-dark`): its nested graph with Implement "2 of 4" and its item rows;
  - finished run (`done-light`/`done-dark`);
  - phone 390 (`phone-mid`, `phone-selected`).

  I looked at them and fixed labels that collided with the selection ring, the nested graph's height, a list where every running row pulsed, wrapped item rows on the phone, and a list selection that bolded every row of the block.
