# ADR-0067: A project holds proposals beside its draft, each published on its own

- **Status:** Accepted
- **Date:** 2026-12-24
- **Decided by:** the coordinator on assaf's delegation of 2026-12-02, after an independent reviewer agent briefed as tech lead approved it with changes, which are applied here (FLOW-170, 2026-12-24).
- **Builds on:**
  - ADR-0013: the Registry keeps projects, one shared draft each, and frozen numbered versions; every write names the revision it read.
  - ADR-0030: an agent edits the draft through the workflow tools, with a grant.
  - ADR-0055: readers accept newer minors; a new optional field, command or event is additive.
  - ADR-0065: a version names its parent and its branch; branching is starting a draft from a version.
  - ADR-0066: a save made with a grant must keep the parts a person protected.

## Context

A project has one shared draft. Two authors who want to try two changes at once, a person and an agent, or two agents, write into the same document. Each save names the project's revision, so they refuse each other's saves (`conflict`) or have to take turns. The harness-comparison work wants several proposals alive at once, each published on its own and compared by results (ADR-0064) against the version it came from (ADR-0065).

How leading products do it:

| Product | Pattern taken | Anti-pattern avoided |
|---|---|---|
| GitHub pull requests | Each proposal is its own branch of work, started from a commit, merged on its own; many are open at once | One shared working copy everyone edits |
| Figma branches | A branch is a named copy of the file; edits there do not touch main; it is merged or archived | Branches that live forever with no way to close them |
| Google Docs suggestions | A suggestion names its author and is accepted or rejected by a person | An agent's change applied without a person choosing it |
| LangSmith / PromptLayer prompt versions | A candidate is saved as its own version, then compared before promotion | Promotion by overwrite, losing what was compared |

## Decision

1. **A proposal is a named draft beside the project's draft.** A project keeps its one shared draft as it is (every client today reads and writes it unchanged) and may also hold proposals. A proposal has:
   - a name (the branch name rules of ADR-0065, unique among the project's open proposals; a closed proposal's name may be used again);
   - the version it started from (`basedOn`), and the branch it publishes onto;
   - its own document and its own revision, which starts at 1 and counts that proposal's changes only;
   - who opened it (the person the request acts for), whether it was opened with a grant (`via: "grant"`), and when it was opened and last saved.
2. **Its own revision, so authors never refuse each other.** A save to a proposal names that proposal's revision, not the project's. A save to the draft or to another proposal never moves it, and a proposal's open, save and close never move the project's revision. Only publishing a proposal changes the project (its newest version), and that raises the project's revision, like any publish.
3. **Commands (registry/1, additive).**
   - `proposal.open {project, proposal, version, branch?, via?}`: a new proposal holding version `version`'s document. `branch`: a new name starts a branch there; an existing name is accepted only at that branch's head; absent means the version's own branch, accepted only when the version is its head, and otherwise refused, asking for a new branch name. This departs from `draft.reset` (ADR-0065 §3), where a start from an older version of the same branch is a revert: a proposal is published on its own, and the head check at publish would refuse it anyway, so it is refused at once. A revert through a proposal names a new branch.
   - `proposal.save {project, proposal, expectedRevision, doc, keep?, via?}`: replaces its document, as `draft.save` does: the N7 format upgrade, a save that changes nothing writes nothing, and `keep: "protected"` compares the project's protected parts with the proposal as it stands (ADR-0066).
   - `proposal.publish {project, proposal, expectedRevision, projectRevision, note}`: publishes it as the project's next version, with `parent` its `basedOn` and on its branch, and closes it, in one write. `expectedRevision` is the proposal's; `projectRevision` is the project's as the person read it, so the publish is refused as `conflict` when the project moved meanwhile (another publish), and is checked like every project write. Refused: a proposal that holds exactly its parent, or exactly its branch's head; a branch whose head is no longer `basedOn` (another publish got there first), naming the head; a new branch past the G22 bound, checked again here because two proposals may have reserved new names.
   - `proposal.close {project, proposal, expectedRevision}`: closes it without publishing.
   - Queries: `proposal.list {project}` (each open proposal, without its document; at most 20, so one page) and `proposal.get {project, proposal}` (with it).
   - Events `ProposalOpened`, `ProposalSaved`, `ProposalClosed` carry the project, its revision as it stands (unmoved, as `ResultRecorded` does), the proposal's name and `proposalRevision`. `VersionPublished` gains an optional `proposal`, the proposal it came from; that publish closes the proposal with no separate event. `Draft`, `ProjectSummary` and every existing command are unchanged.
4. **The store writes a proposal on its own.** A proposal's open, save and close are one transaction that checks the key, the proposal's revision, that the name is free, the bounds (G24), that the project is live, and, for a save that must keep protected parts, that the project's protected list is the one the Registry compared against (a `project.protect` meanwhile refuses the save as `conflict`). A publish is the usual project write (it names the project's revision), which also checks the proposal's revision and closes it; the branch rules are read at the project revision the write names, as `draft.reset` does.
5. **Agents may propose; only a person publishes or closes.**
   - A grant (GW13) reaches `proposal.open`, `proposal.get` and `proposal.save` besides the draft. The Gateway sets `via: "grant"` on a grant's open and save, and `keep: "protected"` on its save, whatever they asked.
   - A save sent with a grant reaches only a proposal opened with a grant, so an agent never writes into a person's proposal.
   - A project holds at most 5 proposals opened with a grant, so agents cannot fill the 20 and lock people out.
   - `proposal.open` lets a grant read any version's document, which grants could not before. That is accepted: a grant already reads the draft, which holds the newest work, and versions are frozen.
   - Publishing and closing stay a person's acts, so an agent's proposal reaches a version only when a person chooses it.
   - The workflow tools take an optional proposal name: with one, they read and save that proposal instead of the draft.
6. **Bounds (G24).** A project holds at most 20 open proposals, of which at most 5 opened with a grant. Past either, opening is refused, naming the bound and the way on (publish or close one). Each holds a document within G1, so a project's proposals hold at most 80 MiB.
7. **Retiring a project closes its proposals,** in the delete's own write, with no event of their own: a deleted project's proposals are neither listed nor written.
8. **Delivered in three slices**, each its own PR:
   1. The contract, the Registry and its store, Gateway grants, and the workflow tools' proposal name. The web app reads `Proposal*` events as no change to the draft.
   2. The web app's Versions page lists proposals (name, who opened it, by an agent or not, from which version, last saved), compares one with its parent, and publishes or closes it.
   3. The editor on a proposal (the version chip names it; saves go to it; Save version publishes it) and "Propose from here" on any version.
9. **Deferred:** which branch a run uses by default (ADR-0065 §5 left it here). `latest` stays the newest version on any branch, and a run still names its version. It is a follow-up ticket.

## Consequences

- Several authors can work on one project at once without refusing each other's saves. Each proposal is published on its own and compared with its parent.
- An agent's work lands in a proposal a person can read, compare and publish or close, never directly in a version.
- A publish from a proposal raises the project's revision. A person editing the draft at that moment gets the usual "changed elsewhere" re-read (G12); their unsaved change is kept.
- A web tab from before this change does not know the `Proposal*` events: it reads them as "something changed" and reads its draft again on each one. That is harmless, and only noisy while an agent saves a proposal often.
- Two proposals from the same version on the same branch cannot both be published there: the second is refused with the branch's new head. It is published on a new branch, or reopened from the head and the change made again. The Registry does not merge documents. Two proposals that reserved the same new branch name meet the same refusal.
- Proposals are not carried by `project.import` or the legacy browser import.
- The Assistant still writes the project's draft. Pointing an Assistant turn at a proposal is a follow-up.

## Alternatives considered

- **Several named drafts through the existing draft commands** (an optional `draft` name on `draft.get`, `draft.save`, `draft.reset`, `version.publish`). One family of commands, but `expectedRevision` and every answer would mean the project's revision or a draft's depending on a field, and `draft.save` answers a `ProjectSummary`, which says nothing about a named draft.
- **One project per proposal** (copy the project). Works today, but versions, results and branches would no longer be one project's lineage, so a proposal could not be compared with its parent.
- **One draft per author, keyed by person.** Two proposals by one person are common (two ideas from one version), and an agent has no person of its own.
