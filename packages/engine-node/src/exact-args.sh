# Runs the script given as $1 with the arguments FLOWBENCH_ARG_1 .. FLOWBENCH_ARG_<FLOWBENCH_ARGC>,
# exactly as the engine gave them (assumption W17). On Windows, Git Bash's runtime re-parses the
# command line a Windows process gives it, with its own quoting rules, so an argument holding a
# quote, an apostrophe or a brace would not arrive as given; the environment is passed untouched.
# Each value carries one leading "x" that is taken off here: Windows may drop a variable whose value
# is empty, and an empty argument must still arrive. The loop is bounded by FLOWBENCH_ARGC, which
# must be a whole number.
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
exec "$BASH" "$script" "${args[@]}"
