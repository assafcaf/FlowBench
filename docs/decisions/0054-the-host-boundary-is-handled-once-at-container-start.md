# ADR-0054: The host boundary is handled once, when a container starts, and the engine keeps its own clones

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decided by:** the tech-lead thread, in assaf's name (2026-12-06), after the install stress test and the QA setup on Windows.
- **Amends:** ADR-0022 (the run checkout was a worktree of the person's clone) and ADR-0040 (the engine drops to a fixed user).

## Context

Each difference between the host and the container was fixed where it showed, often only on one start path:

- Docker makes a missing repositories folder as root and the containers can't write it; fixed only for `npm run docker:up` (install #2);
- a proxy's certificate is trusted only by Node; git and Codex still refuse it (install #4);
- file modes and line endings on a Windows mount look like changes (install #6); git over the mount is slow (QA #6);
- a worktree's `.git` points at a Windows path the container can't follow (QA #1);
- the app shows the container's `/repos`, not the person's folder (QA #5).

## Decision

1. **One entrypoint for every image** runs first, as root, then drops privileges:
   - the identity is worked out once, by the one-shot keys job (which mounts the repositories folder read-only), and written to the keys volume; every container reads it, so all run as one uid:gid. A Linux folder owned by a real user gives its uid:gid. A root-owned folder means "keep the default user": on Docker Desktop (Windows, macOS) bind mounts always look root-owned, and an empty root-owned folder on Linux was made by Docker and is given to the default user. Never root. Plain `docker compose up` works the same as `npm run docker:up`;
   - the image's own user is renumbered to that identity (so HOME and names stay), and each container gives its own writable volumes to it only when their top folder's owner differs;
   - the entrypoint does root work only and starts the service still as root, naming the identity; every service drops to it in its own process (one shared `dropTo`), first thing. A process that changes user itself is not dumpable, so its agents cannot read its environment (ADR-0040); a drop by a wrapper before `exec` would lose that. The start log names the identity and why;
   - if a proxy certificate is mounted, it is added to the system trust store and named in `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS` and `GIT_SSL_CAINFO`, so every program trusts it, Node or not. The build keeps its build secret for npm;
   - the host's folder path is passed as a display label; the UI never shows a container path.
2. **The engine keeps its own clone of each repository in its volume** and fetches from the person's repository when a run starts; run checkouts and worktrees are made from it. Mode bits, line endings and mount speed no longer reach a run; the run's branch is pushed back as ADR-0048 says. This is also how an engine on a server will work, with a remote instead of a folder.
3. **The repository scan tells states apart**: a git repository, a plain folder, or a `.git` file that points outside the folder (a worktree or submodule): "can't run here".
4. **The quick start in the README is the script** the fresh-install test runs, so the docs fail CI when they drift (install #5).

## Consequences

- Fixes that lived in `docker:up` move to the entrypoint; `docker:up` keeps only its friendly checks.
- One fetch per run start; the engine's clones take disk in its volume and are pruned with old runs.

## Alternatives considered

- **`user:` in compose from a variable**: needs the person to set it, and breaks the images' own folders.
- **Keep worktrees on the person's clone**: every mount problem stays in every run.
