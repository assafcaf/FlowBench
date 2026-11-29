#!/usr/bin/env bash
# FlowBench launcher for Codex CLI, harness "ship" (generated: do not edit; dress again).
# fb.sh dispatch runs it in the step's working directory:
#   launch.sh --info <agent>                        key=value lines (exit 1: no such agent)
#   launch.sh <agent> <prompt-file> <session-dir>   runs the step; leaves <session-dir>/last.md
set -u
top="$(cd "$(dirname "$0")/../../.." && pwd)"
row() {
  case "$1" in
    'spec-writer') model='gpt-5.5'; effort='high'; workspace='main' ;;
    'planner') model='gpt-5.5'; effort=''; workspace='main' ;;
    'test-designer') model='gpt-5.5-mini'; effort=''; workspace='main' ;;
    'owner') model='gpt-5.5-mini'; effort=''; workspace='worktree' ;;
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
command -v codex >/dev/null 2>&1 || { echo "Codex CLI is not on PATH: npm install -g @openai/codex" >&2; exit 127; }
gitdir="$(cd "$top" && cd "$(git rev-parse --git-common-dir)" && pwd)" || gitdir="$top/.git"
native() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s\n' "$1"; fi; }
mkdir -p "$top/.work/runs"
set -- --json -o "$out/last.md" -c 'approval_policy="never"' -c 'sandbox_mode="workspace-write"' \
  -c "sandbox_workspace_write.writable_roots=[\"$(native "$top/.work/runs")\",\"$(native "$gitdir")\"]"
[ -z "$model" ] || set -- "$@" -m "$model"
[ -z "$effort" ] || set -- "$@" -c "model_reasoning_effort=\"$effort\""
if [ "${FLOWBENCH_RESUME:-0}" = 1 ] && [ -s "$out/session" ]; then
  codex exec resume "$@" "$(head -n 1 "$out/session")" - <"$prompt" >>"$out/transcript.jsonl"
else
  { cat "$role"; printf '\n---\n\n'; cat "$prompt"; } | codex exec "$@" - >"$out/transcript.jsonl"
fi
rc=$?
[ -s "$out/session" ] || sed -n 's/.*"type":"thread.started","thread_id":"\([^"]*\)".*/\1/p' "$out/transcript.jsonl" | head -n 1 >"$out/session"
exit "$rc"
