# FlowBench services as container images (ADR-0032, docs/docker.md). One Dockerfile, one target
# per process: gateway (with the Compiler, Registry and Library inside it, ADR-0004), engine (with
# its workers and their tools: git, bash, Python, the ACP agents), assistant, web. `keys` is the
# gateway image running the service-token job. Build one: docker build --target engine .
#
# Every image runs built JavaScript: each service's main bundled with the workspace packages it
# imports (docker/build.mjs → packages/stack/dist/<service>.mjs) and the web app built by Vite
# (apps/web/dist). No tsx, esbuild or Vite runs in a container (dev mode, compose.dev.yaml, does),
# and nothing is written outside /data/<service> and /tmp. Every image starts
# with docker/entrypoint.sh as root (ADR-0054): it works out the user (the owner of the repositories
# folder, or `node`), renumbers `node` to it, gives the image's volumes (FLOWBENCH_OWN) to it, trusts
# a mounted proxy certificate, and starts the service, which becomes that user itself, first thing.

# node 24.23.0 (the .nvmrc version), Debian bookworm slim, pinned by its multi-platform index digest
ARG NODE_IMAGE=node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
# the same node on full Debian bookworm (git, Python 3, OpenSSH included), for the images that run agents
ARG TOOLS_IMAGE=node:24.23.0-bookworm@sha256:cc20f01f0ea153efb1ec65804424f45637920784bba93874171d228c386fcb5f

FROM ${NODE_IMAGE} AS base
# every FlowBench image carries this label, so a rebuild's old, untagged images can be removed
# without touching any other project's (`npm run docker:prune`, docs/docker.md "Old images", ADR-0039)
LABEL io.flowbench.project="flowbench"
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false \
    HOME=/home/node
WORKDIR /app
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/flowbench-entrypoint
ENTRYPOINT ["/usr/local/bin/flowbench-entrypoint"]

# ── the sources and their dependencies, installed exactly from the lockfile, no install scripts
#    (.npmrc, ADR-0011). An optional build secret `ca` trusts a TLS-inspecting proxy's CA.
FROM base AS app
COPY --chown=node:node . .
RUN --mount=type=cache,target=/root/.npm \
    --mount=type=secret,id=ca,required=false \
    if [ -s /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca npm_config_cafile=/run/secrets/ca; fi; \
    npm ci && chown -R node:node node_modules
RUN node docker/build.mjs && chown -R node:node packages/stack/dist apps/web/dist

# ── what agents and scripts need on the machine (engine workers, the Assistant, the web app's
#    agent panel): git, bash, Python 3, OpenSSH, CA certificates. The full Debian node image has
#    them all, so this build installs no system package: every byte is pinned by the digest.
FROM ${TOOLS_IMAGE} AS tools
# every FlowBench image carries this label, so a rebuild's old, untagged images can be removed
# without touching any other project's (`npm run docker:prune`, docs/docker.md "Old images", ADR-0039)
LABEL io.flowbench.project="flowbench"
WORKDIR /app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false \
    HOME=/home/node
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/flowbench-entrypoint
ENTRYPOINT ["/usr/local/bin/flowbench-entrypoint"]
# repositories are bind-mounted from the host and owned by another uid; the container is the boundary
# a commit the Run dialog makes (the dress) needs an author; a repository's own user.name and
# user.email win over this system default (docs/docker.md)
RUN git config --system safe.directory '*' \
 && git config --system init.defaultBranch main \
 && git config --system user.name 'FlowBench' \
 && git config --system user.email 'flowbench@localhost'

# ── the ACP agents the engine runs besides Claude Code's (ADR-0043): Codex (codex-acp, which
#    carries Codex itself) and Pi (pi-acp and Pi), exactly from docker/agents/package-lock.json,
#    no install scripts (ADR-0011), into /opt/flowbench-agents. Only the engine image takes them.
FROM ${TOOLS_IMAGE} AS agents
LABEL io.flowbench.project="flowbench"
WORKDIR /opt/flowbench-agents
COPY docker/agents/package.json docker/agents/package-lock.json docker/agents/pi-approved ./
RUN --mount=type=cache,target=/root/.npm \
    --mount=type=secret,id=ca,required=false \
    if [ -s /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca npm_config_cafile=/run/secrets/ca; fi; \
    npm ci --ignore-scripts --omit=dev --no-audit --no-fund && chmod 755 pi-approved

# ── uv (its `uvx` starts Python tool servers, e.g. the Library's "Jira with an API token",
#    `uvx mcp-atlassian`): the official wheel from PyPI, pinned by version and sha256 per
#    architecture, its two programs taken out of it. Only the engine image takes them.
FROM ${TOOLS_IMAGE} AS uv
ARG TARGETARCH
ARG UV_VERSION=0.13.13
ARG UV_SHA256_AMD64=282acd989aab172885143c209d8ecf3b5cce1d38a8756f243567853039f26dde
ARG UV_SHA256_ARM64=7b692e532e5246ff64ebe32dbe02fa5e06f80ef4a24dae7a96b8da6abecf837d
WORKDIR /opt/uv
RUN --mount=type=secret,id=ca,required=false \
    set -eu; \
    if [ -s /run/secrets/ca ]; then export CURL_CA_BUNDLE=/run/secrets/ca; fi; \
    case "${TARGETARCH:-amd64}" in \
      amd64) url=https://files.pythonhosted.org/packages/98/42/8826fee580a06e9f8dff54ea832cd742f802f1d0e8e8472b3326b2b487ef/uv-${UV_VERSION}-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl; sum=$UV_SHA256_AMD64 ;; \
      arm64) url=https://files.pythonhosted.org/packages/17/0a/db9a78edac5ae72c12efb58c087d11897cbd18c36d1bf06093b92019cbf4/uv-${UV_VERSION}-py3-none-manylinux2014_aarch64.manylinux_2_17_aarch64.musllinux_1_1_aarch64.whl; sum=$UV_SHA256_ARM64 ;; \
      *) echo "no uv wheel pinned for ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl -fsSLo uv.whl "$url"; \
    echo "$sum  uv.whl" | sha256sum -c -; \
    python3 -I -m zipfile -e uv.whl wheel; \
    install -m 755 wheel/uv-${UV_VERSION}.data/scripts/uv wheel/uv-${UV_VERSION}.data/scripts/uvx /usr/local/bin/; \
    rm -rf uv.whl wheel; \
    /usr/local/bin/uv --version

# ── the Gateway: the only service people reach (ADR-0024). No git, no agents' tools.
FROM base AS gateway
COPY --from=app --chown=node:node /app /app
RUN mkdir -p /data/gateway /data/registry /data/library /data/web-token /data/keys \
 && chown -R node:node /data && chmod 700 /data/keys /data/web-token
USER root
ENV FLOWBENCH_OWN="/data/gateway /data/registry /data/library /data/web-token" \
    FLOWBENCH_GATEWAY_HOST=0.0.0.0 \
    FLOWBENCH_GATEWAY_PORT=7430 \
    FLOWBENCH_GATEWAY_DATA_DIR=/data/gateway \
    FLOWBENCH_REGISTRY_DATA_DIR=/data/registry \
    FLOWBENCH_LIBRARY_DATA_DIR=/data/library
EXPOSE 7430
HEALTHCHECK --interval=10s --timeout=5s --start-period=60s --retries=6 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:7430/livez').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# the commit this image was built from (ADR-0055): its label, and /readyz's `build`. Last, so a new
# commit rebuilds only these layers
ARG FLOWBENCH_COMMIT=unknown
LABEL io.flowbench.commit=$FLOWBENCH_COMMIT
ENV FLOWBENCH_COMMIT=$FLOWBENCH_COMMIT
CMD ["node", "packages/stack/dist/gateway.mjs"]

# ── the engine and its workers in one process (ADR-0032): agent turns, scripts, git.
FROM tools AS engine
COPY --from=app --chown=node:node /app /app
COPY --from=agents /opt/flowbench-agents /opt/flowbench-agents
COPY --from=uv /usr/local/bin/uv /usr/local/bin/uvx /usr/local/bin/
# the agents' own homes exist owned by node, so a named volume mounted there (their sign-ins) is node's
RUN mkdir -p /data/engine /data/keys /home/node/.codex /home/node/.pi && chown -R node:node /data /home/node/.codex /home/node/.pi && chmod 700 /data/keys
# starts as root and becomes the user before it opens anything (ADR-0040, ADR-0054): the change of
# user makes the process undumpable, so its environment (tool server tokens) is not readable by the
# agents and scripts it starts, which run as that user
USER root
ENV PATH=/app/node_modules/.bin:/opt/flowbench-agents/node_modules/.bin:$PATH \
    FLOWBENCH_OWN="/data/engine /home/node/.codex /home/node/.pi" \
    UV_CACHE_DIR=/tmp/uv-cache \
    UV_TOOL_DIR=/tmp/uv-tools \
    UV_PYTHON_PREFERENCE=only-system \
    UV_SYSTEM_CERTS=1 \
    FLOWBENCH_ENGINE_HOST=0.0.0.0 \
    FLOWBENCH_ENGINE_PORT=7431 \
    FLOWBENCH_ENGINE_DATA_DIR=/data/engine
EXPOSE 7431
HEALTHCHECK --interval=10s --timeout=5s --start-period=60s --retries=6 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:7431/livez').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# the commit this image was built from (ADR-0055): its label, and /readyz's `build`. Last, so a new
# commit rebuilds only these layers
ARG FLOWBENCH_COMMIT=unknown
LABEL io.flowbench.commit=$FLOWBENCH_COMMIT
ENV FLOWBENCH_COMMIT=$FLOWBENCH_COMMIT
CMD ["node", "packages/stack/dist/engine.mjs"]

# ── the Assistant: a person's conversations with an ACP agent.
FROM tools AS assistant
COPY --from=app --chown=node:node /app /app
RUN mkdir -p /data/assistant /data/keys && chown -R node:node /data && chmod 700 /data/keys
USER root
ENV PATH=/app/node_modules/.bin:$PATH \
    FLOWBENCH_OWN=/data/assistant \
    FLOWBENCH_ASSISTANT_HOST=0.0.0.0 \
    FLOWBENCH_ASSISTANT_PORT=7432 \
    FLOWBENCH_ASSISTANT_DATA_DIR=/data/assistant
EXPOSE 7432
HEALTHCHECK --interval=10s --timeout=5s --start-period=60s --retries=6 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:7432/livez').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# the commit this image was built from (ADR-0055): its label, and /readyz's `build`. Last, so a new
# commit rebuilds only these layers
ARG FLOWBENCH_COMMIT=unknown
LABEL io.flowbench.commit=$FLOWBENCH_COMMIT
ENV FLOWBENCH_COMMIT=$FLOWBENCH_COMMIT
CMD ["node", "packages/stack/dist/assistant.mjs"]

# ── the web app's server: the editor, the Run dialog, the door to the Gateway.
FROM tools AS web
COPY --from=app --chown=node:node /app /app
RUN mkdir -p /data/web /data/web-token /data/keys && chown -R node:node /data && chmod 700 /data/keys
USER root
ENV PATH=/app/node_modules/.bin:$PATH \
    FLOWBENCH_OWN=/data/web \
    FLOWBENCH_WEB_DIST=/app/apps/web/dist \
    FLOWBENCH_WEB_HOST=0.0.0.0 \
    FLOWBENCH_WEB_PORT=5173 \
    FLOWBENCH_VITE_CACHE_DIR=/data/web/vite-cache
EXPOSE 5173
HEALTHCHECK --interval=10s --timeout=5s --start-period=120s --retries=6 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:5173/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# the commit this image was built from (ADR-0055): its label, and /readyz's `build`. Last, so a new
# commit rebuilds only these layers
ARG FLOWBENCH_COMMIT=unknown
LABEL io.flowbench.commit=$FLOWBENCH_COMMIT
ENV FLOWBENCH_COMMIT=$FLOWBENCH_COMMIT
CMD ["node", "packages/stack/dist/web.mjs"]
