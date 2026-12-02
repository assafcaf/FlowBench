---
id: S45
title: The app works when it is served from a different machine than the browser and the repos
area: deployment
found: deployment requirement (assaf, 2026-12-02); code reading of main 0eec731
severity: High (deployment readiness)
old_engine: fails by design
workflow: workflows/mini.json and workflows/feature-lab-v8.json
repo: a repo the server can reach (cloned by the server, or given by URL)
needs: the server on one host (a container or VM), the browser on another; no shared disk
---

## Why it fails today

The old engine assumes one personal machine:
- run records live in the user's repo (`.work/runs/`);
- agent transcripts are read from `~/.claude/projects`;
- readable folders come from `FLOWBENCH_READ_DIRS`;
- paths are absolute local paths;
- git works in the person's own checkout;
- there are no users or sign-in.

## Steps a person takes

1. Open the app from another machine.
2. Add a repo the way a hosted service would (by URL or upload), not by a local path.
3. Run mini and feature-lab, answer gates, open files and diffs.

## What should happen

- Everything works through the app alone: no local paths are shown or needed, and files and diffs come through the API.
- Data lives in the server's own stores, not in the repo's working folders.
- Each request is tied to a signed-in user, and one user's runs and projects are not visible to another.
- Settings come from configuration (environment or secrets), not from the developer's home folder.

## How to check

- Run the server in a container with no host folders mounted except its own data volume.
- Repeat S01, S09 and S33 from a browser on another machine.
- Grep the UI for absolute paths such as `D:\` or `/home/`. There must be none.
