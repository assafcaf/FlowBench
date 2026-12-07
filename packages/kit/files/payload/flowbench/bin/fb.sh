#!/usr/bin/env bash
# fb.sh: where a FlowBench run calls its engine. The engine is not part of this repository: it
# belongs to the FlowBench app (docs/engine.md), which writes the engine it runs with to
# .work/engine/fb.sh (git-ignored) of the run checkout and of every worktree it works in, before
# every turn; `flowbench run` does the same in the main checkout for a run started in a terminal.
# This file only finds that engine, by where it sits itself and never by the environment, and
# hands the call on, with this harness folder, so it never changes with the engine.
FB_SELF="${BASH_SOURCE[0]:-$0}"
# Git Bash run as `bash C:\path\fb.sh` keeps the backslashes, which dirname does not split on
case "$FB_SELF" in *\\*) FB_SELF="$(printf '%s' "$FB_SELF" | tr '\\' '/')" ;; esac
FB_DIR="$(cd "$(dirname "$FB_SELF")/.." && pwd)"   # <checkout>/.flowbench
FB_TOP="$(cd "$FB_DIR/.." && pwd)"                 # <checkout>

# The engine of the folder this harness is in (an engine run puts one in each), else the main
# checkout's: the parent of the common .git dir, so every worktree of a terminal run finds one.
FB_MAIN="$FB_TOP"
if [ ! -f "$FB_TOP/.work/engine/fb.sh" ]; then
  if common="$(cd "$FB_TOP" && git rev-parse --git-common-dir 2>/dev/null)" && [ -n "$common" ]; then
    case "$common" in /*|[A-Za-z]:*) ;; *) common="$FB_TOP/$common" ;; esac
    if common="$(cd "$common" 2>/dev/null && pwd)" && [ "$(basename "$common")" = ".git" ]; then FB_MAIN="$(dirname "$common")"; fi
  fi
fi

FB_ENGINE="$FB_MAIN/.work/engine/fb.sh"
if [ ! -f "$FB_ENGINE" ]; then
  printf 'fb.sh: the FlowBench run engine is not in place (%s). Start the run from the FlowBench app, or in a terminal with: flowbench run %s <command>\n' "$FB_ENGINE" "$FB_MAIN" >&2
  exit 2
fi
FLOWBENCH_HARNESS="$FB_DIR" exec "${BASH:-bash}" "$FB_ENGINE" "$@"
