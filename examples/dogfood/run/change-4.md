# Change 4 (retry 1): Runs screens, review fixes

Fixes the review's web-side findings (loop main.c11).

## What changed
- **Evidence inline (Major 3).** A gate card now shows its first evidence file inline (Markdown rendered, other text mono), folded at 20 lines with "Show all" / "Show less" (`NeedsCard.tsx` `Evidence`, `FOLD_LINES`, `isLong`, `inlinePath`). A folder in `show` is listed with its files, each opening the viewer; the inline file is then the folder's first file.
- **Folders in the viewer.** `readRunFile` (api.ts) now returns `{dir:false,text}` or `{dir:true,files}`, branching on the response content-type (text/plain = file; application/json `{ok,dir:true,files}` = folder, as the studio side adds). `FileViewer` lists a folder's files; picking one opens it in place (`onOpen`). `FolderList` and `FileText` are shared with the card.
- **Waiting steps (Major 4).** `StepRow.waiting?: true` mirrored in api.ts; `stepWord` reads such a row as "Needs you" with the needs glyph (no pulse); its time reads "waiting n min".
- **Runs icon.** New nav icon `runs` (Lucide list-video) in ui/icons.ts + its drawing in ui/iconset.ts (the companion map typed `Record<IconName, Drawing>`; needed to add a name). Used by the sidebar row, the header crumb/title and the empty state; `running` stays the state glyph.
- **One primary per view.** `cardView(item, now, primary)`; the run page passes `primary` only to the first open card.
- **POSTs say JSON.** Every POST already went through `post()` with `content-type: application/json`; now covered by a test.
- **No runs traffic from a static build.** AppShell opens the runs stream only on the dev server (`import.meta.hot`); the built app knocked on `/runs/stream` from every page, which made the existing e2e flows fail on 404 console errors.

## Tests
- apps/web/test/runs/runs.test.ts: waiting step words/time, one primary, inline/fold helpers, `readRunFile` file vs folder vs error, every POST sends application/json.
- tests/e2e/web.test.ts "Runs screens": stubbed `/__flowbench/claude/runs*` + an open fake EventSource; empty list → a needs-you row and sidebar badge → run page with a gate card (folder listed with its file, first file inline and folded, Show all), a second open card with only one primary on the page, the waiting gate step reads Needs you, a folder file opens in the viewer, Approve posts JSON and the card collapses to "Approved by you".
- Screenshots re-taken: apps/web/screenshots/runs-*.png (and tests/e2e/screenshots/1440-runs-{list,gate}.png from the e2e test).
- `npm run typecheck`, `npm run lint` (0 errors; 12 warnings in files outside this task), `npm test` (815 passed), `npm run e2e` (21 passed): green.

## Readings taken
- iconset.ts is outside the owned list but is the drawing map for icons.ts; one line added there.
- Server-side findings (skill name, re-wait idempotence, start race, CSRF check, tool titles, Stop during a permission) belong to the studio/kit tasks and are not touched here.
