# Review: a look back at a run

assaf, 2026-12-02: "we own only the infra the workflow runs, we don't own the actual workflow. Our job is
to make sure that what the user defined in the workflow is actually what executed." Review is a
post-run option for the person to reflect on what actually ran. The platform does not judge or fix
the workflow; it shows what happened, with the evidence.

**Review** sits in the run page's header once a run is finished or stopped (`#/…/runs/<rid>/review`).
The server works it out from what every run leaves, whatever its workflow or harness
(`packages/studio/src/runs/review.ts`, `GET /runs/<rid>/review`): log.md, the run's view (steps,
agents, requests, tokens), its transcript and the manifest it was compiled into.

## Three parts

1. **Ran as defined.** The run held to its pinned definition: every step started after a step it
   waits on had finished; each agent step was worked by the agent it names; no loop went round more
   often than it allows; every gate was decided by a person with an answer it offers; every finished
   step wrote the files it promises. A check that does not hold is a platform problem, never the
   workflow's.
2. **Worth a look.** Observations, each with where to see it ("Show" opens that agent or step in the
   run): a loop that went round (and its last feedback), merge conflicts between work done side by
   side (with the files), the same question asked again, tool calls failing the same way, one step
   using most tokens, a model picked for the run that differs from an agent's definition, a large
   share of time waiting on a person, other halts in their own words, how the run ended.
3. **Steps.** Each of the run's own steps as it ran: times started, working time, time waiting on a
   person, tokens (in with cache writes, and out, as the run page counts them).

**Talk it through** opens an Ask beside the run with the review's findings: its own agent reads the
run's log and files and explains in plain words, and is told to change nothing. Nothing goes into the
run's own agents.

## Patterns

GitHub Actions' job summary and "Explain error" (evidence first, then an explanation on request),
LangSmith Insights (named kinds of problem over traces), Temporal's event history (what ran, in
order, as recorded).
