# ADR-0044: Repositories are added from the app, into one repositories folder every service reads live

- **Status:** Accepted
- **Date:** 2026-12-04
- **Decided by:** assaf asked for it (2026-12-04: "Add repos from the app: today a repo has to be placed in the repos folder by hand"); the design was settled by the coordinator on his standing delegation. Accepted by the tech lead on assaf's delegation of 2026-12-06 (FLOW-108, 2026-12-08).
- **Amended by:** ADR-0048 (a run never writes the person's repository: the launcher no longer makes dress commits there, so the first alternative's "already writes" no longer holds). FLOW-76 (2026-12-08): the Run dialog's list answers with no git and asks each folder's git on its own (`docs/runs-repos.md`).
- **Amends:** ADR-0033 ("nothing is uploaded, downloaded or unpacked"). Cloning a public https address is now allowed; uploading or unpacking an archive still is not.

## Context

In containers (ADR-0032) a repository becomes usable only by hand: clone it into `FLOWBENCH_REPOS_DIR`, add its name to `FLOWBENCH_ENGINE_REPOS` in `.env`, and run `docker compose up -d` again, because the engine and the web app's server read that map once, at start. The Run dialog can say how, but cannot do it: its own "Add a folder…" opens a folder picker on the server's machine, which no one sees in a container (ADR-0033).

## Decision

- **One repositories folder.** `FLOWBENCH_ENGINE_REPOS_ROOT` (engine) and `FLOWBENCH_REPOS_ROOT` (web app's server) name it; compose sets both to `/repos`. Every git repository directly in it is a repository by its folder's name (`[A-Za-z0-9_][A-Za-z0-9._-]{0,99}`, no device names). It is read each time it is needed (a run's start, its place, the Run dialog's list), never cached, so nothing restarts when it changes. Names in `FLOWBENCH_ENGINE_REPOS` stay and win. The lookup is one function, `@flowbench/service-node` `repoFolder` / `reposWith`, shared by the engine and the web app's server.
- **The folder is the store.** Nothing records which repositories exist; the folder holds them, on the volume or bind mount the operator chose. No browser storage, no database to keep in step with the disk.
- **Adding from the Run dialog** goes through the Gateway like the rest of the dialog (gateway/1.4, GW16), with a launch grant per request:
  - **New repository:** a name; `<name>` is made with git on main, a README and a first commit.
  - **Clone a repository:** a public `https://` address with no name or password in it, and a folder name (default: the address's last part without `.git`). `git clone` runs in the background with prompts off (one that asks to sign in fails at once), into a hidden `.cloning-<name>` that no list shows, and is renamed to `<name>` only once whole. The list carries clones under way and failed ones, in plain words, until a failure is dismissed; the dialog reads it again while one is under way.
- The browser names only a folder name inside the repositories folder and the address; never a path. The repositories folder is the operator's choice, so this cannot widen where runs write beyond it (design-2 §1.4).
- Where no repositories folder is set (`npm run app`, the dev server), nothing changes: the computer's folder picker and `FLOWBENCH_READ_DIRS`.

## Consequences

- In containers, a repository is added in the app and runs at once: no `.env` edit, no restart. One put in the folder by hand shows up the next time the dialog opens.
- Private repositories are not cloned: the web container holds no git credentials. They are put in the folder by hand, as before.
- A clone fetches outside content into the folder runs work in. That content is what a run would work on anyway; nothing in it runs at clone time (git copies no hooks, and submodules are not fetched).
- An archive upload is still not offered.

## Alternatives considered

- **A Repos service with its own database:** it would record what the folder already says, and its records could drift from the disk. The studio (the launcher) already writes to these repositories (dress commits); a later Repos service takes the same routes and grants (ADR-0033), and the page does not change.
- **Keep `FLOWBENCH_ENGINE_REPOS` and have the app write `.env`:** the containers would still need a restart, and the app would edit the operator's configuration.
- **Upload a zip or a folder:** out of scope (it unpacks outside content); not needed once clone works for public repositories and the folder works for the rest.
