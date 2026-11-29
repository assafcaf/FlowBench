#!/usr/bin/env bash
set -euo pipefail
out="${1:?usage: diff-stat <summary path>}"
mkdir -p "$(dirname "$out")"
base="$(bash .claude/flowbench/bin/fb.sh default-branch)"
{
  echo "# Summary"
  echo
  git diff --stat "$base...HEAD"
} >"$out"
