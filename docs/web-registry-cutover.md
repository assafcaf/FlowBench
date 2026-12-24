# The web app on the Registry

The web app no longer keeps projects, drafts or versions in the browser. The Registry keeps them (`docs/registry-spec.md`), and the browser reaches it only through the Gateway's door, `POST /__flowbench/gateway/v1/registry`.

- **Client:** `apps/web/src/registry/client.ts`. It sends `{type, v: 1, body}` with the headers `content-type: application/json` and `flowbench-client: web`. A command also sends an `idempotency-key` header, a fresh UUID for each new request. The Gateway fills in the envelope's id, time, actor and key. Every answer is checked against `RegistryAnswers[type]` before the app reads it.
- **The app's side:** `apps/web/src/store/projects.ts` (`bootRegistry`, `syncRegistry`, the project actions).
- **The one-time import:** `apps/web/src/registry/legacy.ts` (`legacyPlan` is pure; `importLegacy` sends the requests).
- **Tests:** `apps/web/test/registry/` run against the real `@flowbench/registry` in the same process. The e2e tests in `tests/e2e/web.test.ts` serve the door with an in-process Registry (`registryDoor` in `tests/e2e/helpers.ts`).

## What moved where

| Before (this browser's localStorage) | Now (the Registry) |
|---|---|
| `flowbench.projects.v1`: the project list and the open project | `project.list`. Which project this browser opened last stays in the browser as a convenience (`flowbench.openProject`). |
| `flowbench.project.<id>.v1`: the projects that were not open | `catalog.list`: each project's newest version, shown on its card |
| `flowbench.doc.v1`: the saved project | The newest version (`version.list` + `version.get`) |
| `flowbench.draft.v1`: the open draft, autosaved | The project's one shared draft: `draft.get`, and `draft.save` with `expectedRevision`, 300 ms after the last change |
| `flowbench.history.<id>.v1`: the newest 50 versions | `version.list` / `version.get`, every version kept |
| Save version | `version.publish`, with the note `changeSummary` gives. If the harness name changed, `project.rename` follows. |
| Discard draft | `draft.reset` to the version the draft started from, on its branch (ADR-0065) |
| Protect a part from agents (Project settings) | `project.protect` with the whole list; its own change, not part of the draft (ADR-0066) |
| Open an earlier version as a draft | `draft.reset` to that version first (so the version it makes names it as its parent, ADR-0065), then the app saves its document, with the harness version after the newest's, as the draft |
| Branch from here (Versions page) | `draft.reset` to that version with a new `branch`, then as Open as draft |
| Proposals (Versions page, ADR-0067) | `proposal.list` above the versions; a proposal's page reads `proposal.get` and draws it against the version it started from. **Publish as vN** is `proposal.publish` with the project's revision too, **Close** is `proposal.close`. The draft is not touched by either. `ProposalOpened`, `ProposalSaved` and `ProposalClosed` (and a `VersionPublished` that names a proposal) read the list again, nothing else. |
| Propose from here (Versions page), Edit on a proposal's page (ADR-0067) | `proposal.open` from that version (a version behind its branch's newest starts a new branch of the proposal's name), then the editor works in the proposal: the version chip says "Proposal <name>", autosave is `proposal.save` with the proposal's revision, the primary reads "Publish proposal" and is `proposal.publish` (a refusal keeps the editor in the proposal), and "Back to the draft" saves what is unsaved into the proposal and shows the project's draft again. The draft is never touched meanwhile. Not opened while the project's draft is open. A change the Assistant makes to the draft is not shown over a proposal. |
| New project, Import .json, Open the example | `project.create` (v1 is the document) |
| Delete a project | `project.delete`. The Registry retires the project, and its id is never used again. |
| `PUT /__flowbench/claude/catalog` from the browser | Removed. MCP and Find read `catalog.list` from the Registry. |

How the editor maps onto the Registry:

- **No draft open.** The editor shows the version the draft started from (`basedOn`): the newest, unless a person opened an earlier one (ADR-0065). If the shared draft differs from that version only in where blocks sit, the editor shows the draft, still with no draft open, which is how it worked before. The version chip names that version, and its branch when it is not `main`.
- **Draft open.** The shared draft differs from the version it started from. On load it opens as the draft, with that version as its base.
- **Empty Registry.** The first project is the PAD-like example, as `p1`.

## The one-time import

When the app first loads, it checks this browser's old keys. If they hold projects, it imports each one with `project.import`:

1. **Versions.** Each version keeps its number, time and note, oldest first. A project with no history imports what its slot holds as v1, "Starting point", timed at its last change.
2. **Draft.** The draft is the open draft of the project that was open. For any other project, the draft is its saved file.
3. **Idempotency key.** The key is `import-<id>-<hash of the import body>`. If the same data is imported a second time (a restored profile, or a tab that was closing), the Registry answers with its first answer and does nothing new.
4. **Removing old keys.** The app removes a project's keys only after the Registry has confirmed that project. If some projects were not imported, the old project list is rewritten to name only those, so the next load tries exactly them again.
5. **Taken ids.** If a project's id is already taken in the Registry, the app reports it and keeps that project in this browser. It never overwrites the Registry's project.
6. **Ids the Registry refuses.** A project whose id the Registry does not accept is reported and kept in this browser.
7. **The untouched sample.** A fresh browser made a sample project and nobody changed it. That sample is not imported, and its keys are removed.

After the import, a toast says what was imported, or names each project that stayed in this browser and why.

## When something fails

| What happens | What the person sees | What is kept |
|---|---|---|
| The Registry can't be reached at load | A plain message where the app would be, with **Try again**. The app does not fall back to localStorage. | Nothing is removed from the browser. |
| An autosave is refused as `conflict` (another tab, person or the assistant changed the draft) | The app reads the project again, shows the newest draft, and a toast says the last change was not saved | The Registry's draft. The app never overwrites it. |
| Another tab, person or the assistant saves, publishes, renames, creates or deletes while this tab is open (FLOW-120) | The live stream's `registry` topic tells the tab: the project list is read again, and the open project too when its revision moved on. With no unsaved edit the tab shows it (an open draft takes it as one undo step); with one, a toast says it changed elsewhere, with **Reload**. The tab's own saves are not news. | The person's unsaved edit, until Reload or the next save (which the Registry refuses as stale). Proven by `apps/web/test/registry/follow.test.ts`. |
| A result is recorded or withdrawn elsewhere, against a version of a project this tab knows (ADR-0064, FLOW-167) | `ResultRecorded` and `ResultWithdrawn` carry the project's revision unmoved, so nothing of the design is read again: only that project's results already shown are read again (`resultsChanged`), and a version's page shows them at once. A tab opened before this change reads them as an unknown type: it reads the list and the open project again, until it reloads. | Nothing. Proven by `apps/web/test/registry/follow.test.ts`. |
| An autosave, Save version or Discard draft can't reach the Registry | A toast says it was not saved, with **Try again** | The editor keeps the change. The next change also tries again. |
| Another refusal (`refused`, `invalid`, …) | A toast with the Registry's own words | Nothing changed in the Registry |
| A link names a project this tab has not heard of yet (made elsewhere a moment ago, its `registry` event not here yet or never, FLOW-121) | The link is not refused from the list in memory: `listed` reads the list once (joining a read already out) and the link opens the project when it is there. While the read is out the hash stays as asked. A project the read list lacks: a toast says it is not here and the hash becomes the open project's. A list that cannot be read: a toast says so with its reason and **Try again**; the hash stays as asked (Back and reload keep the link). If the person moved on meanwhile, nothing happens. An old run link into such a project does the same read. | Nothing: one list read per such link (WEB25). Proven by `apps/web/test/registry/follow.test.ts` and `tests/ui/elsewhere.test.ts`. |
| An answer that does not fit the contract | The request fails as `unavailable`: "answered in a shape this app does not read" | Nothing is used |
| Switching project, creating or deleting fails | A toast; the open project stays open | — |

## What the browser still keeps

These are per-browser conveniences (`apps/web/src/storage.ts`), never anything that must last:

- Theme, rail, layout widths, the assistant panel's open and wide state, model picks, and the talk panel's width.
- The last compile, and the last dress of each project.
- The project this browser opened last (`flowbench.openProject`).
- The chat mirror (`flowbench.chat.<harness>`, `apps/web/src/claude/saved.ts` and `chat.ts`). It is left as it is for now; the Assistant service will take it later.
