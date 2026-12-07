# ADR-0055: Readers accept a newer minor version of a contract; a major mismatch is named, never a parse error

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decided by:** the tech-lead thread, in assaf's name (2026-12-06), after every Run on assaf's Docker app failed with "its answer to GET /v1/engine/agent breaks gateway/1.4: Unrecognized key: signIn".
- **Amends:** ADR-0003 (services talk through versioned contracts) and ADR-0012 (stored events evolve only by adding): this applies the same rule to answers between services.

## Context

The engine added a field (`signIn`) in a minor version. The web container's server, still running older code, parsed the engine's answer strictly and refused it, so no run could start until someone restarted it by hand. Two flaws meet here:

- Readers reject unknown fields in another service's answer. Then every additive change breaks every older reader, which is what a minor version promises not to do. Services can always skew: in dev mode, while an image is replaced, and in any rolling deploy on a server.
- The dev watch restarts the engine, the Gateway and the Assistant on a package change, but not the web container's server-side code.

## Decision

1. **Commands are strict and answers are tolerant.** A service refuses unknown fields in what it is asked to do (a misspelt field must not be ignored). A client reading another service's answer, event or stream ignores fields it does not know, within the same major version. One helper in `packages/contracts` builds both readers from one schema, so no contract chooses on its own.
   - **Must-understand fields** (amended 2026-12-06, tech lead, with ADR-0049 amendment 1). A field whose value changes what the whole record means, such as a run folder's layout, is marked with `mustUnderstand()`. A reader that meets a value it does not know refuses the record in plain words ("This run was started by a newer engine (layout 4): update FlowBench.") and never reads past it. A new value of such a field is a minor change: older readers fail loudly by design, the way a certificate's critical extensions do. The contract check counts it as additive. A new optional field would not do here: an older reader would drop it and read the record wrongly.
2. **Additive changes bump the minor; anything else bumps the major.** That means a new optional field, a new event type that readers may skip, or a new endpoint. Additive depends on direction (tech-lead ruling, 2026-12-06): an answer may add fields and send less; a command, which a service reads strictly, may accept more (a field it no longer requires, a new optional field, a new value or option), never less. A version constant opened to a `sameMajor` pattern that still matches it is additive. A check in `check:standard` compares each contract with main and fails when a change that is not additive keeps the same major.
3. **Every service names its contracts and versions** in `/readyz`. A client compares majors when it first connects and on every reconnect. A mismatch is reported in plain words naming both sides and the fix ("The web app speaks engine-api 1, the engine speaks 2: restart the web container"), on the screen that needed the answer and in the readiness report (ADR-0046).
4. **Dev watch covers every process.** The web container's server-side code restarts on a package change, like the other services. An update (`git pull` plus watch, or `docker:up`) restarts every FlowBench process that imports changed code.
5. **The deployment shape is a versioned contract too** (tech-lead ruling, 2026-12-06, after QA on assaf's PC: a running `compose up --watch` rebuilt images on a package change but kept its original compose setup, so the Gateway lost `/repos` and the Run dialog quietly lost "New repository…"; and `docker:dev` did not build, so a merge never reached the containers).
   - `DEPLOYMENT_VERSION` (`packages/service-node/src/deployment.ts`) is bumped by any change to compose*.yaml or .env*.example; `check:standard deployment` (rule A9) fails otherwise. compose.yaml passes the same number to every service as `FLOWBENCH_DEPLOYMENT`.
   - Each service checks it first thing, before its configuration is read. On a mismatch it serves only the refusal: `/livez` answers, `/readyz` is not ready with the reason, every other request gets 503 with the same plain words ("FlowBench was updated but started with its old setup: run npm run docker:dev (or docker:up) again."), and the web app shows that sentence as its page. The Gateway's readiness passes a service's own reason on, so the Settings readiness row shows it.
   - Each image carries the commit it was built from (`io.flowbench.commit` label, `FLOWBENCH_COMMIT`), and each service names it in `/readyz` as `build`. The Gateway's readiness names a service whose image was built from another commit than its own.
   - `docker:dev` and `docker:up` always build (the cache keeps an unchanged image cheap), and say first when the running FlowBench has an older setup or older images: "The running images were built from …; this checkout is …: rebuilding them." Dev watch also rebuilds on a change to the Dockerfile or docker/.
   - Amendment 1 (tech-lead ruling, 2026-12-06, after PC QA phase 7: every service refused as designed, but FlowBench stayed down until someone restarted it):
     - **The person runs one thing.** `npm run update` pulls (fast-forward only), builds, starts and prunes. When `docker:dev` runs, it leaves the rest to it.
     - **`docker:dev` supervises itself.** It watches the setup (compose files, `.env`, `docker/tools.env`, `DEPLOYMENT_VERSION`) and, when it changed, starts the stack again from the checkout, saying so in its log. The images' sources (`package.json`, the lockfile, the `Dockerfile`, `docker/`) count too: docker:dev rebuilds them itself, reading the commit at each rebuild for the label (QA P8-5). **An update never interrupts a working run:** before it restarts, docker:dev asks the engine's own `/readyz` for `working` (the steps with work in flight) and waits, saying so, until it is 0; a turn cut off mid-way would halt its step. Runs waiting on a person survive the restart (the engine gives its leases back and takes them again).
     - **`/readyz` names the code apart from the image.** `image` is the commit the image was built from (`build` keeps it for older readers); `code` is the commit of the code the process runs. In dev mode `docker:dev` writes the checkout's commit into a synced file (`FLOWBENCH_CODE_FILE`), so `code` moves ahead of `image` between rebuilds ("code X (image Y, dev sync)"). The Gateway compares `code`.
6. **A client explains a refusal from its reason, never from the HTTP status** (tech-lead ruling, 2026-12-06, PC QA finding P7-1: during a deployment mismatch the web door said "The Gateway refused the access token (503). Issue a new one", the wrong cause and the wrong fix). A `ServiceError` may name its `reason` (`deployment`, `token`, `session`; `REASONS` in `packages/contracts`, gateway/1.10); a client acts on it or shows `message`. A body with no refusal in the contract's shape is named as such ("answered HTTP 502 with no reason"), with no cause guessed. `check:standard reasons` (rule A10) fails on a status compared with a 4xx or 5xx number.
7. **A version is worked out from change files, never typed** (tech-lead ruling, 2026-12-06: two PRs that each bumped gateway to 1.8 collided, and the second merger renumbered by hand). A PR that changes a contract adds one file, `packages/contracts/changes/<contract>/<major>/<what-changed>.md`, with one line on what it adds. The minor is the number of change files of the highest major (`major.md`, which opens a major and says what breaks, does not count). Two PRs that each add a file touch no common line and merge cleanly; main then speaks both minors. That folder is the contract's history, so the contract files carry no version comments.
   - `packages/contracts/versions.mjs` writes `src/versions.gen.ts` (not committed). Every script that reads the contracts from source runs it first, the images run it at build time (`docker/build.mjs`), and `docker:dev` runs it again when a change file arrives, so a running service never works out its version from the tree it finds.
   - `check:standard contracts` (A8) asks for a new change file where it asked for a bump, and refuses a change file that main has and this tree lost (removed or renamed), so a version never goes down. `shapes.json` keeps the major only.
   - Contracts first: the deployment version, ADR numbers and assumption ids keep their numbers until this has shown it works.

## Consequences

- An engine that adds a field never stops an older web app again.
- A test runs each client against an answer that has an extra field, and each service against a command that has an unknown field.
- An update that changes how FlowBench is set up never runs half-applied: a service under an older setup says to start again, and an image older than the checkout is rebuilt or named.
- An update is one command, and dev mode restarts itself, so a refusal for an older setup is rare and short.
- A refusal names its cause; a screen never tells the person to fix the wrong thing.

## Alternatives considered

- **Always restart everything together**: needed in dev, but impossible in a rolling deploy, and it hides the skew instead of tolerating it.
- **Tolerant everywhere**: a misspelt field in a command would be dropped silently.
