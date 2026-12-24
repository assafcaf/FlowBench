# ADR-0068: An installed harness may carry a suggested way of working; a goal-and-limits agent step reads as a loose step

- **Status:** Accepted
- **Date:** 2026-12-24
- **Decided by:** the coordinator on assaf's delegation of 2026-12-02, after an independent reviewer agent briefed as tech lead approved it with changes, which are applied here (FLOW-171, 2026-12-24).
- **Builds on:**
  - ADR-0014: the Compiler is stateless and deterministic.
  - ADR-0042: platform plumbing never touches the user's definitions.
  - ADR-0047: in an engine run, every tool server reaches the session through ACP. The installable harness carries them in `.mcp.json` instead.
  - ADR-0058: a published version freezes its build. A new default must add nothing to the compiled output, or every stored build is re-pinned.
  - compiler-spec §2: the installable harness (Install harness, part 2b) is its own artifact, compiled from the document, never the pin.

## Context

FlowBench's engine walks a run step by step, so the harness it dresses carries no step order: each agent step is told only its own task (docs/engine.md, "No words of our own"). A harness installed in a repository and used directly in Claude Code (or Codex, Pi) has the agents, skills, rules and settings, but nothing says in what order the work goes, where it loops, or where a person decides. The person, or a coordinating agent they ask, has to read it off the drawing.

A second ask is about reading the drawing itself. Some agent steps are tightly drawn: one job, one hand-off. Others give an agent a goal (done-when criteria) and a bound (a turn limit) and leave the order of the work to it. On the canvas the two look the same.

How leading products do it:

| Product | Pattern taken | Anti-pattern avoided |
|---|---|---|
| Claude Code skills, Codex `AGENTS.md` | A process is written once as a skill the agent loads when it fits; it is guidance, not a lock | Putting the whole process into every agent's prompt |
| GitHub Actions / Argo (rendered workflow) | The drawn order, branches and retries are the source; a reader's view is derived from it | A hand-written runbook that drifts from the definition |
| BPMN ad-hoc sub-process | A task whose inner order is left to the performer has its own marker (~), with completion conditions | Drawing a free-form task as if it were a fixed sequence |

## Decision

1. **The way of working is a skill, compiled from the drawing, in the installable harness only.** When asked for, the installable form (its servers in `.mcp.json`, compiler-spec §2) gains one skill, `<namespace>way-of-working`. The Claude target writes it to `.claude/skills/`. The exec targets (Codex, Pi) write it once into the shared skills folder (`payload/agents/skills`). It is written from what the compiler already gives the manifest for each started workflow (its `stages`, `steps`, `connections`, `loops` and `gates`), so it cannot drift from what the engine walks:
   - what starts the workflow (its command), then its steps in the order the compiler stages them;
   - for each step: who does it (an agent by name, a script, a person at a gate, a nested workflow) and its task's first line;
   - where the work goes next: each decision at a gate or a pass/fail check names the step it leads to, and a loop names the step it goes back to and its `max_attempts`;
   - each agent step's done-when, when it has one.

   It says that it is a suggestion, and that FlowBench's engine walks the same workflow step by step when FlowBench runs it. It is not the retired orchestrator coming back: it gives no protocol, report line or `fb.sh` call. It adds no rule, permission or tool, and nothing goes into any agent's prompt (ADR-0042). Its frontmatter sets `disable-model-invocation: true`, and for Codex, which does not read that, an `agents/openai.yaml` sets `allow_implicit_invocation: false`, as for a manual library skill. So a person, or an agent a person asks, loads it, and no session in the repository picks it up on its own.
2. **An install-time choice, outside the document.** It is a compile option, `wayOfWorking: "skill"`, not a field of the workflow document:
   - The core honours it only with `servers: "harness"` (the installable form).
   - `install.reads` and `install.plan` take it (compiler/1, additive). The Gateway's `POST /v1/installs` and the launcher's `POST /v1/launch/install` pass it on.
   - The Install harness panel has a switch for it, off by default.
   - The CLI takes `--way-of-working` on `compile`, `dress` and `diff`.

   So documents, versions, pins and stored builds never move, whether it is on or off (ADR-0058). The engine's form never carries the skill, so a step's session in a run never meets a guide to the whole workflow. Without the option, every output is byte for byte what it was.
3. **Names.** With the option on, `<namespace>way-of-working` joins the names the compiler emits (`emittedNames`). A library skill or a Trigger command of that name is then refused, as two files with one path always are (F3), and the built-in checks (F4, T7) see it too. The fix is to rename one of them or set a name prefix. Validation is therefore given the option, as it is given the targets.
4. **A run never meets it.** The skill is a managed file of the installed harness's lock. A run's dress over that repository follows the one-lock rule, as for every other file the install wrote: a managed file the run's harness does not have is deleted when unchanged, and left as the person's own when they edited it (`orphan`).
5. **A loose step is derived, never stored.** An agent step with at least one done-when criterion and a turn limit is a loose step: a goal and a bound, with the order of the work left to the agent. The turn limit is the step's own `limits.maxTurns`, or else its agent's. Nothing in the document marks it, and nothing is compiled from it but the skill's line.
   - The canvas marks it on the block's second line with "≤n turns", and no loop glyph, since loops are wires. Its tooltip and accessible name say "Own order · ≤n turns" and what that means, adding "(the agent's limit)" when the limit comes from the agent.
   - The inspector says what it means in one line.
   - The way-of-working skill says at that step that it works toward its done-when in its own order, within n turns.
6. **README.** The installable README lists the skill when it is there.

## Consequences

- A harness installed with the option on can be followed by hand or by a coordinating agent, and the guide always matches the version it was compiled from.
- Runs, documents, pins and stored builds are unchanged. A test proves that the engine form is the same bytes with the option and without it.
- The installable form's hash differs with the option on, as it should: the installable hash is its own and is never compared with the pin.
- An install without the option, over one with it, takes the skill off again.
- A library skill or Trigger command named `way-of-working` (with the prefix) cannot be installed with the option on until one of them is renamed.
- An agent step with done-when and a turn limit now reads differently on the canvas. No document changes.

## Alternatives considered

- **Always emit the skill in the installable form.** Simpler, but it changes every installable harness on the next install, and some teams want the agents only.
- **A field of the workflow document.** It would be versioned with the drawing, but turning it on would be a document change, a new version and a new pin, for something that changes nothing a run does.
- **A `CLAUDE.md` / `AGENTS.md` block.** It would be read on every turn of every session in the repository, including the person's own work. A skill is loaded only when it fits.
- **A stored `loose: true` flag on agent steps.** It would add a field that has to agree with the done-when and limits. Deriving it keeps one source.
