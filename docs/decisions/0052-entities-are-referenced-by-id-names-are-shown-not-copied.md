# ADR-0052: Entities are referenced by id; names and derived facts are shown, never copied

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decided by:** the tech-lead thread, in assaf's name (2026-12-06), after the authoring stress test and the QA setup findings.

## Context

Several bugs are one flaw, a value copied where it should be looked up:

- a block keeps a copy of its workflow's name, so a rename leaves it stale; the fix renames copies that still match (authoring #15, a plaster);
- a project's display name is also its id, so it is slugged (authoring #17), and two projects can carry the same name (QA #3);
- two new gates are both "Approve" (authoring #19);
- a gate's ports and their types are stored, so a type picked upstream had to be pushed through them by the editor (authoring #6), and one screen read the typed ports instead of the real ones (authoring #5).

## Decision

1. **A reference is an id.** A block that uses a workflow or an agent shows that entity's name. Its own name is an optional override, empty by default. A migration empties names equal to the referenced name; the rename-copies code is removed.
2. **A project has an id the system makes and a display name the person types**, free text. The Registry refuses a display name already used (case-insensitive) on create, rename and import, and suggests one ("ship 2").
3. **Default names are derived and unique in their workflow** ("Approve plan" from what the gate decides on); the validator warns on two blocks with the same visible name, since runs show names.
4. **Derived facts are computed, not stored.** A block's ports and their types come from one function in core (`portsOf`), from the block and its inputs. Every screen and every check reads it. The editor stores only what the person chose.

## Consequences

- Renames, type changes and new gates need no follow-up edits.
- The editor's type-propagation code of authoring #6 is replaced by the derivation; its tests stay as tests of `portsOf`.

## Alternatives considered

- **Keep copies and sync them on every edit**: the stress test found the sync missing in three places; it will be missing in the next one.
