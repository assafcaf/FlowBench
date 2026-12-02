# Assumptions register

This page lists every choice the code makes that neither the workflow nor a contract decides. Each one has a reason and an owner who approves it, as rule R10 of the engineering standard requires. It covers the engine (`packages/engine`, rows E and B), its workers on one machine (`packages/engine-node`, rows W) the engine process (`packages/engine-server`, rows P), its agent runner (`packages/agent-acp`, rows AC) and the Gateway (`packages/gateway`, rows GA).

**Status:**
- **Proposed** is waiting for assaf.
- **Approved** and **Rejected** are assaf's decisions.
- **Changed** means the old behaviour was a shortcut and the code now does what the row says.

## Policy defaults (a workflow can set these in its plan)

| # | What the engine does | Why | Status |
|---|---|---|---|
| E1 | When a workflow sets no `checkTries`, a failed output check goes back to the agent **2** times. The third failure halts the step. | Two tries let an agent fix a real mistake. More tries tend to repeat the same failure. | Proposed |
| E2 | Retired by E3. The plan's `sameAsks` is no longer read by the engine: a question is asked once per file written, so it cannot go round in circles, and an agent that writes neither its outputs nor a question halts at once. The field stays in the plan contract so older plans still read (ADR-0012). | Asking now goes through a file (E3), and nothing else asks. | Retired (2026-12-02) |

## Reading what an agent did

| # | What the engine does | Why | Status |
|---|---|---|---|
| E3 | **An agent asks the person only by writing its declared question file** (`brief.question`, which a step that may ask must name, and only such a step has). The engine asks when that file was written anew in the turn: changed from what it held before the step began, and not the question it last asked. The question shown is the agent's reply, with the file shown beside it. The engine never reads the reply for a "?". An agent that writes neither its outputs nor a question halts, naming what is missing; Retry with a note goes on in the same session. | ACP has no signal for "this turn is a question", and reading prose misreads a rhetorical "?". A declared file is the workflow's own words for how it asks. The compiler writes the file's path into the brief from the workflow's "can ask" setting. | Approved (assaf's decision card, 2026-12-02) |
| E4 | **An output is missing** when the file is absent after the turn, is empty, or is unchanged since before the turn. A folder at the output's path is missing too. | A step's output is new work. An empty file holds no work, and a file left as it was isn't this try's work. | Proposed |
| E5 | A try that a loop sent back, and that doesn't ask anything, may keep its earlier output unchanged. | A reviewer's loop can find nothing to change. Calling that "missing" would make the agent change something for no reason. | Proposed |
| E6 | Retired by E3: a missing output no longer asks the person, so there is no repetition to count. | | Retired (2026-12-02) |
| E7 | A turn whose stop reason is not `end_turn` (refusal, `max_tokens`, `max_turn_requests`, or any other) halts the step and names the reason. | These are the ACP stop reasons where the agent didn't finish. Going on would act on unfinished work. | Proposed |

## Runs and scopes

| # | What the engine does | Why | Status |
|---|---|---|---|
| E8 | A nested workflow succeeded when it ended `done` or `success`, ignoring case (`/^success$/i`). Any other result halts its block. | These are the plan's result words for success. The others (`failure`, `cancelled`, `halted`) mean the block did not do its job. | Proposed |
| E9 | A workflow whose stages all finished without reaching an End ends `done`. | That workflow did everything it defines. | Proposed |
| E10 | Merging work that conflicts halts the step and names the files. Retry does the work again from the run branch as it is now. | The workflow decides how to avoid conflicts. The engine never redoes work by itself. | Approved (principle of 2026-12-02) |
| E11 | After a crash, a turn or a script that had **started** (`EffectStarted`: handed to its worker) is never redone on its own: its step halts, saying it may have done part of its work, and the person's Retry runs it again from its brief. An effect asked for and never started is asked for again. A check of an agent's outputs, git work and file reads are redone, because they are safe to repeat (W2, W4). After a person's Stop and Resume, what was stopped runs again from its brief. | An agent turn or a script can act outside the engine (a commit, a ticket, a message), so redoing it unseen could do it twice. Halting keeps to "run exactly what the workflow defines". | Approved (decision D6, assaf's standing delegation, 2026-12-02) |
| E12 | The run keeps **its own copy** of the plan it started with. | A caller that changes its own plan object must never change a run in flight. The test suite found the aliasing. | Changed |

## Text the engine fills in

| # | What the engine does | Why | Status |
|---|---|---|---|
| E13 | ~~In a step that isn't per item, `{item}` reads `1`. Outside a copy, `{copy}` reads `1`.~~ Each placeholder may stand only where it has a value (engine-spec §8); `checkRunPlan` refuses it anywhere else, and a value missing where it is filled is a fault. | A silent `1` filled a path no workflow asked for (review finding F13). | Changed |
| E14 | A copy's own item list goes where the plan's `copies.own` says. The compiler writes `.work/runs/{run}/copies/{copy}/<the list's file name>`; the engine no longer has a folder of its own. Where run files live at all is open (finding F15). | The copy's steps read their item there, through a path their brief names, so the engine never rewrites a brief (finding F1). | Proposed (moved to the compiler) |
| E18 | A failed output check goes back to the agent as its last **4,000** characters of output (`CHECK_SAY`). A failed check that printed nothing halts the step, naming the check. | A long log would crowd the agent's context; the end of a check's output is where it says what failed. The engine has no words of its own to send instead (finding F1). | Proposed |
| E19 | A halt names a script's or check's failure by the last **3** non-empty lines of its output, at most **400** characters (`lastLines`). | Enough to recognise the failure on a card; the full output stays in the log. | Proposed |
| E20 | A merge conflict's halt names the first **3** files, then "and n more". | The card stays one line; the result in the log has every file. | Proposed |
| E21 | A copies block's gather headings strip list markers from item lines. (In the gather worker, P3.) | A heading reads "Owls", not "- Owls". | Proposed |
| E22 | A steering message is written to the log before the worker gets it; words the worker could not take are recorded as `MessageNotTaken`. | The agent never acts on words the log lacks (finding F12). | Changed |
| E23 | An effect whose step a loop resets, or a jump or `join: first` skips or cancels, is given up and its worker told to stop. | Its work can no longer count; an agent kept working on it would spend tokens for nothing. | Proposed |
| E15 | The commit made before a step is named `<workflow>: before <step>`. | It tells a reader of the history where each step began. | Proposed |
| E16 | A required repository value that is missing or empty halts the step before any work starts. | Working without it would act on a brief with a hole in it. | Proposed |
| E17 | A `{param:x}` placeholder whose value nobody set, and which the brief marks optional, is removed. A required one is E16. | The brief marks the value optional, so leaving it out is what the workflow said. | Proposed |

## Bounds (rule R5)

| # | Bound | What happens at it | Status |
|---|---|---|---|
| B1 | One pump takes at most 10,000 actions **plus 16 per instance and scope** the run holds before handing work to the workers. | Reaching it is a fault. The run is marked faulted with the last action taken, and closed. It never stops silently. The bound grows with the run (which B3 and B4 keep finite), so a legitimate large list never reaches it (finding F8). | Changed (a 6,000-item list reached the old fixed bound) |
| B2 | A group of copies or items with `max` below 1 | It is refused when the plan is built, not treated as 1. | Changed (it was treated as 1 silently before) |
| B3 | One item list holds at most **1,000** items (`PLAN_LIMITS.items`). | A longer list halts its step, naming the limit; Retry reads it again. The worker reads at most 1,001 lines. | Proposed |
| B4 | Workflows nest at most **8** deep, the root included (`PLAN_LIMITS.depth`), and never run themselves. | `checkRunPlan` refuses a deeper plan or a cycle. | Proposed |

## The workers on one machine (`packages/engine-node`)

Each number is cited in the code and tests, so it never changes. They are grouped by what they are about, not by number.

### Files and git

| # | What the worker does | Why | Status |
|---|---|---|---|
| W1 | A path the plan writes under `.work/runs/<run>/` is the run's own file, kept in the run folder's `files/` (ADR-0019), outside every checkout. Any other path is where the instance works. A path that leads outside both, or names another run's files, is refused. | Run files must be one place, whichever worktree an agent is in, and never in the person's own clone. Nothing the workflow names may reach outside the run. | Changed (they were in the person's main checkout) |
| W2 | A worktree is made per attempt of an instance: `<run folder>/wt/<instance>-a<attempt>` on the branch `flowbench/<run>-<instance>-a<attempt>`, from the run checkout's HEAD. It is outside the repository's folder. Asked again for the same attempt (after a crash or a Resume), the worker answers the worktree it already made. A folder there on another branch is an error naming both branches. If git refuses to make it, that is an error naming the instance. | A new attempt starts clean. The same attempt asked again must never get a second worktree or leave an orphan (review F4). | Proposed |
| W3 | The engine commits, never the agent. A commit stages everything in the folder (`git add -A`) and uses the repository's own configured identity. With no identity configured, git's error fails the effect. | The repository decides who commits. The engine never invents an author. | Proposed |
| W4 | A branch is merged with `--no-ff`. A conflict is undone and its files are named (see E10). A merge git refuses before it starts, such as when an untracked file is in the way, is an error with git's words, and the run branch is left as it was. A half-done merge found in the run checkout when an integrate starts was left by a stopped engine, so it is undone first. Merging a branch that is already merged changes nothing. | A conflict is the workflow's to decide. A refusal that isn't a conflict is a fault in the repository's state, and calling it a conflict would mislead. Only the engine writes the run checkout, so a half-done merge there is its own, and an integrate asked again after a crash must give the same answer (review F4). | Proposed |
| W5 | A start file to copy that isn't there fails the effect. Nothing is copied in its place. | The nested workflow or copy was defined to start from that file. | Proposed |
| W6 | A list file is read as a JSON array when it is one. Otherwise, when the workflow gives a pattern, its items are the lines that match. Otherwise they are markdown list lines (`-`, `*`, `+`, `1.`, `1)`). A pattern that isn't a valid regular expression is an error. A file that starts with `[` but isn't JSON is read as lines. | These are the shapes agents write lists in. A broken pattern is a workflow error that must be seen, never ignored. | Proposed |
| W7 | A gather's `out` and `tpl` that don't start with `.work/` name files in the run's folder (`.work/runs/<run>/`); the contract leaves this open. A gather merges each copy's file in copy order: as a JSON array when the output ends in `.json`, otherwise as a `## <item>` section per copy (`Item <n>` when the copy has no item line). When any copy's file is missing, nothing is merged and the error names up to three of them, then how many more. | A merge with a hole in it would look complete. Naming three keeps the message readable. | Proposed |
| W8 | At the end of a run the worker reports the branch, the number of commits since the run's base (`RunPlace.base`), and the number of uncommitted files outside `.work/`. On a detached HEAD it reports no branch and no commit count. | The base is where the run began, so the count is the run's own work. `.work/` holds the platform's files, not the workflow's. | Proposed |
| W9 | One git command may take at most **120 seconds** (`GIT_TIMEOUT_MS`) and print at most **16 MiB** (`GIT_OUTPUT_LIMIT`). Past either bound, git and everything it started (its process group) are ended, and the effect fails naming the bound. Git runs without blocking the engine process. | A git that hangs (on a lock, or a prompt for credentials) must never hang the run, and a blocking call would freeze every run and the health check (review F5, S08). 120 s is far above any local git command on a healthy repository. 16 MiB is far above what the commands used here print (status, diff of names, rev-list count). | Proposed |
| W16 | In a brief, a message to an agent and a script's arguments, a run path (`.work/runs/<run>/…`) is rewritten to the path of the run's files folder **relative to where the agent or script works** (`../files/plan.md` from the checkout). | An agent or script in any worktree must reach the run's files (W1), and no absolute path of the engine's machine enters a prompt. | Changed (it was an absolute path) |
| W22 | Every git move takes the effect's stop signal. A move stopped before it starts is refused with "Stopped."; one under way is ended with its process group (W9, W18). | `join: first` and Stop end the losing work at once, not after it finishes (the coordinator's decision of 2026-12-02). | Proposed |
| W23 | A run's checkout is made once, as a worktree of the configured clone on the run's branch at its base commit. Found again after a restart, it must be on that branch; a branch that already exists is taken only while it still points at the base. Anything else is an error naming both. | A restart must find the same place, and must never take over a branch the person moved. | Proposed |

### Scripts

| # | What the worker does | Why | Status |
|---|---|---|---|
| W10 | Only a script named in `.flowbench/manifest.json`, kept under `.flowbench/scripts/`, listed in `.flowbench/lock.json` and unchanged from its locked SHA-256, runs. Anything else is refused with what to do (dress the repo again). | The workflow's scripts are the ones the person published. An edited or added file must never run in their name. | Proposed |
| W11 | A script that can't start (no such program, no Python), or whose output file can't be written, or that can't be ended when stopped, is the platform's failure. The effect fails; the step neither passes nor fails. A stopped script is never reported as passed or failed. | The workflow didn't fail. Reporting it as a step failure would send a loop back for nothing. | Proposed |
| W15 | A script that runs past its time limit is ended and gets exit code **124**, as `timeout(1)` does, with "Timed out after Ns." in its output. A script ended by a signal it didn't send itself gets exit code **1**, with the signal named in its output. | The workflow routes on pass or fail, so any non-zero code fails the step. The words say why. | Proposed |
| W17 | A script gets only these variables from the machine: `PATH`, `HOME`, `USERPROFILE`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TZ`, `TMPDIR`, `TEMP`, `TMP`, `SystemRoot`, `SYSTEMROOT`, `ComSpec`, `PATHEXT`, `WINDIR`, `TERM` (`PASSED_ENV`). The project's own variables are added on top and win. On Windows, Git Bash re-parses a command line with its own quoting and globbing, so a `.sh` script there gets its arguments through the environment instead (`FLOWBENCH_ARG_n`, read by the engine's `exact-args.sh` and removed before the script starts), and `noglob` is added to `MSYS`. The arguments then share Windows' environment size limit of 32,767 characters; past it the script cannot start (W11). | The engine may hold credentials that no workflow should see. These are what a shell and common tools need to run on Linux, macOS and Windows. | Proposed |
| W18 | The worker keeps the last **1 MiB** of a script's output (`OUTPUT_LIMIT`) and says when it cut the start. When the script's stdout goes to a file, its output is its stderr. A stopped script's process group is asked to end (SIGTERM), then killed after **2 seconds** (`KILL_GRACE_MS`). On Windows its process tree is ended at once (`taskkill /T /F`). On every platform a stopped command's output ends with "Stopped.", since Windows ends it with an exit code, not a signal. | The end of the output is where a failure is. The bound keeps one script from filling the engine's memory. Two seconds lets a script clean up. | Proposed |
| W19 | What runs a script is chosen by its extension: `.sh` and `.bash` run with bash, `.js`, `.mjs` and `.cjs` with the engine's own Node, and `.py` with Python. A file with no known extension runs as itself on Linux and macOS. On Windows it is refused with what to do, because Windows runs only programs as themselves. Bash and Python are found once, when the engine starts: Python is the first of `python3` and `python` that runs `import sys`. A `.py` script on a machine with no Python is refused (W11). | The harness writes scripts with these extensions. On Windows `python3` can be a stub that only says where to get Python, so the name alone proves nothing. | Proposed |

### Agent turns and the engine's database

| # | What the worker does | Why | Status |
|---|---|---|---|
| W12 | A turn continues an agent's session only when the effect names the session **and** gives words to tell it. Otherwise it starts a new session from the brief. | This is the engine's rule. The worker never decides on its own to continue a session. | Proposed |
| W13 | The worker tells the turn runner that an agent may read its own folder, the run checkout and the run's files folder. It names no other folder. | It needs its work, the run branch and the run's files (W1). | Proposed |
| W14 | The engine's log on one machine is one SQLite file that belongs to the engine alone, written with `journal_mode = WAL` and `synchronous = FULL`. An append is one transaction that writes only the next sequence numbers of its run, so a gap or a second writer is refused. | An event the engine was told is written survives a power cut. A run never has two writers. The library is `better-sqlite3` 13.2.0, pinned exactly (assaf's choice, 2026-12-02; the decision record holds the alternatives). | Proposed |
| W20 | A database written with another schema version is refused at start, with both versions named. It is never read or upgraded silently. | Reading a log in a format the engine doesn't know could change a run's history. An upgrade is a deliberate step. | Proposed |
| W21 | No dependency runs an install script: the repo's `.npmrc` sets `ignore-scripts=true`. better-sqlite3 loads its prebuilt binary for the platform. Without this, `npm ci` builds it from source with node-gyp, which needs a C++ compiler: the lockfile drops the package's `gypfile: false`, so npm treats it as a node-gyp package. That broke the Windows gate, and it would break any machine without Visual Studio. The other packages with install scripts are esbuild, whose script only checks its binary, and fsevents, which is used only on macOS. | Least privilege: code from the registry never runs at install time. The engine runs the same prebuilt binary on every machine, never one compiled differently. | Proposed |

## The engine process (`packages/engine-server`)

| # | What the process does | Why | Status |
|---|---|---|---|
| P1 | It listens on `127.0.0.1` unless `FLOWBENCH_ENGINE_HOST` says otherwise, port 7431. | Only the Gateway calls it (ADR-0021); a server deployment names its interface on purpose. | Proposed |
| P2 | A lease lasts **30 s**, renewed every 10 s, swept for expiry every 30 s. | A crashed engine's runs move within about 30 s; a renewal can miss twice before the lease lapses. | Proposed |
| P3 | An agent turn that has not answered in **4 hours** is stopped and fails, naming the deadline. | Long agent turns run for tens of minutes; four hours is far past any we have seen, and a hung turn must never hold a run forever. | Proposed |
| P4 | A request body is at most **1 MiB**; a page at most **1,000** items, 100 by default; ids at most 200 characters. | The largest run plan we have is well under 100 KiB. A larger limit is refused, never clamped. | Proposed |
| P5 | Shutdown has **10 s** before the process exits anyway, with code 70. | Closing runs and giving leases back takes milliseconds; ten seconds is the usual grace a supervisor gives. | Proposed |
| P6 | Each repository's clone is named in `FLOWBENCH_ENGINE_REPOS` (name → absolute folder), until a Repos service exists. | The engine needs a clone to make run checkouts from (ADR-0019), and must refuse a run it cannot place. | Proposed |
| P7 | An idle stream gets a comment line every **15 s**. | Proxies close links idle for 30–60 s. | Proposed |
| P8 | A run has at most **64** open streams; a client more than **1,000** events behind is cut off and resumes with `Last-Event-ID`. | One slow client must not hold the engine's memory. | Proposed |
| P9 | A run that closed after a failed write, or failed to open, is opened again at most **3** times in **10** minutes; then it stays closed and `/readyz` names it. | A store that keeps failing must be seen, not retried forever. | Proposed |
| P10 | A secret file is at most **64 KiB**. | Tokens and keys are far smaller; a larger file is a mistake. | Proposed |
| P11 | Idempotency keys and their answers are kept **7 days**. | Retries happen within minutes; a week covers a client that was off over a weekend. | Proposed |
| P12 | Every effect but an agent turn has **2 hours** before it is stopped and fails, naming the deadline. Scripts keep their own shorter limits inside it. | A git move or a script must never hang a run; two hours is far past any build we run. | Proposed |
| P13 | On Windows the shell must be named (`FLOWBENCH_ENGINE_BASH`, Git Bash); elsewhere it is `bash` on `PATH`. | Windows has no `bash` by default, and `bash.exe` on `PATH` can be WSL's, which sees other paths. | Proposed |
| P14 | A command whose run closed after a failed write is tried once more after the run is opened again; a second failure is `unavailable`, and the same key may try again. | The write may have failed for a moment; trying once more answers most of those without a client retry. | Proposed |

| P15 | The process runs its TypeScript through `tsx` (`npm start`) until a build step exists. | Node strips types itself, but not the `.js` import paths the packages use; one runtime for development and the process keeps them the same. | Proposed |
| P16 | Log lines are JSON on stderr: time, level, what, and an error's message (never its stack, which may hold a value). The only stdout line is `listening`, with the URL and the instance. | A supervisor or a log shipper reads them as they are; the URL is how a launcher finds a port 0 engine. | Proposed |

## The agent runner (`packages/agent-acp`)

| # | What the runner does | Why | Status |
|---|---|---|---|
| AC1 | One agent program per engine (`FLOWBENCH_ENGINE_AGENT`), until a run names its harness. | The compiled harness targets one agent; the run plan does not name it yet. | Proposed |
| AC2 | Text is reported in whole pieces: when a tool call starts, when the agent turns from thinking to talking or back, and at the end. A piece holds at most **64 KiB**, its end kept. | One event per streamed chunk would put thousands of tiny events into the log; the end of a long piece is where its point is. | Proposed |
| AC3 | After Stop, the agent has **2 s** to end its turn before its process is ended. | Long enough for an agent to write what it was writing; short enough that Stop feels immediate. | Proposed |
| AC4 | A request that failed waits up to **1 s** for the agent's exit, to name its exit code and last stderr lines instead of "connection closed". | The agent's stdout closes a moment before it exits; its own words say why. | Proposed |
| AC5 | The agent inherits the engine's environment, plus the variables `FLOWBENCH_ENGINE_AGENT` adds. | It needs the machine's sign-in (`HOME`, its own config) to run at all. The engine keeps no secret in its environment (ADR-0020), so none leaks this way. | Proposed |
| AC6 | Every permission the agent asks goes to the person; the runner answers none itself. | The engine never judges the workflow's work (assaf, 2026-12-02); what the harness allows on its own is the harness's own settings. | Proposed |
| AC7 | A turn's own secret params are filled in the text it is sent; any other `{param:…}` stays as the workflow wrote it. | The run plan declares which params are secret and which secret holds each (F22); the engine fills only those. | Proposed |

## The Gateway (`packages/gateway`)

| # | What the Gateway does | Why | Status |
|---|---|---|---|
| GA1 | Listens on `127.0.0.1:7430` unless told otherwise. | The Gateway is the one door people use; on a server it is put behind TLS by whoever deploys it. | Proposed |
| GA2 | A session lasts **12 hours**, then the person signs in again. | A working day. Shorter costs a sign-in mid-task; longer leaves a lost laptop signed in overnight. | Proposed |
| GA3 | Ended sessions are forgotten **every hour**; an ended one is refused at once regardless. | The sweep only keeps the table small. | Proposed |
| GA4 | A request body is at most **1 MiB**, as the engine's. | A start carries a version reference, never a plan, so its body is small. | Proposed |
| GA5 | A page of runs holds at most **100**, 50 when none is named. | One engine lookup per page; a person scrolls their runs, they do not read thousands at once. | Proposed |
| GA6 | A client's idempotency key is at most **128** printable characters. | With the person (at most 64) and `:` in front it fits the engine's 200. | Proposed |
| GA7 | Access tokens and session ids are 256 random bits, kept as plain SHA-256, and there is no limit on sign-in attempts. | 256 random bits cannot be guessed, online or from a stolen database, so a slow hash or a rate limit buys nothing. A token is `fbt_…`, so secret scanners can find a leaked one. | Proposed |
| GA8 | No one shares a run yet: a run is its starter's alone, and another's run answers as one that does not exist. | There are no projects with members yet to share by (handoff GA1); answering alike teaches nothing to someone guessing ids. | Proposed |
| GA9 | A start is recorded as the person's before the engine answers, so a start the engine refused still lists, with no engine record. | The same key must name the same run on a retry; forgetting it would let a retry start a second run. | Proposed |
| GA10 | People are names (`assaf`), created by issuing them a token; there is no other list of people. | Enough for one team on one Gateway; single sign-on (OIDC) replaces it later without changing the engine (ADR-0021). | Proposed |

## The service runtime contract (`packages/contracts/src/service.ts`)

| # | What the code does | Why | Status |
|---|---|---|---|
| C1 | A Node version that is not a plain release (a nightly, a release candidate, or one written with a leading "v") is refused at startup, even when its number is above the minimum. | Pre-releases are not supported by Node for production, and we test only releases. | Approved (on assaf's standing delegation, 2026-12-02) |
| C2 | A variable under the service's own prefix that the service does not define is refused at startup. | A misspelt setting that is silently ignored runs the service with a default nobody chose. | Approved (on assaf's standing delegation, 2026-12-02) |
| C3 | A service that declares no readiness checks is ready as soon as it answers. | Readiness is "every declared check passes". A service's failure model (A6) must declare the checks it needs; a service with no dependency has none. | Approved (on assaf's standing delegation, 2026-12-02) |

## The standard's checks (`packages/checks`)

| # | Bound | What happens at it | Status |
|---|---|---|---|
| C4 | A package is read at most 16 folders deep and 5,000 code files wide. | Reaching it is a `CheckFault` (exit 2), never a partial answer. Today's largest standard package has under 40 files. | Approved (on assaf's standing delegation, 2026-12-02) |
| C5 | Only workspace globs of the form `<dir>/*` are understood. | Any other form is a `CheckFault`, so a new form is never misread as "no packages". | Approved (on assaf's standing delegation, 2026-12-02) |

## Test kit and service tests (`packages/testkit`, `tests/services`)

These are choices the tests make where no contract decides yet. A service that answers differently fails its suite, so each one needs a decision before that service is built.

| # | What the tests assume | Why | Status |
|---|---|---|---|
| T1 | The workflow generator writes its own small types (`gen/types.ts`), not the schema package's. | The schema package is not under the standard yet. The compiler proves every generated file, so a type drift shows as a compile failure, not a silent pass. | Proposed |
| T2 | The test kit reaches the compiler (`@flowbench/core`) at run time and proves its run plan with `checkRunPlan` before any test reads it. | Core is not under the standard yet. The contract is the boundary, so a plan the contract refuses fails loudly. | Proposed |
| T3 | The oracle reads four fields of a workflow file (workflow ids, step ids and kinds, connections with their ports), proven by its own schema. Other fields are kept and ignored. | The oracle needs only these to check order and fidelity, and must not trust a type asserted after `JSON.parse`. | Proposed |
| T4 | A service writes structured log lines with `time` (ISO 8601) and `level` (`debug`, `info`, `warn` or `error`). | The services doc asks for structured logs but names no fields. Tests need names to check them. | Proposed |
| T5 | A gateway client can read a run's events after `since` with `wait`, which answers only when there is at least one new event (a long poll). | Tests wait on the service's own signal, never on a timer (R8). A live stream offers the same, so the gateway can offer either. | Proposed |
| T6 | A script step's `timeout` is in seconds. | The contract says only "a positive whole number". The tests use 1. If it is milliseconds, the time-limit test can kill the script before it starts, and it fails by timeout. | Proposed |
| T7 | A worker's answer is proven with `checkResult` before a test reads it. A result outside the contract fails the test, even when the field the test reads is right. | The engine refuses such a result too (it is the worker's fault), so a worker that passes here cannot be refused there. | Proposed |
| T8 | A process is known to be gone when the write end of a pipe it held reaches its end: a FIFO on Linux and macOS, a Windows named pipe (`\\.\pipe\...`, which Git Bash opens as a file) on Windows. The operating system closes a process's files when it exits. | It replaces "wait 4.5 seconds and check a file" with a signal (R8). A process that outlives its kill makes the test fail by its own timeout. | Changed (the tests waited on time before) |
| T9 | Service tests run git with no system or user config (`GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL=/dev/null`, set in tests/services/setup.ts), and every test repository sets its own `user.name`/`user.email`. | A test must pass or fail the same on any machine; the engine commits as the repository's own identity (W3), so the repository has to carry one, as a real one does. | Proposed |

## The Registry (`packages/registry`, `packages/contracts/src/registry.ts`)

| # | What the Registry does | Why | Status |
|---|---|---|---|
| G1 | **Bounds of a document:** at most 4 MiB as JSON in UTF-8, and at most 64 levels deep. A request may carry the most documents an import holds (200 versions and a draft), each at that bound. Past it, the request is refused as `invalid`, naming where. | The largest example today (`examples/pad-like`) is 23 KB, so 4 MiB is about 180 times it. A bound keeps one request from filling the store or the memory of a process. | Proposed |
| G2 | **A page** holds at most 100 items, and 50 when the caller names none. | Every list is bounded (R5); a client pages with `after` or `before`. | Proposed |
| G3 | **A project keeps every version**, up to 10,000. The next publish past that is refused, and says to make a new project. | Runs and history point at versions, so none is dropped. The old app kept only the newest 50, and a pinned run could lose its version. | Proposed |
| G4 | **An import** brings at least 1 and at most 200 versions. | The old app kept at most 50 per project; 200 leaves room for a hand-made import. | Proposed |
| G5 | **Ids and words:** a project id is 1 to 64 lower-case letters, digits or dashes, not starting with a dash. A name is 1 to 200 characters, trimmed. A note is at most 2,000 characters. | Ids go in URLs, event bodies and database keys, so they have one plain form. | Proposed |
| G6 | **Problems of a version that does not compile:** at most 50 are kept, each at most 2,000 characters. With more, the first 49 are kept and the 50th says how many were left out. | The first problems are what a person fixes first; a bound keeps one version's row small. | Proposed |
| G7 | **Idempotency keys** are at most 200 characters, and each is kept with its answer for as long as the store lives. The same key with another request is refused. | A retry after a lost answer must get the first answer, however late. Keys don't expire yet; a purge with a stated age is later work, recorded here so it is not forgotten. | Proposed |
| G8 | **Delete retires a project.** It leaves every list and answers `not_found`, its versions stay in the store, and its id is never used again. | A run, an event or a link may name the project or its versions; an id that came back as another project would mislead them. Removing data for good is a separate, later operation. | Proposed |
| G9 | **The database names its schema and its service.** `meta.schema` must be `1` and `meta.service` must be `registry`, or the Registry refuses to open it. A second process waits up to 5 seconds for the write lock, then the write fails as `unavailable`. | A newer schema or another service's file is never read by guesswork (ADR-0008). Writes are short; a lock held longer than 5 seconds means something is wrong, and failing says so. | Proposed |
| G10 | **A document's identity** is SHA-256 over its canonical JSON: object keys sorted by UTF-16 code unit, no whitespace, numbers as JavaScript writes them. An object key whose value is undefined counts as absent, as `JSON.stringify` writes it; an undefined array item, NaN, infinity, a bigint, a function, a symbol or a non-plain object is refused. The text kept is the document as sent, except that the five outer fields (`format`, `harness`, `library`, `workflows`, `root`) come first. | Two documents with the same values are one version, whatever order their keys were written in. Keeping the sent order elsewhere keeps the editor's own comparisons stable. | Proposed |
| G11 | **Publishing a draft that equals the newest version is refused.** | A version is a change someone made; an empty one would only add noise to history and to what runs are pinned to. | Proposed |
| G12 | **One draft per project, shared by everyone.** A change names the revision it read, and is refused as `conflict` when the project moved on. Nothing is merged. | The person decides what to keep after reading the newer state. A silent last-writer-wins is how a fresh browser once overwrote the catalog. Per-person drafts wait for users and auth. | Proposed |
| G13 | **One event stream for the whole Registry**, `registry`, with seq 1, 2, 3 … and no gaps. | A client follows every change in order from one number. Writes are rare, so one stream is not a bottleneck. | Proposed |
| G14 | **A draft save that changes nothing writes nothing:** no event and no new revision. | Autosave sends the same draft often; only real changes are history. | Proposed |
| G15 | **Event ids come from the composition root** (`crypto.randomUUID()`), never a counter, so two processes on one store can't make the same id. | The events table refuses a repeated id, which would fail the write. | Proposed |
| G16 | **A draft is proven only in its outer shape** (`WorkflowDocument`); the full workflow schema and the compile rules are the compiler's to judge, when a version is published. | A draft is work in progress and may be unfinished; the editor shows its problems. A version records them (assaf, 2026-12-02: a version that doesn't compile is kept, not runnable). | Proposed |

## The run view (`packages/run-view`, `docs/run-view-spec.md`)

| # | What the run view does | Why | Status |
|---|---|---|---|
| V1 | **One view folds at most 500,000 events** (`VIEW_LIMITS.events`). Past it, a `bound` fault. | A long run with streamed text has tens of thousands of events; the bound keeps one page from holding a run without end. | Proposed |
| V2 | **At most 50,000 transcript lines**, after consecutive text of one turn is merged into one line. | The old page kept every line; a bound keeps one browser tab from filling its memory. | Proposed |
| V3 | **At most 5,000 lanes** (one per try of a step that runs an agent or a script). | Items (B3: 1,000 per list) and loops (100 tries) make large runs; 5,000 is above any example run. | Proposed |
| V4 | **At most 5,000 needs items**, open and answered. | Each is a person's decision; a run asking more than that has a problem the person must see as a fault. | Proposed |
| V5 | **At most 100,000 scopes, instances, loops and effects remembered by id** (each list apart). | They follow from B3 and B4; the bound turns a runaway into a named fault. | Proposed |
| V6 | **At most 10,000 passes** of copies blocks in one run. | A pass is a loop's run of the block, at most 100 per loop (`PLAN_LIMITS.loopMax`). | Proposed |
| V7 | **At most 1,000 turns** counted per lane. | A turn is the agent's answer to the brief or to the person; the same-asks policy (E2) halts a step long before. | Proposed |
| V8 | A run that ended is `failed` when its result matches `/failure\|cancel/i`, else `done`. | The old page's rule; the plan's results are `success`, `failure`, `cancelled` and `done` (E8). | Proposed |
| V9 | A nested workflow run in place is drawn once, under the first block that runs it. | The schema keys a nested step `<workflow>.<step>`, so a second block would draw the same keys; the old page drew it once too. | Proposed |
| V10 | A lane is one try of a step (`e-<key>#<attempt>`), not one turn: the answers to its questions continue in its lane. A loop back or a new attempt starts a new lane. | The run page shows one agent per lane and its conversation in it, as it did when one orchestrator call was one lane. | Proposed |
| V11 | The run's `command` is `/` and the plan entry's command for the root workflow; `folder` and `folderName` are the repository's name. | The old page showed the slash command; the engine names a repository, not a folder. | Proposed |
| V12 | A gate's answer whose route is a loop shows the gate as `rejected`, with its decision, until the gate is reached again; a `go` route has no consequence text. | The loop forgets the gate; without this, the row would look as if nobody had answered. A `go` route names no step to go to. | Proposed |
| V13 | A step that Cancelled stopped (`join: first` met by another item or copy) reads `skip`, the closest `StepStatus`; its milestone keeps the engine's why. | It ran but its result is not wanted: not failed, not done. The schema has no `cancelled`; adding one is the UI owner's call. | Proposed |
| V14 | When a run is abandoned, every item still open is answered `abandon` with the why, by whoever gave the run up. | Nothing can answer them any more; the old page marked them the same way. | Proposed |

## The cut-over (`packages/stack`, `packages/runs-client`, `packages/mcp`, `docs/cutover-spec.md`)

| # | What the web app and MCP do | Why | Status |
|---|---|---|---|
| W1 | **The browser reaches the Gateway only through a door on its own origin** (`/__flowbench/gateway`). The door signs in with the person's access token file (`FLOWBENCH_WEB_TOKEN_FILE`) and keeps the session in memory; the browser holds no credential. | A token in the browser is readable by any script on the page and outlives the tab; the door is the backend-for-frontend pattern (ADR-0060). | Proposed |
| W2 | **The door takes only requests that name their client** (`flowbench-client`) and come from the same origin, or none. | A page on another site cannot add a custom header without a preflight the door never answers, so it cannot use the person's session (CSRF). | Proposed |
| W3 | **A session the Gateway no longer knows is replaced once**, by signing in again; a second 401 is passed on. | The Gateway forgets sessions when it restarts; one retry hides that, a loop would hide a revoked token. | Proposed |
| W4 | **The run list is read every 4 s, two pages of the person's runs** (newest first); only an open run page follows a stream. | A browser allows about six connections per site; a stream per listed run would use them all. A "my runs" stream on the Gateway can replace the poll later. | Proposed |
| W5 | **A run's new branch is `flowbench/run-<12 hex>`, from the repository's commit at start.** The repository is the `FLOWBENCH_ENGINE_REPOS` entry whose path is the folder (by real path). | Runs never share a branch; the engine checks out its own copy (ADR-0019), so the person's folder is never touched. | Proposed |
| W6 | **Restart starts the same version, place, bindings, inputs and params again,** read from the run's `RunStarted`, with `restartOf`. | The run's own log is the one truth of what it was started with. | Proposed |
| W7 | **A message goes only to an agent that is working** (the lane's, else the first at work); with none, it is refused saying so. | The engine takes words only during a turn (ADR-0016); an answer to a question goes through the item instead. | Proposed |
| W8 | **MCP reads runs through the app's door** (client `mcp`), not with a token of its own; an item to answer is named `<runId>:<item>`. | One sign-in per machine, and MCP shows exactly the runs the app shows. Run ids hold no ":" (`RunId`). | Proposed |
| W9 | **`wait_for_run` without a run looks at the list every 3 s;** with a run it follows the run's stream. | The Gateway has no stream of every run. | Proposed |
| W10 | **Runs of the old engine are not shown** after the cut-over; their files stay under `.work/runs` until a converter reads them. | Showing two engines' runs side by side would need two run pages; history is kept on disk, not lost. | Proposed |
