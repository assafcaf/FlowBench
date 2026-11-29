#!/usr/bin/env bash
set -euo pipefail
# A hook passes the agent's working folder as FLOWBENCH_CWD; fb.sh script runs where it is called.
dir="${FLOWBENCH_CWD:-$PWD}"
top="$(git -C "$dir" rev-parse --show-toplevel)"
default="$(bash "$top/.claude/flowbench/bin/fb.sh" default-branch)"
branch="$(git -C "$dir" rev-parse --abbrev-ref HEAD)"
if [ "$branch" = "$default" ]; then
  echo "on the default branch $default: work on the run's branch; never switch branches" >&2
  exit 1
fi
