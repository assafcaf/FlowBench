# Working in the repo

## Set up

- Node **24.11 or newer** ([ADR-0009](../decisions/0009-node-24-lts-is-the-minimum.md)). Run `npm ci` in each checkout or worktree. Never symlink `node_modules`.
- Dependencies run no install scripts (`.npmrc`, [ADR-0011](../decisions/0011-no-dependency-runs-an-install-script.md)).
- If the kit is stale after `npm ci`, run `npm run build -w @flowbench/kit`.

## Check

| Command | What it proves | When |
|---|---|---|
| `npm run check:standard` | Architecture boundaries, ADR numbering, contract versions, stack register, deployment | Every change, first (fast) |
| `npm run typecheck` | Types, including `apps/web/test` (vitest alone doesn't type-check) | Every code change |
| `npm test` / `npm run coverage` | Unit and contract tests; coverage per package | Every code change |
| `npm run golden` | Compiled output is unchanged | Compiler or core changes (`golden:update`, then review the diff) |
| `npm run test:services`, `npm run e2e`, `npm run ui` | Services against their contracts; real runs on a mock ACP agent | Service, engine or web changes |
| `npm run gate` | All of the above, about 8 minutes | Before every PR |

- The gate and `npm run ui` rewrite tracked screenshots. Restore them with `git checkout -- '*.png'` unless your change is visual.
- Never run `npx prettier`. Formatting comes from the lint config.
- Docker tests (`npm run docker:smoke` and friends) need a Docker daemon. Behind a TLS proxy, set `FLOWBENCH_PROXY_CA`. Clear the build cache with `docker builder prune -af` when the disk fills.

## Change safely

- **A contract change** is one change file: `packages/contracts/changes/<contract>/<major>/<slug>.md`. Then run `npm run contracts:shapes`. Never edit a version number. Readers must still accept every earlier minor.
- **A new ADR or assumption** takes the next free number from main right before you merge. If someone merged first, renumber. A new ADR starts Proposed. Only the owner, or the tech lead in his name, accepts it, so never mark your own Approved.
- **A new dependency** needs a row in `docs/stack.md` with an exact pin.
- **A deployment change** (compose, images, a new service) bumps the deployment version. The running app goes read-only until it updates.
- **Windows** is a first-class target: paths, line endings, file modes, named pipes and process exit all differ there. CI runs on Windows too.

## Finish

- Open the PR with the template: `**Jira:** FLOW-n`, why, what, how it was checked.
- A PR that implements an ADR waits for the tech lead's review. Otherwise it merges on green.
- Move the ticket. Add the PR link to its description. File follow-ups as tickets.
