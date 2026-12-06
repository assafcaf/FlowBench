# ADR-0053: Menus, popovers and dialogs use the browser's top layer; stacking has one scale

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decided by:** the tech-lead thread, in assaf's name (2026-12-06), after authoring #14.

## Context

The canvas ⋯ menu opened under the Problems drawer. Each overlay sets its own `z-index`, so any two can collide; the fix raised the toolbar while its menu is open (a plaster).

## Decision

- Menus, popovers and tooltips use the HTML Popover API; dialogs use `<dialog>` opened as modal. Both render in the browser's top layer, above everything, in the order they opened.
- What still needs stacking inside the page (the canvas, its chrome, drawers) uses a small token scale; a lint rule refuses a number in `z-index`.
- The toolbar-raise code is removed.

## Consequences

- No overlay can open under another, whatever new panel is added.

## How it is built

- `apps/web/src/ui/layer.tsx` holds the two primitives. `Popover` is `popover="manual"`: an `auto` popover closes every other `auto` popover that is not its ancestor, and `showModal()` closes them all, so a tooltip or a toast would close the menu under it. Dismissal is one rule instead: a press outside the topmost dismissible layer (and outside its anchor and the layers above it), or Escape, closes it. `place()` puts a popover beside its anchor, flips it to the other side when only that side has room, and keeps it in the window. `Modal` is a `<dialog>` opened with `showModal()`: the page under it is inert and focus returns where it was when it closes.
- The scale is seven tokens in `ui/tokens.css` (`--z-lift`, `--z-label`, `--z-control`, `--z-bar`, `--z-drawer`, `--z-panel`, `--z-pane`).
- `check:standard overlays` enforces it in the gate (rule D7): a z-index that is not a token, a literal `zIndex` in code, an element with role menu, dialog, alertdialog or tooltip that is not a `Popover`, `Modal` or `<dialog>`, and `aria-modal`.
- `tests/ui/overlays.test.ts` opens the canvas menus, the Keys card and the quick-add over the Problems drawer and the inspector, a second overlay over a first, and checks that each is in the top layer and is what the browser hits.

## Alternatives considered

- **One z-index scale only**: orders what we know today; a new overlay must still pick the right step.
- **Portals into one overlay root**: works, but re-implements what the top layer gives.
