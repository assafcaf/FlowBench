# Review 2 · run feature-20261130-072230

Scope: `git diff bb23440..HEAD`, with the fixes in `git log 26f0972..HEAD` (87382f7 kit, 76ffad8 studio, b1045e8 web). I checked every finding of review 1 against the code. I then read the seams the fixes touch:
- kit `write_wait` ↔ studio `mergeItems` / `answeredHere`;
- `readRunFile` ↔ the file route's content-types;
- `crossSite` ↔ the web `post()` helper;
- the `import.meta.hot` gate ↔ Vite 8.4.0's import analysis.

## Review 1 findings

| Finding | Status |
|---|---|
| BLOCKER skill name | Fixed. `start()` stores `manifest.workflows[].skill`, and each turn re-reads it (`skillOf`), so older records are corrected too. The test expects `main-run` and checks that the entry skill is not named. |
| MAJOR re-asked gate | Fixed twice. (1) `write_wait` keeps `since` when every other field is equal. Halts get the same treatment, and a wait asked after `fb.sh gate` (which removes the file) gets a new `since`; there is a kit test. (2) `mergeItems` keeps one item per open wait key, and an app answer the run has not taken stays answered. The fallback question path no longer makes a bogus item, and Resume re-sends the answer (`resumeLine`). Halt waits are cleared on `STEP start` (fb.sh line 583), so a halt after a retry is a new item, as it should be. |
| MAJOR start race | Fixed (`busy.has`), with a test. |
| MAJOR folder evidence, inline evidence | Fixed. The server lists folders as JSON. The viewer and the card list the files, and the first file shows inline, folded past 20 lines. |
| MAJOR Steps tab | Fixed. A waiting step reads Needs you, and the root trigger reads done. |
| MEDIUM CSRF | Fixed. Every POST under `/runs` needs `application/json`, and a cross-site `Sec-Fetch-Site` is refused. Every client POST goes through `post()`, which sends JSON. DNS rebinding is covered by Vite's `hostValidationMiddleware`, which Vite registers before the `configureServer` middleware. |
| MEDIUM tests | Fixed. Studio, kit and web unit tests were added, plus an e2e "Runs screens" test. |
| MINOR list cost | Fixed: finished runs are cached. |
| MINOR lost answer | Fixed: `record.pending`. |
| MINOR tool title | Fixed: `toolTitle`. |
| MINOR nav glyph | Fixed: a new `runs` icon. |
| MINOR one primary per view | Fixed: only the first open card is primary. |
| MINOR `.GIT` and `{run}` | Fixed: the `.git` check ignores case, and every `{run}` is replaced (`replaceAll`). |
| MINOR Stop while a permission waits | Not fixed, and no reason given. Each task pointed at the other (change-3 says web, change-4 says studio). See below. |

## The owner's question: does the stream run under `npm run dev`?

Yes. Vite 8.4.0's import analysis prepends `import.meta.hot = __vite__createHotContext(…)` to any client module that names `import.meta.hot`, whatever `server.hmr` is set to (`node_modules/vite/dist/node/chunks/node.js` around line 28096). `startRuns` therefore runs in the real dev server. In `vite preview` and static builds it is undefined, which is the intent.

## New findings (none blocking)

- MINOR (test gap) · The e2e suite runs against `vite preview`, where `import.meta.hot` is undefined, so `startRuns` never runs there. The fake EventSource in "Runs screens" is dead code. The badge it asserts comes from the Runs page's own fetch. Nothing now tests the stream path: live summaries, the badge on other pages, and notifications. A dev-server e2e test, or a unit test of `startRuns` with an injected EventSource, would cover it.
- MINOR · Stop while a turn waits on a permission is still missing. The run reads needs-you with a turn in flight, and the header has no primary. You can only reject the permission or Abandon. Show Stop whenever `lives.has(rid)` (expose a `turn` flag on RunView).
- MINOR · `mergeItems` keeps the earlier open item for a key even when the re-ask changed the question, the answers or `show` (a kit wait with a new question gets a new `since`, but the studio matches by key). The card can then show stale text. Refresh the kept item's question, answers and show from the newer wait.
- MINOR · A waiting gate step has no `startedAt` (fb.sh records no start for a gate), so the "waiting n min" path in `stepTime` never shows for gates. Use the wait's `since` as `startedAt`.
- MINOR · In the file viewer, opening a file from a folder listing replaces the folder, and there is no way back to the listing other than closing the viewer and opening it again.
- NOTE · `fb.sh` still uses only bash 3.2 features and the same git commands as before. `kit.generated.ts` was regenerated.

Readings taken: "real blocker" = a defect on the main path. Every BLOCKER and MAJOR from review 1 is fixed, and each fix has a test. What is left is minor polish, which the human gate can weigh.

VERDICT: PASS
