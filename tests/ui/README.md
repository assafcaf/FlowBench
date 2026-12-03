# UI end-to-end runs

Real runs driven through the web app the way a person drives them: import or build a workflow,
save a version, Run it on a repository, answer gates and questions, Stop and Resume, read the
tokens each agent used. Every scenario starts its own app, browser and throwaway repositories, so
the files run in parallel.

```sh
npm run ui                                  # every scenario (mock agent, the stack this checkout has)
npm run ui -- copies                         # one file
FB_UI_STACK=services npm run ui              # the app on the new services (@flowbench/stack)
FB_UI_AGENT=real npm run ui                  # a real Claude Code agent: only scenarios marked real run
FB_UI_STRESS_RUNS=10 npm run ui -- stress    # 30 runs at once instead of 6
```

Playwright comes from the global install (`npm i -g playwright`, `NODE_PATH=$(npm root -g)`), as
for `tests/e2e`. Without it the suite skips and says why.

## What runs

| File | Workflow | What it proves |
|---|---|---|
| `mini.test.ts` | mini | Import → Run → agent writes → gate → Approve → done; run tokens; the files the step made. Runs on a real agent too. |
| `gate-loop.test.ts` | mini | Reject with a note: the note reaches the agent word for word (S01), the try counter moves (S02), tokens add up across tries (S19). |
| `question.test.ts` | mini | An agent's question shows as a card; the typed answer reaches the same session; the step finishes. |
| `copies.test.ts` | copies | A dispatch of 3 copies of a nested workflow, 2 at a time (counted by agent turns, S12), each with a check loop; copies named by item (S24); per-agent tokens. |
| `first-wins.test.ts` | ui/first-wins | `join: first`: the first copy wins, the others get an ACP cancel and never show as done. |
| `nested.test.ts` | ui/nested-polish | A nested workflow inside a nested workflow, in parallel copies, with its own check loop (S34). |
| `editor.test.ts` | built on screen | New workflow → an agent and a gate put on wires with the + → Save version → Run → Reject → Approve. |
| `stop-resume.test.ts` | mini | Live context while an agent works (S20); Stop cancels over ACP and nothing reads as running (S05, S35); Resume redoes the step. |
| `review.test.ts` | mini | A run whose gate sent the writer back twice: Review says it ran as written, notes the loop with its last feedback, lists the steps; Show opens the step; Talk it through gets the Assistant's own agent's answer (it alone got the review). Services stack only. |
| `stress.test.ts` | copies | 3 people start 2 runs each at once on 3 repositories (S08, S11): every run keeps its limit, uses the same tokens, and finishes. |

## How it is built

| Part | Job |
|---|---|
| `support/stack.ts` | Starts the app: `legacy` (the web dev server with the studio runs server) or `services` (`@flowbench/stack` `startApp`). The agent is the testkit's mock ACP agent unless `FB_UI_AGENT=real`. |
| `support/app.ts` | Page objects: `App` (import, New workflow, Run dialog), `Editor` (+ on a wire, Save version), `RunPage` (steps, copies, cards, Stop/Resume, workers and tokens). `SELECTORS` lists every hook the suite relies on. |
| `support/agent.ts` | The mock agent's behaviour script (turns per rule, `times` per rule) and its record. |
| `support/facts.ts` | Facts from the agent's own record, such as the most turns at once. |
| `support/repo.ts` | Throwaway git repositories and facts read from git. |
| `support/suite.ts` | One stack per file; `KNOWN` page errors and `KNOWN_FAILS` scenarios per stack, each naming its reported defect. |

No test waits on a timer: every wait is on something the page or a process signals, with a limit
that fails loudly and says what the run showed (and a screenshot in `screenshots/<file>/`).

The legacy stack keeps its state inside the checkout (`.flowbench/`), so the suite refuses to run
where that folder holds a person's own data. Run it in a checkout kept for tests.
