set -eu
script="$1"
args=()
set -m
"$BASH" "$script" "${args[@]}" </dev/null &
child=$!
{ read -r _ || true; kill -KILL -- "-$child" 2>/dev/null || true; } >/dev/null 2>&1 &
watcher=$!
set +e
wait "$child"
code=$?
kill "$watcher" 2>/dev/null
exit "$code"
