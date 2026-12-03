#!/usr/bin/env bash
# The run kit: what a dressed harness's `.flowbench/bin/fb.sh` hands its calls to in a run of the
# FlowBench engine (ADR-0033). The engine puts this file in its run checkout at
# `.work/engine/fb.sh`, and gives every script and agent of the run FLOWBENCH_ROOT (that checkout)
# and FLOWBENCH_RUN (the run id). The entry point passes FLOWBENCH_HARNESS (the caller's
# `.flowbench` folder).
#
# The engine runs the workflow itself, so this kit answers only what a step's own code may ask of
# its run (docs/fb-sh-contract.md, "In an engine run"):
#
#   config <name>          the repository's value from .flowbench/config.env
#   default-branch         the repository's default branch
#   path <run> <relpath>   where a run file is: <checkout>/.work/runs/<run>/<relpath>
#   put <run> <relpath>    write stdin to that run file → PUT <relpath>
#
# Anything else is refused (exit 2), naming why: the engine does it, never this file. Nothing here
# guesses: a missing value or a path outside the run is an error that says so.
set -u

die() { printf 'fb.sh: %s\n' "$*" >&2; exit 2; }

slashes() { case "$1" in *\\*) printf '%s' "$1" | tr '\\' '/' ;; *) printf '%s' "$1" ;; esac; }

[ -n "${FLOWBENCH_ROOT:-}" ] || die "FLOWBENCH_ROOT is not set: the FlowBench engine sets it for every step of a run."
[ -n "${FLOWBENCH_RUN:-}" ] || die "FLOWBENCH_RUN is not set: the FlowBench engine sets it for every step of a run."
ROOT="$(slashes "$FLOWBENCH_ROOT")"
RUN="$FLOWBENCH_RUN"
HARNESS="$(slashes "${FLOWBENCH_HARNESS:-$ROOT/.flowbench}")"
unset FLOWBENCH_HARNESS # for this call only: what a step starts finds its own harness
RUNS="$ROOT/.work/runs"

# env_value <file> <name>: the last `name=value` line (quotes taken off); fails when there is none.
env_value() {
  [ -f "$1" ] || return 1
  awk -v k="$2" '
    { sub(/\r$/, "") }
    /^[ \t]*#/ { next }
    index($0, k "=") == 1 { v = substr($0, length(k) + 2); found = 1 }
    END {
      if (!found) exit 1
      if (v ~ /^".*"$/ || v ~ /^\047.*\047$/) v = substr(v, 2, length(v) - 2)
      print v
    }' "$1"
}

# run_rel <run> <relpath>: the path inside this run's files; dies on another run or an unsafe path.
run_rel() {
  [ "$1" = "$RUN" ] || die "\"$1\" is not this run ($RUN): a step reaches only its own run's files."
  local r="$2"
  case "$r" in ''|/*|[A-Za-z]:*|*\\*) die "\"$2\" is not a path inside the run folder: give a relative path like spec.md or notes/x.md." ;; esac
  r="${r#./}"
  case "$r" in ".work/runs/$1/"*) r="${r#".work/runs/$1/"}" ;; esac
  case "/$r/" in */../*|*/./*|*//*) die "\"$2\" is not a path inside the run folder (no \"..\")." ;; esac
  [ -n "$r" ] || die "\"$2\" names no file."
  printf '%s\n' "$r"
}

cmd_config() {
  [ $# -eq 1 ] || die "usage: fb.sh config <name>"
  local f="$HARNESS/config.env"
  [ -f "$f" ] || die "No config file at .flowbench/config.env. Dress the repo again to create it."
  env_value "$f" "$1" || die "\"$1\" is not set in .flowbench/config.env. Add a line: $1=<value>"
}

# origin/HEAD, else main or master when it exists, else config.env FLOWBENCH_DEFAULT_BRANCH.
cmd_default_branch() {
  [ $# -eq 0 ] || die "usage: fb.sh default-branch"
  local b c
  b="$(git -C "$ROOT" symbolic-ref --quiet refs/remotes/origin/HEAD 2>/dev/null)"
  if [ -n "$b" ]; then printf '%s\n' "${b#refs/remotes/origin/}"; return 0; fi
  for c in main master; do
    if git -C "$ROOT" show-ref --verify --quiet "refs/heads/$c"; then printf '%s\n' "$c"; return 0; fi
  done
  b="$(env_value "$HARNESS/config.env" FLOWBENCH_DEFAULT_BRANCH 2>/dev/null)"
  if [ -n "$b" ]; then printf '%s\n' "$b"; return 0; fi
  printf 'fb.sh: cannot tell the default branch: no origin/HEAD, no main or master. Add a line FLOWBENCH_DEFAULT_BRANCH=<name> to .flowbench/config.env.\n' >&2
  exit 1
}

cmd_path() {
  [ $# -eq 2 ] || die "usage: fb.sh path <run> <relpath>"
  local rel
  rel="$(run_rel "$1" "$2")" || exit 2
  printf '%s\n' "$RUNS/$1/$rel"
}

cmd_put() {
  [ $# -eq 2 ] || die "usage: fb.sh put <run> <relpath> < file"
  local rel file
  rel="$(run_rel "$1" "$2")" || exit 2
  file="$RUNS/$1/$rel"
  mkdir -p "$(dirname "$file")" || die "Cannot make the folder for $rel."
  if cat >"$file.tmp.$$" && mv -f "$file.tmp.$$" "$file"; then printf 'PUT %s\n' "$rel"
  else rm -f "$file.tmp.$$"; die "Cannot write $rel."
  fi
}

[ $# -ge 1 ] || die "usage: fb.sh config|default-branch|path|put …"
c="$1"
shift
case "$c" in
  config) cmd_config "$@" ;;
  default-branch) cmd_default_branch "$@" ;;
  path) cmd_path "$@" ;;
  put) cmd_put "$@" ;;
  *) die "\"$c\" is not something a step asks of its run: in a FlowBench engine run the engine itself starts steps, records answers, keeps loops and commits. A step may ask: config, default-branch, path, put." ;;
esac
