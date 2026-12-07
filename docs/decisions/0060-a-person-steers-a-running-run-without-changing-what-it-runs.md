# ADR-0060: A person steers a running run's pace without changing what it runs

- **Status:** Accepted
- **Date:** 2026-12-07
- **Decided by:** proposed by the tech lead on assaf's ask of 2026-12-07 ("run only two workers at a time"; "make this more flexible by interacting more with the run orchestrator"). shaped by assaf's follow-up (words to the orchestrator, no structured controls). Accepted by assaf, 2026-12-07 ("yes build ADR-0060").
- **Builds on:**
  - ADR-0058: a published version freezes its build; a run is pinned to it.
  - ADR-0059: Continue on a newer version, carrying unchanged steps.
  - ADR-0061: the machine's capacity, "steps at once", and the memory floor.
  - ADR-0051: one resume command; the log keeps facts.

## Context

In QA's run-2eedf497 a fan-out of 5 copies, each an agent plus a build and tests, froze the Docker stack. assaf wanted the running run held to 2 workers at once and found no control: a run's `fanOut` is frozen in its pinned version, and the person has no way to tell the engine anything while the run works.

The principle is that the engine executes exactly what the workflow defines. That principle is about **what** runs: which steps, with which agents, prompts, tools, loops and outputs. It says nothing about **when** a step that will run gets a slot. Pace is already the platform's choice (ADR-0061 makes steps wait for the machine). This ADR hands that choice to the person, per run, live.

## Decision

1. **A run control changes when steps start, never what runs or what they produce.** Each control is an engine command on a running run. It is recorded as a fact in the run's log (who, when, what), folded into the run's state, and shown on the run page, both as the current setting and as a line on the timeline. It survives an engine restart, as every fact does. It never changes the pin.
2. **The controls** (what the orchestrator can set; there is no form or button row for them):
   1. **At most N at once,** for the whole run or for one fan-out step: 1 ≤ N ≤ the workflow's `fanOut`. The engine starts a step when `min(workflow fanOut, the run's cap, the machine's free slots)` allows it. Lowering N never stops a running step; it only holds the next starts. Raising it back is allowed up to the workflow's `fanOut`, never above.
   2. **Pause new starts / resume:** running steps finish; nothing new starts until resume. The run shows "Paused by <person>" and nobody's waiting list counts it as stuck.
   3. **Hold a copy:** one copy of a fan-out waits until released. It still runs; the fan-in still waits for it.
   4. **Priority between runs on one machine:** high, normal or low, for who gets the next free slot. Ties go to the run that started first.
3. **Words are the only surface: the person tells the run's orchestrator, and it acts.** On the run page the person writes in the run's talk with its orchestrator (the Assistant's run talk), for example "run two at a time" or "pause after the current slices". The orchestrator turns that into the controls above, sets them through the engine command at once, and answers with what it set ("At most 2 at once, set by you through the orchestrator"). No confirmation step: the words were the instruction. Each control it set shows on the run page with an Undo, which is also a fact. The orchestrator can set nothing outside the list in item 2; a request outside it is answered with why, and with the way that does exist (a new version and Continue, or Stop). Nothing the person says is passed to a running agent: an agent hears only what its workflow defines (message connections, gates), with no text of ours injected into its turns.
4. **Forbidden, because it changes what the workflow defines:**
   - raising concurrency above `fanOut`;
   - skipping a step or a copy, or marking one done;
   - changing a prompt, agent, model, tool, permission, loop limit or output;
   - editing what a step wrote.
   These go through a new version and Continue (ADR-0059). To stop work, there is the existing Stop.
5. **Default:** a run starts with no cap beyond the workflow and the machine. The person can say it in words at start too ("run this two at a time"), and the orchestrator sets the same facts.

## Consequences

- assaf's case: he tells the orchestrator "only two workers at a time"; it sets "At most 2 at once" on the running run. Three running slices finish, then the rest start two at a time.
- New surface: one engine-api command (`run.control`) with change files, a log fact (`RunControlled`), the run page showing the controls in force (each with Undo), and the orchestrator's tool that sets one.
- The scheduler that ADR-0061 adds is the one place that reads the caps, holds and priorities. There is no second scheduler.

## Alternatives considered

- **Edit `fanOut` in the running run:** that changes the pinned definition; the run would no longer be what the version says.
- **Publish a version with a lower `fanOut` and Continue:** correct for a lasting change, too heavy for "slow down for now", and it restarts the run.
- **Only the machine's capacity (ADR-0061):** it protects the machine but cannot favour one run or slow one fan-out.
- **A form or buttons for each control:** assaf's call (2026-12-07): words to the orchestrator are enough; the page shows the result.
- **Let the orchestrator change engine state freely:** a fixed list of commands keeps every change a named, logged, undoable fact.
- **Let the Assistant message the run's agents:** that injects our words into the person's agents, against the platform's rule.
