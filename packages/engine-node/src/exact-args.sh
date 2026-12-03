# Runs the script given as $1 with the arguments FLOWBENCH_ARG_1 .. FLOWBENCH_ARG_<FLOWBENCH_ARGC>,
# exactly as the engine gave them (assumption W17). On Windows, Git Bash's runtime re-parses the
# command line a Windows process gives it, with its own quoting rules, so an argument holding a
# quote, an apostrophe or a brace would not arrive as given; the environment is passed untouched.
# Each value carries one leading "x" that is taken off here: Windows may drop a variable whose value
# is empty, and an empty argument must still arrive. The loop is bounded by FLOWBENCH_ARGC, which
# must be a whole number.
#
# It also ends the script and everything the script started when the engine stops it (assumption
# W18). Windows cannot end them from outside: Git Bash's fork and exec leave no Windows parent link
# from the script's later processes back to this one, so `taskkill /T` misses them, and they keep
# running and keep the output open. Here the script runs in a process group of its own (`set -m`),
# and the engine stops it by closing this script's input: the watcher then kills that group, inside
# Git Bash, where the group is known. The script itself reads no input (</dev/null), as before. When
# the script ends on its own, the watcher is ended and the script's exit code is this one's.
set -eu
case "$FLOWBENCH_ARGC" in '' | *[!0-9]*) echo "exact-args.sh: FLOWBENCH_ARGC is not a whole number: $FLOWBENCH_ARGC" >&2; exit 127 ;; esac
script="$1"
args=()
i=1
while [ "$i" -le "$FLOWBENCH_ARGC" ]; do
  name="FLOWBENCH_ARG_$i"
  value="${!name}"
  args+=("${value#x}")
  unset "$name"
  i=$((i + 1))
done
unset FLOWBENCH_ARGC name value i
# From here this shell says nothing: bash reports its jobs' ends ("Killed", "Terminated") on its own
# stderr at moments it chooses, and none of that may reach the script's output. The script keeps
# the real stderr (fd 3).
exec 3>&2 2>/dev/null
set -m
"$BASH" "$script" "${args[@]}" </dev/null 2>&3 3>&- &
child=$!
{ read -r _ || true; kill -KILL -- "-$child" || true; } >/dev/null 3>&- &
watcher=$!
set +e
wait "$child"
code=$?
kill "$watcher"
exit "$code"
