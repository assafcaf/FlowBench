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
| `zod` | `4.6.7` | contracts, checks | Proves every input at the boundary (R4) and gives the static type from the same schema, so the check and the type can't drift. The MCP SDK in the older packages uses zod too, so the repo has one validator. | **valibot** (smaller bundle, same idea, smaller ecosystem). **ajv with JSON Schema** (fast and standard, but types come from code generation, a second source). **TypeBox** (JSON Schema first; types follow; fewer refinements). | MIT | Current major |
| `better-sqlite3` | `13.2.0` | engine-node (the engine's log on one machine, W14) | A synchronous, transactional SQLite binding with prebuilt binaries for Linux, macOS and Windows on our Node lines, so `npm ci --ignore-scripts` needs no compiler (W21). One append is one transaction (ADR-0010, assaf 2026-12-02). | **node:sqlite**: experimental on Node 22 and a release candidate on newer lines, not stable in any release. **sqlite3** (async, callback API, builds from source more often). **A JSON-lines file**: no transactions, so a torn append could not be refused. | MIT | Current major |
| `typescript` | `5.9.3` | checks (reads imports with the TypeScript scanner), and the root compiler | The compiler that enforces R1. The checks use its own scanner to read imports, so they never guess with a regular expression. | **TypeScript 6.0.3**: a transition release; we move to it in its own PR with its deprecations reviewed. **TypeScript 7.0.2** (the native compiler): typescript-eslint 8.74.0 supports TypeScript below 6.1, so R2 would break. Review when typescript-eslint supports 7. | Apache-2.0 | Review when typescript-eslint supports TypeScript 7 |

## Tools that enforce the standard (root devDependencies)

| Package | Version | Used by | Why | Alternatives considered | Licence | Supported until |
|---|---|---|---|---|---|---|
| `eslint` | `10.16.0` | `npm run lint` | Runs R2. ESLint 9 is no longer supported (npm marks 9.39.5 deprecated), so the gate moved to 10 in the same PR as this register. ESLint 10's recommended set added `no-useless-assignment`, which found six dead stores in older code; they are fixed. | **Biome** and **oxlint**: fast, but not every type-aware rule R2 needs (`no-floating-promises`, `switch-exhaustiveness-check`, the `strictTypeChecked` set) is available in both. | MIT | Current major |
| `@eslint/js` | `10.0.1` | `eslint.config.js` | ESLint's recommended rules, the same major as ESLint. | None: it is ESLint's own package. | MIT | With ESLint 10 |
| `@types/better-sqlite3` | `9.6.0` | engine-node | The types of better-sqlite3, which ships none, so R1 holds at the log store's boundary. | **Writing our own declarations**: a second source to keep in step with the library. | MIT | With better-sqlite3 |
| `typescript-eslint` | `8.74.0` | `eslint.config.js` | Type-aware rules for R2, R3 and R6 (`strictTypeChecked`, `no-non-null-assertion`, `no-floating-promises`, `switch-exhaustiveness-check`). Supports ESLint 8, 9 and 10, and TypeScript up to below 6.1. | None that runs these rules with full type information. | MIT | Current major |
| `vitest` | `5.1.2` | `npm test`, coverage | Runs TypeScript tests as ES modules with no build step, one project per package, with coverage thresholds that fail the run (R9). | **node:test**: built in, but no TypeScript transform of its own on every syntax we use, and its coverage thresholds are newer. **Jest**: ES module support is still experimental. | MIT | Current major |
| `@vitest/coverage-v8` | `5.1.2` | coverage (R9) | Coverage from V8's own counters, so the code under test is not rewritten. Its version must equal vitest's (its peer dependency is exact). | **@vitest/coverage-istanbul**: instruments the code, which is slower and changes what runs. | MIT | With vitest 5 |
| `@types/node` | `24.19.4` | typecheck | Node's types for the 24 line, the minimum. An API added after 24.11.0 still typechecks, so CI runs the gate on 24.11.0 itself to catch it. | **@types/node 26**: would let code use APIs Node 24 does not have. | MIT | With Node 24 |
| `tsx` | `4.23.15` | `npm run check:standard`, scripts | Runs a TypeScript entry point directly, so the checks run from source with no build. | **Node's own type stripping**: not chosen until we verify that it is stable on the minimum Node and handles every syntax the checks use. Review item. | MIT | Current major |

## Decided, not pinned yet

These are decided but no package in this tree pins them yet, so they have no row in the tables above. The package that adds them adds the row.

| Choice | Decision | Pinned by |
|---|---|---|
| The engine's local log store library | better-sqlite3 13.2.0, exact (ADR-0010, assaf 2026-12-02). Not node:sqlite: it is experimental on Node 22 and a release candidate on newer lines, not stable in any release. | `packages/engine-node` (piece P3) |

## Older packages

`apps/web`, `packages/cli`, `core`, `kit`, `mcp`, `schema` and `studio` are not under the standard yet, so their dependencies still use ranges and have no rows here. Each one joins when it moves behind a contract, and its rows are added then.
