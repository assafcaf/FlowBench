# Stack register

Every dependency of a package under the engineering standard, and every tool the root uses to enforce it, has one row here. A row says what the dependency is pinned at, why we use it, and what else we considered. `npm run check:standard` fails when a pinned dependency has no row, when a row's version differs from the pin, or when a row names something nothing pins (rule TS2 of `docs/engineering-standard.md`).

To add or upgrade a dependency:
1. Pin the exact version (TS1).
2. Add or change its row here, in the same PR, with the reason and the alternatives.
3. Read its changelog between the old and new version, and say in the PR what changed for us.

Facts below were checked on 2026-12-02 against npm, nodejs.org and endoflife.date.

## Runtime

| Package | Version | Used by | Why | Alternatives considered | Licence | Supported until |
|---|---|---|---|---|---|---|
| `node` | `24.11.0` | every package | The minimum Node (ADR-0009). 24.11.0 is the first LTS release of the 24 line ("Krypton"). CI also runs the gate on 26.14.0, the newest LTS ("Lithium"), so the next move is tested before we make it. `.nvmrc` pins the release developers use (24.23.0, the newest 24 release). | **Node 22** (security fixes end 2027-04-30, five months away). **Node 26 only** (fixes until 2029-04-30, but the newest line is the least proven by the libraries we depend on). **Bun or Deno**: not chosen, because the workers depend on Node's child process and file APIs and on the ACP agent packages, which target Node. | MIT | 2028-04-30 (security fixes for 24) |

## Shipped dependencies

| Package | Version | Used by | Why | Alternatives considered | Licence | Supported until |
|---|---|---|---|---|---|---|
| `zod` | `4.6.7` | contracts, checks, registry, compiler, schema (the workflow file's shape, rule S0), engine-node, engine-server, gateway | Proves every input at the boundary (R4) and gives the static type from the same schema, so the check and the type can't drift. The MCP SDK in the older packages uses zod too, so the repo has one validator. | **valibot** (smaller bundle, same idea, smaller ecosystem). **ajv with JSON Schema** (fast and standard, but types come from code generation, a second source). **TypeBox** (JSON Schema first; types follow; fewer refinements). | MIT | Current major |
| `@agentclientprotocol/sdk` | `2.12.0` | agent-acp | The Agent Client Protocol client the engine reaches every agent through (harness-agnostic: Claude Code, Codex, Gemini CLI and Pi all speak it). The same version the studio uses today, so the engine and the app speak one protocol revision. It has no install script. | **Each agent's own SDK** (Claude Agent SDK, Codex SDK): one integration per agent, and the engine would know agents by name. **Our own JSON-RPC client**: the protocol is versioned and still growing (steering, session resume); keeping up would be our work. | Apache-2.0 | Current major |
| `better-sqlite3` | `13.2.0` | engine-node (`SqliteLogStore`), engine-server (`CommandStore`, its idempotency keys), gateway (`GatewayStore`: tokens, sessions, who started each run), registry (`SqliteRegistryStore`) | The engine's local log store (ADR-0010, assaf 2026-12-02): synchronous, all-or-nothing transactions, mature. It ships prebuilt binaries in its package, so no install script runs (ADR-0011). | **node:sqlite**: no native addon, but experimental on Node 22 and only a release candidate on newer lines; the PR to mark it stable (nodejs/node#67654) is open. **Postgres from the start**: every local run and test would need a server; it stays the server store behind the same contract. | MIT | Current major |
| `@noble/hashes` | `2.4.0` | core (`sha256Hex`: file, tree and source hashes) | A synchronous SHA-256 that runs the same in Node and the browser with no I/O, so the compiler stays pure (R7) and the web app hashes exactly what the CLI and the services hash. Audited, no dependencies. | **node:crypto**: Node only, and core may use no built-in (it runs in the browser too). **Web Crypto** (`crypto.subtle.digest`): asynchronous only, so every compile would become async for one hash. **js-sha256**: smaller, not audited. | MIT | Current major |
| `node-diff3` | `4.0.0` | core (the three-way merge of a file the person edited since the last dress) | A three-way merge of text by lines, pure and with no dependencies, so a dress plan merges a person's edits with a new harness with no version-control tool and no I/O. | **The merge-file command of a version-control tool**: the reference merge, but it needs a process and files, and core does no I/O. **diff-match-patch**: two-way patches only; a three-way merge would be built on top by us. | MIT | Current major |
| `yaml` | `2.9.1` | core (YAML front matter of the agent and skill files it emits) | Writes YAML 1.2 with control over quoting and line folding, so emitted front matter is the same bytes every time (the golden harnesses pin it). No dependencies. | **js-yaml**: YAML 1.1 by default, and less control over how a string is quoted. **Hand-written YAML**: a few lines shorter, but quoting every string correctly is the hard part. | ISC | Current major |
| `typescript` | `5.9.3` | checks (reads imports with the TypeScript scanner), and the root compiler | The compiler that enforces R1. The checks use its own scanner to read imports, so they never guess with a regular expression. | **TypeScript 6.0.3**: a transition release; we move to it in its own PR with its deprecations reviewed. **TypeScript 7.0.2** (the native compiler): typescript-eslint 8.74.0 supports TypeScript below 6.1, so R2 would break. Review when typescript-eslint supports 7. | Apache-2.0 | Review when typescript-eslint supports TypeScript 7 |

## Tools that enforce the standard (root devDependencies)

| Package | Version | Used by | Why | Alternatives considered | Licence | Supported until |
|---|---|---|---|---|---|---|
| `eslint` | `10.16.0` | `npm run lint` | Runs R2. ESLint 9 is no longer supported (npm marks 9.39.5 deprecated), so the gate moved to 10 in the same PR as this register. ESLint 10's recommended set added `no-useless-assignment`, which found six dead stores in older code; they are fixed. | **Biome** and **oxlint**: fast, but not every type-aware rule R2 needs (`no-floating-promises`, `switch-exhaustiveness-check`, the `strictTypeChecked` set) is available in both. | MIT | Current major |
| `@eslint/js` | `10.0.1` | `eslint.config.js` | ESLint's recommended rules, the same major as ESLint. | None: it is ESLint's own package. | MIT | With ESLint 10 |
| `typescript-eslint` | `8.74.0` | `eslint.config.js` | Type-aware rules for R2, R3 and R6 (`strictTypeChecked`, `no-non-null-assertion`, `no-floating-promises`, `switch-exhaustiveness-check`). Supports ESLint 8, 9 and 10, and TypeScript up to below 6.1. | None that runs these rules with full type information. | MIT | Current major |
| `vitest` | `5.1.2` | `npm test`, coverage | Runs TypeScript tests as ES modules with no build step, one project per package, with coverage thresholds that fail the run (R9). | **node:test**: built in, but no TypeScript transform of its own on every syntax we use, and its coverage thresholds are newer. **Jest**: ES module support is still experimental. | MIT | Current major |
| `@vitest/coverage-v8` | `5.1.2` | coverage (R9) | Coverage from V8's own counters, so the code under test is not rewritten. Its version must equal vitest's (its peer dependency is exact). | **@vitest/coverage-istanbul**: instruments the code, which is slower and changes what runs. | MIT | With vitest 5 |
| `@types/better-sqlite3` | `9.6.0` | typecheck | better-sqlite3's types. Kept in the root, like `@types/node`, because a standard package declares only what its shipped code imports (A2). | None: better-sqlite3 ships no types of its own. | MIT | With better-sqlite3 |
| `@types/node` | `24.19.4` | typecheck | Node's types for the 24 line, the minimum. An API added after 24.11.0 still typechecks, so CI runs the gate on 24.11.0 itself to catch it. | **@types/node 26**: would let code use APIs Node 24 does not have. | MIT | With Node 24 |
| `@flowbench/engine-server` | `0.1.0` | gateway tests | The Gateway's tests run a real engine service in the same process, so what the Gateway passes on (commands, refusals, events, streams) is proven against the engine itself, not a copy of its answers. A workspace package, never published. | **A stand-in engine**: kept only for the answers a real engine never gives (broken JSON, a wrong token), so a stand-in cannot drift from the engine on the rest. | Ours | With the workspace |
| `tsx` | `4.23.15` | `npm run check:standard`, scripts | Runs a TypeScript entry point directly, so the checks run from source with no build. | **Node's own type stripping**: not chosen until we verify that it is stable on the minimum Node and handles every syntax the checks use. Review item. | MIT | Current major |

## Older packages

`apps/web`, `packages/cli`, `kit`, `mcp` and `studio` are not under the standard yet, so their dependencies still use ranges and have no rows here. Each one joins when it moves behind a contract, and its rows are added then.
