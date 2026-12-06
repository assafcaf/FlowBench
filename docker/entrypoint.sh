#!/bin/sh
# FlowBench's one entrypoint, for every image (ADR-0054 item 1). It runs first, as root, and does
# only root work, then starts the service still as root, naming who to become: every service drops
# to that user itself, first thing (FLOWBENCH_RUN_AS, ADR-0040), so what it starts cannot read its
# environment. Plain `docker compose up` and `npm run docker:up` start the same way.
#
#   1. Who: the keys job works it out once from the repositories folder (mounted read-only there)
#      and writes it to the keys volume; every other container reads it. A folder owned by a
#      real user gives its uid:gid. A root-owned folder means the image's default user: Docker
#      Desktop (Windows, macOS) shows every bind mount as root's, and an empty root-owned folder on
#      Linux was made by Docker and is given to the default user. Never root.
#   2. The image's user (node) is renumbered to that uid:gid, so HOME and the name stay; the
#      container's own volumes (FLOWBENCH_OWN) are given to it when their owner differs.
#   3. A mounted proxy certificate (FLOWBENCH_PROXY_CA) joins the system trust store, and
#      SSL_CERT_FILE, NODE_EXTRA_CA_CERTS and GIT_SSL_CAINFO name it, so git, Node and the agents
#      all trust it.
#
# `flowbench-entrypoint identity <folder>` prints the decision for a folder ("uid:gid why").
set -eu

DEFAULT_USER=node
REPOS=${FLOWBENCH_REPOS_MOUNT:-/repos}
KEYS=${FLOWBENCH_KEYS_MOUNT:-/data/keys}
RUN_AS_FILE="$KEYS/run-as"
CA=${FLOWBENCH_CA_MOUNT:-/etc/flowbench/proxy-ca.pem}

say() { printf '{"at":"%s","level":"%s","what":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" >&2; }

# identity <folder>: "uid:gid why", the user every container runs as
identity() {
  du=$(id -u "$DEFAULT_USER") dg=$(id -g "$DEFAULT_USER")
  if [ ! -d "$1" ]; then
    echo "$du:$dg no repositories folder is mounted, so the image's user"
    return
  fi
  owner=$(stat -c '%u:%g' "$1")
  case $owner in
    0:*)
      if [ -z "$(ls -A "$1" 2>/dev/null)" ]; then
        echo "$du:$dg the repositories folder is empty and root's: Docker made it, so it goes to the image's user"
      else
        echo "$du:$dg the repositories folder looks root's (Docker Desktop shows every folder so), so the image's user"
      fi
      ;;
    *) echo "$owner the owner of the repositories folder" ;;
  esac
}

if [ "${1:-}" = identity ]; then
  identity "${2:?name the folder}"
  exit 0
fi

# started as a user already (`user:` in compose, a dev override): no root work to do; the service
# says what that leaves readable
if [ "$(id -u)" != 0 ]; then exec "$@"; fi

# 1. who
if [ "${FLOWBENCH_ENTRY_KEYS:-}" = 1 ]; then
  line=$(identity "$REPOS")
  mkdir -p "$KEYS"
  printf '%s\n' "$line" > "$RUN_AS_FILE.new"
  chmod 644 "$RUN_AS_FILE.new"
  mv "$RUN_AS_FILE.new" "$RUN_AS_FILE"
elif [ -s "$RUN_AS_FILE" ]; then
  line=$(head -n 1 "$RUN_AS_FILE")
else
  # no keys volume (one container on its own): the same rule, here
  line=$(identity "$REPOS")
fi
ids=${line%% *}
why=${line#* }
uid=${ids%%:*}
gid=${ids#*:}
case "$uid:$gid" in
  *[!0-9:]* | :* | *: | 0:*)
    say error "The identity $ids is not uid:gid of a user other than root. Run docker compose up again; if it stays, remove the keys volume."
    exit 78
    ;;
esac

# 2. the image's user becomes that uid:gid; the container's own volumes are given to it
# (groupmod moves the user's primary group with it; usermod gives its home's files to the new uid)
if [ "$(id -g "$DEFAULT_USER")" != "$gid" ]; then groupmod -o -g "$gid" "$DEFAULT_USER"; fi
if [ "$(id -u "$DEFAULT_USER")" != "$uid" ]; then usermod -o -u "$uid" "$DEFAULT_USER" > /dev/null; fi
for d in ${FLOWBENCH_OWN:-}; do
  if [ -d "$d" ] && [ "$(stat -c '%u:%g' "$d")" != "$uid:$gid" ]; then chown -R "$uid:$gid" "$d"; fi
done
# an empty folder Docker made as root is given to the user, where this container may write it
if [ -d "$REPOS" ] && [ "$(stat -c '%u' "$REPOS")" = 0 ] && [ -z "$(ls -A "$REPOS" 2>/dev/null)" ]; then
  chown "$uid:$gid" "$REPOS" 2> /dev/null || true
fi

# a folder this container writes that the user may not (a root-owned one on Linux): said at start,
# with the fix, instead of a run failing later (the user is never root)
if [ -d "$REPOS" ] && ! grep -qs " $REPOS [^ ]* ro[, ]" /proc/mounts && command -v setpriv > /dev/null 2>&1 \
  && ! setpriv --reuid="$uid" --regid="$gid" --clear-groups test -w "$REPOS"; then
  say warn "User $uid:$gid may not write in the repositories folder, so runs can't either. On this machine: sudo chown -R $uid:$gid <the folder FLOWBENCH_REPOS_DIR names>, or chown it to your own user and run docker compose up again."
fi

# 3. a proxy's certificate, trusted by everything in the container
if [ -s "$CA" ]; then
  if command -v update-ca-certificates > /dev/null 2>&1; then
    mkdir -p /usr/local/share/ca-certificates
    cp "$CA" /usr/local/share/ca-certificates/flowbench-proxy.crt
    update-ca-certificates > /dev/null 2>&1
    bundle=/etc/ssl/certs/ca-certificates.crt
  else
    bundle=/etc/flowbench/ca-bundle.pem
    mkdir -p /etc/flowbench
    { if [ -s /etc/ssl/certs/ca-certificates.crt ]; then cat /etc/ssl/certs/ca-certificates.crt; fi; cat "$CA"; } > "$bundle"
  fi
  export SSL_CERT_FILE="$bundle" GIT_SSL_CAINFO="$bundle" NODE_EXTRA_CA_CERTS="$CA"
  say info "Trusts the proxy certificate in $bundle."
fi

export FLOWBENCH_RUN_AS="$uid:$gid" FLOWBENCH_RUN_AS_WHY="$why"
say info "Runs as $uid:$gid: $why."
exec "$@"
