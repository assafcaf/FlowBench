# Change 1 (retry 1) · kit: re-asked wait keeps its `since`

Fixes review Major 1 (loop main.c11), within item 1's files.

- `fb.sh` `write_wait`: builds the new wait without `since`. If `waits/<key>.wait` is open and every other field (kind, question, answers, comment, show, ask) is equal, it keeps that file's `since`. Otherwise `since` = now. The file is still written atomically. Calling `wait` again for a gate already on screen therefore keeps the same `(key, since)` item id. This also covers a halt asked again with the same reason.
- A changed field, or a new wait after `gate` cleared the old one, still gets a new `since`.
- `docs/fb-sh-contract.md`: documents the rule under `wait`.
- `packages/kit/test/fbsh.test.ts`: new test. Wait, backdate `since`, wait again: `since` is kept and appears once. A changed question gets a new `since`. Gate, then wait again: new `since`. Halt asked again: `since` kept.
- Kit rebuilt (`npm run build`, kit 0.5.0) → `src/kit.generated.ts`.

Tested: `packages/kit` vitest 74 passed / 3 skipped. Root `npm test`: 810 passed / 6 skipped.
Not in my files (left to others): the skill name in the turn prompt, start-window concurrency, folder evidence, Steps tab, CSRF, e2e, and the studio side of re-wait (a re-wait after an app answer keeps the item answered).
