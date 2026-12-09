# UI end-to-end runs

Real runs driven through the web app the way a person drives them: import or build a workflow,
save a version, Run it on a repository, answer gates and questions, Stop and Resume, read the
tokens each agent used. Every scenario starts its own app, browser and throwaway repositories, so
the files run in parallel.

```sh
npm run ui                                  # every scenario (mock agent)
npm run ui -- copies                         # one file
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
| `question-links.test.ts` | mini | Two agents of one run each ask at once (ask-two.json); a link to either request opens that request by its id, from the other's selection and on a fresh load (QA P9-2). |
| `halt-retry.test.ts` | mini | Retry on a halt clears its card without a reload, through the shared worker and the leader tab; the tab holds no request open but its one live stream (QA P15-3). |
| `copies.test.ts` | copies | A dispatch of 3 copies of a nested workflow, 2 at a time (counted by agent turns, S12), each with a check loop; copies named by item (S24); per-agent tokens. |
| `first-wins.test.ts` | ui/first-wins | `join: first`: the first copy wins, the others get an ACP cancel and never show as done. |
| `nested.test.ts` | ui/nested-polish | A nested workflow inside a nested workflow, in parallel copies, with its own check loop (S34). |
| `authoring.test.ts` | built on screen | A new project from nothing: Library agents and an artifact type, a typed output carried on to its Gate, a new sub-workflow put on the wire into Done (arrives wired), that wire a dispatch once per item 2 at once, the sub-workflow renamed from its title → Save version → Run → approve → 3 copies built by item → done. |
| `editor.test.ts` | built on screen | New workflow → an agent and a gate put on wires with the + → Save version → Run → Reject → Approve. |
| `stop-resume.test.ts` | mini | Live context while an agent works (S20); Stop cancels over ACP and nothing reads as running (S05, S35); Resume redoes the step. |
| `review.test.ts` | mini | A run whose gate sent the writer back twice: Review says it ran as written, notes the loop with its last feedback, lists the steps; Show opens the step; Talk it through gets the Assistant's own agent's answer (it alone got the review). |
| `tabs.test.ts` | mini | ADR-0050: 20 tabs of one browser on 20 halted runs read them through one shared stream (no tab opens its own), and Retry is answered within 5 s; without a SharedWorker the tabs elect a leader, and when it closes another takes over. |
| `overlays.test.ts` | built on screen | ADR-0053: the canvas ⋯ menu and its Keys card open over the Problems drawer (authoring bug 14), the right-click menu over the drawer and the inspector, the quick-add from it, a sidebar menu while the canvas menu is open, Find over the Inbox; each is in the top layer and is what the browser hits; Escape closes only the topmost. |
| `run-graph.test.ts` | mini | The run graph stretches taller by its bottom edge (pointer and keys), kept after a reload, back on double click; a click on a block opens its panel read only without moving the page; Escape closes it. |
| `update-pending.test.ts` | mini | QA P16-1/P16-3: while the Gateway's /readyz names a waiting update, the banner shows its line, the Run dialog's Check stops with it and Start stays off; once nothing waits the run starts. |
| `stress.test.ts` | copies | 3 people start 2 runs each at once on 3 repositories (S08, S11): every run keeps its limit, uses the same tokens, and finishes. |

## How it is built

| Part | Job |
|---|---|
| `support/stack.ts` | Starts the app through `@flowbench/stack` `startApp`, with its own data folders and repositories. The agent is the testkit's mock ACP agent unless `FB_UI_AGENT=real`. |
| `support/app.ts` | Page objects: `App` (import, New workflow, Run dialog), `Editor` (+ on a wire, Save version), `RunPage` (steps, copies, cards, Stop/Resume, workers and tokens). `SELECTORS` lists every hook the suite relies on. |
| `support/agent.ts` | The mock agent's behaviour script (turns per rule, `times` per rule) and its record. |
| `support/facts.ts` | Facts from the agent's own record, such as the most turns at once. |
| `support/repo.ts` | Throwaway git repositories and facts read from git. |
| `support/suite.ts` | One app per file; `BY_DESIGN` lists the errors a browser logs while the app works as designed (every other one fails the scenario). |

No test waits on a timer: every wait is on something the page or a process signals, with a limit
that fails loudly and says what the run showed (and a screenshot in `screenshots/<file>/`).
