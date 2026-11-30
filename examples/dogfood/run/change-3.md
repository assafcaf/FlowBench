# Change 3 · Studio (runs server)

Branch `flowbench/feature-20261130-072230-implement-3`, commit d2a61c0.

## What changed
- New `packages/studio/src/runs/`:
  - `types.ts`: the §3.3 types verbatim (RunState, StepStatus, StepRow, AnswerOption, NeedsItem, RunSummary, RunView, TranscriptLine, RunEvent), plus RunRecord (§3.6) and WaitFile (§3.1).
  - `fb.ts`: injectable `Fb` runner (`shellFb` = `bash .flowbench/bin/fb.sh …`, cwd = folder, 60 s), pure parsers for `fb.sh state` (WAIT regex `/^WAIT (\S+) (gate|halt) "(.*)"$/`), log.md and wait files, and `readDisk`.
  - `derive.ts`: pure `stepRows`, `waitItem`/`gateAnswers` (consequences "Back to X · try c+1 of m", "no tries left: the run halts", "On to X"; halt Retry / Abandon…), `mergeItems` (answered elsewhere when the wait file is gone), `deriveRun` (the five rules of §3.5).
  - `store.ts`: `<repo>/.flowbench/runs/<rid>.json` (atomic) and `<rid>.ndjson`.
  - `manager.ts`: start, turns, refresh, question items, answers, stop, resume, abandon, restart handling, `globalThis.__flowbenchBusy`, SSE listeners.
  - `routes.ts`: all §3.4 endpoints, including `/runs/stream`.
- `acp.ts`: `AcpTurn` gains optional `mcpUrl`, `sessionMeta`, `permissions: 'panel' | 'ask'`. The defaults keep the panel unchanged.
- `agents.ts`: `AgentSpec.runMeta?`. Claude returns `{claudeCode: {options: {settingSources: ['project']}}}`. I checked that shape in claude-agent-acp 0.113.0 `dist/v1/acp-agent.js`: `_meta.claudeCode.options` is spread over the SDK options after the default `settingSources`, and `session/resume` takes the same `_meta`.
- `http.ts`: mounts `runsRoute` before the 404, behind the same local-only check. `index.ts` exports the new API. `docs/04-architecture.md` gains §11.4 "Runs from the app".

## Readings and deviations
- `events.ts` is not in this task's files, so the permission `detail` travels as `PermissionEvent = StudioEvent permission & {detail?}`, exported from acp.ts.
- `deriveRun(record, fbState, log, waits, ctx)` takes a fifth `ctx` argument: the manifest, `abandoned` and the loop targets.
- Halt answer consequences are "Runs <step> again" and "Ends the run for good". The label carries the verb, so the UI can show "Retry → Runs Design again".
- Answering a gate while the turn that asked is still ending: the answer is stored and the next turn is queued for when that turn ends. It is not refused with 409.
- A wait whose item was already answered from the app does not count as an open wait. So if the answer turn ends without `fb.sh gate`, the run gets a question item rather than sticking.
- Start maps the "uncommitted change" refusal from `run-start` to "Commit or stash your changes first: a run starts on its own branch." The raw text goes in `output`.
- SSE listeners live on `globalThis.__flowbenchRunStreams`, so open streams keep getting events after Vite reloads the module.

## How it was tested
- `packages/studio/test/runs.test.ts` (16 tests), using a fake in-process ACP agent and a fake `Fb` over a real temp folder. It covers:
  - the state and log parsers, and StepRows with timings and tries;
  - all six states;
  - gate consequences (try 2 of 3, no tries left) and halt answers;
  - a wait gone from disk ("elsewhere");
  - turn 1's exact prompt lines and the session meta (`mcpServers: []`, settingSources project);
  - the question item, and the reply on the resumed session;
  - the exact gate answer line, the required comment and 409 on a second answer;
  - halt abandon running `fb.sh abandon` with no new turn, and halt retry's line;
  - a permission item resolving the ACP request with the chosen optionId;
  - stop, then resume;
  - 409 for a second turn in the same folder;
  - a restart: interrupted, permission expired;
  - start refused by preflight, by run-start (dirty tree), by a missing input and by a non-Claude agent;
  - `permissions:'ask'` detail, and no MCP without `mcpUrl`;
  - routes: folders, 400 for an outside folder, file path `..`, absolute and `.git`, required comment, abandon without a reason, 404, 403 off-machine;
  - the SSE stream sending `summary` and `line`.
- `acp.test.ts` stays green (10 tests). The studio suite: 37 passed, 1 skipped (live). It ran green three times in a row.
- `npm run typecheck` is green, and `npm run lint` has 0 errors (12 warnings, all pre-existing in apps/web).
- Live smoke test with a real `claude` (claude-agent-acp): `runAcpTurn` with `sessionMeta = runMeta()`, `permissions:'ask'` and no MCP opened a session, ran a Bash tool and ended with `end_turn` (≈$0.37 in all). No permission was asked. This machine's sandbox env (IS_SANDBOX, CCR auto mode) is inherited by the agent and lets tools run, so the ask path is covered by the fake agent only.
- Not exercised against the real kit: `fb.sh wait` and `run-start --resume` belong to the kit task. Until they land, a real turn fails at `run-start --resume` and the run is marked Stopped with fb.sh's message.

## Retry 1 (loop main.c11): review findings fixed

### Contract changes in `packages/studio/src/runs/types.ts` (the web implementer mirrors these in api.ts)
- `StepRow.waiting?: true`: set when `fb.sh state` has a WAIT line for the step (gate or halt). The row then reads `status: 'start'` (no `endedAt`). Show it as Needs you.
- The root workflow's trigger row reads `status: 'done'` once the run exists, with `startedAt = endedAt` = log.md's "run started" time.
- New `FileListing = { ok: true; dir: true; files: Array<{path, size, mtime}> }`. `GET /runs/<rid>/file?path=<folder>` answers it as `application/json` when the path is a folder inside the run's folder. The listing is recursive and sorted, with repo-relative posix paths, `.git` left out, and at most 500 entries. A file still answers `text/plain`. The web can tell the two apart by content-type, or by `dir: true`.
- `RunRecord.pending?: string` is server-only. It holds an answer given in the app that no turn has carried yet.

### Fixes
- **BLOCKER: the skill name.** The prompt now names the workflow's orchestrator skill (`manifest.workflows[].skill`, e.g. `main-run`), not the entry skill. `start()` stores it. Each turn re-reads it from the manifest (`skillOf`), so records written before this fix are corrected too. The test now expects `main-run` and checks that the entry skill is not named.
- **Major 1: re-asked gate.** `mergeItems` keeps one item per open wait.
  - If a wait's key already has an open item, that item (same id) stays, even when `since` changed. No duplicate, no second notification, no "elsewhere".
  - If the person answered the gate in the app and the run asks again before it took the answer, the item stays answered by you (`answeredHere`). "Not taken yet" means no GATE, HALTED or STEP start line for the key in log.md since the answer, compared at seconds.
  - A real new ask after the gate was recorded (a loop back) is a new item.
  - After a turn like that, no bogus question item is made. The note says "The run asked again at <step>. Your answer is kept: Resume sends it."
  - Resume then sends the gate answer line again (`resumeLine`, from `untakenAnswers`).
  - Server side only: the kit's `write_wait` is not in my files.
- **Major 2: start race.** `startTurn` now checks `busy.has(folder)` (a starting run holds it with `''`).
- **Major 3: folder evidence.** The folder listing is described above. The `.git` check is now case-insensitive (`.GIT/config` gets 400). Links that point outside the folder are left out of the listing.
- **Major 4: stepRows.** `waiting: true` and the root trigger fix are described above.
- **Medium: CSRF.** Every POST under `/runs` needs `content-type: application/json` (otherwise 415 "Send the request as application/json."). When a `Sec-Fetch-Site` header is sent, it must be `same-origin` or `none` (otherwise 403 "Runs can only be changed from the FlowBench app."). This is `crossSite()` in routes.ts. The panel's routes are unchanged. The web client already sends JSON.
- **Tool title.** When the agent gives no title (or a blank one), the transcript line reads as the ACP kind plus the command or path, e.g. "Execute npm test" or "Read a.md", and "Tool" with neither. This is `toolTitle()` in acp.ts. The title is kept apart from the fallback, so a later update can still fill it in.
- **GET /runs.** A finished run (done, failed or abandoned) with no turn reuses its cached view, so `fb.sh state` does not run again.
- `{run}` in input paths: every occurrence is replaced (`replaceAll`).
- **Lost answer.** An answer queued behind an ending turn is saved as `record.pending`. Starting a turn clears it. If the queued start fails, it stays, the note says "Your answer is kept: Resume sends it.", and Resume sends it.
- `docs/04-architecture.md` §11.4 is updated for all of the above.

### Not done here (not in my files, or the web's)
- The kit's `write_wait` keeping `since`: kit task. With the server change above, item identity no longer depends on it.
- Stop while a permission is open, the nav glyph, one primary per view, and the inline evidence preview: web task.

### Tests added (runs.test.ts, now 23 tests; the studio suite has 44 passed, 1 skipped; green three runs in a row)
- stepRows: a gate with an open wait reads `start` + `waiting`, a halt wait likewise, and the root trigger reads done.
- deriveRun: a re-asked wait with a new `since` keeps one open item. A re-ask after an app answer stays answered by you. A wait after a GATE line is a new item.
- Manager:
  - Start race: a held preflight makes answer and resume of another run in the same folder get 409, and leaves the gate unanswered.
  - Re-ask after an app answer: one item answered by you, Stopped with the note, step waiting, and Resume sends the gate line.
  - An answer during the ending turn: `pending` is saved in the record and cleared once the next turn carries it.
  - A finished run's list makes no `fb.sh state` calls.
- Routes:
  - A folder path answers the JSON listing.
  - `.GIT/config` gets 400.
  - A `text/plain` POST gets 415, and a `cross-site` POST gets 403. JSON with a charset and same-origin is accepted.
- ACP: tool lines with no or blank titles read "Execute npm test", "Read a.md" and "Tool".
- `npm run typecheck` is green. `eslint packages/studio` is clean.
