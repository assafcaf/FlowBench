# The run as a workspace

The run page (`#/p/<project>/runs/<rid>`) shows one run as a workspace: the run's own graph on top,
then three columns. assaf approved the layout on 2026-12-01 (option A with more room for status, the
run's own graph, every step kind, subagents at any depth, later steps folded).

```
┌ header: state · branch · version · times                 Files · Stop · ⋯ ┐
├ band: Run › Build [Copy 2 of 5 ▾]          ✓ 2 done · Implement running   ┤
│   ▷──◉──◇──◉──⊞──[ Later steps · 1 needs your approval ]                  │
├ steps & agents ─┬ the selection ──────────────────┬ its status ───────────┤
│ Orchestrator    │ spec-writer › researcher        │ AGENT STEP            │
│ STEPS           │ …conversation, script output,   │ Write spec            │
│ ▷ Ship        ✓ │   gate question and answers…    │ Produces · Checks     │
│ ◉ Write spec asks│                                 │ Who works here        │
│   spec-writer +5│                                 │ Next                  │
│    researcher×5 │ [To: spec-writer | message  Send]│                       │
└─────────────────┴─────────────────────────────────┴───────────────────────┘
```

## Parts

- **Band** (`RunBand.tsx`): the version's own graph (`MiniGraph`), each tile with its state and a
  short line of who works there ("spec-writer · 5 sub", "implementer ×5", a test count). A nested
  workflow opens in place: the band shows its graph, with crumbs back ("Run › Build") and, when it
  runs once per item, a copy picker. The page opens on the nested workflow at work (`activePath`).
- **Later steps** (`foldLater`): past and current steps keep their place; the next ones (every step
  whose waking inputs have all started, all of them where the flow branches) show in full; the rest
  fold into one pill over where they sit, so nothing moves as steps unfold. The pill names upcoming
  gates; the count goes when a loop, a fan-out or a branch makes it unknown. Started, failed,
  blocked, skipped and needs-you steps never fold. A press unfolds them; "Fold later steps" folds back.
- **Steps** (left, `StepTree`): every step of the level in run order, of all seven kinds. Under an
  agent step, its agents; under an agent, the agents it started, at any depth (`laneTree`). With
  four or more siblings, finished ones fold: "researcher ×20 · 1 failed" when all are done, "+3
  done" while others work. A failed one stays in view while siblings work; the selected agent and
  its parents never fold. A nested workflow's steps sit under it in the same list (under each copy
  when it runs once per item), open while the work or your selection is inside, a caret otherwise.
  Pressing it, or its tile in the band, goes straight inside and selects its step at work: there is
  no page in between. Questions you asked (Ask) list at the bottom.
- **The selection** (middle): an agent's conversation; a script's command and output (read again
  while it runs); a gate's question and answers; a trigger's input; an end's result; an Ask
  conversation. Requests that belong elsewhere show as one line each at the top.
- **Status** (right): the step's kind and state, how long it worked and how long it waited on you,
  tries, tests so far, the command, who decides, files it produces (with states), checks (rule
  proofs and the steps that judge it), who works here (direct, then per level below), and next.
- **One message box** with two ways to talk: **To: <who>** (the selected agent, or the run) and
  **Ask**, a side question with its own context that knows the run, reads its files and never
  interrupts it (it replaces the old Talk panel). Ask shows its conversation in the middle like an
  agent's; "To: …" goes back. "Talk about this" on a request opens an Ask about it. A script can't
  be talked to: the box goes to the run. An agent another agent started is view only, with
  "Message <parent>" and Ask. A finished run keeps Ask.

A run whose version is no longer kept in this browser keeps the earlier step list and transcript.

## Pure parts

`apps/web/src/runs/workspaceModel.ts` (tested in `apps/web/test/runs/workspace.test.ts`): `scopeAt`,
`activePath`, `laneTree`, `foldSiblings`, `countWork`/`workWords`/`tileWork`/`levelWords`,
`itemsOf`, `defaultStep`, `nextOf`, `foldLater`, `nameOf`.
