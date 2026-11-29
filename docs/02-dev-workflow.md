# Development workflow for flowbench-compiler

How the orchestrator (one lead session) builds flowbench-compiler by dispatching subagents:
which phases we run, what each one leaves on disk, what must be green before the next starts,
how briefs are written, and how we keep parallel agents out of each other's files.
Researched 2026-11-29. Every claim below cites a source as [S n].

## Sources

| # | Source | What we take from it |
|---|---|---|
| S1 | [Anthropic: How we built our multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system) (Jun 2025) | Each subagent needs an objective, an output format, tool guidance and clear task boundaries; vague briefs caused duplicated work. Subagents write outputs to files and pass references back, avoiding a "game of telephone". Most coding has fewer truly parallel tasks than research. Start evals with ~20 cases; judge the end state. |
| S2 | [Claude Code: Best practices](https://code.claude.com/docs/en/best-practices) | Give the agent a check it can run (tests, build, screenshot); show evidence, not claims. Explore, plan, implement, commit. Specs should name files and interfaces, say what is out of scope and end with an end-to-end check. Fresh-context adversarial review, but flag only correctness gaps. Failure patterns: kitchen-sink session, correcting over and over, bloated CLAUDE.md, trust-then-verify gap, infinite exploration. Hooks are deterministic, CLAUDE.md is advisory. |
| S3 | [Anthropic: Effective context engineering for AI agents](https://anthropic.com/engineering/effective-context-engineering-for-ai-agents) (Sep 2025) | Context is a finite attention budget; aim for the smallest set of high-signal tokens. Subagents return a condensed summary (often 1,000-2,000 tokens). Keep structured notes outside the window; load files just in time. |
| S4 | [Claude blog: How and when to use subagents in Claude Code](https://claude.com/blog/how-and-when-to-use-subagents-in-claude-code) (Apr 2026) | Use subagents for research, independent parallel work, fresh review, and pipelines with clear handoffs. "Two subagents editing the same file in parallel is a recipe for conflict." Dependent steps are cleaner in one session. Read-only tools for research agents. |
| S5 | [Anthropic: Effective harnesses for long-running agents](https://anthropic.com/engineering/effective-harnesses-for-long-running-agents) (Nov 2025) | A feature list in JSON, all failing at first; agents may only flip `passes`. One feature at a time. Progress file + git commits let a fresh agent resume. Agents declare done too early; browser end-to-end tests caught what unit tests missed. |
| S6 | [Anthropic: Harness design for long-running apps](https://www.anthropic.com/engineering/harness-design-long-running-apps) (Mar 2026) | Planner / generator / evaluator. Agree a "sprint contract" (what done means, how it is checked) before coding. Self-grading is lenient; a separate, tuned evaluator using Playwright is far more reliable. Remove harness parts that stop being load-bearing. |
| S7 | [GitHub blog: Spec-driven development with Spec Kit](https://github.blog/news-insights/product-news/spec-driven-development-with-ai-get-started-with-a-new-open-source-toolkit/) (Sep 2025) and [Spec Kit docs: tasks](https://www.mintlify.com/github/spec-kit/commands/tasks), [analyze](https://www.mintlify.com/github/spec-kit/commands/analyze) | Specify → Plan → Tasks → Implement, with a validation checkpoint per phase. Tasks are small, reviewable, name exact file paths; `[P]` only when files differ and no unfinished dependency exists. A read-only cross-artifact check finds drift, gaps and unmapped requirements. |
| S8 | [Kiro: Spec concepts](https://kiro.dev/docs/specs/concepts) | `requirements.md` (EARS: "WHEN … THE SYSTEM SHALL …"), `design.md`, `tasks.md`. |
| S9 | [BMAD Method: concepts](https://www.mintlify.com/bmad-code-org/BMAD-METHOD/concepts) | Each phase's documents become authoritative context for the next; story files carry full context for the dev agent; a readiness check before implementation; code review per story. |
| S10 | [Cognition: Don't build multi-agents](https://cognition.com/blog/dont-build-multi-agents) (Jun 2025) | "Actions carry implicit decisions"; subagents that cannot see each other's choices produce parts that don't fit (the Flappy Bird example). |
| S11 | [Böckeler, TDD inside the agent loop](https://martinfowler.com/articles/exploring-gen-ai/tdd-in-the-agent-loop.html) (Aug 2026) and [Willison, Red/green TDD](https://simonwillison.net/guides/agentic-engineering-patterns/red-green-tdd/) (2026) | Red-first only proves something if someone checks *why* it went red; agents fake or skip red and write tautological tests; TDD cost 3-8.5x tokens with no clear quality gain in a small study. Measure outcomes instead (mutation testing, approved scenarios). Red first still guards against tests that pass already. |
| S12 | [assafcaf/pad](https://github.com/assafcaf/pad) (local copy) | Our target shape: tickets as ownership units (Owns / Touches / Protected / Depends on), a short run brief that links rather than paraphrases, an independent judge, a merge gate run by scripts. |

## What we take from them

1. **Settle decisions in files before code, then freeze them.** Specs and contracts are the
   shared context the subagents cannot otherwise have [S10]; each phase's output is the next
   phase's input [S7, S9].
2. **Parallelise only across clean interfaces.** Coding has less real parallelism than research
   [S1]; split by package and file ownership, never two writers on one file [S4, S7].
3. **No claim without evidence.** Every task ends in a command whose output we can read [S2, S5].
4. **The writer never judges.** A fresh-context reviewer checks the diff against the brief [S2, S6].
5. **Keep the lead's context small.** Subagents return short reports and write the rest to disk [S1, S3].

## Repo shape (the boundaries we split along)

| Path | Owner role | Notes |
|---|---|---|
| `docs/` | design-doc agent | `03-spec.md`, `04-design.md`, `05-tasks.json`, `decisions/` |
| `packages/schema/` | contracts agent (P2 only) | TS types for workflow JSON + generated JSON Schema. **Frozen after P2.** |
| `packages/core/` | compiler agent(s) | `validate()`, `compile(workflow) → FileTree` (pure, no fs), emitters per file kind |
| `packages/cli/` | CLI agent | `flowbench validate`, `compile`, `dress`; the only package that touches the disk |
| `apps/web/` | web agent | Editor + harness preview + zip download; imports `core` in the browser |
| `fixtures/` | contracts agent | `pad.workflow.json`, invalid samples, `golden/pad/` (expected harness tree) |
| `tests/e2e/` | test agent | CLI end-to-end on a temp repo; Playwright for the web app |

`compile()` returning an in-memory `FileTree` is the seam: core, CLI and web all meet there,
so they can be built in parallel once its type is frozen.

## Phases

| Phase | Who (subagents) | Artifacts it produces | Gate: must be green before the next phase |
|---|---|---|---|
| **P0 Frame** | lead + 1 read-only explorer | `docs/00-constitution.md` (≤40 lines: stack, non-goals, commands, rules); `CLAUDE.md` (short) | Commands in it run on an empty scaffold (`npm run typecheck`, `test`, `lint` exit 0). The human approves the non-goals. |
| **P1 Spec + design** | design-doc agent; 1-2 read-only researchers (pad layout, Claude Code file formats) | `03-spec.md`: outcomes as EARS lines with ids (`O-12: WHEN a step names an unknown agent THE SYSTEM SHALL fail validate with …`) [S8]. `04-design.md`: module map, `FileTree` type, emitter list, CLI flags, web screens, out of scope. | A read-only consistency check (spec ↔ design: every outcome placed in a module, no term drift) finds nothing [S7]. Human checkpoint: "does the spec say what we mean?" [S7]. |
| **P2 Contracts** | contracts agent (one, serial) | `packages/schema` types + JSON Schema; `fixtures/` incl. golden PAD harness; `05-tasks.json` (each task: id, outcome ids, Owns, Touches, Depends on, check command, `passes:false`) [S5, S7]; failing acceptance tests per outcome | Types compile; schema validates `pad.workflow.json` and rejects every invalid fixture; acceptance tests fail **for the stated reason** (lead reads the failure text, not just the colour) [S11]; every outcome id maps to ≥1 task and test. **Then schema + tests are frozen.** |
| **P3 Build** (parallel) | compiler agent(s), CLI agent, web agent; one task at a time each [S5] | Code in owned paths; per-task commit; a 10-line report with evidence | Per task: its check command green, typecheck + lint clean, no test file changed outside the task's Owns, `passes` flipped only by the lead after review. |
| **P4 Integrate + dress** | test agent | `tests/e2e/`: `dress` a throwaway git repo, diff against `golden/pad/`, run static checks with no Claude call (JSON parses, frontmatter valid, hooks executable); Playwright run of the web app with screenshots | Golden diff empty (or each difference explained in `decisions/`); CLI e2e green on Linux + one other OS; screenshots at 1440 / 768 / 390 reviewed by an evaluator agent against `04-design.md` [S5, S6]. |
| **P5 Review + release** | review agent (fresh context), lead | `docs/review-<date>.md` findings; release notes | No open correctness finding; full suite green on the merged tree; human sign-off. |

Gates are scripts where they can be (`npm run gate` = typecheck, lint, unit, golden, e2e), and a
Stop hook runs `gate` so a session cannot end red [S2]. Judgment gates (human, evaluator) are
named as such.

## Writing a subagent brief

A brief is a file (`.work/briefs/<task-id>.md`), ≤60 lines, that **links** to sources of truth
instead of restating them, because every paraphrase is a place for intent to drift [S12, S3].

```markdown
# <task-id>: <one-line objective>
Outcome ids: O-12, O-13           (from docs/03-spec.md; the only definition of done)
Read first: docs/04-design.md §Emitters, packages/schema/src/workflow.ts, fixtures/golden/pad/.claude/agents/
Owns: packages/core/src/emit/agents.ts, packages/core/test/emit-agents.test.ts
Touches: packages/core/src/emit/index.ts (add one export line only)
Do not touch: packages/schema/**, tests/acceptance/** (frozen), any other path
Settled (do not re-decide): FileTree shape; YAML frontmatter via `yaml` pkg; no fs in core
Check: npm test -w core -- emit-agents && npm run typecheck
Out of scope: skills, hooks, settings.json emitters (other tasks)
Return (≤15 lines): status DONE|BLOCKED, files changed, the check command + its last 5 output
lines, any question for the lead. Write longer notes to .work/notes/<task-id>.md.
```

Rules: one objective; an exact file list; a runnable check; a "settled" list so the agent does
not reopen decisions [S1, S10]; an explicit return format so reports stay short [S1, S3];
research agents get read-only tools [S4]. If a task needs a decision not in the docs, the agent
returns BLOCKED with the question; it does not decide.

## Splitting work without file conflicts

- **Split by package, then by file.** A task's Owns never overlaps another open task's Owns
  [S4, S7]. Shared registries (e.g. `emit/index.ts`) are a Touches: append-only, one line.
- **`[P]` only when** Owns are disjoint and no Depends-on is open [S7]. Sharing a Touches file
  is fine; sharing an Owns file is a dependency.
- **Interfaces first, serially** (P2), then fan out (P3). The schema and `FileTree` type are
  frozen; a change to them is a new P2 task that pauses dependents.
- **Each writer works in its own git worktree** and commits on its branch; the lead merges one
  at a time and reruns the gate on the merged tree [S2].
- **Typical P3 waves:** wave 1 = emitters (agents, skills, settings, hooks, CLAUDE.md, scripts)
  in parallel + CLI arg parsing + web shell; wave 2 = `compile()` assembly, `dress` (merge into
  an existing `.claude/`), web preview; wave 3 = zip download, error messages, docs.
- Keep at most 3-4 writers at once; more agents cost tokens fast and coordinate badly [S1, S4].

## Review loop

1. Writer reports DONE with evidence. The lead checks the evidence is real (command, output) and
   that the gate passes; no evidence, no review [S2, S5].
2. A **review agent** with fresh context gets only: the diff, the brief, the outcome ids. Prompt:
   "Report gaps that break an outcome or violate the brief (scope, owned files, frozen tests).
   Not style." [S2]. It also checks for tautological or weakened tests [S11].
3. Findings go back to the **same writer** as a numbered list. Two rounds max; after the second
   failed round the lead rewrites the brief and starts a fresh writer, since a corrected-over-
   and-over context is worse than a clean one [S2].
4. The lead merges, reruns `npm run gate`, flips `passes:true` in `05-tasks.json`, and appends
   one line to `.work/progress.md` (task, commit, result) [S5].
5. For UI tasks the evaluator compares Playwright screenshots against the design and lists
   differences; it is tuned to be skeptical, not to approve [S6].

Treat reviewer findings as optional unless they touch correctness or a stated outcome, to avoid
over-engineering [S2]. Drop a review step if it stops catching anything [S6].

## Anti-patterns

| Anti-pattern | Why it hurts | Our guard |
|---|---|---|
| Context bloat in the lead | Recall degrades as the window fills [S2, S3] | Short reports, notes on disk, `/clear` between phases |
| Agents re-deciding settled things | Hidden choices conflict across agents [S10] | "Settled" list in every brief; BLOCKED instead of deciding |
| Vague briefs | Duplicate or misread work [S1] | Template above: objective, files, check, return format |
| Unverifiable "done" | Agents stop when it *looks* done [S2, S5] | Check command + output in every report; Stop-hook gate |
| Editing or weakening tests to go green | Hides missing behaviour [S5, S11] | Acceptance tests frozen after P2; diff check on test files |
| Writer grades own work | Self-evaluation is lenient [S6] | Separate fresh-context reviewer / evaluator |
| Over-parallelising | Coding has few truly parallel tasks; tokens burn [S1] | Interfaces first; ≤4 writers; one task per agent |
| Two writers, one file | Merge conflicts, lost edits [S4] | Disjoint Owns, worktrees, serial merges |
| Bloated CLAUDE.md | Important rules get ignored [S2] | ≤40-line constitution; hooks for must-always rules |
| Ritual TDD | Fake red, tautological tests, 3-8x tokens [S11] | Red proven once per outcome in P2 by the lead reading why; golden files and e2e as the real judge |
