# Run history: name, find, restart and delete runs

How the Runs page keeps past runs traceable. Research behind it (GitHub Actions, Temporal, Dagster,
CircleCI, Buildkite, Argo): `flowbench/runs/history/research.md` in the project files.

## Naming a run

- **Title**: worked out from the run's input with no model call (`runTitle`): its first line with
  words in it, markdown marks and filler openings ("I need a way to", "Please", "Can you") dropped,
  its first sentence, then its first clause when the line is long, cut at a word to 64 characters.
  "I need a way to see all the shows in Tel Aviv every day, with details…" becomes "See all the
  shows in Tel Aviv every day". The whole request stays on the run. Runs from before
  inputs were kept read their input back from the run folder once.
- **Number**: `#n` per project and workflow, in start order, like a CI run number. A number is
  never reused after a delete.
- A row shows the title, then "Workflow #n · repo", then the question, the current step or how
  the run ended.

## The list

Runs that need you come first. The rest are grouped by the day they started: Today, Yesterday,
Earlier this week, then by month.

## Search

There is one box plus a state filter (All, Needs you, Running, Failed, Done). They are sent to the
server as one query: `GET /runs?project=…&q=is:failed csv`.

- Free words match the row first: title, workflow, run id, `#n`, branch, repo, step and note.
- If a word isn't on the row, the server looks in the run's inputs, then its questions and your
  answers, then its transcript. The row then says where the word matched ("Transcript ·
  …TypeError…").
- Tokens: `is:` takes `running`, `needs-you`, `stopped`, `done`, `failed` or `abandoned`. You can
  also use `workflow:`, `repo:` and `branch:`. A value with spaces goes in quotes.

## Restart from scratch

`POST /runs/<rid>/restart` starts a new run that is linked to the old one; it is not a new attempt
of the same run. The new run:

- runs the same workflow in the same folder with the same inputs;
- keeps the old run's project, version and harness hash;
- gets a new fb.sh run id, which means a new `flowbench/<id>` branch from the base.

The old run stays in history. It shows "Restarted as #m", and the new one shows "Restart of #n".
If the old run was not finished, it is stopped and abandoned once the new one has started. If the
new start fails, the old run is left as it was.

Retry and Resume (inside the same run) are unchanged.

## Delete

`GET /runs/<rid>/delete` returns the plan, read from the repo now. `POST /runs/<rid>/delete
{branches}` acts on it.

| What | By default |
|---|---|
| Server record, transcript, talks (`.flowbench/runs/<rid>.*`) | removed |
| Run files `.work/runs/<runId>` | removed |
| Agent worktrees under `.work/wt/<runId>` (uncommitted files in them are counted and shown) | removed |
| The run's own worktree `.work/run-wt/<runId>` (`run-start --worktree`, run.env `worktree=`), removed last | removed |
| Run branch `flowbench/<runId>` and agent branches `flowbench/<runId>-<step>-<n>` | **kept**; removed only when "Also delete its branches" is ticked (assaf, 2026-11-30) |

- Each branch shows whether it is merged into its base (the run branch into the run's base, an
  agent branch into the run branch) and whether it is pushed. Ticking the box warns about any
  branch that is neither.
- A run that started in the same second (`<runId>-2`) owns its own branches; they are never
  matched.
- If the main checkout is on the run branch, Delete first checks out the base. If that checkout
  has uncommitted changes, or the base is unknown, the branches stay and the plan says why.
- A working run can't be deleted. This includes a run with a talk still answering. Stop it first.
- Links to the deleted run from its restart are dropped, and the stream sends
  `{type:'removed', rid}`.
