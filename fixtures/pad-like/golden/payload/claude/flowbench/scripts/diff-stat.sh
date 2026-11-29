#!/usr/bin/env bash
set -euo pipefail
out="${1:?usage: diff-stat <summary path>}"
mkdir -p "$(dirname "$out")"
{
  echo "# Summary"
  echo
  git diff --stat main...HEAD
} >"$out"
