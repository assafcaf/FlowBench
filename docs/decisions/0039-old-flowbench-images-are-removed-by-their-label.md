# ADR-0039: Old FlowBench images are removed by their label, and only theirs

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** asked by assaf (2026-12-03: "make sure that each new version will not create a new image without deleting the old one"); the design is proposed here for the independent reviewer on his standing delegation (2026-12-02). It meets the core principles: platform-owned (the repository builds the label and runs the cleanup), generic (any machine, any compose project name), and it touches nothing outside FlowBench's own untagged images. Accepted by the tech lead on assaf's delegation of 2026-12-06 (FLOW-108, 2026-12-08): the label is set in every root stage of the Dockerfile and `docker:prune`, `docker:up` and `docker:dev` run the filtered prune as written.

## Context

A rebuild moves a tag such as `flowbench/engine:local` to the new image and leaves the old one
untagged ("dangling"). Docker never removes it by itself. On assaf's PC the dev stack
(`docker compose -f compose.yaml -f compose.dev.yaml up --watch`) rebuilds on every lockfile change,
and 19 untagged images (about 2.5 GB) piled up in one day. The same happens with
`docker compose up --build` after each update.

The machine runs other projects' containers too, so the cleanup must never touch their images,
containers, volumes or build cache. `docker image prune` alone (or `docker system prune`) removes
every project's untagged images; untagged images have no name to tell them apart.

## Decision

- **Every FlowBench image carries one label**, `io.flowbench.project=flowbench`, set in the
  Dockerfile's two root stages (`base` for the Gateway, `tools` for the engine, the Assistant and the
  web app), so every image built from it has it, whatever builds it (compose, `docker build`, CI).
- **The cleanup is `docker image prune --force --filter label=io.flowbench.project=flowbench`**:
  Docker's own command, which removes only untagged images, never one a container (running or
  stopped) still uses, and here only images with FlowBench's label.
- **The repository runs it** (`packages/stack/src/docker-images-main.ts`, needing only Node and the
  docker CLI on the machine; Node runs the TypeScript file directly):
  - `npm run docker:prune` removes them once;
  - `npm run docker:up` is `docker compose up -d --build --wait`, then the prune;
  - `npm run docker:dev` is the dev mode (`up --watch`) that also follows `docker events` for
    FlowBench container starts (containers carry their image's labels) and prunes 15 s after the
    first one, by which time compose has recreated the services the rebuild replaced.
- **Images built before the label** are found once with `npm run docker:prune -- --unlabelled`:
  untagged images whose configuration sets a `FLOWBENCH_` variable (every target sets one) and has
  no FlowBench label. Each is removed with `docker image rm` without force, so one in use is kept.

## Consequences

- A rebuild leaves at most the images the running containers still use; the next prune (or the
  next start in dev mode) removes them once those containers are replaced.
- Adding the label changes the first layer's cache key: the first build after this change rebuilds
  every layer once.
- The build cache (`docker builder prune`) is not touched: BuildKit cannot filter it by project, and
  it is what makes the next rebuild fast. Docker Desktop bounds it itself.
- A machine started with plain `docker compose up --watch` still piles images up until a
  `docker:prune`; `docs/docker.md` names `docker:dev` and `docker:up` as the way to start.

## Alternatives considered

- **`docker image prune -f` or `docker system prune`**: removes other projects' images (and with
  `system`, their networks and stopped containers).
- **Prune from inside the stack** (a compose service with the Docker socket): gives a container
  root on the host to delete images; the host-side command needs nothing new.
- **Filter on compose's own labels**: compose labels containers, not the images it builds, and a
  project name can change (`COMPOSE_PROJECT_NAME`); the image label is set where the image is made.
- **Unique tags per build** (`FLOWBENCH_TAG=<commit>`): the old images stay tagged, so even Docker's
  prune keeps them; cleaning them needs a list of tags to keep.
