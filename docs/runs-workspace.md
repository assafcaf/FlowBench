# The run as a workspace

The run page (`#/p/<project>/runs/<rid>`) shows one run as a workspace: the run's own graph on top,
then three columns. assaf approved the layout on 2026-12-01 (option A with more room for status, the
run's own graph, every step kind, subagents at any depth). On 2026-12-03 assaf swapped what the
graph and the list hold: the graph draws the whole workflow on the editor's own canvas (pan, zoom,
Fit); the list holds only the steps that ran or run.

```
┌ header: state · branch · version · times                 Files · Stop · ⋯ ┐
├ band: Run › Build [Copy 2 of 5 ▾]          ✓ 2 done · Implement running   ┤
│   ▷──◉──◇──◉──⊞──◉──◇──□   (the editor's canvas, read only)   [− 100% + ⤢] │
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

- **Band** (`RunBand.tsx`, `RunCanvas.tsx`): the version's own graph on the editor's canvas
  (`canvas/BlockNode`, `Wire`, routes), read only: every block of the level, the ones not started
  dimmed, each wearing its run state as a glyph on its corner (title: the state and a short fact,
  "2 of 3 done", a test count). Pan, zoom and Fit work as in the editor; nothing drags, connects or
  selects a wire. A click selects a block; a nested workflow's block opens it (its "Open" or a double
  click). A nested workflow opens in place: the band shows its graph, with crumbs back ("Run ›
  Build") and, when it runs once per item, a copy picker. The page opens on the nested workflow at
  work (`activePath`). `canvas/mode.ts` says how a canvas is shown, so a block looks the same in
  both places.
  A click on a block also opens its panel over the graph's right side (`RunInspector.tsx`): the
  editor's own block details (`inspector/StepDetails`) for the run's pinned version, view only
  (`LockedCtx`), without the editor's findings, which are about its draft (`FindingsCtx`). × or
  Escape closes it; the run state of the block stays in the columns below.
  The band's bottom edge is a separator that makes the graph taller or shorter, as the Talk panel's
  left edge widens it (`bandHeight.ts`): drag it, or ↑ ↓ (⇧ for bigger steps), Home, End; a double
  click gives back the usual height. The height is a per-browser convenience kept with the other
  layout keys (`storage.ts`, `flowbench.runGraph.height`), clamped to leave 240 px for the rest of
  the run. After a resize the graph fits its new room unless you panned or zoomed it yourself.
- **Steps** (left, `StepTree`): the steps of the level that ran or run, in run order, of all seven
  kinds (`listedSteps`); what has not started is on the graph only. The selected step stays listed. Under an
  agent step, its agents; under an agent, the agents it started, at any depth (`laneTree`). With
  four or more siblings, finished ones fold: "researcher ×20 · 1 failed" when all are done, "+3
  done" while others work. A failed one stays in view while siblings work; the selected agent and
  its parents never fold. A nested workflow's steps sit under it in the same list (under each copy
  when it runs once per item), open while the work or your selection is inside, a caret otherwise.
  Pressing it, or its block in the band, goes straight inside and selects its step at work: there is
  no page in between. Questions you asked (Ask) list at the bottom.
- **The selection** (middle): an agent's conversation; a script's command and output (read again
  while it runs); a gate's question and answers; a trigger's input; an end's result; an Ask
  conversation. Requests that belong elsewhere show as one line each at the top.
- **Status** (right, narrow, body text like the rest of the app; the run's own title is what was
  asked, quiet and clamped to four lines): the step's kind and state, how long it worked and how long it waited on you,
  tries, tests so far, the command, who decides, files it produces (with states), checks (rule
  proofs and the steps that judge it), who works here (direct, then per level below), and next.
- **One message box** with two ways to talk: **To: <who>** (the selected agent, or the run) and
  **Ask**, a side question with its own context that knows the run, reads its files and never
  interrupts it (it replaces the old Talk panel). Ask shows its conversation in the middle like an
  agent's; "To: …" goes back. "Talk about this" on a request opens an Ask about it. A script can't
  be talked to: the box goes to the run. An agent another agent started is view only, with
  "Message <parent>" and Ask. A finished run keeps Ask. A selection with an open halt has one text field,
  the note on its card that goes with the way on you pick (ADR-0051: one resume command); the space
  under it holds only two quiet links, Conversation and Ask, instead of a second field.

A run whose version is no longer kept in this browser keeps the earlier step list and transcript.

## Reading agents

Nothing here asks an agent for a shape: no extra words go into any prompt. The page reads what any
ACP harness already sends (its messages, its thinking, its plan, its tool calls with their kind and
files) and parses its words plainly (`apps/web/src/runs/present.ts`).

- **An agent's conversation** ends, while it works, in its own plan (when its harness sends one) or
  what it does now; once it ended, in one result line: finished or not, how long, the files its edit
  calls named. Its thinking is folded under "Thinking". A line's time shows on hover. Groups of tool
  calls read as words ("Changed 2 files, ran 3 commands"), with no count of calls or failed tries:
  each is in the open list. The engine's protocol lines are never shown.
- **Handing on.** When a finished agent's next step waits on you (a gate's approval, a halt), the
  conversation ends in "Next: <step> needs you" with one button that opens it there ("Review and
  decide"). Other requests elsewhere show at the top, one line each, with "Open".
- **Conversation | Report** switches an agent between its conversation and a report of the same
  lines: the result, what it said last, what it did, what you told it.
- **A question** shows the agent's whole message. When it ends on a list of answers (marked A/B/1/2,
  or a list after a line that asks), each answer is a numbered button that sends its words, and
  "Something else…" opens a field for your own. A suggested answer says so. Other requests carry
  their consequence inside each button; a note is folded behind "Add a note" until an answer needs
  one. The card's head names who asks: "implementer asks · Spec", "coder asks", "Approve spec ·
  you decide".
- **The header** keeps the run's short title and offers "What you asked" (the whole request); Files
  shows only once the run wrote any. A stopped run's clock stops at its last sign of life.

## Pure parts

`apps/web/src/runs/workspaceModel.ts` (tested in `apps/web/test/runs/workspace.test.ts`): `scopeAt`,
`activePath`, `laneTree`, `foldSiblings`, `countWork`/`workWords`/`tileWork`/`levelWords`,
`itemsOf`, `defaultStep`, `nextOf`, `foldLater`, `nameOf`. `apps/web/src/runs/present.ts` (tested in
`apps/web/test/runs/present.test.ts`): `cleanText`, `choicesOf`, `actOf`, `changedFiles`,
`lastMessage`, `doingNow`, `naturally`.
