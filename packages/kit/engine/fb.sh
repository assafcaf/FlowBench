#!/usr/bin/env bash
# fb.sh: the FlowBench run kit. The compiled skills call it for every move of a run, so the
# run's state lives in plain files and a new session can resume it.
#
#   Run state: <main checkout>/.work/runs/<id>/{run.env, log.md, steps/<key>.status,
#              checks/<key>.status, loops/<key>.{count,max,target,feedback},
#              gates/<key>.decision, gates/<key>.comment, seq/<name>.count, channel.md,
#              output/<key>.log, waits/<key>.wait, halted, abandoned, integrated}
#   The main checkout comes from `git rev-parse --git-common-dir`, so agents working in a
#   git worktree share one run with the orchestrator.
#   The run checkout: where the run's branch is checked out and where commit, integrate and
#   dispatch work. A run started with `run-start --worktree` has its own git worktree
#   <main checkout>/.work/run-wt/<id> (run.env worktree=), so several runs can go at once in one
#   repo; any other run's checkout is the main checkout.
#
# Portable bash (Linux, macOS bash 3.2, Git Bash on Windows). No jq: JSON is read by a small
# awk flattener. Do not edit files under .work/runs/ by hand; use these subcommands.
#
# <relpath> is relative to the run folder (<main checkout>/.work/runs/<run>/); a leading
# ".work/runs/<run>/" is accepted too. It may not be absolute or contain "..".
#
#   fb.sh preflight [--workflow <id>]
#   fb.sh run-start <command> [--new | --resume <id>] [--worktree]
#   fb.sh state <run>
#   fb.sh step <run> <key> start|done|failed|rejected|blocked|skip ["note"]
#   fb.sh log <run> "<note>"
#   fb.sh halt <run> <key> "<reason>"
#   fb.sh wait <run> <key> gate "<question>" --answers a,b[,...] [--comment-on a,...] [--show p,...] [--ask "<who>"]
#   fb.sh gate <run> <key> <decision> ["comment"]
#   fb.sh attempt <run> <loop> <max> [--feedback "<text>" | --feedback-from <relpath>] [resetkey...]
#   fb.sh feedback <run> <loop>
#   fb.sh next-path <run> <relpath-with-<attempt>> [--last]
#   fb.sh reset-loop <run> <loop>
#   fb.sh abandon <run> "<reason>"
#   fb.sh check <run> <key> [--timeout s] [--stdout <relpath>] <script-name> [args...]
#   fb.sh script <run> <key> [--timeout s] [--stdout <relpath>] <script-name> [args...]
#   fb.sh put <run> <relpath>  (reads stdin)
#   fb.sh path <run> <relpath>
#   fb.sh gather <run> <out-relpath> <key> <relpath with {n}>
#   fb.sh commit <run> "<message>"
#   fb.sh integrate <run> <branch...>
#   fb.sh dispatch <run> <key> <agent> <job> [--each <relpath> [--match <regex>] [--max <n>] [--first] [--item <n>]] [--line "<text>"]... [--answer "<text>"] [--timeout <s>]
#   fb.sh post <run> <from> <to> "<line>"
#   fb.sh inbox <run> <name>
#   fb.sh config <name>
#   fb.sh default-branch

set -u
# fb.sh's own text tools run in the C locale; the commands it runs get the caller's locale back.
FB_LC_ALL_SET="${LC_ALL+x}"
FB_LC_ALL="${LC_ALL-}"
LC_ALL=C
export LC_ALL

FB_KIT_VERSION="0.7.0"   # = @flowbench/kit version (the build checks it)

die() { printf 'fb.sh: %s\n' "$*" >&2; exit 2; }

# ───────────────────────── locations ─────────────────────────

FB_SELF="${BASH_SOURCE[0]:-$0}"
# Git Bash run as `bash C:\path\fb.sh` keeps the backslashes, which dirname does not split on
case "$FB_SELF" in *\\*) FB_SELF="$(printf '%s' "$FB_SELF" | tr '\\' '/')" ;; esac
# The harness folder: FLOWBENCH_HARNESS when the engine runs from outside it (the app keeps its own
# engine in .work/engine/), else the folder this file sits in.
if [ -n "${FLOWBENCH_HARNESS:-}" ]; then
  case "$FLOWBENCH_HARNESS" in *\\*) FLOWBENCH_HARNESS="$(printf '%s' "$FLOWBENCH_HARNESS" | tr '\\' '/')" ;; esac
  FB_DIR="$(cd "$FLOWBENCH_HARNESS" && pwd)" || die "FLOWBENCH_HARNESS=$FLOWBENCH_HARNESS is not a folder."
  unset FLOWBENCH_HARNESS   # for this call only: what fb.sh starts finds its own harness
else
  FB_DIR="$(cd "$(dirname "$FB_SELF")/.." && pwd)"   # <checkout>/.flowbench
fi
FB_TOP="$(cd "$FB_DIR/.." && pwd)"                 # <checkout>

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

# The engine belongs to the platform, not to the repo (engine contract, docs/fb-sh-contract.md).
# The FlowBench app writes its own engine to <main checkout>/.work/engine/fb.sh before every turn;
# a copy dressed into a repo hands every call to it, so a run always works the way the app that
# runs it does, whatever kit the repo was dressed with. Without the app's engine this copy runs.
FB_ENGINE="$FB_MAIN/.work/engine/fb.sh"
# (The engine compares equal to itself, so it never hands a call on again.)
if [ -f "$FB_ENGINE" ] && ! cmp -s "$FB_SELF" "$FB_ENGINE"; then
  FLOWBENCH_HARNESS="$FB_DIR" exec "${BASH:-bash}" "$FB_ENGINE" "$@"
fi
FB_RUNS="$FB_MAIN/.work/runs"
# The run checkout of the run a subcommand works on (use_run); the main checkout until then.
FB_CO="$FB_MAIN"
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

# phys <dir>: the physical path of a folder (empty when it does not exist).
phys() { (cd "$1" 2>/dev/null && pwd -P); }

# run_checkout <dir>: the run's checkout: its own worktree (run.env worktree=, relative to the
# main checkout), else the main checkout.
run_checkout() {
  local w
  w="$(env_value "$1/run.env" worktree 2>/dev/null)"
  if [ -n "$w" ]; then printf '%s
' "$FB_MAIN/$w"; else printf '%s
' "$FB_MAIN"; fi
}

# use_run <dir>: commit, integrate, dispatch and the lock check work in this run's checkout.
use_run() {
  FB_CO="$(run_checkout "$1")"
  [ -d "$FB_CO" ] || die "The run's worktree ${FB_CO#"$FB_MAIN/"} is missing. Run: fb.sh run-start <command> --resume $(basename "$1") (it makes it again)."
}

append_log() { # dir, text
  printf -- '- %s %s\n' "$(now)" "$2" >>"$1/log.md"
}

write_file() { # path, content (one line)
  mkdir -p "$(dirname "$1")" && printf '%s\n' "$2" >"$1.tmp.$$" && mv -f "$1.tmp.$$" "$1"
}

first_line() { local l=""; [ -f "$1" ] || return 0; IFS= read -r l <"$1"; printf '%s\n' "$l"; }

# sha256_of <file>: the sha256 of a harness file as the lock records it (LF line endings). CRs
# are dropped first, so a checkout with CRLF (core.autocrlf=true, no .gitattributes yet) still
# verifies; harness files never hold a CR of their own.
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then tr -d '\r' <"$1" | sha256sum | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then tr -d '\r' <"$1" | shasum -a 256 | awk '{print $1}'
  else tr -d '\r' <"$1" | openssl dgst -sha256 | awk '{print $NF}'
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
  [ -f "$1/abandoned" ] && return 0
  for k in $(root_ends "$2"); do
    [ "$(first_line "$1/steps/$k.status")" = "done" ] && return 0
  done
  return 1
}

# run_order <id> <command>: a fixed-width key that sorts runs by start time, then sequence
# (so <id>-10 comes after <id>-2).
run_order() {
  printf '%s\n' "${1#"$2"-}" | awk -F- '{
    if (NF >= 2 && $1 ~ /^[0-9]+$/ && $2 ~ /^[0-9]+$/) {
      n = (NF >= 3 && $3 ~ /^[0-9]+$/) ? $3 : 1
      printf "%08d%06d%09d\n", $1, $2, n
    } else print "0"
  }'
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
  else printf '%s\n' "$FB_MAIN/.flowbench/config.env"
  fi
}

config_or() { # name, default
  local v
  v="$(env_value "$(config_file)" "$1" 2>/dev/null)" && [ -n "$v" ] && { printf '%s\n' "$v"; return; }
  printf '%s\n' "$2"
}

# rel_of <run> <relpath>: the path relative to the run folder; fails on an unsafe path.
rel_of() {
  local r="$2"
  case "$r" in ''|/*|[A-Za-z]:*|*\\*|*/) return 1 ;; esac
  r="${r#./}"
  case "$r" in ".work/runs/$1/"*) r="${r#".work/runs/$1/"}" ;; esac
  [ -n "$r" ] || return 1
  case "/$r/" in */../*|*/./*|*//*) return 1 ;; esac
  printf '%s\n' "$r"
}

need_rel() { # run, relpath → run-relative path (dies on a bad one)
  rel_of "$1" "$2" || die "\"$2\" is not a path inside the run folder: give a relative path like spec.md or notes/x.md (no \"..\", not absolute)."
}

in_git() { git -C "$FB_CO" rev-parse --is-inside-work-tree >/dev/null 2>&1; }

current_branch() { git -C "$FB_CO" symbolic-ref --quiet --short HEAD 2>/dev/null; }

# Child commands get the caller's locale back (fb.sh itself runs in C).
caller_locale() {
  if [ -n "$FB_LC_ALL_SET" ]; then LC_ALL="$FB_LC_ALL"; export LC_ALL; else unset LC_ALL; fi
}

# Git Bash / MSYS / Cygwin: no exec bits (a file is executable by its #! line), a ps without -o.
case "$(uname -s 2>/dev/null)" in MINGW*|MSYS*|CYGWIN*) FB_WINDOWS=1 ;; *) FB_WINDOWS=0 ;; esac

# pids_ppids: "<pid> <ppid>" per process. MSYS ps has no -o: its columns are PID PPID PGID ...,
# after a header and an optional one-letter status (S, I, O) in front.
pids_ppids() {
  ps -A -o pid= -o ppid= 2>/dev/null && return 0
  ps -e 2>/dev/null | awk 'NR > 1 { i = ($1 ~ /^[0-9]+$/) ? 1 : 2; if ($i ~ /^[0-9]+$/) print $i, $(i + 1) }'
}

# kill_tree <signal> <pid>: the process group <pid> leads; else <pid> and its descendants.
kill_tree() {
  local sig="$1" pid="$2" kids k
  kill -"$sig" -- "-$pid" 2>/dev/null && return 0
  kids="$(pids_ppids | awk -v p="$pid" '
    { par[$1] = $2 }
    END { want[p] = 1; do { more = 0; for (c in par) if ((par[c] in want) && !(c in want)) { want[c] = 1; more = 1 } } while (more)
          for (c in want) if (c != p) print c }')"
  for k in $kids; do kill -"$sig" "$k" 2>/dev/null; done
  kill -"$sig" "$pid" 2>/dev/null
  return 0
}

# find_python: python3, else python, that really runs (Windows has python3.exe stubs that only
# point at the Microsoft Store).
find_python() {
  local c
  for c in python3 python; do
    command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys' >/dev/null 2>&1 </dev/null && { printf '%s\n' "$c"; return 0; }
  done
  return 1
}

# script_file <name>: the manifest file of script <name> (".flowbench/scripts/...").
script_file() {
  local f
  f="$(tmpfile)"; flat "$FB_MANIFEST" >"$f" 2>/dev/null
  awk -F'\t' -v n="$1" '
    $1 ~ /^scripts\.[0-9]+\.name$/ { split($1, a, "."); name[a[2]] = $2 }
    $1 ~ /^scripts\.[0-9]+\.file$/ { split($1, a, "."); file[a[2]] = $2 }
    END { for (k in name) if (name[k] == n && (k in file)) { print file[k]; exit } }' "$f"
  rm -f "$f"
}

script_names() {
  local f
  f="$(tmpfile)"; flat "$FB_MANIFEST" >"$f" 2>/dev/null
  values "$f" '^scripts[.][0-9]+[.]name$' | tr '\n' ' ' | sed 's/ $//'
  rm -f "$f"
}

# A step key is <wf>.<id>, or <wf>.<id>.<n> for an item. A longer key (or one whose third part
# is not a number) is an agent's own check inside its step, e.g. ship.spec.spec-lint: its status
# lives under checks/ and `state` prints it as CHECK, so it never reads as a step.
is_check_key() {
  case "$1" in
    *.*.*.*) return 0 ;;
    *.*.*) case "${1##*.}" in *[!0-9]*) return 0 ;; esac ;;
  esac
  return 1
}

FB_LOCK_REL=".flowbench/lock.json"

# lock_sha <repo-relative path>: the sha256 the lock in the run checkout (the MAIN checkout for a
# run without its own worktree) records for it.
lock_sha() {
  local f
  f="$(tmpfile)"; flat "$FB_CO/$FB_LOCK_REL" >"$f" 2>/dev/null
  awk -F'\t' -v p="$1" '
    $1 ~ /^files\.[0-9]+\.path$/ { split($1, a, "."); path[a[2]] = $2 }
    $1 ~ /^files\.[0-9]+\.sha256$/ { split($1, a, "."); sha[a[2]] = $2 }
    END { for (k in path) if (path[k] == p) { print sha[k]; exit } }' "$f"
  rm -f "$f"
}

# verify_harness_file <repo-relative path> <file> <what>: dies unless <file> has the sha256 that
# the run checkout's lock records for <path>. Agents can edit files in their own checkout, so
# fb.sh runs only the harness's own manifest and scripts.
verify_harness_file() {
  local want got
  [ -f "$FB_CO/$FB_LOCK_REL" ] || die "There is no $FB_LOCK_REL in $FB_CO, so this repo is not dressed and fb.sh cannot tell the harness's own scripts. Run the harness's install.sh."
  want="$(lock_sha "$1")"
  [ -n "$want" ] || die "$3 ($1) is not in $FB_LOCK_REL, so it is not part of the dressed harness. Dress the repo again."
  got="$(sha256_of "$2")"
  [ "$got" = "$want" ] || die "$3 ($1) differs from the dressed harness ($FB_LOCK_REL in $FB_CO), so fb.sh will not run it. Undo the edit (git checkout -- $1) or dress the repo again."
}

# gate_advances <key> <decision>: prints yes, no, unknown (gate not in the manifest) or
# bad:<the decisions> (the gate does not have this decision). A decision advances when the
# manifest says so ("advances": true|false), else when its connection is not a loop.
gate_advances() {
  local f wf id
  wf="${1%%.*}"; id="${1#*.}"
  f="$(tmpfile)"; flat "$FB_MANIFEST" >"$f" 2>/dev/null
  awk -F'\t' -v w="$wf" -v id="$id" -v d="$2" '
    { split($1, a, ".") }
    $1 ~ /^workflows\.[0-9]+\.id$/ { wid[a[2]] = $2 }
    $1 ~ /^workflows\.[0-9]+\.loops\.[0-9]+\.connection$/ { loop[a[2] SUBSEP $2] = 1 }
    $1 ~ /^workflows\.[0-9]+\.gates\.[0-9]+\.step$/ { gstep[a[2] SUBSEP a[4]] = $2 }
    $1 ~ /^workflows\.[0-9]+\.gates\.[0-9]+\.decisions\.[0-9]+\.decision$/ { dec[a[2] SUBSEP a[4] SUBSEP a[6]] = $2 }
    $1 ~ /^workflows\.[0-9]+\.gates\.[0-9]+\.decisions\.[0-9]+\.connection$/ { con[a[2] SUBSEP a[4] SUBSEP a[6]] = $2 }
    $1 ~ /^workflows\.[0-9]+\.gates\.[0-9]+\.decisions\.[0-9]+\.advances$/ { adv[a[2] SUBSEP a[4] SUBSEP a[6]] = $2 }
    END {
      # the gate: <wf>.<id>, or <wf>.<id>.<n> for an instance
      for (pass = 1; pass <= 2; pass++) {
        want = id; if (pass == 2) sub(/\.[^.]*$/, "", want)
        for (g in gstep) { split(g, b, SUBSEP); if (wid[b[1]] == w && gstep[g] == want) { W = b[1]; G = b[2]; break } }
        if (G != "") break
      }
      if (G == "") { print "unknown"; exit }
      all = ""
      for (k in dec) {
        split(k, b, SUBSEP); if (b[1] != W || b[2] != G) continue
        all = all (all == "" ? "" : ", ") dec[k]
        if (dec[k] != d) continue
        if (k in adv) { print (adv[k] == "true" ? "yes" : "no"); exit }
        print ((W SUBSEP con[k]) in loop ? "no" : "yes"); exit
      }
      print "bad:" all
    }' "$f"
  rm -f "$f"
}

# ───────────────────────── subcommands ─────────────────────────

# base_ref <name>: <name> as a ref a run branch can start from: the local branch when it exists,
# else origin/<name>, else any commit it names.
base_ref() {
  if git -C "$FB_MAIN" show-ref --verify --quiet "refs/heads/$1"; then printf '%s\n' "$1"; return 0; fi
  if git -C "$FB_MAIN" show-ref --verify --quiet "refs/remotes/origin/$1"; then printf 'origin/%s\n' "$1"; return 0; fi
  git -C "$FB_MAIN" rev-parse --verify --quiet "$1^{commit}" >/dev/null && { printf '%s\n' "$1"; return 0; }
  return 1
}

# run_base: where a new run branch starts: FLOWBENCH_BASE (HEAD = the current commit), else
# the default branch, local when it exists, else origin/<default>.
run_base() {
  local b
  b="$(config_or FLOWBENCH_BASE "")"
  [ "$b" = HEAD ] && { printf 'HEAD\n'; return 0; }
  [ -n "$b" ] || b="$(default_branch)" || return 1
  base_ref "$b"
}

# wt_base: where a new run's own worktree starts: FLOWBENCH_BASE when it names a branch, else
# the main checkout's HEAD (the commit the app dressed). When the main checkout is on a run
# branch (flowbench/*, left there by a run started without --worktree), the default branch
# instead, so a run never starts from another run's work.
wt_base() {
  local b
  b="$(config_or FLOWBENCH_BASE "")"
  [ "$b" = HEAD ] && b=""
  case "$(current_branch)" in
    flowbench/*) [ -n "$b" ] || b="$(default_branch)" || return 1 ;;
    *) [ -n "$b" ] || { printf 'HEAD\n'; return 0; } ;;
  esac
  base_ref "$b"
}

# same_harness <rev>: <rev> has the same .flowbench/ tree and lock as HEAD.
# It compares the committed trees (git object ids: content and mode), never the working files.
# The paths go to ls-tree as their own arguments: a "<rev>:<path>" argument with a slash in
# <rev> (origin/main:.claude/...) is rewritten as a path list by Git Bash before git sees it.
same_harness() {
  local a b
  a="$(git -C "$FB_MAIN" rev-parse --verify --quiet "$1^{commit}" 2>/dev/null)" || return 1
  b="$(git -C "$FB_MAIN" rev-parse --verify --quiet "HEAD^{commit}" 2>/dev/null)" || return 1
  [ "$a" = "$b" ] && return 0
  [ "$(git -C "$FB_MAIN" ls-tree --full-tree "$a" -- .flowbench "$FB_LOCK_REL" 2>/dev/null)" = \
    "$(git -C "$FB_MAIN" ls-tree --full-tree "$b" -- .flowbench "$FB_LOCK_REL" 2>/dev/null)" ]
}

# native_path <path>: as the caller's tools want it (C:/... on Git Bash, which they cannot map).
native_path() {
  if [ "$FB_WINDOWS" -eq 1 ] && command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s\n' "$1"; fi
}

# ensure_run_worktree <rel> <branch>: the run's worktree exists (made again from its branch
# when someone removed it).
ensure_run_worktree() {
  local wt="$FB_MAIN/$1"
  [ -e "$wt/.git" ] && return 0
  git -C "$FB_MAIN" worktree prune >/dev/null 2>&1
  mkdir -p "$(dirname "$wt")"
  git -C "$FB_MAIN" worktree add -q "$wt" "$2" >&2 || {
    printf 'fb.sh: cannot make the run worktree %s again from branch %s. Fix the git error above, then run this again.\n' "$1" "$2" >&2
    exit 1
  }
}

cmd_run_start() {
  local use="usage: fb.sh run-start <command> [--new | --resume <id>] [--worktree]"
  local command="" new=0 resume="" wtmode=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --new) new=1; shift ;;
      --worktree) wtmode=1; shift ;;
      --resume) [ $# -ge 2 ] && [ -n "$2" ] || die "--resume needs a run id. $use"
                resume="$2"; shift 2 ;;
      -*) die "Unknown option \"$1\". $use" ;;
      *) [ -z "$command" ] && command="$1"; shift ;;
    esac
  done
  command="${command#/}"
  [ -n "$command" ] || die "$use"
  need_key "$command"
  [ "$new" -eq 1 ] && [ -n "$resume" ] && die "Give --new or --resume, not both. $use"
  mkdir -p "$FB_RUNS" || die "Cannot create $FB_RUNS."
  local use_branch=0 br w
  if [ "$(config_or FLOWBENCH_BRANCH on)" != off ] && in_git; then use_branch=1; fi
  if [ "$new" -eq 0 ]; then
    local d last="" best="" o top inrun=0
    if [ -n "$resume" ]; then
      # --resume <id>: that run, or nothing (no dirty-tree check, as for any resume)
      if ! valid_key "$resume" || [ ! -f "$FB_RUNS/$resume/run.env" ]; then
        printf 'fb.sh: there is no run "%s" under %s.\n' "$resume" "$FB_RUNS" >&2; exit 1
      fi
      o="$(env_value "$FB_RUNS/$resume/run.env" command)"
      if [ "$o" != "$command" ]; then
        printf 'fb.sh: run %s belongs to /%s, not /%s. Resume it with: fb.sh run-start %s --resume %s\n' "$resume" "$o" "$command" "$o" "$resume" >&2; exit 1
      fi
      if run_finished "$FB_RUNS/$resume" "$command"; then
        printf 'fb.sh: run %s is finished, so there is nothing to resume. Start a new one with: fb.sh run-start %s --new\n' "$resume" "$command" >&2; exit 1
      fi
      last="$resume"
    else
      # a run with its own worktree is resumed only from that worktree (or with --resume);
      # inside a run's worktree, or with --worktree, no run without one is
      top="$(phys "$FB_TOP")"
      case "$top/" in "$(phys "$FB_MAIN")/.work/run-wt/"*) inrun=1 ;; esac
      for d in "$FB_RUNS"/*; do
        [ -f "$d/run.env" ] || continue
        [ "$(env_value "$d/run.env" command)" = "$command" ] || continue
        w="$(env_value "$d/run.env" worktree 2>/dev/null)"
        if [ -n "$w" ]; then [ "$(phys "$FB_MAIN/$w")" = "$top" ] || continue
        elif [ "$inrun" -eq 1 ] || [ "$wtmode" -eq 1 ]; then continue
        fi
        run_finished "$d" "$command" && continue
        o="$(run_order "$(basename "$d")" "$command")"
        if [ -z "$last" ] || [[ "$o" > "$best" ]] || [ "$o" = "$best" ]; then last="$(basename "$d")"; best="$o"; fi
      done
    fi
    if [ -n "$last" ]; then
      br="$(env_value "$FB_RUNS/$last/run.env" branch 2>/dev/null)"
      w="$(env_value "$FB_RUNS/$last/run.env" worktree 2>/dev/null)"
      if [ -n "$w" ]; then
        # its own worktree: nothing changes in the main checkout
        ensure_run_worktree "$w" "$br"
        printf 'BRANCH %s\n' "$br"
        printf 'DIR %s\n' "$(native_path "$FB_MAIN/$w")"
      elif [ "$use_branch" -eq 1 ] && [ -n "$br" ]; then
        if [ "$(current_branch)" != "$br" ]; then
          git -C "$FB_MAIN" checkout -q "$br" >&2 || {
            printf 'fb.sh: cannot check out the run branch %s in %s. Commit or stash your changes, then run this again.\n' "$br" "$FB_MAIN" >&2
            exit 1
          }
        fi
        printf 'BRANCH %s\n' "$br"
      fi
      printf 'RESUME %s\n' "$last"; return 0
    fi
  fi
  local from=""
  if [ "$wtmode" -eq 1 ]; then
    # its own worktree: the main checkout is left as it is, so its uncommitted changes do not matter
    in_git || { printf 'fb.sh: %s is not a git repository, so a run cannot have its own worktree. Run it without --worktree.\n' "$FB_MAIN" >&2; exit 1; }
    from="$(wt_base)" || {
      printf 'fb.sh: %s is on a run branch (%s) and fb.sh cannot tell the default branch to start from: no origin/HEAD, no main or master. Check out your own branch there, or add a line FLOWBENCH_DEFAULT_BRANCH=<name> to .flowbench/config.env.\n' "$FB_MAIN" "$(current_branch)" >&2
      exit 1
    }
  else
    # a new run commits whatever the checkout holds, so it starts only from a clean tree
    if in_git; then
      local dirty nd
      dirty="$(git -C "$FB_MAIN" status --porcelain --untracked-files=all 2>/dev/null | cut -c4-)"
      if [ -n "$dirty" ]; then
        nd="$(printf '%s\n' "$dirty" | wc -l | tr -d ' ')"
        printf 'fb.sh: %s has %s uncommitted change%s (%s%s). A run commits everything in the checkout, so it would carry them onto its branch. Commit them, or stash them (git stash -u), then run this again.\n' \
          "$FB_MAIN" "$nd" "$([ "$nd" -gt 1 ] && printf s)" "$(printf '%s\n' "$dirty" | head -n 5 | tr '\n' ' ' | sed 's/ $//')" "$([ "$nd" -gt 5 ] && printf ', ...')" >&2
        exit 1
      fi
    fi
    if [ "$use_branch" -eq 1 ]; then
      from="$(run_base)" || {
        printf 'fb.sh: cannot tell which branch a run starts from: no origin/HEAD, no main or master. Add a line FLOWBENCH_DEFAULT_BRANCH=<name> to .flowbench/config.env (or FLOWBENCH_BASE=HEAD to start from the current commit).\n' >&2
        exit 1
      }
    fi
  fi
  if [ -n "$from" ] && [ "$from" != HEAD ] && ! same_harness "$from"; then
    printf 'fb.sh: %s does not hold the harness this checkout has (.flowbench/ or %s differ), and a new run starts from %s. Commit the harness on %s first (merge it there), or set FLOWBENCH_BASE=HEAD in .flowbench/config.env to start from the current commit.\n' "$from" "$FB_LOCK_REL" "$from" "$from" >&2
    exit 1
  fi
  local base id n=1
  base="$command-$(date -u +%Y%m%d-%H%M%S)"
  id="$base"
  until mkdir "$FB_RUNS/$id" 2>/dev/null; do
    n=$((n + 1)); id="$base-$n"
    [ "$n" -lt 1000 ] || die "Cannot create a run folder under $FB_RUNS."
  done
  local dir="$FB_RUNS/$id" wtrel="" sha cur
  br=""
  if [ "$wtmode" -eq 1 ]; then
    br="flowbench/$id"; wtrel=".work/run-wt/$id"
    # the commit, not the ref: a branch made from origin/<x> would track it
    sha="$(git -C "$FB_MAIN" rev-parse --verify --quiet "$from^{commit}" 2>/dev/null)"
    if [ "$from" = HEAD ]; then cur="$(current_branch)"; [ -n "$cur" ] && from="$cur"; fi
    mkdir -p "$FB_MAIN/.work/run-wt"
    if [ -z "$sha" ] || ! git -C "$FB_MAIN" worktree add -q -b "$br" "$FB_MAIN/$wtrel" "$sha" >&2; then
      rm -rf "$dir"
      printf 'fb.sh: cannot create the run worktree %s on branch %s in %s. Fix the git error above, then run this again.\n' "$wtrel" "$br" "$FB_MAIN" >&2
      exit 1
    fi
  elif [ "$use_branch" -eq 1 ]; then
    br="flowbench/$id"
    git -C "$FB_MAIN" checkout -q --no-track -b "$br" "$from" >&2 || {
      rm -rf "$dir"
      printf 'fb.sh: cannot create the run branch %s in %s. Fix the git error above, or set FLOWBENCH_BRANCH=off in .flowbench/config.env.\n' "$br" "$FB_MAIN" >&2
      exit 1
    }
  fi
  mkdir -p "$dir/steps" "$dir/loops" "$dir/gates"
  printf 'command=%s\nstarted=%s\nkit=%s\n' "$command" "$(now)" "$FB_KIT_VERSION" >"$dir/run.env"
  [ -n "$br" ] && printf 'branch=%s\nbase=%s\n' "$br" "$from" >>"$dir/run.env"
  [ -n "$wtrel" ] && printf 'worktree=%s\n' "$wtrel" >>"$dir/run.env"
  printf '# Run %s\n\n' "$id" >"$dir/log.md"
  append_log "$dir" "run started (/$command)${br:+ on branch $br from $from}${wtrel:+ in $wtrel}"
  [ -n "$br" ] && printf 'BRANCH %s\n' "$br"
  [ -n "$wtrel" ] && printf 'DIR %s\n' "$(native_path "$FB_MAIN/$wtrel")"
  printf 'RUN %s\n' "$id"
}

cmd_state() {
  [ $# -ge 1 ] || die "usage: fb.sh state <run>"
  local dir f k br
  dir="$(run_dir "$1")" || exit 2
  for f in "$dir"/steps/*.status; do
    [ -f "$f" ] || continue; k="$(basename "$f" .status)"
    printf 'STEP %s %s\n' "$k" "$(first_line "$f")"
  done
  for f in "$dir"/checks/*.status; do
    [ -f "$f" ] || continue; k="$(basename "$f" .status)"
    printf 'CHECK %s %s\n' "$k" "$(first_line "$f")"
  done
  for f in "$dir"/gates/*.decision; do
    [ -f "$f" ] || continue; k="$(basename "$f" .decision)"
    if [ -s "$dir/gates/$k.comment" ]; then
      printf 'GATE %s %s "%s"\n' "$k" "$(first_line "$f")" "$(tr '\n\r\t' '   ' <"$dir/gates/$k.comment" | sed 's/ *$//')"
    else
      printf 'GATE %s %s\n' "$k" "$(first_line "$f")"
    fi
  done
  local c mx t st
  for f in "$dir"/loops/*.count; do
    [ -f "$f" ] || continue; k="$(basename "$f" .count)"
    printf 'LOOP %s %s\n' "$k" "$(first_line "$f")"
  done
  # a retry pass that has not got past its loop's target step yet (attempt stored max + target)
  for f in "$dir"/loops/*.count; do
    [ -f "$f" ] || continue; k="$(basename "$f" .count)"
    c="$(first_line "$f")"; mx="$(first_line "$dir/loops/$k.max")"; t="$(first_line "$dir/loops/$k.target")"
    case "$c" in ''|0|*[!0-9]*) continue ;; esac
    [ -n "$mx" ] && [ -n "$t" ] || continue
    st="$(first_line "$dir/steps/$t.status")"
    [ "$st" = "done" ] || [ "$st" = skip ] || printf 'RETRY %s %s/%s\n' "$k" "$c" "$mx"
  done
  if [ -f "$dir/halted" ]; then
    awk -F'\t' 'NR == 1 { r = $0; sub(/^[^\t]*\t?/, "", r); print "HALTED " $1 (r == "" ? "" : " " r) }' "$dir/halted"
  fi
  for f in "$dir"/waits/*.wait; do
    [ -f "$f" ] || continue; k="$(basename "$f" .wait)"
    awk -v k="$k" '
      { sub(/\r$/, "") }
      index($0, "kind=") == 1 { kind = substr($0, 6) }
      index($0, "question=") == 1 { q = substr($0, 10) }
      END { gsub(/[^A-Za-z0-9._-]/, "", kind); gsub(/"/, "\047", q); printf "WAIT %s %s \"%s\"\n", k, kind, q }' "$f"
  done
  br="$(env_value "$dir/run.env" branch 2>/dev/null)"
  [ -n "$br" ] && printf 'BRANCH %s\n' "$br"
  return 0
}

set_status() { # dir, key, status
  write_file "$1/steps/$2.status" "$3"
}

cmd_step() {
  [ $# -ge 3 ] || die "usage: fb.sh step <run> <key> start|done|failed|rejected|blocked|skip [\"note\"]"
  local dir key="$2" status="$3" note="${4:-}"
  dir="$(run_dir "$1")" || exit 2
  need_key "$key"
  case "$status" in
    start|done|failed|rejected|blocked|skip) ;;
    *) die "Unknown status \"$status\": use start, done, failed, rejected, blocked or skip." ;;
  esac
  set_status "$dir" "$key" "$status"
  # a step starting again lifts its own halt (or its items' or its parent's), never one beside it
  if [ "$status" = "start" ] && [ -f "$dir/halted" ]; then
    hk="$(head -n 1 "$dir/halted" | cut -f1)"
    case "$key" in "$hk" | "$hk".*) clear_halt_wait "$dir"; rm -f "$dir/halted" ;; *) case "$hk" in "$key".*) clear_halt_wait "$dir"; rm -f "$dir/halted" ;; esac ;; esac
  fi
  # its own halt's card goes too, even when a later halt beside it is the run's latest
  if [ "$status" = "start" ] && [ "$(env_value "$dir/waits/$key.wait" kind 2>/dev/null)" = halt ]; then rm -f "$dir/waits/$key.wait"; fi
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
  printf '%s\t%s\n' "$key" "$(printf '%s' "$reason" | tr '\n\t' '  ')" >"$dir/halted"
  write_wait "$dir" "$key" halt "$reason" retry,abandon "" "" ""
  append_log "$dir" "HALTED $key${reason:+: $reason}"
  printf 'HALTED %s\n' "$key"
}

# one_line <text>: newlines, CRs and tabs flattened to spaces, trailing spaces dropped.
one_line() { printf '%s' "$1" | tr '\n\r\t' '   ' | sed 's/ *$//'; }

# write_wait <dir> <key> <kind> <question> <answers> <comment> <show> <ask>: writes
# waits/<key>.wait atomically (key=value lines, one value per line, '"' in the question as "'").
# Asking the same open wait again (every field but since equal) keeps its since, so a re-asked
# gate stays the same item.
write_wait() {
  local f="$1/waits/$2.wait" since
  mkdir -p "$1/waits" || die "Cannot create $1/waits."
  {
    printf 'kind=%s\n' "$3"
    printf 'question=%s\n' "$(one_line "$4" | tr '"' "'")"
    printf 'answers=%s\n' "$(one_line "$5")"
    printf 'comment=%s\n' "$(one_line "$6")"
    printf 'show=%s\n' "$(one_line "$7")"
    printf 'ask=%s\n' "$(one_line "$8")"
  } >"$f.tmp.$$" || die "Cannot write $f."
  since=""
  if [ -f "$f" ] && [ "$(grep -v '^since=' "$f")" = "$(cat "$f.tmp.$$")" ]; then
    since="$(env_value "$f" since 2>/dev/null)"
  fi
  [ -n "$since" ] || since="$(now)"
  printf 'since=%s\n' "$since" >>"$f.tmp.$$" && mv -f "$f.tmp.$$" "$f"
}

# clear_halt_wait <dir>: removes the wait the halt in <dir>/halted wrote (when it is still a halt's).
clear_halt_wait() {
  local k
  [ -f "$1/halted" ] || return 0
  k="$(awk -F'\t' 'NR == 1 { print $1 }' "$1/halted")"
  if [ -n "$k" ] && valid_key "$k" && [ "$(env_value "$1/waits/$k.wait" kind 2>/dev/null)" = halt ]; then rm -f "$1/waits/$k.wait"; fi
  return 0
}

# need_list <option> <value>: a comma list of decisions (letters, digits, '.', '-', '_').
need_list() {
  local IFS=, w
  [ -n "$2" ] || die "$1 needs a comma list of decisions, e.g. approve,reject."
  for w in $2; do valid_key "$w" || die "\"$w\" in $1 is not a valid decision: use letters, digits, '.', '-' and '_' only."; done
  case "$2" in ,*|*,|*,,*) die "$1 has an empty item: \"$2\"." ;; esac
}

cmd_wait() {
  local use="usage: fb.sh wait <run> <key> gate \"<question>\" --answers a,b[,...] [--comment-on a,...] [--show p,...] [--ask \"<who>\"]"
  [ $# -ge 4 ] || die "$use"
  local run="$1" dir key="$2" kind="$3" question="$4" answers="" comment="" show="" ask="" p rel out="" a
  dir="$(run_dir "$run")" || exit 2
  need_key "$key"
  [ "$kind" = gate ] || die "\"$kind\" is not a kind of wait: use gate (a halt writes its own wait). $use"
  shift 4
  while [ $# -gt 0 ]; do
    case "$1" in
      --answers) [ $# -ge 2 ] || die "--answers needs a comma list. $use"; answers="$2"; shift 2 ;;
      --comment-on) [ $# -ge 2 ] || die "--comment-on needs a comma list. $use"; comment="$2"; shift 2 ;;
      --show) [ $# -ge 2 ] || die "--show needs a comma list of paths. $use"; show="${show:+$show,}$2"; shift 2 ;;
      --ask) [ $# -ge 2 ] || die "--ask needs who is asked. $use"; ask="$2"; shift 2 ;;
      *) die "Unknown option \"$1\" for wait. $use" ;;
    esac
  done
  [ -n "$answers" ] || die "--answers is required. $use"
  need_list --answers "$answers"
  if [ -n "$comment" ]; then
    need_list --comment-on "$comment"
    local IFS=,
    for a in $comment; do
      case ",$answers," in *",$a,"*) ;; *) die "\"$a\" in --comment-on is not one of --answers ($answers)." ;; esac
    done
    unset IFS
  fi
  # each --show path (a file or a folder): repo-relative, or a run relpath (".work/runs/<run>/"
  # optional); stored repo-relative
  if [ -n "$show" ]; then
    local IFS=,
    for p in $show; do
      [ -n "$p" ] || continue
      # a folder may end in "/" and need not exist yet
      rel="$(rel_of "$run" "${p%/}")" || die "\"$p\" in --show is not a safe path: give a repo-relative path or one in the run folder (no \"..\", not absolute)."
      p="${p#./}"
      case "$p" in
        ".work/runs/$run/"*) ;;
        *) [ -e "$dir/$rel" ] && p=".work/runs/$run/$rel" ;;
      esac
      out="${out:+$out,}$p"
    done
    unset IFS
  fi
  write_wait "$dir" "$key" gate "$question" "$answers" "$comment" "$out" "$ask"
  append_log "$dir" "WAIT $key gate"
  printf 'WAITING %s\n' "$key"
}

cmd_gate() {
  [ $# -ge 3 ] || die "usage: fb.sh gate <run> <key> <decision> [\"comment\"]"
  local dir key="$2" decision="$3" comment="${4:-}" adv status
  dir="$(run_dir "$1")" || exit 2
  need_key "$key"
  valid_key "$decision" || die "\"$decision\" is not a valid decision."
  adv="$(gate_advances "$key" "$decision")"
  case "$adv" in
    bad:*) die "\"$decision\" is not a decision of gate $key: use one of ${adv#bad:}." ;;
    no) status=rejected ;;
    *) status="done" ;;
  esac
  write_file "$dir/gates/$key.decision" "$decision"
  if [ -n "$comment" ]; then printf '%s\n' "$comment" >"$dir/gates/$key.comment"; else rm -f "$dir/gates/$key.comment"; fi
  set_status "$dir" "$key" "$status"
  rm -f "$dir/waits/$key.wait"
  append_log "$dir" "GATE $key $decision${comment:+: $comment}"
  printf 'GATE %s %s\n' "$key" "$decision"
}

# clear_key <dir> <key> <keep>: forget key K and every key starting "K." (step status, loop
# count, gate decision, check status), except the loop counter <keep>. Feedback is never cleared.
clear_key() {
  local dir="$1" k="$2" keep="$3" f b sub ext
  for sub in steps:status checks:status loops:count gates:decision gates:comment; do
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
  [ $# -ge 3 ] || die "usage: fb.sh attempt <run> <loop> <max> [--feedback \"<text>\" | --feedback-from <relpath>] [resetkey...]"
  local run="$1" dir loop="$2" max="$3" count k fb_text="" fb_from="" have_fb=0 rel
  dir="$(run_dir "$run")" || exit 2
  need_key "$loop"
  case "$max" in ''|*[!0-9]*) die "max must be a whole number, got \"$max\"." ;; esac
  shift 3
  local resets=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --feedback) [ $# -ge 2 ] || die "--feedback needs the text."
                  [ "$have_fb" -eq 0 ] || die "Give --feedback or --feedback-from once."
                  fb_text="$2"; have_fb=1; shift 2 ;;
      --feedback-from) [ $# -ge 2 ] || die "--feedback-from needs a path in the run folder."
                  [ "$have_fb" -eq 0 ] || die "Give --feedback or --feedback-from once."
                  rel="$(need_rel "$run" "$2")" || exit 2
                  [ -f "$dir/$rel" ] || die "No file $rel in the run folder ($dir)."
                  fb_from="$dir/$rel"; have_fb=2; shift 2 ;;
      -*) die "Unknown option \"$1\" for attempt." ;;
      *) need_key "$1"; resets="$resets $1"; shift ;;
    esac
  done
  mkdir -p "$dir/loops"
  if [ "$have_fb" -eq 1 ]; then printf '%s\n' "$fb_text" >"$dir/loops/$loop.feedback.tmp.$$" && mv -f "$dir/loops/$loop.feedback.tmp.$$" "$dir/loops/$loop.feedback"
  elif [ "$have_fb" -eq 2 ]; then cat "$fb_from" >"$dir/loops/$loop.feedback.tmp.$$" && mv -f "$dir/loops/$loop.feedback.tmp.$$" "$dir/loops/$loop.feedback"
  fi
  count="$(first_line "$dir/loops/$loop.count")"
  case "$count" in ''|*[!0-9]*) count=0 ;; esac
  if [ "$count" -ge "$max" ]; then
    append_log "$dir" "EXHAUSTED $loop $max/$max"
    printf 'EXHAUSTED %s/%s\n' "$max" "$max"
    return 0
  fi
  count=$((count + 1))
  for k in $resets; do clear_key "$dir" "$k" "$loop"; done
  write_file "$dir/loops/$loop.count" "$count"
  write_file "$dir/loops/$loop.max" "$max"
  # the first reset key is the step the loop goes back to: `state` prints RETRY until it is done
  set -- $resets
  if [ $# -ge 1 ]; then write_file "$dir/loops/$loop.target" "$1"; else rm -f "$dir/loops/$loop.target"; fi
  append_log "$dir" "ATTEMPT $loop $count/$max${resets:+ (re-runs:$resets)}"
  printf 'ATTEMPT %s/%s\n' "$count" "$max"
}

cmd_feedback() {
  [ $# -ge 2 ] || die "usage: fb.sh feedback <run> <loop>"
  local dir
  dir="$(run_dir "$1")" || exit 2
  need_key "$2"
  [ -f "$dir/loops/$2.feedback" ] && cat "$dir/loops/$2.feedback"
  return 0
}

# next-path <run> <relpath with <attempt>> [--last]: the path with <attempt> replaced by the
# next number of a per-run sequence for that path. Loop resets never touch it, so a report is
# never written twice. --last prints the number given last (the first one when none was).
cmd_next_path() {
  local use="usage: fb.sh next-path <run> <relpath with <attempt>> [--last]"
  [ $# -ge 2 ] || die "$use"
  local run="$1" dir tpl="$2" last=0 name n rel
  dir="$(run_dir "$run")" || exit 2
  case "${3:-}" in '') ;; --last) last=1 ;; *) die "Unknown option \"$3\". $use" ;; esac
  case "$tpl" in *'<attempt>'*|*'{attempt}'*) ;; *) die "\"$tpl\" has no <attempt> to number. $use" ;; esac
  tpl="${tpl#./}"; tpl="${tpl#".work/runs/$run/"}"
  need_rel "$run" "$(printf '%s\n' "$tpl" | sed 's/<attempt>/1/g; s/{attempt}/1/g')" >/dev/null || exit 2
  name="$(printf '%s' "$tpl" | tr -c 'A-Za-z0-9._-' '_')"
  mkdir -p "$dir/seq"
  n="$(first_line "$dir/seq/$name.count")"
  case "$n" in ''|*[!0-9]*) n=0 ;; esac
  if [ "$last" -eq 0 ] || [ "$n" -eq 0 ]; then n=$((n + 1)); write_file "$dir/seq/$name.count" "$n"; fi
  rel="$(printf '%s\n' "$tpl" | sed "s/<attempt>/$n/g; s/{attempt}/$n/g")"
  printf 'NEXT .work/runs/%s/%s\n' "$run" "$rel"
}

cmd_reset_loop() {
  [ $# -ge 2 ] || die "usage: fb.sh reset-loop <run> <loop> [<halted key>]"
  local dir loop="$2" k key="${3:-}"
  dir="$(run_dir "$1")" || exit 2
  need_key "$loop"
  [ -z "$key" ] || need_key "$key"
  rm -f "$dir/loops/$loop.count"
  if [ -n "$key" ]; then
    # with the halt it answers: that halt only (others side by side keep theirs)
    if [ "$(first_line "$dir/steps/$key.status")" = blocked ]; then rm -f "$dir/steps/$key.status"; fi
    if [ "$(env_value "$dir/waits/$key.wait" kind 2>/dev/null)" = halt ]; then rm -f "$dir/waits/$key.wait"; fi
    if [ -f "$dir/halted" ] && [ "$(awk -F'\t' 'NR == 1 { print $1 }' "$dir/halted")" = "$key" ]; then rm -f "$dir/halted"; fi
  elif [ -f "$dir/halted" ]; then
    k="$(awk -F'\t' 'NR == 1 { print $1 }' "$dir/halted")"
    if [ -n "$k" ] && valid_key "$k" && [ "$(first_line "$dir/steps/$k.status")" = blocked ]; then rm -f "$dir/steps/$k.status"; fi
    clear_halt_wait "$dir"
    rm -f "$dir/halted"
  fi
  append_log "$dir" "RESET $loop"
  printf 'RESET %s\n' "$loop"
}

cmd_abandon() {
  [ $# -ge 1 ] || die "usage: fb.sh abandon <run> \"<reason>\""
  local dir reason="${2:-}"
  dir="$(run_dir "$1")" || exit 2
  printf '%s\t%s\n' "$(now)" "$(printf '%s' "$reason" | tr '\n\t' '  ')" >"$dir/abandoned"
  rm -f "$dir"/waits/*.wait
  append_log "$dir" "ABANDONED${reason:+: $reason}"
  printf 'ABANDONED %s\n' "$1"
}

cmd_put() {
  [ $# -ge 2 ] || die "usage: fb.sh put <run> <relpath> < file"
  local dir rel
  dir="$(run_dir "$1")" || exit 2
  rel="$(need_rel "$1" "$2")" || exit 2
  mkdir -p "$(dirname "$dir/$rel")" || die "Cannot create the folder for $rel."
  cat >"$dir/$rel.tmp.$$" && mv -f "$dir/$rel.tmp.$$" "$dir/$rel" || { rm -f "$dir/$rel.tmp.$$"; die "Cannot write $dir/$rel."; }
  printf 'PUT %s\n' "$rel"
}

cmd_path() {
  [ $# -ge 2 ] || die "usage: fb.sh path <run> <relpath>"
  local dir rel
  dir="$(run_dir "$1")" || exit 2
  rel="$(need_rel "$1" "$2")" || exit 2
  printf '%s\n' "$dir/$rel"
}

# gather: the copies of a dispatched workflow each wrote a file in their own folder
# (copies/<n>/...); write them as one file at <out-relpath>, in item order. Markdown and text
# get a "## <item>" section per copy (the item's line from `step <key>.<n> start "<item>"`),
# JSON an array. A copy that wrote nothing is left out.
cmd_gather() {
  local use="usage: fb.sh gather <run> <out-relpath> <key> <relpath with {n}>"
  [ $# -ge 4 ] || die "$use"
  local run="$1" dir out tpl="$4" key="$3" ns n rel item got=0 json=0 sep=""
  dir="$(run_dir "$run")" || exit 2
  need_key "$key"
  out="$(need_rel "$run" "${2#".work/runs/$run/"}")" || exit 2
  case "$tpl" in *'{n}'*) ;; *) die "\"$tpl\" has no {n} for the copy number. $use" ;; esac
  tpl="${tpl#./}"; tpl="${tpl#".work/runs/$run/"}"
  need_rel "$run" "$(printf '%s\n' "$tpl" | sed 's/{n}/1/g')" >/dev/null || exit 2
  ns="$( { for f in "$dir/steps/$key".*.status; do [ -f "$f" ] || continue; n="${f#"$dir/steps/$key."}"; n="${n%.status}"; case "$n" in ''|*[!0-9]*) ;; *) printf '%s\n' "$n" ;; esac; done; printf '1\n'; } | sort -n -u)"
  case "$out" in *.json) json=1 ;; esac
  mkdir -p "$(dirname "$dir/$out")" || die "Cannot create the folder for $out."
  {
    if [ "$json" -eq 1 ]; then printf '[\n'; fi
    for n in $ns; do
      rel="$(printf '%s\n' "$tpl" | sed "s/{n}/$n/g")"
      [ -f "$dir/$rel" ] || continue
      if [ "$json" -eq 1 ]; then
        printf '%s' "$sep"; cat "$dir/$rel"; sep=",
"
      else
        item="$(grep -F " STEP $key.$n start: " "$dir/log.md" 2>/dev/null | tail -n 1 | sed "s/^.* STEP $key\.$n start: //; s/^[-*+] \{1,\}//; s/^[0-9]\{1,\}[.)] \{1,\}//")"
        [ "$got" -gt 0 ] && printf '\n'
        printf '## %s\n\n' "${item:-Item $n}"
        cat "$dir/$rel"
      fi
      got=$((got + 1))
    done
    if [ "$json" -eq 1 ]; then printf '\n]\n'; fi
  } >"$dir/$out.tmp.$$" && mv -f "$dir/$out.tmp.$$" "$dir/$out" || { rm -f "$dir/$out.tmp.$$"; die "Cannot write $dir/$out."; }
  append_log "$dir" "GATHER $key $out ($got)"
  printf 'GATHER %s %s (%s)\n' "$key" "$out" "$got"
}

cmd_commit() {
  [ $# -ge 2 ] || die "usage: fb.sh commit <run> \"<message>\""
  local dir msg="$2" sha
  dir="$(run_dir "$1")" || exit 2
  use_run "$dir"
  [ -n "$msg" ] || die "Give a commit message."
  in_git || die "$FB_CO is not a git repository, so there is nothing to commit to."
  (cd "$FB_CO" && git add -A) >&2 || { printf 'fb.sh: git add failed in %s.\n' "$FB_CO" >&2; exit 1; }
  if git -C "$FB_CO" diff --cached --quiet; then
    printf 'NOTHING TO COMMIT\n'; return 0
  fi
  # run files under .work/ stay out of the repo (gitignored); worktree agents read them with `fb.sh path`
  append_log "$dir" "COMMIT: $msg"
  git -C "$FB_CO" commit -q -m "$msg" >&2 || { printf 'fb.sh: git commit failed in %s (see above).\n' "$FB_CO" >&2; exit 1; }
  sha="$(git -C "$FB_CO" rev-parse HEAD)"
  printf 'COMMITTED %s\n' "$sha"
}

cmd_integrate() {
  [ $# -ge 2 ] || die "usage: fb.sh integrate <run> <branch...>"
  local run="$1" dir b n=0 gd out
  dir="$(run_dir "$run")" || exit 2
  use_run "$dir"
  shift
  in_git || die "$FB_CO is not a git repository, so there is nothing to integrate."
  [ -n "$(current_branch)" ] || die "The run checkout $FB_CO is not on a branch. Check out the run branch first."
  gd="$(git -C "$FB_CO" rev-parse --absolute-git-dir 2>/dev/null || printf '%s/.git' "$FB_CO")"
  out="$(tmpfile)"
  for b in "$@"; do
    if ! git -C "$FB_CO" rev-parse --verify --quiet "$b^{commit}" >/dev/null; then
      printf 'fb.sh: there is no branch "%s" to integrate.\n' "$b" >&2
      append_log "$dir" "INTEGRATE FAILED $b (no such branch)"
      rm -f "$out"; printf 'INTEGRATE FAILED %s\n' "$b"; return 1
    fi
    if git -C "$FB_CO" merge --no-ff --no-edit -q -m "flowbench $run: integrate $b" "$b" >"$out" 2>&1; then
      n=$((n + 1))
      printf '%s\n' "$b" >>"$dir/integrated"
      append_log "$dir" "INTEGRATED $b"
      printf 'INTEGRATED %s\n' "$b"
    else
      cat "$out" >&2
      git -C "$FB_CO" diff --name-only --diff-filter=U 2>/dev/null | sed 's/^/conflict in /'
      [ -f "$gd/MERGE_HEAD" ] && git -C "$FB_CO" merge --abort >/dev/null 2>&1
      append_log "$dir" "CONFLICT $b (merge aborted)"
      rm -f "$out"
      printf 'CONFLICT %s\n' "$b"
      printf 'INTEGRATE FAILED %s\n' "$b"
      return 1
    fi
  done
  rm -f "$out"
  printf 'INTEGRATE OK %s\n' "$n"
}

# interpreted <file>: fb.sh runs it through bash, python or node, so it needs no exec bit.
interpreted() { case "$1" in *.sh|*.bash|*.py|*.mjs|*.cjs|*.js) return 0 ;; esac; return 1; }

# run_cmd <mode check|script> <run> <key> [--timeout s] [--stdout <relpath>] <script-name> [args...]
run_cmd() {
  local mode="$1"; shift
  local use="usage: fb.sh $mode <run> <key> [--timeout s] [--stdout <relpath>] <script-name> [args...]"
  [ $# -ge 3 ] || die "$use"
  local run="$1" dir key="$2" timeout="" stdout="" rel
  dir="$(run_dir "$run")" || exit 2
  use_run "$dir"
  need_key "$key"
  shift 2
  while [ $# -gt 0 ]; do
    case "$1" in
      --timeout) [ $# -ge 2 ] || die "--timeout needs a number of seconds."; timeout="$2"; shift 2 ;;
      --stdout) [ $# -ge 2 ] || die "--stdout needs a path in the run folder."
                rel="$(need_rel "$run" "$2")" || exit 2; stdout="$dir/$rel"; shift 2 ;;
      --) die "fb.sh $mode runs only a script from the manifest, not any command. $use (scripts: $(script_names))" ;;
      -*) die "Unknown option \"$1\". $use" ;;
      *) break ;;
    esac
  done
  [ $# -ge 1 ] || die "$use"
  case "$timeout" in *[!0-9]*) die "--timeout must be a whole number of seconds, got \"$timeout\"." ;; esac
  local name="$1" file
  shift
  file="$(script_file "$name")"
  [ -n "$file" ] || die "\"$name\" is not a script in .flowbench/manifest.json. Use one of: $(script_names)."
  case "$file" in
    .flowbench/scripts/*) ;;
    *) die "Script \"$name\" points outside .flowbench/scripts/ ($file). Dress the repo again." ;;
  esac
  case "/$file/" in */../*) die "Script \"$name\" has an unsafe path ($file). Dress the repo again." ;; esac
  [ -f "$FB_TOP/$file" ] || die "Script \"$name\" is missing: $file. Dress the repo again."
  verify_harness_file .flowbench/manifest.json "$FB_MANIFEST" "The manifest"
  verify_harness_file "$file" "$FB_TOP/$file" "Script \"$name\""
  local abs="$FB_TOP/$file" interp=""
  case "$file" in
    *.sh|*.bash) interp=bash ;;
    *.py) interp="$(find_python)" || die "Script \"$name\" needs Python: install python3 and run this again." ;;
    *.mjs|*.cjs|*.js) interp=node ;;
    *) [ -x "$abs" ] || die "Script \"$name\" ($file) is not executable. Run: chmod +x $file" ;;
  esac

  # node and python on Windows want C:/..., not Git Bash's /c/...
  if [ "$FB_WINDOWS" -eq 1 ] && [ -n "$interp" ] && [ "$interp" != bash ] && command -v cygpath >/dev/null 2>&1; then abs="$(cygpath -m "$abs")"; fi

  local sd=steps
  is_check_key "$key" && sd=checks
  write_file "$dir/$sd/$key.status" start
  append_log "$dir" "$(printf '%s' "$mode" | tr '[:lower:]' '[:upper:]') $key started: $name${*:+ $*}"
  mkdir -p "$dir/output"
  local out="$dir/output/$key.log" mark="$dir/output/$key.timeout" pid wd="" rc
  rm -f "$mark"
  [ -n "$stdout" ] && mkdir -p "$(dirname "$stdout")"
  # its own process group (job control on), so a timeout can stop everything it started
  set -m 2>/dev/null
  if [ -n "$stdout" ]; then
    ( caller_locale; if [ -n "$interp" ]; then exec "$interp" "$abs" "$@"; else exec "$abs" "$@"; fi ) >"$stdout" 2>"$out" </dev/null &
  else
    ( caller_locale; if [ -n "$interp" ]; then exec "$interp" "$abs" "$@"; else exec "$abs" "$@"; fi ) >"$out" 2>&1 </dev/null &
  fi
  pid=$!
  set +m 2>/dev/null
  # stopped from outside (the app's Stop, a caller's time limit): the script runs in its own
  # process group, so stop it and what it started too, never leave it running alone
  trap 'kill_tree TERM "$pid"; sleep 1; kill_tree KILL "$pid"; [ -z "$wd" ] || kill "$wd" 2>/dev/null; printf "Stopped.\n" >>"$out"; exit 143' TERM INT HUP
  if [ -n "$timeout" ]; then
    (
      i=0
      while [ "$i" -lt "$timeout" ]; do
        sleep 1
        kill -0 "$pid" 2>/dev/null || exit 0
        i=$((i + 1))
      done
      : >"$mark"; kill_tree TERM "$pid"; sleep 2; kill_tree KILL "$pid"
    ) >/dev/null 2>&1 </dev/null &
    wd=$!
  fi
  wait "$pid"; rc=$?
  trap - TERM INT HUP
  if [ -n "$wd" ]; then kill "$wd" 2>/dev/null; wait "$wd" 2>/dev/null; fi
  if [ -f "$mark" ]; then
    rc=124; rm -f "$mark"
    kill_tree KILL "$pid"
    printf 'Timed out after %ss.\n' "$timeout" >>"$out"
  fi
  if [ -s "$out" ]; then
    cat "$out"
    [ -z "$(tail -c 1 "$out")" ] || printf '\n'
  fi
  if [ "$rc" -eq 0 ]; then write_file "$dir/$sd/$key.status" "done"; else write_file "$dir/$sd/$key.status" failed; fi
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

# ───────────────────────── dispatch (exec targets) ─────────────────────────

# exec_target <dir>: the target whose launcher runs agent steps: the run's (run.env target=),
# FLOWBENCH_TARGET, Pi when this runs inside Pi (PI_CODING_AGENT=true), else the first
# dressed launcher (.flowbench/targets/<t>/launch.sh) that is not Pi's, else Pi's.
exec_target() {
  local t d first="" pi=""
  t="$(env_value "$1/run.env" target 2>/dev/null)"
  [ -n "$t" ] || t="${FLOWBENCH_TARGET:-}"
  if [ -n "$t" ]; then printf '%s\n' "$t"; return 0; fi
  for d in "$FB_DIR"/targets/*/launch.sh; do
    [ -f "$d" ] || continue
    t="$(basename "$(dirname "$d")")"
    if [ "$t" = pi ]; then pi=pi; elif [ -z "$first" ]; then first="$t"; fi
  done
  if [ "${PI_CODING_AGENT:-}" = true ] && [ -n "$pi" ]; then printf 'pi\n'; return 0; fi
  [ -n "$first" ] && { printf '%s\n' "$first"; return 0; }
  [ -n "$pi" ] && { printf 'pi\n'; return 0; }
  return 1
}

# items_of <file> [<ERE>]: the item lines of a list (the ERE when given, else "- x", "* x", "1. x").
items_of() {
  if [ -n "${2:-}" ]; then grep -E -- "$2" "$1" 2>/dev/null
  else grep -E '^[[:space:]]*([-*+]|[0-9]+[.)])[[:space:]]+' "$1" 2>/dev/null
  fi | sed 's/\r$//'
}

# report_of <last.md> <instance>: the last REPORT line of the agent's final message, without
# backticks, quotes or list marks around it.
report_of() {
  [ -f "$1" ] || return 1
  tr -d '\r' <"$1" | sed -e 's/^[[:space:]>*-]*//' -e 's/^`*//' -e 's/`*[[:space:]]*$//' | grep -E "^REPORT $2( |$)" | tail -n 1
}

# dispatch_one <dir> <run> <key> <inst> <agent> <prompt-file> <sdir> <resume 0|1> <timeout> <target>
# Runs one instance through the launcher; writes "<sdir>/report" with its REPORT line.
dispatch_one() {
  local dir="$1" run="$2" key="$3" inst="$4" agent="$5" pf="$6" sdir="$7" resume="$8" timeout="$9" target="${10}"
  local launcher="$FB_DIR/targets/$target/launch.sh" ws cwd="$FB_CO" wt br seq rc pid wd="" mark
  ws="$(bash "$launcher" --info "$agent" 2>/dev/null | awk -F= '$1 == "workspace" { print $2 }')"
  if [ "$ws" = worktree ] && [ "$resume" -eq 0 ]; then
    seq=1
    while [ -e "$FB_MAIN/.work/wt/$run/$key-$seq" ] || git -C "$FB_MAIN" show-ref --verify --quiet "refs/heads/flowbench/$run-$key-$seq"; do seq=$((seq + 1)); done
    wt="$FB_MAIN/.work/wt/$run/$key-$seq"; br="flowbench/$run-$key-$seq"
    mkdir -p "$(dirname "$wt")"
    # from the run branch's HEAD: the run checkout's
    if ! git -C "$FB_CO" worktree add -q -b "$br" "$wt" HEAD >"$sdir/worktree.log" 2>&1; then
      printf 'REPORT %s BLOCKED cannot create a git worktree for it (see %s)\n' "$inst" "${sdir#"$FB_MAIN/"}/worktree.log" >"$sdir/report"; return 0
    fi
    printf '%s\n' "$wt" >"$sdir/cwd"
  fi
  [ -f "$sdir/cwd" ] && cwd="$(first_line "$sdir/cwd")"
  mark="$sdir/timeout"; rm -f "$mark" "$sdir/last.md"
  if [ "$resume" -eq 1 ]; then append_log "$dir" "DISPATCH $key $agent on $target (resumed with an answer)"
  else append_log "$dir" "DISPATCH $key $agent on $target"; fi
  set -m 2>/dev/null
  (
    cd "$cwd" || exit 2
    caller_locale
    FLOWBENCH_RUN="$run" FLOWBENCH_STEP="$key" FLOWBENCH_AGENT="$agent" FLOWBENCH_TARGET="$target" FLOWBENCH_RESUME="$resume" \
      exec bash "$launcher" "$agent" "$pf" "$sdir"
  ) >"$sdir/launcher.log" 2>&1 </dev/null &
  pid=$!
  set +m 2>/dev/null
  if [ "$timeout" -gt 0 ] 2>/dev/null; then
    (
      i=0
      while [ "$i" -lt "$timeout" ]; do sleep 1; kill -0 "$pid" 2>/dev/null || exit 0; i=$((i + 1)); done
      : >"$mark"; kill_tree TERM "$pid"; sleep 2; kill_tree KILL "$pid"
    ) >/dev/null 2>&1 </dev/null &
    wd=$!
  fi
  wait "$pid"; rc=$?
  trap - TERM INT HUP
  if [ -n "$wd" ]; then kill "$wd" 2>/dev/null; wait "$wd" 2>/dev/null; fi
  local line=""
  if [ -f "$mark" ]; then
    rm -f "$mark"; kill_tree KILL "$pid"
    line="REPORT $inst BLOCKED timed out after ${timeout}s (exit 124)"
  else
    line="$(report_of "$sdir/last.md" "$inst")"
    if [ -z "$line" ]; then
      if [ "$rc" -ne 0 ]; then line="REPORT $inst BLOCKED $target exited $rc ($(tail -n 1 "$sdir/launcher.log" 2>/dev/null | tr -d '\r' | cut -c1-160))"
      else line="REPORT $inst BLOCKED no REPORT line"
      fi
    fi
  fi
  printf '%s\n' "$line" >"$sdir/report"
  append_log "$dir" "$line"
}

cmd_dispatch() {
  local use="usage: fb.sh dispatch <run> <key> <agent> <job> [--each <relpath> [--match <regex>] [--max <n>] [--first] [--item <n>]] [--line \"<text>\"]... [--answer \"<text>\"] [--timeout <s>]"
  [ $# -ge 4 ] || die "$use"
  local run="$1" key="$2" agent="$3" job="$4" dir each="" match="" max=1 first=0 item="" lines="" answer="" has_answer=0 timeout="" rel
  dir="$(run_dir "$run")" || exit 2
  use_run "$dir"
  need_key "$key"; need_key "$agent"
  shift 4
  while [ $# -gt 0 ]; do
    case "$1" in
      --each) [ $# -ge 2 ] || die "--each needs the list file (a path in the run folder)."
              rel="$(need_rel "$run" "$2")" || exit 2; each="$dir/$rel"; shift 2 ;;
      --match) [ $# -ge 2 ] || die "--match needs a regular expression."; match="$2"; shift 2 ;;
      --max) [ $# -ge 2 ] || die "--max needs a number."; max="$2"; shift 2 ;;
      --first) first=1; shift ;;
      --item) [ $# -ge 2 ] || die "--item needs an item number."; item="$2"; shift 2 ;;
      --line) [ $# -ge 2 ] || die "--line needs the text of the line."; lines="$lines$2
"; shift 2 ;;
      --answer) [ $# -ge 2 ] || die "--answer needs the answer text."; answer="$2"; has_answer=1; shift 2 ;;
      --timeout) [ $# -ge 2 ] || die "--timeout needs a number of seconds."; timeout="$2"; shift 2 ;;
      *) die "Unknown option \"$1\". $use" ;;
    esac
  done
  case "$max" in ''|0|*[!0-9]*) die "--max must be a whole number of 1 or more, got \"$max\"." ;; esac
  case "$item" in *[!0-9]*) die "--item must be an item number, got \"$item\"." ;; esac
  [ -n "$timeout" ] || timeout="$(config_or FLOWBENCH_DISPATCH_TIMEOUT 0)"
  case "$timeout" in *[!0-9]*) die "--timeout must be a whole number of seconds, got \"$timeout\"." ;; esac
  case "$job" in .flowbench/jobs/*.md) ;; *) die "\"$job\" is not a job file of this harness (.flowbench/jobs/<workflow>/<step>.md)." ;; esac
  case "/$job/" in */../*) die "\"$job\" is not a job file of this harness." ;; esac
  [ -f "$FB_TOP/$job" ] || die "The job file $job is missing. Dress the repo again."
  if [ -n "$item" ] && [ -z "$each" ]; then die "--item needs --each <list file>: the item is read from that list."; fi

  local target launcher
  target="$(exec_target "$dir")" || die "No exec target is dressed here (.flowbench/targets/<target>/launch.sh), so fb.sh cannot start agents. Dress the repo with --target codex or --target pi."
  need_key "$target"
  launcher="$FB_DIR/targets/$target/launch.sh"
  [ -f "$launcher" ] || die "There is no launcher for \"$target\" (.flowbench/targets/$target/launch.sh). Dress the repo with --target $target, or set FLOWBENCH_TARGET."
  verify_harness_file ".flowbench/targets/$target/launch.sh" "$launcher" "The $target launcher"
  verify_harness_file "$job" "$FB_TOP/$job" "The job file"
  [ ! -f "$FB_DIR/agents/$agent.md" ] || verify_harness_file ".flowbench/agents/$agent.md" "$FB_DIR/agents/$agent.md" "The role of agent \"$agent\""
  bash "$launcher" --info "$agent" >/dev/null 2>&1 || die "Agent \"$agent\" is not in the $target launcher. Dress the repo again."
  [ -n "$(env_value "$dir/run.env" target 2>/dev/null)" ] || printf 'target=%s\n' "$target" >>"$dir/run.env"

  local id="${key#*.}" sroot="$dir/sessions"
  mkdir -p "$sroot"

  # prepare <n or ""> <item text>: the session folder and prompt of one instance → "<sdir>"
  prepare() {
    local n="$1" text="$2" k="$key" inst="$id" sdir pf s
    if [ -n "$n" ]; then k="$key.$n"; inst="$id-$n"; fi
    sdir="$sroot/$k"
    if [ "$has_answer" -eq 1 ]; then
      [ -s "$sdir/session" ] || die "There is no session of $k to give the answer to (it was never dispatched, or its CLI kept no session id). Dispatch it again without --answer."
      pf="$sdir/answer.md"
      printf '%s\n\nCarry on with your job and end with your REPORT line.\n' "$answer" >"$pf"
    else
      if [ -d "$sdir" ]; then s=2; while [ -e "$sdir.try$s" ]; do s=$((s + 1)); done; mv "$sdir" "$sdir.try$s"; fi
      mkdir -p "$sdir"
      pf="$sdir/prompt.md"
      { printf 'Run %s. Job: %s' "$run" "$job"
        [ -n "$n" ] && printf '. Item %s: %s' "$n" "$text"
        printf '\n'
        [ -n "$lines" ] && printf '%s' "$lines"
      } >"$pf"
    fi
    printf '%s\t%s\t%s\t%s\n' "$sdir" "$pf" "$k" "$inst"
  }

  local resume="$has_answer"
  if [ -z "$each" ]; then
    local p sdir pf k inst
    p="$(prepare "" "")" || exit 2
    IFS="$(printf '\t')" read -r sdir pf k inst <<EOF2
$p
EOF2
    set_status "$dir" "$key" start
    dispatch_one "$dir" "$run" "$key" "$inst" "$agent" "$pf" "$sdir" "$resume" "$timeout" "$target"
    first_line "$sdir/report"
    return 0
  fi

  [ -f "$each" ] || die "The list ${each#"$FB_MAIN/"} does not exist yet. The step before writes it."
  local list n=0 text running="" order="" started=0 got_done=0 p sdir pf k inst pid
  list="$(tmpfile)"; items_of "$each" "$match" >"$list"
  [ -s "$list" ] || { rm -f "$list"; die "The list ${each#"$FB_MAIN/"} has no items$([ -n "$match" ] && printf ' that match %s' "$match")."; }
  while IFS= read -r text || [ -n "$text" ]; do
    n=$((n + 1))
    [ -z "$item" ] || [ "$item" -eq "$n" ] || continue
    if [ -z "$item" ] && [ "$has_answer" -eq 0 ] && [ "$(first_line "$dir/steps/$key.$n.status")" = "done" ]; then order="$order SKIP:$n"; continue; fi
    if [ "$first" -eq 1 ] && [ "$got_done" -eq 1 ]; then break; fi
    # at most --max at once (bash 3.2 has no wait -n: poll)
    while [ "$(printf '%s' "$running" | wc -w | tr -d ' ')" -ge "$max" ]; do
      sleep 1
      local still="" q
      for q in $running; do if kill -0 "$q" 2>/dev/null; then still="$still $q"; else wait "$q" 2>/dev/null; fi; done
      running="$still"
      if [ "$first" -eq 1 ]; then for q in $order; do case "$q" in SKIP:*) ;; *) grep -q ' DONE' "$q/report" 2>/dev/null && got_done=1 ;; esac; done; fi
    done
    if [ "$first" -eq 1 ] && [ "$got_done" -eq 1 ]; then break; fi
    p="$(prepare "$n" "$(printf '%s' "$text" | sed 's/^[[:space:]]*//')")" || { rm -f "$list"; exit 2; }
    IFS="$(printf '\t')" read -r sdir pf k inst <<EOF2
$p
EOF2
    set_status "$dir" "$k" start
    dispatch_one "$dir" "$run" "$k" "$inst" "$agent" "$pf" "$sdir" "$resume" "$timeout" "$target" &
    running="$running $!"; order="$order $sdir"; started=$((started + 1))
  done <"$list"
  rm -f "$list"
  for pid in $running; do wait "$pid" 2>/dev/null; done
  [ -z "$item" ] || [ "$item" -le "$n" ] || die "There is no item $item: the list has $n."
  local o
  for o in $order; do
    case "$o" in
      SKIP:*) printf 'SKIPPED %s.%s\n' "$key" "${o#SKIP:}" ;;
      *) first_line "$o/report" ;;
    esac
  done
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
  [ -f "$f" ] || die "No config file at .flowbench/config.env. Dress the repo again to create it."
  env_value "$f" "$1" || die "\"$1\" is not set in .flowbench/config.env. Add a line: $1=<value>"
}

# default_branch: origin/HEAD, else main or master if it exists, else FLOWBENCH_DEFAULT_BRANCH.
default_branch() {
  local b c
  if in_git; then
    b="$(git -C "$FB_MAIN" symbolic-ref --quiet refs/remotes/origin/HEAD 2>/dev/null)"
    if [ -n "$b" ]; then printf '%s\n' "${b#refs/remotes/origin/}"; return 0; fi
    for c in main master; do
      git -C "$FB_MAIN" show-ref --verify --quiet "refs/heads/$c" && { printf '%s\n' "$c"; return 0; }
    done
  fi
  b="$(config_or FLOWBENCH_DEFAULT_BRANCH "")"
  [ -n "$b" ] && { printf '%s\n' "$b"; return 0; }
  return 1
}

cmd_default_branch() {
  default_branch || {
    printf 'fb.sh: cannot tell the default branch: no origin/HEAD, no main or master. Add a line FLOWBENCH_DEFAULT_BRANCH=<name> to .flowbench/config.env.\n' >&2
    exit 1
  }
}

cmd_preflight() {
  local fails=0 f m s lock p sha want got cfg only=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --workflow) [ $# -ge 2 ] || die "preflight: --workflow needs a workflow id"; only="$2"; shift 2 ;;
      *) die "preflight: unknown argument $1 (usage: fb.sh preflight [--workflow <id>])" ;;
    esac
  done
  ok() { printf 'ok    %s\n' "$*"; }
  bad() { printf 'FAIL  %s\n' "$*"; fails=$((fails + 1)); }
  warn() { printf 'WARN  %s\n' "$*"; }
  m="$(tmpfile)"; s="$(tmpfile)"; lock="$(tmpfile)"
  flat "$FB_MANIFEST" >"$m" 2>/dev/null
  flat "$FB_TOP/.claude/settings.json" >"$s" 2>/dev/null
  flat "$FB_TOP/.flowbench/lock.json" >"$lock" 2>/dev/null

  if [ "$(values "$m" '^format$')" = "flowbench.manifest/v1" ]; then ok "manifest .flowbench/manifest.json"
  else bad "manifest: .flowbench/manifest.json is missing or not a FlowBench manifest. Dress the repo again."
  fi

  # every manifest script exists and is executable
  while IFS= read -r p; do
    [ -n "$p" ] || continue
    if [ ! -f "$FB_TOP/$p" ]; then bad "script $p is missing. Dress the repo again."
    elif [ ! -x "$FB_TOP/$p" ] && ! { [ "$FB_WINDOWS" -eq 1 ] && interpreted "$p"; }; then bad "script $p is not executable. Run: chmod +x $p"
    else ok "script $p"
    fi
  done <<EOF
$(values "$m" '^scripts[.][0-9]+[.]file$')
EOF

  # the targets this repo is dressed for (lock v2 "targets"; a v1 lock is Claude's)
  local targets t
  targets="$(values "$lock" '^targets[.][0-9]+$' | tr '\n' ' ')"
  [ -n "${targets% }" ] || targets="claude"
  ok "targets: ${targets% }"

  # every manifest permission is in .claude/settings.json (literal match), when Claude is a target
  local list rule have claude=0
  case " $targets " in *" claude "*) claude=1 ;; esac
  if [ "$claude" -eq 0 ]; then
    :
  elif [ ! -f "$FB_TOP/.claude/settings.json" ]; then
    bad "settings: .claude/settings.json is missing. Dress the repo again."
  else
    for list in allow ask deny; do
      have="$(values "$s" "^permissions[.]${list}[.][0-9]+\$")"
      while IFS= read -r rule; do
        [ -n "$rule" ] || continue
        if printf '%s\n' "$have" | grep -qxF -- "$rule"; then ok "permission $list $rule"
        else bad "permission: \"$rule\" is not in permissions.$list of .claude/settings.json. Add it there."
        fi
      done <<EOF
$(values "$m" "^permissions[.]${list}[.][0-9]+\$")
EOF
    done
  fi

  # each exec target: its launcher and permission file, its CLI, the trust it needs
  for t in $targets; do
    case "$t" in
      claude) continue ;;
      codex) f=".codex/rules/flowbench.rules" ;;
      pi) f=".pi/extensions/flowbench-guard.ts" ;;
      *) bad "target: \"$t\" is not a target this kit knows. Dress the repo again."; continue ;;
    esac
    if [ -f "$FB_DIR/targets/$t/launch.sh" ]; then ok "$t: launcher .flowbench/targets/$t/launch.sh"
    else bad "$t: the launcher .flowbench/targets/$t/launch.sh is missing, so fb.sh dispatch cannot start its agents. Dress the repo again."
    fi
    if [ -f "$FB_TOP/$f" ]; then ok "$t: permissions $f"
    else bad "$t: $f is missing, so the harness's permissions are not enforced on $t. Dress the repo again."
    fi
    if command -v "$t" >/dev/null 2>&1; then ok "$t: $(command -v "$t")"
    else warn "$t: the $t CLI is not on PATH, so its agent steps cannot run here. Install it ($([ "$t" = codex ] && printf 'npm install -g @openai/codex' || printf 'npm install -g @earendil-works/pi-coding-agent'))."
    fi
    case "$t" in
      codex) warn "codex: Codex loads .codex/rules and .codex/hooks.json only in a trusted project: trust this folder when Codex asks. fb.sh dispatch starts codex exec, which needs the network: approve it outside the sandbox when Codex asks." ;;
      pi) warn "pi: Pi loads .pi/ (the guard extension, the prompts) only in a trusted project: trust this folder when Pi asks. Headless agent steps pass -a themselves." ;;
    esac
  done

  # plugins (Claude Code): each server is in .mcp.json; each variable it reads is set here.
  # A variable may also come from where the agent is started, so a missing one only warns.
  local mcp srv pl ev
  mcp="$(tmpfile)"
  flat "$FB_TOP/.mcp.json" >"$mcp" 2>/dev/null
  if [ "$claude" -eq 1 ]; then
    while IFS= read -r srv; do
      [ -n "$srv" ] || continue
      if [ -n "$(values "$mcp" "^mcpServers[.]${srv}[.](type|url|command)\$")" ]; then ok "plugin server $srv in .mcp.json"
      else bad "plugin: the MCP server \"$srv\" is not in .mcp.json. Dress the repo again."
      fi
    done <<EOF
$(values "$m" '^plugins[.][0-9]+[.]servers[.][0-9]+$')
EOF
  fi
  while IFS="$(printf '\t')" read -r pl ev; do
    [ -n "$ev" ] || continue
    if [ -n "$(printenv "$ev" 2>/dev/null)" ]; then ok "plugin $pl: $ev is set"
    else warn "plugin $pl: $ev is not set in this environment. Set it where Claude Code starts (never in a committed file), or its tools will fail to connect."
    fi
  done <<EOF
$(awk -F'\t' '
  $1 ~ /^plugins\.[0-9]+\.name$/ { split($1, a, "."); name[a[2]] = $2 }
  $1 ~ /^plugins\.[0-9]+\.env\.[0-9]+$/ { split($1, a, "."); print name[a[2]] "\t" $2 }' "$m")
EOF

  # every target param is set in config.env; with --workflow, only the ones that workflow uses
  # (a param's "workflows" list; a param without one, from an older manifest, counts for all).
  # An optional param ("optional": true) may be empty.
  cfg="$(config_file)"
  while IFS="$(printf '\t')" read -r p opt; do
    [ -n "$p" ] || continue
    if [ -n "$(env_value "$cfg" "$p" 2>/dev/null)" ]; then ok "config $p"
    elif [ "$opt" = optional ]; then ok "config $p (empty, optional)"
    else bad "config: \"$p\" is not set in .flowbench/config.env. Add a line: $p=<value>"
    fi
  done <<EOF
$(awk -F'\t' -v w="$only" '
  $1 ~ /^params\.[0-9]+\.name$/ { split($1, a, "."); name[a[2]] = $2; if (a[2] + 0 > top) top = a[2] + 0; seen = 1 }
  $1 ~ /^params\.[0-9]+\.workflows\.[0-9]+$/ { split($1, a, "."); scoped[a[2]] = 1; if ($2 == w) uses[a[2]] = 1 }
  $1 ~ /^params\.[0-9]+\.optional$/ { split($1, a, "."); if ($2 == "true") opt[a[2]] = 1 }
  END { if (seen) for (i = 0; i <= top; i++) if ((i in name) && (w == "" || !(i in scoped) || (i in uses))) print name[i] "\t" ((i in opt) ? "optional" : "") }' "$m")
EOF

  # managed files match the lock
  if [ ! -s "$lock" ]; then
    bad "lock: .flowbench/lock.json is missing, so this repo is not dressed. Run the harness's install.sh."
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

  # no dress conflict is left: a <path>.flowbench-new beside a file means that file is not the
  # harness's version yet (yours was kept); the harness only writes under these folders
  local d nconf=0
  for d in .claude .flowbench .agents .codex .pi; do
    [ -d "$FB_TOP/$d" ] || continue
    while IFS= read -r p; do
      [ -n "$p" ] || continue
      p="${p#"$FB_TOP"/}"; nconf=$((nconf + 1))
      bad "conflict: ${p%.flowbench-new} is still yours, not the harness version, which waits beside it in $p. Merge it into ${p%.flowbench-new} by hand, then delete $p (or dress again with --force to take the harness version, keeping yours as .bak)."
    done <<EOF
$(find "$FB_TOP/$d" -path "$FB_TOP/.claude/worktrees" -prune -o -type f -name '*.flowbench-new' -print 2>/dev/null | LC_ALL=C sort)
EOF
  done
  [ "$nconf" -eq 0 ] && ok "no dress conflicts left"

  # the harness is committed: worktrees only see what HEAD has
  if (cd "$FB_TOP" && git rev-parse --is-inside-work-tree >/dev/null 2>&1); then
    local hp dirty="" ndirty=0
    hp="$(tmpfile)"
    {
      awk -F'\t' '$1 ~ /^files\.[0-9]+\.path$/ { print $2 }' "$lock"
      [ -s "$lock" ] && printf '%s\n' .flowbench/lock.json
      printf '%s\n' .flowbench/manifest.json .flowbench/bin/fb.sh
      values "$m" '^scripts[.][0-9]+[.]file$'
    } | awk '!seen[$0]++' >"$hp"
    while IFS= read -r p; do
      [ -n "$p" ] && [ -f "$FB_TOP/$p" ] || continue
      if ! (cd "$FB_TOP" && git ls-files --error-unmatch -- "$p" >/dev/null 2>&1)          || ! (cd "$FB_TOP" && git diff --quiet HEAD -- "$p" >/dev/null 2>&1); then
        ndirty=$((ndirty + 1)); [ "$ndirty" -le 5 ] && dirty="$dirty $p"
      fi
    done <"$hp"
    rm -f "$hp"
    if [ "$ndirty" -eq 0 ]; then ok "harness committed"
    else bad "harness: $ndirty harness file$([ "$ndirty" -gt 1 ] && printf s) not committed (${dirty# }$([ "$ndirty" -gt 5 ] && printf ', ...')). Agents in worktrees only see committed files: commit the harness first (git add -A && git commit)."
    fi
    local wip nw
    wip="$(cd "$FB_TOP" && git status --porcelain --untracked-files=all 2>/dev/null | cut -c4-)"
    if [ -n "$wip" ]; then
      nw="$(printf '%s\n' "$wip" | wc -l | tr -d ' ')"
      warn "tree: $nw uncommitted change$([ "$nw" -gt 1 ] && printf s) ($(printf '%s\n' "$wip" | head -n 3 | tr '\n' ' ' | sed 's/ $//')$([ "$nw" -gt 3 ] && printf ', ...')). A new run will not start until they are committed or stashed, because a run commits everything in the checkout."
    fi
    local cur def
    cur="$(current_branch)"; def="$(default_branch 2>/dev/null)"
    if [ -n "$cur" ] && [ "$cur" = "$def" ]; then
      warn "branch: you are on the default branch $cur. Each run works on its own branch flowbench/<run>, made by fb.sh run-start."
    fi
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
  wait) cmd_wait "$@" ;;
  gate) cmd_gate "$@" ;;
  attempt) cmd_attempt "$@" ;;
  feedback) cmd_feedback "$@" ;;
  next-path) cmd_next_path "$@" ;;
  gather) cmd_gather "$@" ;;
  reset-loop) cmd_reset_loop "$@" ;;
  abandon) cmd_abandon "$@" ;;
  check) run_cmd check "$@" ;;
  script) run_cmd script "$@" ;;
  put) cmd_put "$@" ;;
  path) cmd_path "$@" ;;
  commit) cmd_commit "$@" ;;
  integrate) cmd_integrate "$@" ;;
  dispatch) cmd_dispatch "$@" ;;
  post) cmd_post "$@" ;;
  inbox) cmd_inbox "$@" ;;
  config) cmd_config "$@" ;;
  default-branch) cmd_default_branch "$@" ;;
  preflight) cmd_preflight "$@" ;;
  version|--version) printf 'fb.sh %s
' "$FB_KIT_VERSION" ;;
  help|-h|--help) usage ;;
  *) printf 'fb.sh: unknown subcommand "%s"
' "$sub" >&2; usage >&2; exit 2 ;;
esac
