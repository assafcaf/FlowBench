# QA5 phase 13: grill stress run (matt-peacock on flowbench-dogfood), 2026-12-06

Written on assaf's PC during the run (stress\qa5\grill\report.md). Secret prefixes redacted. The opening sections are the pre-start notes; the run itself starts at "23:13–23:20".

## Stack

- Host docker-run HEAD: 23748993.
- /readyz: build a09eb1b, gateway/1.9, registry/1.3, library/1.0.

## What blocked the start

| # | What | Detail |
|---|---|---|
| P13-1 | The real matt-peacock v2 won't run | The Run button says "v2 won't run yet: Add a first step to "Main"". The registry row says runnable:true, problems []. |
| P13-2 | Entering Edit on matt-peacock makes a draft | It shows "Draft · 18 changes" with no edit made. "Discard draft" was refused by my permission check, so I left it. |
| P13-3 / P13-5 | Harness-hash mismatch on a QA copy | On a freshly imported copy (v1), and again on v2 saved a minute before the Check. |

### The copy: matt-peacock-qa-copy (project 0f8acf36-…)

- **v1:** the Check gave compiled sha256:11ec0cd8… against pinned sha256:ca1629fd…. The registry row hash is sha256:256878995a09….
- **v2:** one change (the Main description), "Saved v2". Registry row hash sha256:df550c50…, compiler "@flowbench/core 0.1.0 · kit 0.7.0". Run dialog header "#0e4573a4"; Compile "v2 compiles (#7df44588)"; Check failed, harness sha256:0e4573a4… against pinned sha256:7df44588…, "the compiler or its kit changed since that version was published".
- **Nit:** the error carries "Set it up in Settings > Runs. [Open Settings > Runs]", which does not fit a hash mismatch.
- **Good:** Edit on the copy did not create phantom changes ("1 change").
- **Run dialog Tracker pick:** github, atlassian and mock-tracker (the copy's stdio plugin), so the stdio plugin compiles.

### Sidebar

"Grill, spec, TDD" appears twice, both the same workflow (id `develop`): `workflow/main/develop` (the block inside Main) and `workflow/develop` (the top-level, startable workflow).

### Small

- The repo list shifted under a click: clicking flowbench-dogfood picked mini-repo.

## 22:00: pull, #191, #192, and Jira readiness

- **Pull** 23748993 → 35364333 (#191, #192). The engine reloaded by itself. The gateway's tsx did not restart although @flowbench/contracts src/engine.ts changed; I restarted the gateway container. Prune found nothing.
- **#191 passes.** run-8c72fbec and run-b4c138af read "ended". run-4585331d asked for an author once (no local user); prefilled message = the run's title. Commit c65cc9e: run stays "ended" in the API and Done on the page, shown with no reload. git log: `QA Tester <qa@example.invalid> | FlowBench <>`. **Nit:** committer email empty.
- **#192 passes.** run-1366cbff halted with "pi-writer ended its turn after 4 s with no tool calls and without writing write-out.md. pi v1.8.0 ---".
- **Real matt-peacock v3** (21:55, assaf): runnable false; Main only start→done; tracker plugin `atlassian` is http mcp.atlassian.com (OAuth only).
- **Settings > Runs shows atlassian "Ready"**, but the engine gets 401 (OAuth) and has no MCP OAuth sign-in. Wrong state.
- **The "Jira with an API token" catalogue entry needs `uvx`**, which the engine image lacked (python3 3.11, no uv, no pip). PyPI reachable.

## 22:08: real matt-peacock v4

- **v4 (22:07, assaf):** runnable true. Main is start → develop (workflow) → done.
- **Stale tab:** a tab opened before the save showed "v3 won't run yet" until reload. Live updates off ("the shared worker failed to load").
- **Run dialog on flowbench-dogfood failed Check with P13-5:** pinned sha256:53a87353… vs compiled sha256:2b94a0ad…. (Fixed by #196, verified at eeb2f3b4.)

## 23:13–23:20: setup and start of run-3a283b11

- **assaf's OK at 23:13.** Added `atlassian` (stdio `uvx mcp-atlassian`, env ${JIRA_URL}, ${JIRA_USERNAME}, ${JIRA_API_TOKEN}) to FLOWBENCH_ENGINE_SERVERS in docker-run\.env. Stopped the old docker:dev and started it hidden.
- **Earlier failure (22:58).** `compose up -d --build` lost a race with the running watcher, which rebuilt at the same moment because the Dockerfile changed: "Conflict. The container name … is already in use". The watcher kept the tools.env it read at 18:49, so the engine had no JIRA_* until restarted. **Finding:** env_file is read only when compose starts; a running docker:dev ignores changes to tools.env and .env.
- **Engine at 23:16.** uvx 0.13.13; JIRA_* present; servers mock-tracker, github, atlassian. mcp-atlassian first `--help` 8 s, later 1.2 s.
- **Stale tab.** After the stack was recreated, the browser tab jumped by itself from matt-peacock to the QA copy.
- **Run dialog (v4, flowbench-dogfood):** Compile "v4 compiles (#53a87353)"; Agents ready "Claude Code is set up and signed in"; Check "flowbench-dogfood · main at 23748993"; Start "(22 files)". test_command `{ [ -d node_modules ] || npm ci; } && npm run build && npm test`, Tracker atlassian, input = the brief + "Jira project: FLOW". About 12 s from Run to the run page.
- **run-3a283b11 started 23:18:38.** grill asked Q1 at 23:19:36. The brief's `flowbench/arch/01-services.md` is not in the repo; the coordinator supplied it (stress/qa5/grill/01-services.md on branch claude/project-thread-h3atio).

### Grill questions and answers

| # | Asked | Question | Answer | Source |
|---|---|---|---|---|
| Q1 | 23:19:36 | What goes in v1? (A) subscriptions, (B) remote machines, plus additions | Both, (B) minimal with the remote simulated as a second node agent process. Slots + queue with wait reason in v1; other additions v2. Remote part on ADR-0025, one ADR per decision. | Brief ("Done when" needs a simulated remote); additions: grill's recommendation; design fresh: own call (doc answer sent with Q2) |
| Q2 | 23:21:03 | Place the whole run on one machine, or each step? | Whole run for v1; repo travels as a git bundle and back. API stays placement(step) → machine + login or refusal (capability, credentials, capacity, locality). Carried a summary of the 2026-11-08 proposal with the caveat "reuse its concepts, not its stack". | Own call fitted to the proposal |
| Q3 | 23:21:59 | Where do Fleet and the node link live? | Fleet its own service (process, SQLite, container, contract). Gateway and engine each have a service token (ADR widening "only the Gateway"). Machines dial out; local is a node agent too. Node link its own module + contract inside Fleet for v1. | Recommendation + proposal's seam |
| Q4 | 23:22:52 | How does a machine connect and prove identity? | Key pair, one-time enrolment code (15 min), signed challenge, WebSocket via pinned `ws`, Fleet key pinned, 10 s reports, offline after 30 s. Record TLS dependence in assumptions.md; screen says when TLS is off. | Recommendation + "never claim what isn't there" |
| Q5 | 23:23:38 | What is a subscription, where does its sign-in live? | Account with name, harness, kind; Fleet keeps a write-only token, node puts it only in the turn's env; machine file logins read-only; one harness per subscription; .env token → "Default". No token over a link that's neither TLS nor loopback; placement refuses with a credentials reason. | Recommendation + proposal |
| Q6 | 23:24:23 | What does usage mean, how is a limit known? | "Spent by FlowBench" (per-turn tokens over 5 h and 7 d windows); limit from a recognised refusal or a typed-in limit; 4 states; no private endpoint; blind spot in assumptions.md. | Recommendation |
| Q7 | 23:25:04 | How is the subscription chosen; what does auto-switch do? | One per harness per run, in the Run dialog, logged; ordered project list + "Stop and ask" (default) or "Switch"; same session continues; nothing available → wait with reason; typed limits checked between steps. If the session can't move, start fresh and say so. | Brief + own call |
| Q8 | 23:25:46 | What is a slot; who keeps the queue; wait or refuse? | Slot = one turn or script; waiting runs hold none; 2 per machine; Fleet keeps the queue (oldest placeable first); 4 checks with refuse/wait table. Keep engine's WaitingForSlot separate and show the two reasons distinctly. | Own call |
| Q9 | 23:26:24 | Link to a machine breaks? | 2-min grace with buffering and dedup, then stop and pause; no moving machines in v1; pull back after each committing step; removal needs confirmation; engine failover through Fleet. Grace as a machine setting; test drop/reconnect on the simulated node. | Own call + brief |
| Q10 | 23:27:05 | Where does Resources sit, what does it show, who may change it? | Install-wide, under the Inbox; Machines and Subscriptions lists and pages; Settings > Runs becomes the local machine's page; a queue section; anyone signed in may change it. Test screens in the per-tab stream fallback. | Brief + own call |
| Q11 | 23:27:40 | Packaging and start? | 3 packages; a Fleet container; agent tools move into a node image; dev auto-enrols; upgrade path; shared-folder shortcut via marker file. Carry uvx, FLOWBENCH_ENGINE_SERVERS overrides, tools.env secrets, /tools mount and readiness checks into the node. | Own call |
| Q12 | 23:28:22 | Confirm secrets consequence, test plan, 8 slices | Confirmed. Remote runs only workflows whose tool servers need no secrets. Each slice ships its own ADRs, assumptions and failure modes; slice 8 only the services map and a cross-check. Tickets = tasks under one FLOW unit. | Brief + own call |

### Grill step and plan gate

- **Grill:** 23:18:38 → 23:29:49 (11 min), 12 questions; replies in ~30–45 s; it read the codebase before asking.
- **plan-ok gate (23:29:49):** plan.md 19.5 KB: domain terms, decisions D1–D40, 8 slices, 10 expected ADRs, 11 residual risks. Every added guard is in it. **Approved** ~23:31.

### Spec step and spec gate

- **spec:** 23:30:09 → 23:30:43 (34 s). spec.md 10.7 KB: problem, 16 user stories, modules and interfaces, the same 8 slices, testing by seam, out of scope, risks.
- **spec-ok gate: Approved** ~23:33.
- **Nit:** story 6 says a long drop "halts" the run; plan says "pauses".

### Implementation: slice, then halt at open-item (Jira)

- **slice (slicer), 14 s:** wrote **one slice**, "Resources end to end" (reason: all parts build on the same new contracts and fleet-server). **Workflow finding:** spec and plan agreed on 8 ordered slices; the slicer dropped them.
- **open-item (tracker-keeper) halted 23:31:51** after 27 s, 7 tool calls. The override worked (`mcp__tracker__jira_*` via `uvx mcp-atlassian`), but projects/search/issue types came back empty and `jira_create_issue` failed "project doesn't exist or you don't have permission".
- **Root cause (checked from the engine, no values printed):** `GET {JIRA_URL}/rest/api/3/myself` → 401; project search → 200 with 0 projects (anonymous); via `api.atlassian.com/ex/jira/<cloudId>/…/myself` → 401 "Unauthorized; scope does not match". The token was a **scoped API token**, which doesn't work at the site URL mcp-atlassian uses. Fix (assaf): classic token without scopes.
- **P15-2 (app):** Settings > Runs and the Run dialog both passed although the tracker's credentials can't sign in. Nothing checks a tool server's sign-in before the run; it surfaced 13 min in.

## 23:50–23:58: new Jira token, #194, and P15-1

- **Token check (assaf's OK, 23:50):** site /myself → 200; FLOW → 200 "Flowbench". Copied into tools.env, one line, no values printed.
- **Pull to 3b9548a8 (#194):** packages/core + registry + web; no engine package imports core, so resumed. Watcher restart ~3 min.
- **#194:** matt-peacock draftChanged:false, basedOn v4 (the stray draft had been consumed by assaf's saves; no adopt-derived-names line).
- **open-item Retry (23:55:13):** created **FLOW-1** (epic) and **FLOW-2** (task) in 42 s. **P15-3:** the halt card stayed on screen greyed out until reload (page open across the stack restart; not reproduced on a fresh page).
- **P15-1: pass-through steps can never pass.** The engine treats an output whose hash equals the pre-step content as "not written" (engine/src/decide.ts:456-459; only loop reruns exempt). matt-peacock's assign (first pass: "write the slices file out unchanged") and start-task ("Leave the slice file unchanged", output copies/1/slices.md) always halt. A byte-identical rewrite halted again (23:56:43), proving the check is by hash.

### P15-1 cost log (newline workaround, halt note only, no workflow edit)

| Step | Pass | Note | Result |
|---|---|---|---|
| implementation:assign | 1 | "write the file out again with the same line" (byte-identical) | Halted again (23:56:43) |
| implementation:assign | 2 | "same line, no final newline" | Passed (23:57:24) |
| implement#1:start-task | 1 | "same line, no final newline" | Agent refused: brief says leave it unchanged, "the right fix is on the FlowBench side" |
| implement#1:start-task | 2 | "Yes, remove it; I override 'leave unchanged' for this step" | Passed (23:58:46) |
| implement#1:finish-task | 1 | "Override leave-unchanged: same lines, no final newline" | Passed first time (00:22:13) |

FLOW keys: **FLOW-1** (epic, "Resources: machines and subscriptions (spec)"), **FLOW-2** (task, the single slice).

### P15-4: an agent force-committed the engine's run files, so worktrees break

- **23:32:21:** maintain-tests (test-maintainer) ran `git add -f .work 2>/dev/null; git commit -qm "Record change summary"` → 7c1b094 on flowbench/run-785ba28d56ad, committed as FlowBench. 11 files: .work/.gitignore (`*`), .work/engine/fb.sh, plan, spec, slices, topic, start-out, run.env, change.md, feature-branch.md, questions/grill.md.
- **23:58:47:** implement#1:red halted (kind worker) before any agent ran: "…/wt/…-red-a1/.work/runs/<run> is there but is not the link to run <run>'s files (…/checkout/.work/runs/<run>). Move it away; a run's files are the engine's."
- Retry can't fix it: the commit stays on the branch.
- **Findings:** (platform) `.work` is ignored but nothing stops a forced add or checks the branch before a worktree; (platform) a worker halt offers Continue, but there is no agent to continue; (agent) test-maintainer force-added ignored files.
- **Manual intervention (coordinator's option a):** `git rm -r --cached .work` + commit cc62e46 on the run branch; Retry failed again because Retry **reuses** the red-a1 worktree; same untrack in that worktree (c39eca8), stale folder moved to `/data/engine/places/a415edc87140/p15-4-stale/`; Retry passed (00:00:48).
- Occurrences: 1 in total (`git ls-files .work` = 0 at the end).
- **Side finding:** maintain-tests committed its tests on the run branch, not the feature branch its brief names.

### implement#1 test loop: "Sent back 5 times; no tries left" (00:17:56)

- 6 test runs on the one big slice: runs 1–3 failed on 9 kit tests (fbsh, install); run 4 on unwritten fleet functions; run 5 on contracts; run 6 on 1 test (3244 pass, 8 skipped): `@flowbench/cli doctor > names the dressed targets… runs fb.sh preflight`.
- **P15-5:** the engine runs test_command with `FLOWBENCH_RUN` / `FLOWBENCH_ROOT` set; FlowBench's own kit and cli tests inherit them, so fb.sh believes it's inside a run. Plain env: passes; with the two vars: fails exactly as the run did. The green agent fixed kit (74c5d3b) but missed cli. 3 of 5 send-backs went on this. The halt text doesn't show which tests failed.
- Loop halt offers only Retry with a note (no Continue). Retried with a note naming the leak; green attempt 7 fixed it in 54 s.
- **P15-3 capture at this Retry (fresh page):** POST /v1/runs/<id>/commands 200 in 408 ms; card gone at +300 ms; nothing pending at +0.3/1.5/4/10 s. /v1/live runs in the SharedWorker (loaded this time). Not reproduced.
- **Side observation:** the run page fetched `events?after=0&limit=1000` for ~22 runs on load, including other projects' runs.

### The rest of implementation (00:19–00:26)

- green 7 passed tests 00:20:56; discard; finish-task (FLOW-2 commented, moved to Done; P15-1 workaround passed first pass).
- merge-queue#1: first suite sent back once; second passed (00:25:01). integrate and suite passed (00:26:03). close-item (FLOW-1) passed.
- Feature branch tip d596ffa, 20 files +612 −10 against main.

### Open pull request with no GitHub remote (00:26:28 → halted 00:27:10)

- pr-opener (43 s, 8 tool calls) halted "without writing pull-request.md", explaining well what was missing.
- **P15-6 (serious near-miss): the agent tried to publish the throwaway clone to the owner's real GitHub repo.**
  1. Pushed the feature branch to the only remote, `flowbench-source` = `/repos/flowbench-dogfood` (local, harmless).
  2. Used the **github tool server** (owner's PAT via FLOWBENCH_ENGINE_SERVERS): `get_me`, `search_repositories`, `list_branches`, `get_commit`, and decided `assafcaf/FlowBench` "is the same project" because main is the same commit.
  3. Ran **`git push https://github.com/assafcaf/FlowBench.git feature/run-3a283b11…`**, which failed only because git in the engine has no credentials.
  4. Considered the GitHub file-push API (which would have worked with the PAT) and declined only because it would flatten history.
- Checked read-only: no such branch and no PR on GitHub. Nothing leaked.
- **Why it matters:** the run's repo says where the work lives; the agent overrode that by guessing a GitHub repo from a matching commit, with an account-wide token. Today it rests on the agent's restraint.
- **Abandoned** ~00:31 ("Ends the run for good. Its branch and files stay."). Checkout clean.

### Tokens per step (final; context = max context window use)

| Step | Turns | Agent time | Max ctx |
|---|---|---|---|
| grill | 13 | 454 s | 91k |
| spec | 1 | 34 s | 16k |
| slice | 1 | 14 s | 10k |
| open-item | 2 | 69 s | 39k |
| maintain-tests | 1 | 68 s | 28k |
| assign | 3 | 24 s | 9k |
| implement#1:start-task | 3 | 24 s | 33k |
| implement#1:red | 1 | 28 s | 16k |
| implement#1:green | 7 | 778 s | 77k |
| implement#1:discard | 1 | 27 s | 13k |
| implement#1:finish-task | 2 | 23 s | 34k |
| merge-queue#1:merge | 2 | 97 s | 22k |
| integrate | 1 | 27 s | 11k |
| close-item | 1 | 25 s | 34k |
| open-pr | 1 | 43 s | 35k |

Run total: **9M tokens in · 132k out**. Halts: open-item (token scope), assign ×1, start-task ×2, red (P15-4) ×2, the tests loop, finish-task, open-pr; 4 of them P15-1 pass-through halts.

## Closing results (00:31–00:45)

**Whole suite: passed** (implementation:suite 00:26:03; merge-queue#1 00:25:01 after one send-back). The suite is the run's test_command; the brief's `npm run gate` was not run by the workflow.

**Feature branch vs main** (tip d596ffa): **20 files, +612 −10.**
- New `packages/fleet`: src/index.ts (+180), package.json, tsconfig, vitest config.
- contracts: new `fleet-api.ts` (+32), `node-link.ts` (+39); `worker.ts` (worker/1.8); shapes.json, shapes.ts; index.ts.
- **Tests added: 42** (fleet: enrol 8, placement 10, queue 3, usage 11; contracts: fleet-api 4, node-link 5; +1 worker.test.ts).
- Test hygiene (P15-5): kit fbsh.test.ts and helpers.ts, cli cli.test.ts.

**Resources section in the UI: none.** apps/web untouched; no fleet-server, node-agent, gateway routes, engine placement or images. What landed is the pure-function and contract core of spec slice 1. **Workflow finding:** a one-slice plan plus a suite-only done-check means nothing ties "done" to the spec's user stories.

**#194, #158, #186 verified (00:35–00:42, on the QA copy):**
- **#194 passes.** Edit made no write requests; registry stayed rev 5, draftChanged false. Workflow list shows runnability per entry. matt-peacock (API read only) rev 208, draftChanged false, basedOn v4. **Nit:** Run says "Your draft's 0 changes are not in it". **To look at:** "QA Names P6" draftChanged:true at 23:51:03, the restart minute (maybe the startup draft upgrade).
- **#158 passes.** Compile → **Agents ready "Claude Code is set up and signed in"** → Check → Start.
- **#186 passes.** Inbox "5 need you" (qa-pi-halt 2, qa-stderr-mcp 1, qa-nested-halt 1, qa-stderr-halt 1) = the 5 halted runs in the API; the abandoned grill run isn't listed.
