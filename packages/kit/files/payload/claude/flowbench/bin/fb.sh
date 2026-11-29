#!/usr/bin/env bash
# fb.sh: the FlowBench run kit. The compiled skills call it for every move of a run, so the
# run's state lives in plain files and a new session can resume it.
#
#   Run state: <main checkout>/.work/runs/<id>/{run.env, log.md, steps/<key>.status,
#              loops/<key>.count, gates/<key>.decision, gates/<key>.comment, channel.md,
#              output/<key>.log}
#   The main checkout comes from `git rev-parse --git-common-dir`, so agents working in a
#   git worktree share one run with the orchestrator.
#
# Portable bash (Linux, macOS bash 3.2, Git Bash on Windows). No jq: JSON is read by a small
# awk flattener. Do not edit files under .work/runs/ by hand; use these subcommands.
#
#   fb.sh preflight
#   fb.sh run-start <command> [--new]
#   fb.sh state <run>
#   fb.sh step <run> <key> start|done|skip|blocked ["note"]
#   fb.sh log <run> "<note>"
#   fb.sh halt <run> <key> "<reason>"
#   fb.sh gate <run> <key> <decision> ["comment"]
#   fb.sh attempt <run> <loopkey> <max> [resetkey...]
#   fb.sh check <run> <key> [--timeout s] -- <cmd...>
#   fb.sh script <run> <key> [--timeout s] [--stdout <path>] -- <cmd...>
#   fb.sh post <run> <from> <to> "<line>"
#   fb.sh inbox <run> <name>
#   fb.sh config <name>

set -u
LC_ALL=C
export LC_ALL

FB_KIT_VERSION="0.1.0"   # = @flowbench/kit version (the build checks it)

die() { printf 'fb.sh: %s\n' "$*" >&2; exit 2; }

# ───────────────────────── locations ─────────────────────────

FB_SELF="${BASH_SOURCE[0]:-$0}"
FB_DIR="$(cd "$(dirname "$FB_SELF")/.." && pwd)"   # <checkout>/.claude/flowbench
FB_TOP="$(cd "$FB_DIR/../.." && pwd)"              # <checkout>

# The main checkout: the parent of the common .git dir, so every worktree shares one run.
main_root() {
  if [ -n "${FLOWBENCH_ROOT:-}" ]; then printf '%s\n' "$FLOWBENCH_ROOT"; return; fi
  local common abs
  if common="$(cd "$FB_TOP" && git rev-parse --git-common-dir 2>/dev/null)" && [ -n "$common" ]; then
    case "$common" in
      /*|[A-Za-z]:*) abs="$common" ;;
      *) abs="$FB_TOP/$common" ;;
    esac
    if abs="$(cd "$abs" 2>/dev/null && pwd)"; then
      if [ "$(basename "$abs")" = ".git" ]; then dirname "$abs"; return; fi
      (cd "$FB_TOP" && git rev-parse --show-toplevel 2>/dev/null) && return
    fi
  fi
  printf '%s\n' "$FB_TOP"
}

FB_MAIN="$(main_root)"
FB_RUNS="$FB_MAIN/.work/runs"
FB_MANIFEST="$FB_DIR/manifest.json"

# ───────────────────────── helpers ─────────────────────────

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

valid_key() {
  case "$1" in
    ''|.*|*..*|*/*|*\\*) return 1 ;;
  esac
  case "$1" in
    *[!A-Za-z0-9._-]*) return 1 ;;
  esac
  return 0
}

need_key() { valid_key "$1" || die "\"$1\" is not a valid key: use letters, digits, '.', '-' and '_' only."; }

# run_dir <id>: the run's folder; dies when the run does not exist.
run_dir() {
  valid_key "$1" || die "\"$1\" is not a valid run id."
  [ -d "$FB_RUNS/$1" ] || die "No run \"$1\" under $FB_RUNS. Start one with: fb.sh run-start <command>"
  printf '%s\n' "$FB_RUNS/$1"
}

append_log() { # dir, text
  printf -- '- %s %s\n' "$(now)" "$2" >>"$1/log.md"
}

write_file() { # path, content (one line)
  mkdir -p "$(dirname "$1")" && printf '%s\n' "$2" >"$1.tmp.$$" && mv -f "$1.tmp.$$" "$1"
}

first_line() { local l=""; [ -f "$1" ] || return 0; IFS= read -r l <"$1"; printf '%s\n' "$l"; }

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum <"$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 <"$1" | awk '{print $1}'
  else openssl dgst -sha256 <"$1" | awk '{print $NF}'
  fi
}

# flat <file.json>: one "path<TAB>value" line per scalar, e.g. "entries.0.command<TAB>/ship".
FLAT_AWK='
function here(  p) {
  if (d == 0) return ""
  p = (typ[d] == "a") ? idx[d] : key[d]
  return (pre[d] == "") ? p : pre[d] "." p
}
{ buf = buf $0 "\n" }
END {
  s = buf; n = length(s); i = 1; d = 0
  while (i <= n) {
    c = substr(s, i, 1)
    if (c == "," ) { if (typ[d] == "a") idx[d]++; else wantkey[d] = 1; i++; continue }
    if (c == " " || c == "\t" || c == "\n" || c == "\r") { i++; continue }
    if (c == ":") { wantkey[d] = 0; i++; continue }
    if (c == "{" || c == "[") {
      p = here(); d++; typ[d] = (c == "{") ? "o" : "a"; pre[d] = p; idx[d] = 0; wantkey[d] = 1; key[d] = ""
      i++; continue
    }
    if (c == "}" || c == "]") { d--; i++; continue }
    if (c == "\"") {
      v = ""; j = i + 1
      while (j <= n) {
        ch = substr(s, j, 1)
        if (ch == "\\") {
          nx = substr(s, j + 1, 1)
          if (nx == "\"" || nx == "\\" || nx == "/") v = v nx
          else if (nx == "t") v = v " "
          else v = v "\\" nx
          j += 2; continue
        }
        if (ch == "\"") break
        v = v ch; j++
      }
      i = j + 1
      if (typ[d] == "o" && wantkey[d]) key[d] = v
      else print here() "\t" v
      continue
    }
    j = i
    while (j <= n) { ch = substr(s, j, 1); if (ch == "," || ch == "}" || ch == "]" || ch == " " || ch == "\n" || ch == "\r" || ch == "\t") break; j++ }
    print here() "\t" substr(s, i, j - i)
    i = j
  }
}'
flat() { [ -f "$1" ] && awk "$FLAT_AWK" "$1"; }

# values <flat-file> <regex on the path>: the values whose path matches.
values() { awk -F'\t' -v re="$2" '$1 ~ re { sub(/^[^\t]*\t/, ""); print }' "$1"; }

tmpfile() { mktemp "${TMPDIR:-/tmp}/fb.XXXXXX"; }

# Root End steps of the workflow a command starts: "<wf>.<id>" keys, one per line.
root_ends() { # command
  local f wf ix
  f="$(tmpfile)"; flat "$FB_MANIFEST" >"$f" 2>/dev/null
  wf="$(awk -F'\t' -v c="/$1" '
    $1 ~ /^entries\.[0-9]+\.command$/ && $2 == c { split($1, a, "."); want[a[2]] = 1 }
    $1 ~ /^entries\.[0-9]+\.workflow$/ { split($1, a, "."); wf[a[2]] = $2 }
    END { for (k in want) if (k in wf) { print wf[k]; exit } }' "$f")"
  [ -n "$wf" ] || wf="$1"
  ix="$(awk -F'\t' -v w="$wf" '$1 ~ /^workflows\.[0-9]+\.id$/ && $2 == w { split($1, a, "."); print a[2]; exit }' "$f")"
  if [ -n "$ix" ]; then
    awk -F'\t' -v ix="$ix" -v w="$wf" '
      $1 ~ "^workflows\\." ix "\\.steps\\.[0-9]+\\.id$" { split($1, a, "."); id[a[4]] = $2 }
      $1 ~ "^workflows\\." ix "\\.steps\\.[0-9]+\\.kind$" { split($1, a, "."); kind[a[4]] = $2 }
      END { for (k in id) if (kind[k] == "end") print w "." id[k] }' "$f"
  fi
  rm -f "$f"
}

run_finished() { # dir, command
  local k
  for k in $(root_ends "$2"); do
    [ "$(first_line "$1/steps/$k.status")" = "done" ] && return 0
  done
  return 1
}

env_value() { # file, name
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

config_file() {
  if [ -f "$FB_DIR/config.env" ]; then printf '%s\n' "$FB_DIR/config.env"
  else printf '%s\n' "$FB_MAIN/.claude/flowbench/config.env"
  fi
}

# ───────────────────────── subcommands ─────────────────────────

cmd_run_start() {
  local command="" new=0 a
  for a in "$@"; do
    case "$a" in
      --new) new=1 ;;
      *) [ -z "$command" ] && command="$a" ;;
    esac
  done
  command="${command#/}"
  [ -n "$command" ] || die "usage: fb.sh run-start <command> [--new]"
  need_key "$command"
  mkdir -p "$FB_RUNS" || die "Cannot create $FB_RUNS."
  if [ "$new" -eq 0 ]; then
    local d last=""
    for d in "$FB_RUNS"/*; do   # sorted, so the newest unfinished run wins
      [ -f "$d/run.env" ] || continue
      [ "$(env_value "$d/run.env" command)" = "$command" ] || continue
      run_finished "$d" "$command" || last="$(basename "$d")"
    done
    if [ -n "$last" ]; then printf 'RESUME %s\n' "$last"; return 0; fi
  fi
  local base id n=1
  base="$command-$(date -u +%Y%m%d-%H%M%S)"
  id="$base"
  until mkdir "$FB_RUNS/$id" 2>/dev/null; do
    n=$((n + 1)); id="$base-$n"
    [ "$n" -lt 1000 ] || die "Cannot create a run folder under $FB_RUNS."
  done
  local dir="$FB_RUNS/$id"
  mkdir -p "$dir/steps" "$dir/loops" "$dir/gates"
  printf 'command=%s\nstarted=%s\nkit=%s\n' "$command" "$(now)" "$FB_KIT_VERSION" >"$dir/run.env"
  printf '# Run %s\n\n' "$id" >"$dir/log.md"
  append_log "$dir" "run started (/$command)"
  printf 'RUN %s\n' "$id"
}

cmd_state() {
  [ $# -ge 1 ] || die "usage: fb.sh state <run>"
  local dir f k
  dir="$(run_dir "$1")" || exit 2
  for f in "$dir"/steps/*.status; do
    [ -f "$f" ] || continue; k="$(basename "$f" .status)"
    printf 'STEP %s %s\n' "$k" "$(first_line "$f")"
  done
  for f in "$dir"/gates/*.decision; do
    [ -f "$f" ] || continue; k="$(basename "$f" .decision)"
    printf 'GATE %s %s\n' "$k" "$(first_line "$f")"
  done
  for f in "$dir"/loops/*.count; do
    [ -f "$f" ] || continue; k="$(basename "$f" .count)"
    printf 'LOOP %s %s\n' "$k" "$(first_line "$f")"
  done
}

set_status() { # dir, key, status
  write_file "$1/steps/$2.status" "$3"
}

cmd_step() {
  [ $# -ge 3 ] || die "usage: fb.sh step <run> <key> start|done|skip|blocked [\"note\"]"
  local dir key="$2" status="$3" note="${4:-}"
  dir="$(run_dir "$1")" || exit 2
  need_key "$key"
  case "$status" in
    start|done|skip|blocked) ;;
    *) die "Unknown status \"$status\": use start, done, skip or blocked." ;;
  esac
  set_status "$dir" "$key" "$status"
  [ "$status" = "start" ] && rm -f "$dir/halted"
  append_log "$dir" "STEP $key $status${note:+: $note}"
  printf 'STEP %s %s\n' "$key" "$status"
}

cmd_log() {
  [ $# -ge 2 ] || die "usage: fb.sh log <run> \"<note>\""
  local dir
  dir="$(run_dir "$1")" || exit 2
  shift
  append_log "$dir" "$*"
}

cmd_halt() {
  [ $# -ge 2 ] || die "usage: fb.sh halt <run> <key> \"<reason>\""
  local dir key="$2" reason="${3:-}"
  dir="$(run_dir "$1")" || exit 2
  need_key "$key"
  set_status "$dir" "$key" blocked
  printf '%s\t%s\n' "$key" "$reason" >"$dir/halted"
  append_log "$dir" "HALTED $key${reason:+: $reason}"
  printf 'HALTED %s\n' "$key"
}

cmd_gate() {
  [ $# -ge 3 ] || die "usage: fb.sh gate <run> <key> <decision> [\"comment\"]"
  local dir key="$2" decision="$3" comment="${4:-}"
  dir="$(run_dir "$1")" || exit 2
  need_key "$key"
  valid_key "$decision" || die "\"$decision\" is not a valid decision."
  write_file "$dir/gates/$key.decision" "$decision"
  if [ -n "$comment" ]; then printf '%s\n' "$comment" >"$dir/gates/$key.comment"; else rm -f "$dir/gates/$key.comment"; fi
  set_status "$dir" "$key" done
  append_log "$dir" "GATE $key $decision${comment:+: $comment}"
  printf 'GATE %s %s\n' "$key" "$decision"
}

# clear_key <dir> <key> <keep>: forget key K and every key starting "K." (step status, loop
# count, gate decision), except the loop counter <keep>.
clear_key() {
  local dir="$1" k="$2" keep="$3" f b sub ext
  for sub in steps:status loops:count gates:decision gates:comment; do
    ext="${sub#*:}"; sub="${sub%%:*}"
    for f in "$dir/$sub"/*."$ext"; do
      [ -f "$f" ] || continue
      b="$(basename "$f" ".$ext")"
      [ "$sub" = loops ] && [ "$b" = "$keep" ] && continue
      case "$b" in
        "$k"|"$k".*) rm -f "$f" ;;
      esac
    done
  done
}

cmd_attempt() {
  [ $# -ge 3 ] || die "usage: fb.sh attempt <run> <loopkey> <max> [resetkey...]"
  local dir loop="$2" max="$3" count k
  dir="$(run_dir "$1")" || exit 2
  need_key "$loop"
  case "$max" in ''|*[!0-9]*) die "max must be a whole number, got \"$max\"." ;; esac
  shift 3
  count="$(first_line "$dir/loops/$loop.count")"
  case "$count" in ''|*[!0-9]*) count=0 ;; esac
  if [ "$count" -ge "$max" ]; then
    append_log "$dir" "EXHAUSTED $loop $max/$max"
    printf 'EXHAUSTED %s/%s\n' "$max" "$max"
    return 0
  fi
  count=$((count + 1))
  for k in "$@"; do need_key "$k"; done
  for k in "$@"; do clear_key "$dir" "$k" "$loop"; done
  write_file "$dir/loops/$loop.count" "$count"
  append_log "$dir" "ATTEMPT $loop $count/$max${*:+ (re-runs: $*)}"
  printf 'ATTEMPT %s/%s\n' "$count" "$max"
}

# run_cmd <mode check|script> <run> <key> [opts] -- cmd...
run_cmd() {
  local mode="$1"; shift
  [ $# -ge 2 ] || die "usage: fb.sh $mode <run> <key> [--timeout s]$([ "$mode" = script ] && printf ' [--stdout <path>]') -- <cmd...>"
  local dir key="$2" timeout="" stdout=""
  dir="$(run_dir "$1")" || exit 2
  need_key "$key"
  shift 2
  while [ $# -gt 0 ]; do
    case "$1" in
      --timeout) [ $# -ge 2 ] || die "--timeout needs a number of seconds."; timeout="$2"; shift 2 ;;
      --stdout) [ "$mode" = script ] || die "--stdout is only for fb.sh script."
                [ $# -ge 2 ] || die "--stdout needs a path."; stdout="$2"; shift 2 ;;
      --) shift; break ;;
      *) die "Unexpected \"$1\": put the command after --, e.g. fb.sh $mode <run> <key> -- bash script.sh" ;;
    esac
  done
  [ $# -ge 1 ] || die "No command after --."
  case "$timeout" in *[!0-9]*) die "--timeout must be a whole number of seconds, got \"$timeout\"." ;; esac

  set_status "$dir" "$key" start
  append_log "$dir" "$(printf '%s' "$mode" | tr '[:lower:]' '[:upper:]') $key started: $*"
  mkdir -p "$dir/output"
  local out="$dir/output/$key.log" mark="$dir/output/$key.timeout" pid wd="" rc
  rm -f "$mark"
  if [ -n "$stdout" ]; then
    mkdir -p "$(dirname "$stdout")"
    "$@" >"$stdout" 2>"$out" </dev/null &
  else
    "$@" >"$out" 2>&1 </dev/null &
  fi
  pid=$!
  if [ -n "$timeout" ]; then
    (
      sleep "$timeout"
      if kill -0 "$pid" 2>/dev/null; then
        : >"$mark"; kill -TERM "$pid" 2>/dev/null; sleep 2; kill -KILL "$pid" 2>/dev/null
      fi
    ) >/dev/null 2>&1 </dev/null &
    wd=$!
  fi
  wait "$pid"; rc=$?
  if [ -n "$wd" ]; then kill "$wd" 2>/dev/null; wait "$wd" 2>/dev/null; fi
  if [ -f "$mark" ]; then
    rc=124; rm -f "$mark"
    printf 'Timed out after %ss.\n' "$timeout" >>"$out"
  fi
  if [ -s "$out" ]; then
    cat "$out"
    [ -z "$(tail -c 1 "$out")" ] || printf '\n'
  fi
  set_status "$dir" "$key" done
  if [ "$mode" = check ]; then
    if [ "$rc" -eq 0 ]; then append_log "$dir" "VERDICT PASS $key"; printf 'VERDICT PASS %s\n' "$key"
    else append_log "$dir" "VERDICT FAIL $key exit=$rc"; printf 'VERDICT FAIL %s exit=%s\n' "$key" "$rc"
    fi
  else
    if [ "$rc" -eq 0 ]; then append_log "$dir" "SCRIPT OK $key"; printf 'SCRIPT OK %s\n' "$key"
    else append_log "$dir" "SCRIPT FAILED $key exit=$rc"; printf 'SCRIPT FAILED %s exit=%s\n' "$key" "$rc"
    fi
  fi
}

cmd_post() {
  [ $# -ge 4 ] || die "usage: fb.sh post <run> <from> <to> \"<line>\""
  local dir from="$2" to="$3"
  dir="$(run_dir "$1")" || exit 2
  need_key "$from"; need_key "$to"
  shift 3
  printf -- '- %s %s -> %s: %s\n' "$(now)" "$from" "$to" "$(printf '%s' "$*" | tr '\n' ' ')" >>"$dir/channel.md"
}

cmd_inbox() {
  [ $# -ge 2 ] || die "usage: fb.sh inbox <run> <name>"
  local dir
  dir="$(run_dir "$1")" || exit 2
  need_key "$2"
  [ -f "$dir/channel.md" ] || return 0
  awk -v to="$2" '$1 == "-" && $4 == "->" && $5 == to ":" { print }' "$dir/channel.md"
}

cmd_config() {
  [ $# -ge 1 ] || die "usage: fb.sh config <name>"
  local f
  f="$(config_file)"
  [ -f "$f" ] || die "No config file at .claude/flowbench/config.env. Dress the repo again to create it."
  env_value "$f" "$1" || die "\"$1\" is not set in .claude/flowbench/config.env. Add a line: $1=<value>"
}

cmd_preflight() {
  local fails=0 f m s lock p sha want got cfg
  ok() { printf 'ok    %s\n' "$*"; }
  bad() { printf 'FAIL  %s\n' "$*"; fails=$((fails + 1)); }
  warn() { printf 'WARN  %s\n' "$*"; }
  m="$(tmpfile)"; s="$(tmpfile)"; lock="$(tmpfile)"
  flat "$FB_MANIFEST" >"$m" 2>/dev/null
  flat "$FB_TOP/.claude/settings.json" >"$s" 2>/dev/null
  flat "$FB_TOP/.claude/flowbench.lock.json" >"$lock" 2>/dev/null

  if [ "$(values "$m" '^format$')" = "flowbench.manifest/v1" ]; then ok "manifest .claude/flowbench/manifest.json"
  else bad "manifest: .claude/flowbench/manifest.json is missing or not a FlowBench manifest. Dress the repo again."
  fi

  # every manifest script exists and is executable
  while IFS= read -r p; do
    [ -n "$p" ] || continue
    if [ ! -f "$FB_TOP/$p" ]; then bad "script $p is missing. Dress the repo again."
    elif [ ! -x "$FB_TOP/$p" ]; then bad "script $p is not executable. Run: chmod +x $p"
    else ok "script $p"
    fi
  done <<EOF
$(values "$m" '^scripts[.][0-9]+[.]file$')
EOF

  # every manifest permission is in .claude/settings.json (literal match)
  local list rule have
  if [ ! -f "$FB_TOP/.claude/settings.json" ]; then
    bad "settings: .claude/settings.json is missing. Dress the repo again."
  else
    for list in allow ask deny; do
      have="$(values "$s" "^permissions[.]$list[.][0-9]+\$")"
      while IFS= read -r rule; do
        [ -n "$rule" ] || continue
        if printf '%s\n' "$have" | grep -qxF -- "$rule"; then ok "permission $list $rule"
        else bad "permission: \"$rule\" is not in permissions.$list of .claude/settings.json. Add it there."
        fi
      done <<EOF
$(values "$m" "^permissions[.]$list[.][0-9]+\$")
EOF
    done
  fi

  # every target param is set in config.env
  cfg="$(config_file)"
  while IFS= read -r p; do
    [ -n "$p" ] || continue
    if [ -n "$(env_value "$cfg" "$p" 2>/dev/null)" ]; then ok "config $p"
    else bad "config: \"$p\" is not set in .claude/flowbench/config.env. Add a line: $p=<value>"
    fi
  done <<EOF
$(values "$m" '^params[.][0-9]+[.]name$')
EOF

  # managed files match the lock
  if [ ! -s "$lock" ]; then
    bad "lock: .claude/flowbench.lock.json is missing, so this repo is not dressed. Run the harness's install.sh."
  else
    local edited=0 total=0
    while IFS="$(printf '\t')" read -r p want pol; do
      [ -n "$p" ] || continue
      [ "$pol" = managed ] || continue
      total=$((total + 1))
      if [ ! -f "$FB_TOP/$p" ]; then bad "file $p is missing. Dress the repo again to restore it."; continue; fi
      got="$(sha256_of "$FB_TOP/$p")"
      if [ "$got" != "$want" ]; then edited=$((edited + 1)); warn "file $p differs from the harness version (edited here)"; fi
    done <<EOF
$(awk -F'\t' '
  $1 ~ /^files\.[0-9]+\.path$/ { split($1, a, "."); path[a[2]] = $2; if (a[2] + 0 > top) top = a[2] + 0; seen = 1 }
  $1 ~ /^files\.[0-9]+\.sha256$/ { split($1, a, "."); sha[a[2]] = $2 }
  $1 ~ /^files\.[0-9]+\.policy$/ { split($1, a, "."); pol[a[2]] = $2 }
  END { if (seen) for (i = 0; i <= top; i++) if (i in path) print path[i] "\t" sha[i] "\t" pol[i] }' "$lock")
EOF
    ok "lock: $total managed files checked$([ "$edited" -gt 0 ] && printf ', %s edited' "$edited")"
  fi

  # .work/ is ignored
  if (cd "$FB_TOP" && git rev-parse --is-inside-work-tree >/dev/null 2>&1); then
    if (cd "$FB_TOP" && git check-ignore -q .work/runs/x); then ok "gitignore .work/"
    else bad "gitignore: .work/ is not ignored by git. Add the line .work/ to .gitignore."
    fi
  elif [ -f "$FB_TOP/.gitignore" ] && grep -qxF '.work/' "$FB_TOP/.gitignore"; then ok "gitignore .work/"
  else bad "gitignore: .work/ is not in .gitignore. Add the line .work/ to it."
  fi

  rm -f "$m" "$s" "$lock"
  if [ "$fails" -eq 0 ]; then printf 'PREFLIGHT OK\n'; return 0; fi
  printf 'PREFLIGHT FAILED %s\n' "$fails"
  return 1
}

usage() {
  awk '/^#   fb\.sh / { sub(/^# */, ""); print }' "$FB_SELF"
}

# ───────────────────────── main ─────────────────────────

[ $# -ge 1 ] || { usage >&2; exit 2; }
sub="$1"; shift
case "$sub" in
  run-start) cmd_run_start "$@" ;;
  state) cmd_state "$@" ;;
  step) cmd_step "$@" ;;
  log) cmd_log "$@" ;;
  halt) cmd_halt "$@" ;;
  gate) cmd_gate "$@" ;;
  attempt) cmd_attempt "$@" ;;
  check) run_cmd check "$@" ;;
  script) run_cmd script "$@" ;;
  post) cmd_post "$@" ;;
  inbox) cmd_inbox "$@" ;;
  config) cmd_config "$@" ;;
  preflight) cmd_preflight "$@" ;;
  version|--version) printf 'fb.sh %s\n' "$FB_KIT_VERSION" ;;
  help|-h|--help) usage ;;
  *) printf 'fb.sh: unknown subcommand "%s"\n' "$sub" >&2; usage >&2; exit 2 ;;
esac
