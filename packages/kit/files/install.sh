#!/usr/bin/env bash
# Dress a repository with this harness.
#
#   bash install.sh [<target repo>] [--apply] [--force] [--allow-dirty] [--no-git] [--set name=value]... [--json]
#
# Without --apply it only prints the plan (CREATE, UPDATE, MERGE, CONFLICT ... and a summary).
# With --apply it writes the files, then the lock (.claude/flowbench.lock.json) last.
# Needs node 20 or newer; the plan and the writes are done by bin/dress.mjs.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
command -v node >/dev/null 2>&1 || { echo "install.sh: node 20 or newer is needed (https://nodejs.org). Install it and run this again." >&2; exit 2; }
major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)"
case "$major" in ''|*[!0-9]*) major=0 ;; esac
[ "$major" -ge 20 ] || { echo "install.sh: node 20 or newer is needed; this is node $(node --version 2>/dev/null)." >&2; exit 2; }
exec node "$here/bin/dress.mjs" dress "$@"
