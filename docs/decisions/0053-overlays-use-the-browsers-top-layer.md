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

## Alternatives considered

- **One z-index scale only**: orders what we know today; a new overlay must still pick the right step.
- **Portals into one overlay root**: works, but re-implements what the top layer gives.
