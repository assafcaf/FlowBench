# Dogfood: FlowBench built its own run engine

The in-app runs feature (Runs list, run page, "Needs you" cards, notifications; `fb.sh wait`) was
built by a FlowBench workflow, authored with FlowBench's own tools, compiled with `flowbench
compile` and dressed onto a copy of this repository.

- Workflow: [feature.workflow.json](feature.workflow.json) (`/feature`): Research → Design →
  **Approve design** (gate) → Implement (one implementer per task, in its own git worktree, 4 at
  once) → Quality gate (typecheck, lint, tests) → Review → Review passed? → **Approve change**
  (gate) → Done (pull request).
- It was authored only through the MCP tools the editor's Assistant uses (no hand edits), and
  validates clean.
- The run, `feature-20261130-072230`, is in [run/](run/): the request, research, design, tasks,
  each implementer's change notes, both reviews and `log.md`. A Claude Code session acted as the
  orchestrator and followed the compiled `main-run` skill with `fb.sh`; the gates were answered by
  the owner.

## What happened

| Step | Outcome |
|---|---|
| Research | Run tracking and human-in-the-loop patterns from GitHub Actions, Temporal, Argo, Prefect, Inngest, LangGraph, n8n, Copilot/Cursor agents, Linear, Web Notifications. |
| Design | A gate writes a wait file (`fb.sh wait`), the studio server drives the run over ACP turn by turn, state is read from the run's own files. Four tasks with disjoint files. Approved by the owner. |
| Implement | Kit, compiler, studio server and web screens built in parallel and merged without a conflict. |
| Quality gate | Passed first time. |
| Review | **Failed**: the server prompted the entry skill instead of the orchestrator skill (a live run worked only because the agent recovered), plus four majors. The loop sent all four tasks back with the review as feedback. |
| Retry 1 of 2 | Fixes merged; quality gate, goldens and e2e pass; second review passed. |
| Approve change | **Rejected by the owner**: start a run from the workflow (pick a repo, the app compiles, dresses, commits, preflights and starts), put Runs in the project next to Home and Library, and draw the run as the workflow graph with done and running blocks coloured. The loop goes back only to Implement, so the orchestrator ran the architect first (finding 16). |
| Redesign | `run/design-2.md`, three tasks (`run/tasks-2.md`) built in parallel (`run/redesign-change-*.md`); an integrate tripped on screenshots e2e had rewritten (finding 17). Quality, 161 goldens and 23 e2e pass. |
| Review 3 | Passed (`run/review.md`; review 2 is `run/review-2.md`), seven minor findings left as follow-ups. |
| Live checks | Two real runs of a tiny workflow from the app with Claude Code: gate → approve → done, and reject with a comment → the agent rewrote with that feedback → approve → done. |

## Limits of FlowBench this ran into

| # | Where | What happened | Suggested fix |
|---|---|---|---|
| 1 | MCP authoring | A rule's `appliesTo` must name existing agents, and an agent's `rules` must name existing rules: neither can be added first. Worked around by adding agents without `rules`, then rules with `appliesTo`. | Allow forward references (as `doneWhen.judgedBy` already does: F1 until it exists), or drop one of the two directions. |
| 2 | Gate semantics | A Gate with two inputs forwards only its **first** input on a decision. Fanning out over the second input (`tasks`) failed with C13 "sends a design into tasks"; it worked only after reordering the gate's inputs. Nothing on the canvas says which artifact a decision carries. | Let a decision connection pick the input it carries (or carry all), and show it on the wire. |
| 3 | MCP `add_step` | `args` given as a top-level argument (instead of inside `fields`) was **silently dropped**; the compiled check ran without its report path. | Reject unknown top-level arguments, or accept every step field at the top level. |
| 4 | Checks and scripts | The run id is not available to a check's `args` (`{{run}}` is not a variable), and an artifact path with `{attempt}` compiles to `<attempt>`, which a shell reads as a redirection if passed as an arg. Used a fixed path instead. | Offer `{{run}}` in args, and pass the resolved attempt path (fb.sh `next-path`). |
| 5 | Modeling | A review agent cannot decide pass/fail; only a Script · pass/fail or a Gate can. Needed a `review-verdict` script that greps `VERDICT: PASS` from the review file. | A first-class "judged by an agent" decision (LLM-as-judge) whose verdict line the runtime parses. |
| 6 | Dressing FlowBench itself | The repo's `.gitignore` ignores `.flowbench/` (the Assistant's chats and config live there), which is also where the harness runtime lives, so the dressed harness was invisible to git and preflight could not pass. | **Fixed in this change:** `.gitignore` now ignores only `.flowbench/chat/`, `config.json` and `runs/`. |
| 7 | run-start | In a clone, `default-branch` resolved to `origin/HEAD` (a feature branch), so run-start refused; needed `FLOWBENCH_BASE=HEAD` in `config.env`. `config.env` is not created by dress, so setting it means a new untracked harness-adjacent file. | Dress could write `config.env` with commented defaults; the message could suggest `git remote set-head origin <branch>`. |
| 8 | Gates and people | `approvers` is free text ("Ask tech-lead"). Nothing records that the run is waiting, for whom, or since when; the question lives only in the chat turn and is lost if the session ends. | This is what the in-app run engine adds (a persisted waiting record + notifications). |
| 9 | Fixed 9 stages | The research and design steps could not start in parallel with the request (design waits for research); fine here, noted only. | – |
| 10 | Changing a connection | No MCP tool edits a connection's fields (fanOut 2 → 4): it took disconnect + connect again. | An `update_connection` tool. |
| 11 | Running harness | A run follows the harness on its branch; raising fanOut mid-run needed a manual deviation by the orchestrator. | Show the pinned version on a run, and offer "apply to this run" only for safe knobs (fan-out, limits). |
| 12 | Loops over a fan-out | The review's loop resets every item of the fan-out, so all four implementers ran again although two had nothing to fix. | Let a loop target the items its feedback names, or let an item report "nothing to change" cheaply. |
| 13 | Quality gate scope | The check ran typecheck, lint and unit tests but not goldens or e2e; the reviewer then asked for e2e coverage. | Author-side: include `npm run golden` and `npm run e2e`; compiler-side: nothing. |
| 14 | Entry vs orchestrator skill | The manifest's entry skill is `disable-model-invocation` (the slash command); a program that drives a run must use `workflows[].skill`. Easy to confuse; it was the review's blocker. | Name them `entrySkill` and `orchestratorSkill` in the manifest. |
| 15 | Self-hosting | The repository's own dressed harness predates `fb.sh wait`, so its gates could not write a wait until it is re-dressed. Expected, but a dressed repo has no "your harness is older than the kit" hint. | `flowbench doctor` could compare the lock's kit version with the installed kit. |
| 16 | Where a reject goes | The owner's reject at "Approve change" was a design change, but the loop goes back only to Implement. The orchestrator had to deviate and run the architect first. | Let a gate's reject offer more than one way back (e.g. "rework" → Implement, "redesign" → Design), chosen when answering. |
| 17 | Generated screenshots | `npm run e2e` rewrites tracked screenshots, leaving the main checkout dirty, so the next `fb.sh integrate` failed with a merge conflict that was not one. | The quality script (or `fb.sh integrate`) should restore or commit generated files, or e2e screenshots should not be tracked. |

## Try it

[mini.workflow.json](mini.workflow.json) is a tiny workflow to try runs with (an agent writes a
two-sentence note, a gate asks you to keep it, reject loops back with your comment):

```sh
npm run flowbench -- compile examples/dogfood/mini.workflow.json --out .work/mini
git init ../mini-repo && (cd ../mini-repo && git commit --allow-empty -m init)
npm run flowbench -- dress .work/mini ../mini-repo --apply
(cd ../mini-repo && git add -A && git commit -m harness)
FLOWBENCH_READ_DIRS=../mini-repo npm run dev     # then Runs › Start a run › /mini
```
