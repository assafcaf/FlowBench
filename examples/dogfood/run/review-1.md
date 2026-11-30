# Review · run feature-20261130-072230

Scope: `git diff bb23440..HEAD` (kit, compiler, studio runs server, web Runs screens). I checked the seams directly: fb.sh output against the studio parsers, `api.ts` against `types.ts`/`routes.ts`, SSE framing, rid encoding, the answer → next-turn flow, restart, per-folder concurrency, the file endpoint and the local-only check. I also looked at the screenshots and at the orchestrator's live e2e run (record `.flowbench/runs/99d18e-mini-20261130-074952.*`, `/tmp/claude-0/e2e/*.png`).
The seams that hold: the `WAIT` line and wait-file format match `parseState`/`parseWait` exactly, as do `RUN`/`RESUME`/`PREFLIGHT FAILED`, `Run finished:`, `ABANDONED:`, `abandoned` (tab-separated) and `loops/<l>.target`. `api.ts` is a verbatim copy of `types.ts`, and every route shape matches its client. SSE is `data: <json>\n\n` with `: ping` comments, and `parseEvent` ignores comments. The rid is `encodeURIComponent`'d and the server decodes it. http.ts strips the query before routing and runs `isLocal` before `runsRoute`. The file endpoint refuses `..`, absolute, drive and `.git` paths and re-checks the realpath (symlinks). Restart expires permissions and marks the run interrupted.
The fb.sh changes stay within bash 3.2 and add no new git commands; `\047` in awk, `rm -f` on an unmatched glob and `mv -f` are all fine on Git for Windows / Git 2.23.

## Findings (most severe first)

- BLOCKER · Turn prompt names a skill the model cannot invoke.
  - Where: manager.ts `start()` stores `skill: entry.skill` (`/feature` → `feature`), and `promptLine1` tells the orchestrator to "use the Skill tool on feature with the arguments <id>".
  - Why it fails: the entry skill is compiled with `disable-model-invocation: true`, so the Skill tool refuses it. Even if the model followed its text, its step 2 runs `fb.sh run-start feature`, gets `RESUME <id>` and asks the user "resume or new?". That ends the turn as a bogus question item.
  - The workflow's orchestrator skill (`manifest.workflows[].skill` = `main-run`, which takes `<id>`) is the one to name.
  - The live e2e passed only because the model improvised: its transcript shows "Load skill: main-run", not the skill it was told to use. The tests bake in the wrong name too: runs.test.ts line 368 expects `promptLine1(…, 'feature')`.
  - Fix: store and use the root workflow's `skill`, and change the test.
- MAJOR · A re-asked gate duplicates the item and notifies again; the old card collapses to "Answered elsewhere · Answered".
  - Cause: the new Resume bullet says that on a `WAIT` line the orchestrator should "ask again as its step says", and the gate's step 1 is `fb.sh wait`. `cmd_wait` always writes a new `since`, and the item id is `(key, since)`, so every re-ask makes a new open item.
  - When it happens: after a restart or interrupted turn ("Resume it."), or when `session/resume` fails and a fresh session rebuilds from state. Each time, the user gets a second "needs you" toast or OS notification for a question already on screen (research C4). The previous item is then marked elsewhere with the placeholder decision `answered`, or worse, it is an item the user already answered in the app.
  - Fix in `write_wait`: when `waits/<key>.wait` exists with the same kind and question, keep its `since`. Then the id is stable and an app answer survives. Add a kit test (wait twice → same `since`) and a studio test (re-wait after an app answer keeps the item answered).
- MAJOR · Concurrency hole while a run starts.
  - `start()` reserves the folder with `busy.set(dir, '')`. `startTurn()` refuses only when the holder is truthy (`if (holder)`), and the empty-string holder is falsy.
  - So during the preflight + `run-start --new` + `put` window (seconds), an answer, resume or retry of another run in the same folder starts a turn. Two runs then switch branches in one checkout, which is exactly what §9.5 forbids.
  - Fix: test `busy.has(r.folder)`, or use a sentinel. Add a test.
- MAJOR · Gate evidence that is a folder cannot be opened, and evidence is never shown inline.
  - The compiler emits item evidence as its folder (e.g. `--show .work/runs/$RUN/changes`, in the shipped goldens' approve-change). The card links it as a file, and `GET /runs/<rid>/file` answers 404 "There is no such file." for a directory. So the change-approval gate, the main use, has a dead evidence link.
  - Fix: list the folder's files in the viewer, or expand a folder into its files on the card.
  - Also weigh the orchestrator's live note: the gate card shows only links (e.g. `note.md`). Approving without the content in view leans toward research anti-pattern C1. Showing the first evidence file inline (Markdown, folded when long) is cheap and follows the GitHub/Prefect pattern the design cites.
- MAJOR · The Steps tab misstates a waiting run (seen in the live run).
  - The gate step reads "Not started" while its wait is open. fb.sh records no `STEP <gate> start`, and `stepRows` ignores the known `WAIT` line. The fixture screenshot shows "Running" there, which the real kit never produces.
  - The Trigger "Start" reads "Not started" for the whole run (nothing records it), and the run is Done with "Start · Not started".
  - The rule is that state is glyph + word and must be true. Fix:
    - derive the gate row as Needs you (the `needs` / `message` glyph) from `fbState.waits`, and a halt row the same way;
    - treat a root trigger as done once the run exists;
    - add stepRows tests for both.
- MEDIUM · CSRF exposure on the new state-changing routes.
  - `isLocal` checks only the socket address, and `routes.ts` parses any body as JSON whatever its content-type. A page in the user's browser can therefore fire a no-preflight `text/plain` POST to `localhost:<port>/__flowbench/claude/runs` and start a coding-agent run with attacker-written input in a guessable folder. Answer and abandon need ids that are hard to guess.
  - The panel's `/turn` has the same pre-existing gap, so this keeps the existing protections, but runs raise the impact (a run executes with the harness's allowed tools).
  - Fix: require `content-type: application/json`, or check `Origin`/`Sec-Fetch-Site`, on POST `/runs*`, with a test.
- MEDIUM · Missing tests per rule tests-with-change.
  - There is no `tests/e2e` coverage of the Runs screens (rule: "tests/e2e for the web app"). The screenshots come from intercepted fixtures, not from a test. A web.test.ts case is needed: `#/runs` empty state, a stubbed run with a gate card, and answering it collapses the card.
  - There are no tests for the start-window race, for re-wait idempotence, or for folder evidence.
- MINOR · `GET /runs` re-runs `fb.sh state` (one bash process) for every run ever recorded, on every list call and every stream reconnect, finished runs included. Cache the views of finished runs.
- MINOR · A pending answer can be lost. When an answer is given while the asking turn is still ending, the item is marked answered at once. If the queued `startTurn` then fails, the answer is only in a `note`. Resume sends "Resume it." without it, so the gate is re-asked (made worse by the duplicate-item finding above).
- MINOR · No Stop while a turn waits on a permission. During a turn with an open permission item the state is needs-you, and the header has no primary. You can only reject the permission or Abandon. Show Stop whenever a turn is in flight.
- MINOR · Transcript tool lines read just "tool" for some calls (seen in the live run: three lines "tool"). Fall back to the ACP `kind` + `detailOf(rawInput)` when the title is missing.
- MINOR · UI rules:
  - The sidebar "Runs" row and the page head use the `running` spinner glyph, which is also the Running state glyph. A nav icon should not read as a state.
  - With several open cards (gate + permission) a view has several primaries.
- MINOR · The file endpoint's `.git` test is case-sensitive (`.GIT` on Windows passes). `p.path.replace('{run}', id)` replaces only the first `{run}`.
- NOTE · Windows: `spawn('bash')` can resolve to `System32\bash.exe` (WSL) before Git Bash. The CLI does the same today and design §9.9 accepts it; worth a preflight hint later.

Readings taken: "real blocker" = a defect on the main path that only works by luck. The skill-name defect is that kind of defect, and a one-line fix plus its test clears it. I would ship once it and the re-wait idempotence (fb.sh `since`) are fixed; the other MAJORs can follow in the same pass.

VERDICT: FAIL
