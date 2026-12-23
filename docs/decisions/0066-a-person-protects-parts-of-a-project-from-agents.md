# ADR-0066: A person protects parts of a project from agents

- **Status:** Accepted
- **Date:** 2026-12-23
- **Decided by:** the coordinator on assaf's delegation of 2026-12-02, after an independent reviewer agent briefed as tech lead approved it with changes, which are applied here (FLOW-169, 2026-12-23).
- **Builds on:**
  - ADR-0013: the Registry keeps projects, one shared draft each, with optimistic revisions.
  - ADR-0030: an agent's workflow tools edit the draft through the Gateway, with the person's grant for the conversation (GW13).
  - ADR-0052: Library entities are named once per collection; workflows and steps have ids.
  - ADR-0055: answers are read tolerantly, commands strictly; a new optional field is additive.

## Context

People let agents improve a harness: the Assistant, or an agent in a loop that proposes its own next version. Some parts must stay as the person wrote them while the rest changes. Examples: the rules every version must keep, the agent that judges the others, or a gate. Today nothing stops an agent's workflow tools from editing any part of the draft. The person finds out at review, if at all.

How leading products do it:

| Product | Pattern taken | Anti-pattern avoided |
|---|---|---|
| GitHub CODEOWNERS and protected branches | Paths a change may not touch without a named owner; the check runs where the change lands, not in the editor | A rule kept in the same file the change can edit |
| Terraform `prevent_destroy`, Kubernetes admission webhooks | The platform refuses a change to a marked resource, naming it, whoever sent it | Silently dropping the forbidden part of a change |
| Claude Code permissions (deny rules) | A deny list the agent cannot edit, enforced outside the model | Asking the agent to respect a list it can rewrite |

## Decision

1. **A project keeps a list of protected parts, beside its draft, not in the workflow document.** The list is not in the document because an agent that may edit the document could otherwise remove the mark, and because protecting something does not change the harness, so it must not change the pin. A part is one of:
   - **a Library entity,** by collection and name: any collection the document's `library` holds (agents, skills, rules, artifact types, scripts, plugins, and any later one). Its provenance (`library.from`) is not part of it, because the compiler ignores it.
   - **a workflow,** by id: its name, description, steps and connections, but not its layout.
   - **a step,** by workflow id and step id, with every connection into or out of it (loops included), so an agent cannot route around a protected gate.
   - **a parameter,** by name (`params`), because a parameter such as a test command decides what a check runs.
   A part the document does not hold, under a collection that is missing or empty, is "absent" either way.
2. **What points at a protected part stays pointed at it.** A step whose `agent` or `script` names a protected entity, or whose `workflow` names a protected workflow, keeps that reference: removing the step or repointing it counts as touching the part. A new step may use a protected part: that adds a use and changes nothing in the part. While a workflow or step is protected, the document's `root` stays as it is. Otherwise protecting the judge would be worthless, because an agent could point the judging step at a new agent.
3. **A person sets the list.** `project.protect` names the whole list and the revision it read. Like any change, it raises the revision, with a `ProjectProtected` event that carries the list. Protecting a part the draft does not hold yet is allowed, so a part can be reserved before it exists. The answer names those parts so a typo shows. `ProjectSummary` and `Draft` answer the list.
4. **A save that must keep protected parts may not change them, and the Registry checks it inside the write.**
   - `draft.save` takes an optional `keep: "protected"`. With it, the Registry compares each protected part between the draft as it stands and the document being saved. It compares both in the current format (N7), after the revision check, in the save's transaction.
   - A part that was added, removed, renamed or changed refuses the whole save as `refused`, with the reason `protected-part`. The refusal names each part and says that a person can change it. Nothing is dropped or merged.
   - A retried key gets its kept answer, as for every command (ADR-0013).
   - The Registry does not know who is an agent. It knows only that this save must keep protected parts.
5. **The Gateway decides when a save must keep them.** It adds `keep: "protected"` to every `draft.save` sent with a grant: the workflow tools (GW13). A person's own session is that person, so the list never limits it.
   - Grants still reach only `draft.get` and `draft.save`, so an agent can neither change the list nor publish.
   - A test fails if a grant ever reaches another call, so a later grant call cannot reopen the hole unnoticed.
   - An older Registry refuses the unknown field. That fails closed, which is right for a floor.
6. **Agents can see the list.** The workflow tools read it with the draft. `describe` lists the protected parts, so an agent plans around them. A refused save becomes a tool error that names the parts and says to keep them as they are and describe again.
7. **Bounds (G23).** A project protects at most 200 parts. A collection key is at most 64 characters; a name or id at most 200.
8. **Contract: registry/1, additive.**
   - New: one command (`project.protect`) and one event (`ProjectProtected`).
   - New optional fields: `keep` on `draft.save`, and `protected` on `ProjectSummary` and `Draft`.
   - New reason (`protected-part`).
9. **The web app** shows the list in Project settings, where a person adds a part or removes one. Parts are picked from the project's entities, workflows, steps and parameters, never typed. A part the draft no longer holds, or holds differently from the version it started from (ADR-0065), is marked, because protecting it keeps what the draft holds now.

## Consequences

- Any FlowBench user can let agents change a harness while the parts they name stay as written.
- The floor is the draft's protected parts as they stand. When a person changes one, that becomes the floor, and the agent must keep it. Protecting a part keeps what the draft holds at that moment, an agent's earlier edit included. The settings screen shows that.
- The ask says "save or publish through the agent workflow tools". It is met because grants cannot publish. A tool run with a person's own token, such as a script or Claude Code outside FlowBench, is that person and is not limited. Giving outside agents a grant of their own is a follow-up ticket.
- A save that touches one protected part fails as a whole. The agent must leave the part as it found it and save again.
- A protected skill or rule is kept as written, but an unprotected agent may stop using it. To pin that use, protect the agent too.
- Protection is per project and not versioned. Changing the list does not change any version.
- Only the references in item 2 are kept. Another step's `doneWhen` judge or `peers` may still be changed by an agent. To keep a step that judges, protect that step too.
- `project.import` does not carry the list. A project exported and imported again starts with nothing protected.
- A Registry reads its kept list tolerantly: after a rollback from a newer Registry, a part of a kind it does not know is left out.

## Alternatives considered

- **Mark parts inside the workflow document.** Versioned with the harness, but an agent could edit the mark, and the pin would change when nothing in the harness did.
- **Tell the Registry who is an agent,** with a new "via a grant" field on every request. The envelope (`Actor`) is shared by every service, and a new field there breaks older Registries. A `keep` field on one command says what the save must keep, not who sent it.
- **Compare in the Gateway** (read the draft, compare, then forward the save). It keeps the Registry unchanged, but a retried save that already landed would be answered `conflict` instead of its kept answer, the Gateway cannot compare in the current format, and every agent save would read the draft twice.
- **Check only at publish.** Agents cannot publish today. A floor checked only at publish would let an agent's draft quietly undo a rule, and a person would have to notice it at review.
- **Path globs over the JSON** (like CODEOWNERS). Very flexible, but a path names a position, not an entity. It breaks when the document is reordered, and a person cannot pick one from the screen.
