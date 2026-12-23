# ADR-0065: A version names the version it came from and the branch it is on

- **Status:** Accepted
- **Date:** 2026-12-23
- **Decided by:** the coordinator on assaf's delegation of 2026-12-02, after an independent reviewer agent briefed as tech lead approved it with changes, which are applied here (FLOW-168, 2026-12-23).
- **Builds on:**
  - ADR-0013: the Registry keeps projects, one shared draft each, and frozen numbered versions.
  - ADR-0055: readers accept newer minors; a new optional field is additive.
  - ADR-0064: a version keeps the results recorded against its harness, so versions can be compared by results.

## Context

People who compare harnesses by results want to branch from the best version, not only from the newest: try two ideas from v4 at once, keep both alive, and compare each with the version it came from. Today a project's versions are one numbered line. A draft can start from an earlier version (`draft.reset`, or the web app's Open as draft), but the version it publishes does not say where it came from. The Registry only knows that v8 follows v7, so a comparison with "the previous version" can compare two unrelated ideas.

How leading products do it:

| Product | Pattern taken | Anti-pattern avoided |
|---|---|---|
| git | A commit names its parent; a branch is a name whose head is its newest commit; history is a tree | Rewriting history to make it look linear |
| LangSmith prompts, Weights & Biases artifacts | Each version names the version it was made from (lineage); numbers stay one sequence | A version number per branch: two "v3"s that are different harnesses |
| git push | A branch name moves only forward (fast-forward), or the write is refused | A name silently forked into two lines |
| MLflow model registry | Versions are numbered once per model; a label points at the one in use | A label that moves silently while results are filed under it (ADR-0064 keys results by pin for this reason) |

## Decision

1. **A version names its parent.** When a draft is published, the new version records the version the draft started from (`basedOn`) as its `parent`. Version 1 has none. A republished version (ADR-0058) names the version it publishes again, as `republishOf` already does for older readers; `parent` is the general field. Versions published before this change have no parent: the Registry never recorded where their drafts started, and it does not guess.
2. **A version is on a branch.** A branch is a name: 1 to 40 lower-case letters, digits, `.`, `_` or `-`, starting with a letter or digit. The draft is on a branch, and publishing puts the new version on the draft's branch. A republished version is on the branch of the version it publishes again, never the draft's. Every project starts on `main`. Versions from before this change, imported versions and version 1 are on `main`, which is the one line they were. A branch's head is its newest version, and several branches can be alive at once.
3. **Branching is starting the draft from a version.** `draft.reset` gains an optional `branch`:
   - A new name starts a branch from that version.
   - An existing name is accepted only when the version is that branch's head; otherwise it is refused, naming the head ("explore is at v12"), as git refuses a push that is not a fast-forward. So a branch never forks under a name by accident.
   - No name keeps the version's own branch. Starting from an older version of a branch this way is a revert on that branch, on purpose: its next version names the older one as its parent.
   Numbers stay one sequence per project, so `v9` is always one harness, and every run pin and result stays where it is.
4. **The draft is judged against its parent.**
   - Publishing a draft that holds exactly its parent is refused, as publishing one that holds the newest version is today, so a branch never starts with a copy. Both refusals compare documents in the current format, because the parent may be stored in an older one.
   - Discarding the draft resets it to its parent and keeps its branch (today it resets to the newest, which may be on another branch).
   - The format upgrades (N7: `inFormat`, `upgradeDrafts`) compare a draft with its parent, not the newest version, and never change the draft's parent or branch. Republishing the version the draft holds moves the draft to the new version and that version's branch.
   - `draftChanged` keeps its meaning (the draft differs from the newest version), so older readers are not misled. Readers that know branches compare the draft with its parent's hash.
5. **Still one draft per project.** Several drafts at once, one per branch, is M5 (FLOW-170) and needs its own decision. The project's revision still covers every write. The project's `latest` is still the newest by number, so the catalog, the Run dialog's default and new runs take the newest version on any branch, which may be an experiment. Choosing which branch a project runs by default is left to FLOW-170.
6. **Bounds (G22).** A project holds at most 200 branches: the distinct names on its versions, plus the draft's when it is new. Branches are never deleted, so the refusal names the way on: make a new project from the draft.
7. **Storage.** `versions` gains `parent` (null when not recorded) and `branch` (default `main`); `projects` gains `branch` (default `main`) for the draft. `RegistryStore`, its rows and the SQLite migration carry them, so another store follows the same contract.
8. **Contract: registry/1, additive.** `VersionSummary` gains optional `parent` and `branch`; `Draft` and `ProjectSummary` gain optional `branch`; `draft.reset` gains optional `branch`. `VersionPublished` gains optional `parent` and `branch`, and `DraftReset` optional `branch`: readers parse known events tolerantly (`readEvent`), so these are additive, and the event stream stays the record of every change. `project.import` is unchanged: it keeps numbers, not lineage.
9. **The web app shows the tree.**
   - A version's page says which version it came from and its branch.
   - It compares with its parent by default. A version with no recorded parent falls back to the version before it, labelled "the version before, not its parent".
   - "Branch from here" starts a draft from any version under a new branch name.
   - "Open as draft" now resets the Registry's draft to that version first, so the version it publishes records the right parent. It still moves the harness version past the newest's, so such a draft counts as changed from its parent.
   - Known debt: Edit on a version that is not the newest bumps the harness version from that version's own, so two branches can carry one harness version string for different harnesses. The pin, not that string, names a harness (ADR-0058).
   - The draft shows its branch.

## Consequences

- Any FlowBench user can keep several lines of a workflow alive and compare each version with the one it came from.
- History before this change stays a plain line with no parents. Only new versions draw the tree.
- One draft per project still means two people (or agents) cannot work on two branches at the same moment. That is FLOW-170.
- A branch name is kept with each frozen version, so there is no rename and no delete; a new branch is started instead.
- New runs default to the newest version on any branch until FLOW-170 lets a project choose.
- Republishing an older version of a branch (ADR-0058) adds a second line on that branch, from that version, as a revert would.
- Rolling the Registry back to a build from before branches is safe for reading, but such a build writes every new version on `main` and keeps the draft's branch as it was.

## Alternatives considered

- **Number versions per branch** (`explore/3`). Readable, but a number would no longer name one harness, and every pin, run and result would need the branch too.
- **Derive parents from the event history.** `DraftReset` and `VersionPublished` events record where most drafts started, but the web app's Open as draft never reset the draft, so a guessed parent could be wrong. Kept honest instead: no parent before this change.
- **Branches as their own table with a movable head.** It allows renames and deletes, but a head that moves is the label anti-pattern above, and a branch's head is always derivable from its versions.
- **Projects as branches** (copy the project). Works today, but results, history and comparison would be split across projects, and the lineage lost.
