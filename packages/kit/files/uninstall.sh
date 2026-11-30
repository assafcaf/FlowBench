#!/usr/bin/env bash
# Undress a repository: remove what install.sh put there, from the lock it wrote.
#
#   bash uninstall.sh [<target repo>] [--apply] [--force] [--json]
#
# Files you edited are kept (with --force: copied to <path>.bak, then removed); your own
# settings entries, CLAUDE.md text and .gitignore / .gitattributes lines are never touched.
# Without --apply it only prints the plan.
set -u
self="${BASH_SOURCE[0]:-$0}"
# Git Bash run as `bash C:\path\install.sh` keeps the backslashes, which dirname does not split on
case "$self" in *\\*) self="$(printf '%s' "$self" | tr '\\' '/')" ;; esac
here="$(cd "$(dirname "$self")" && pwd)"
# node on Windows wants C:/..., not Git Bash's /c/...
if command -v cygpath >/dev/null 2>&1; then here="$(cygpath -m "$here")"; fi
command -v node >/dev/null 2>&1 || { echo "uninstall.sh: node 20 or newer is needed (https://nodejs.org). Install it and run this again." >&2; exit 2; }
major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)"
case "$major" in ''|*[!0-9]*) major=0 ;; esac
[ "$major" -ge 20 ] || { echo "uninstall.sh: node 20 or newer is needed; this is node $(node --version 2>/dev/null)." >&2; exit 2; }
exec node "$here/bin/dress.mjs" undress "$@"
