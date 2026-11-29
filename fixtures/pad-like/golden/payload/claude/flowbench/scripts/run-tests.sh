#!/usr/bin/env bash
set -euo pipefail
report="${1:?usage: run-tests <report path>}"
mkdir -p "$(dirname "$report")"
cmd="$(bash .claude/flowbench/bin/fb.sh config test_command)"
if bash -c "$cmd" >"$report" 2>&1; then
  exit 0
fi
exit 1
