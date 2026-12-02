---
id: S41
title: Clearing the browser's storage loses nothing, including an unsaved draft
area: deployment, storage
found: code reading of main 0eec731 (2026-12-02)
severity: High (deployment readiness)
old_engine: fails (the draft and the version list are kept in localStorage)
workflow: any project with an open draft
repo: any
needs: one browser; its developer tools or settings to clear site data
---

## Steps a person takes

1. Open a project, start a draft, and change two blocks, without saving a version.
2. Close the tab and clear all site data for the app (localStorage, IndexedDB, cookies other than the sign-in).
3. Open the app again (and sign in, once there is sign-in).

## What should happen

- Every project and saved version is there.
- The draft is there with both changes, or the app says plainly that drafts are kept on the server only after an autosave, and the autosave had happened.
- Preferences may reset. Nothing else changes.

## How to check

- The draft's content from the API after clearing equals its content before.
