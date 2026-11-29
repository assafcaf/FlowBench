#!/usr/bin/env bash
# FlowBench launcher for Pi, harness "ship" (generated: do not edit; dress again).
# fb.sh dispatch runs it in the step's working directory:
#   launch.sh --info <agent>                        key=value lines (exit 1: no such agent)
#   launch.sh <agent> <prompt-file> <session-dir>   runs the step; leaves <session-dir>/last.md
set -u
top="$(cd "$(dirname "$0")/../../.." && pwd)"
row() {
  case "$1" in
    'spec-writer') model='anthropic/claude-opus-4-5'; effort='medium'; workspace='main'; tools='read,grep,find,write,bash' ;;
    'planner') model='anthropic/claude-sonnet-4-5'; effort=''; workspace='main'; tools='read,grep,find,write,bash' ;;
    'test-designer') model='anthropic/claude-sonnet-4-5'; effort=''; workspace='main'; tools='read,grep,find,write,edit,bash' ;;
    'owner') model='anthropic/claude-sonnet-4-5'; effort=''; workspace='worktree'; tools='read,edit,write,bash,grep,find' ;;
    *) return 1 ;;
  esac
}
if [ "${1:-}" = --info ]; then
  row "${2:-}" || exit 1
  printf 'workspace=%s\nmodel=%s\neffort=%s\n' "$([ "$workspace" = worktree ] && echo worktree || echo main)" "$model" "$effort"
  exit 0
fi
[ $# -eq 3 ] || { echo "usage: launch.sh <agent> <prompt-file> <session-dir>" >&2; exit 2; }
agent="$1"; prompt="$2"; out="$3"
row "$agent" || { echo "launch.sh: there is no agent \"$agent\" in this harness" >&2; exit 2; }
role="$top/.flowbench/agents/$agent.md"
command -v pi >/dev/null 2>&1 || { echo "Pi is not on PATH: npm install -g @earendil-works/pi-coding-agent" >&2; exit 127; }
native() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s\n' "$1"; fi; }
# one session per step instance, so --answer resumes it
sid="$(printf '%s-%s' "${FLOWBENCH_RUN:-run}" "${FLOWBENCH_STEP:-$agent}" | tr -c 'A-Za-z0-9._-' '-')"
printf '%s\n' "$sid" >"$out/session"
set -- -a -p --session-dir "$(native "$out/pi")" --session-id "$sid" --append-system-prompt "$(native "$role")"
[ -z "$model" ] || set -- "$@" --model "$model"
[ -z "$effort" ] || set -- "$@" --thinking "$effort"
[ -z "$tools" ] || set -- "$@" --tools "$tools"
pi "$@" -- "$(cat "$prompt")" >"$out/last.md"
