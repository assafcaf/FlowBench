# PR map

Which merged PR delivered which Jira ticket. One ticket groups the PRs that built one capability. Up to date to #237 (2026-12-07); from now on each PR names its ticket itself (see [ways-of-working.md](ways-of-working.md)).

## Compiler and harness (FLOW-31)

| Ticket | Capability | PRs |
|---|---|---|
| FLOW-45 | Compiler v1: workflow to harness, dress any repo | [#1](https://github.com/assafcaf/flowbench/pull/1), [#7](https://github.com/assafcaf/flowbench/pull/7) |
| FLOW-46 | Compiler as its own service (compiler/1.0) | [#98](https://github.com/assafcaf/flowbench/pull/98) |
| FLOW-47 | Platform plumbing never touches the user's definitions | [#130](https://github.com/assafcaf/flowbench/pull/130) |
| FLOW-48 | A published version freezes its build | [#208](https://github.com/assafcaf/flowbench/pull/208), [#211](https://github.com/assafcaf/flowbench/pull/211), [#215](https://github.com/assafcaf/flowbench/pull/215), [#217](https://github.com/assafcaf/flowbench/pull/217), [#219](https://github.com/assafcaf/flowbench/pull/219), [#221](https://github.com/assafcaf/flowbench/pull/221), [#224](https://github.com/assafcaf/flowbench/pull/224), [#228](https://github.com/assafcaf/flowbench/pull/228) |
| FLOW-49 | Hooks proven per harness | [#216](https://github.com/assafcaf/flowbench/pull/216) |
| FLOW-50 | Install harness: a version as one commit on its own branch | [#207](https://github.com/assafcaf/flowbench/pull/207) |

## Engine and run execution (FLOW-32)

| Ticket | Capability | PRs |
|---|---|---|
| FLOW-52 | Engine core: event log, fold, one scheduler, simulator | [#81](https://github.com/assafcaf/flowbench/pull/81), [#87](https://github.com/assafcaf/flowbench/pull/87), [#90](https://github.com/assafcaf/flowbench/pull/90) |
| FLOW-53 | Engine workers and SQLite log store | [#83](https://github.com/assafcaf/flowbench/pull/83) |
| FLOW-54 | Engine as its own service behind the Gateway | [#89](https://github.com/assafcaf/flowbench/pull/89) |
| FLOW-55 | A run never writes the person's repository | [#151](https://github.com/assafcaf/flowbench/pull/151), [#185](https://github.com/assafcaf/flowbench/pull/185), [#189](https://github.com/assafcaf/flowbench/pull/189), [#191](https://github.com/assafcaf/flowbench/pull/191), [#200](https://github.com/assafcaf/flowbench/pull/200), [#203](https://github.com/assafcaf/flowbench/pull/203), [#205](https://github.com/assafcaf/flowbench/pull/205) |
| FLOW-56 | A run's files live inside its checkout | [#147](https://github.com/assafcaf/flowbench/pull/147), [#161](https://github.com/assafcaf/flowbench/pull/161) |
| FLOW-57 | Every halt resumes through one command | [#154](https://github.com/assafcaf/flowbench/pull/154), [#174](https://github.com/assafcaf/flowbench/pull/174), [#181](https://github.com/assafcaf/flowbench/pull/181), [#190](https://github.com/assafcaf/flowbench/pull/190), [#192](https://github.com/assafcaf/flowbench/pull/192), [#198](https://github.com/assafcaf/flowbench/pull/198) |
| FLOW-58 | A run may push to its repo's origin with a granted credential | [#226](https://github.com/assafcaf/flowbench/pull/226) |
| FLOW-59 | Continue any run from its last commit | [#227](https://github.com/assafcaf/flowbench/pull/227) |
| FLOW-60 | Continue fixes: carried files, recorded head, carry per step | [#230](https://github.com/assafcaf/flowbench/pull/230) |
| FLOW-61 | Live run controls 1: pace command and run page | [#234](https://github.com/assafcaf/flowbench/pull/234) |
| FLOW-62 | Live run controls 2: steer a run's pace by talking to it | [#236](https://github.com/assafcaf/flowbench/pull/236) |
| FLOW-63 | Machine capacity: steps at once, memory floor | [#233](https://github.com/assafcaf/flowbench/pull/233) |

## Registry, Library and authoring (FLOW-33)

| Ticket | Capability | PRs |
|---|---|---|
| FLOW-66 | Registry service: projects, drafts, versions | [#86](https://github.com/assafcaf/flowbench/pull/86), [#94](https://github.com/assafcaf/flowbench/pull/94) |
| FLOW-67 | Library service: shared entities, frozen versions, Find | [#96](https://github.com/assafcaf/flowbench/pull/96), [#171](https://github.com/assafcaf/flowbench/pull/171) |
| FLOW-68 | Editor and Library on the compiler model | [#2](https://github.com/assafcaf/flowbench/pull/2), [#3](https://github.com/assafcaf/flowbench/pull/3), [#4](https://github.com/assafcaf/flowbench/pull/4), [#5](https://github.com/assafcaf/flowbench/pull/5), [#6](https://github.com/assafcaf/flowbench/pull/6), [#8](https://github.com/assafcaf/flowbench/pull/8), [#10](https://github.com/assafcaf/flowbench/pull/10) |
| FLOW-69 | Authoring stress fixes: names, ids, ports, tidy up | [#144](https://github.com/assafcaf/flowbench/pull/144), [#152](https://github.com/assafcaf/flowbench/pull/152), [#157](https://github.com/assafcaf/flowbench/pull/157), [#159](https://github.com/assafcaf/flowbench/pull/159), [#163](https://github.com/assafcaf/flowbench/pull/163), [#166](https://github.com/assafcaf/flowbench/pull/166), [#169](https://github.com/assafcaf/flowbench/pull/169), [#173](https://github.com/assafcaf/flowbench/pull/173), [#176](https://github.com/assafcaf/flowbench/pull/176), [#182](https://github.com/assafcaf/flowbench/pull/182), [#194](https://github.com/assafcaf/flowbench/pull/194) |
| FLOW-70 | Find a workflow by describing a use case | [#31](https://github.com/assafcaf/flowbench/pull/31), [#36](https://github.com/assafcaf/flowbench/pull/36) |

## Web app and run experience (FLOW-34)

| Ticket | Capability | PRs |
|---|---|---|
| FLOW-71 | Runs in the app: run page, inbox, history, talk | [#11](https://github.com/assafcaf/flowbench/pull/11), [#12](https://github.com/assafcaf/flowbench/pull/12), [#15](https://github.com/assafcaf/flowbench/pull/15), [#25](https://github.com/assafcaf/flowbench/pull/25), [#42](https://github.com/assafcaf/flowbench/pull/42), [#55](https://github.com/assafcaf/flowbench/pull/55), [#56](https://github.com/assafcaf/flowbench/pull/56) |
| FLOW-72 | Web app moved onto the services | [#101](https://github.com/assafcaf/flowbench/pull/101), [#118](https://github.com/assafcaf/flowbench/pull/118), [#122](https://github.com/assafcaf/flowbench/pull/122) |
| FLOW-73 | One live stream per browser | [#150](https://github.com/assafcaf/flowbench/pull/150), [#180](https://github.com/assafcaf/flowbench/pull/180), [#186](https://github.com/assafcaf/flowbench/pull/186) |
| FLOW-74 | Menus and dialogs in the browser's top layer | [#162](https://github.com/assafcaf/flowbench/pull/162) |
| FLOW-75 | Run dialog stages: Compile, Agents ready, Check, Start | [#158](https://github.com/assafcaf/flowbench/pull/158), [#185](https://github.com/assafcaf/flowbench/pull/185), [#209](https://github.com/assafcaf/flowbench/pull/209) |

## Integrations and agent harnesses (FLOW-35)

| Ticket | Capability | PRs |
|---|---|---|
| FLOW-77 | Library plugins and per-repo tool binding (needs) | [#39](https://github.com/assafcaf/flowbench/pull/39), [#69](https://github.com/assafcaf/flowbench/pull/69) |
| FLOW-78 | Tool servers defined once in the Library, served via ACP | [#142](https://github.com/assafcaf/flowbench/pull/142), [#156](https://github.com/assafcaf/flowbench/pull/156) |
| FLOW-79 | Readiness: sign-in and MCP handshake checked before a run | [#143](https://github.com/assafcaf/flowbench/pull/143), [#148](https://github.com/assafcaf/flowbench/pull/148), [#179](https://github.com/assafcaf/flowbench/pull/179), [#201](https://github.com/assafcaf/flowbench/pull/201) |
| FLOW-80 | Tracker pick kept per project and repo; engine-only server is a setup fault | [#225](https://github.com/assafcaf/flowbench/pull/225), [#229](https://github.com/assafcaf/flowbench/pull/229) |
| FLOW-81 | OAuth sign-in for remote tool servers | [#235](https://github.com/assafcaf/flowbench/pull/235) |
| FLOW-82 | Codex and Pi agents in workflows | [#140](https://github.com/assafcaf/flowbench/pull/140), [#212](https://github.com/assafcaf/flowbench/pull/212) |
| FLOW-83 | Settings › Runs: each service ready and on the same version | [#237](https://github.com/assafcaf/flowbench/pull/237) |
| FLOW-85 | Post the pi-acp and codex-acp upstream issues | [#181](https://github.com/assafcaf/flowbench/pull/181), [#216](https://github.com/assafcaf/flowbench/pull/216) |

## Platform: services, contracts, Docker and PC (FLOW-36)

| Ticket | Capability | PRs |
|---|---|---|
| FLOW-86 | Services with versioned contracts, each owns its data | [#113](https://github.com/assafcaf/flowbench/pull/113) |
| FLOW-87 | Docker: one image per process, dev mode, image prune | [#114](https://github.com/assafcaf/flowbench/pull/114), [#119](https://github.com/assafcaf/flowbench/pull/119), [#129](https://github.com/assafcaf/flowbench/pull/129), [#149](https://github.com/assafcaf/flowbench/pull/149), [#155](https://github.com/assafcaf/flowbench/pull/155) |
| FLOW-88 | Contracts stay compatible across updates; versions from change files | [#153](https://github.com/assafcaf/flowbench/pull/153), [#160](https://github.com/assafcaf/flowbench/pull/160), [#170](https://github.com/assafcaf/flowbench/pull/170), [#199](https://github.com/assafcaf/flowbench/pull/199) |
| FLOW-89 | Self-updating stack on the PC: npm run update, read-only on mismatch | [#184](https://github.com/assafcaf/flowbench/pull/184), [#206](https://github.com/assafcaf/flowbench/pull/206) |

## QA and stress testing (FLOW-37)

| Ticket | Capability | PRs |
|---|---|---|
| FLOW-92 | Service, contract and UI end-to-end suites | [#82](https://github.com/assafcaf/flowbench/pull/82), [#91](https://github.com/assafcaf/flowbench/pull/91), [#92](https://github.com/assafcaf/flowbench/pull/92), [#99](https://github.com/assafcaf/flowbench/pull/99), [#116](https://github.com/assafcaf/flowbench/pull/116) |
| FLOW-93 | Four stress tests: install, authoring, runs, integrations | [#142](https://github.com/assafcaf/flowbench/pull/142), [#143](https://github.com/assafcaf/flowbench/pull/143), [#144](https://github.com/assafcaf/flowbench/pull/144), [#145](https://github.com/assafcaf/flowbench/pull/145) |
| FLOW-94 | Tech-lead verdicts V1–V12 built and verified on the PC | [#146](https://github.com/assafcaf/flowbench/pull/146) |

## Architecture and ways of working (FLOW-38)

| Ticket | Capability | PRs |
|---|---|---|
| FLOW-98 | Engineering standard for code, design, architecture and stack | [#84](https://github.com/assafcaf/flowbench/pull/84), [#85](https://github.com/assafcaf/flowbench/pull/85) |
| FLOW-99 | ADR log 0001–0061 and assumptions register | [#95](https://github.com/assafcaf/flowbench/pull/95), [#100](https://github.com/assafcaf/flowbench/pull/100), [#110](https://github.com/assafcaf/flowbench/pull/110), [#117](https://github.com/assafcaf/flowbench/pull/117), [#126](https://github.com/assafcaf/flowbench/pull/126), [#127](https://github.com/assafcaf/flowbench/pull/127), [#183](https://github.com/assafcaf/flowbench/pull/183), [#223](https://github.com/assafcaf/flowbench/pull/223) |

## Other merged PRs

Fixes and polish that belong to the phases in [history.md](history.md), not to one tracked capability.

| PR | Title |
|---|---|
| [#9](https://github.com/assafcaf/flowbench/pull/9) | Fix: canvas pushing the header and right panel off screen; rail menu clipped |
| [#13](https://github.com/assafcaf/flowbench/pull/13) | Runs: show what runs inside a step, and the transcript per agent |
| [#14](https://github.com/assafcaf/flowbench/pull/14) | Talk to a running run: message it, or open a side talk that knows the run and can act |
| [#16](https://github.com/assafcaf/flowbench/pull/16) | Several runs at once in one repo: a git worktree per run |
| [#17](https://github.com/assafcaf/flowbench/pull/17) | Runs: the transcript in a person's words |
| [#18](https://github.com/assafcaf/flowbench/pull/18) | Fix main after #16, and run fb.sh with Git Bash on Windows (never WSL) |
| [#19](https://github.com/assafcaf/flowbench/pull/19) | Run dialog fixes for blocked repos; gate card opens files in the viewer |
| [#20](https://github.com/assafcaf/flowbench/pull/20) | One Talk panel: pick the side talk, the orchestrator or an agent, and see its transcript |
| [#21](https://github.com/assafcaf/flowbench/pull/21) | Run dialog: finished runs no longer show as open after a restart |
| [#22](https://github.com/assafcaf/flowbench/pull/22) | Runs: the orchestrator's transcript as a story by step |
| [#23](https://github.com/assafcaf/flowbench/pull/23) | Answer an agent's question to that agent; Enter sends; a designed Talk to picker |
| [#24](https://github.com/assafcaf/flowbench/pull/24) | Runs: show whether a step's files exist yet |
| [#26](https://github.com/assafcaf/flowbench/pull/26) | Runs: rule proofs are marks on the agent that ran them |
| [#27](https://github.com/assafcaf/flowbench/pull/27) | history tests: 60 s timeout for the real-git delete tests (Windows CI) |
| [#28](https://github.com/assafcaf/flowbench/pull/28) | Talk panel: drag to resize, wide reading mode, readable tables |
| [#29](https://github.com/assafcaf/flowbench/pull/29) | Runs: an agent's view says what it does |
| [#30](https://github.com/assafcaf/flowbench/pull/30) | Project menu shows full project names |
| [#32](https://github.com/assafcaf/flowbench/pull/32) | Assistant reads any file you point at, and takes any attachment |
| [#33](https://github.com/assafcaf/flowbench/pull/33) | Add or create a repo from the Run dialog; ask for empty repo settings before preflight |
| [#34](https://github.com/assafcaf/flowbench/pull/34) | Ask for and preflight only the settings the chosen workflow uses |
| [#35](https://github.com/assafcaf/flowbench/pull/35) | Continue a run on a newer workflow version |
| [#37](https://github.com/assafcaf/flowbench/pull/37) | Continue a run: carry git records; let a repo setting be optional |
| [#38](https://github.com/assafcaf/flowbench/pull/38) | Run page: the run as a plan, top to bottom, with the graph one press away |
| [#40](https://github.com/assafcaf/flowbench/pull/40) | Runs: show each copy of a nested workflow, and who started which agent |
| [#41](https://github.com/assafcaf/flowbench/pull/41) | Copies of a nested workflow keep their own files |
| [#43](https://github.com/assafcaf/flowbench/pull/43) | Runs use the app's own engine, never the copy dressed into the repo |
| [#44](https://github.com/assafcaf/flowbench/pull/44) | Runs are orchestrated by the app's compiler, from the definition they started with |
| [#45](https://github.com/assafcaf/flowbench/pull/45) | The run engine leaves dressed repos: a fixed entry point, and flowbench run for terminals |
| [#46](https://github.com/assafcaf/flowbench/pull/46) | Runs: an agent's question reaches you from the agent again |
| [#47](https://github.com/assafcaf/flowbench/pull/47) | Runs: talk to a busy run, and read its transcript like a chat |
| [#48](https://github.com/assafcaf/flowbench/pull/48) | Runs: the app walks the run; talk to each agent directly |
| [#49](https://github.com/assafcaf/flowbench/pull/49) | Runs: an agent step in a worktree is told where the run's files are |
| [#50](https://github.com/assafcaf/flowbench/pull/50) | Runs: a script step keeps its own time limit, and Stop ends it |
| [#51](https://github.com/assafcaf/flowbench/pull/51) | Refactor: one platform-owned run engine, one source of truth, split modules |
| [#52](https://github.com/assafcaf/flowbench/pull/52) | Runs: a step whose agent asks you says it waits on you; each file shows once |
| [#53](https://github.com/assafcaf/flowbench/pull/53) | Runs: headings say needs you; an answered question says reply sent |
| [#54](https://github.com/assafcaf/flowbench/pull/54) | Runs: reply sent only after a real answer, only while the run goes on |
| [#57](https://github.com/assafcaf/flowbench/pull/57) | Runs: keep the agent's thinking, plan and touched files; whole questions; titles from the request |
| [#58](https://github.com/assafcaf/flowbench/pull/58) | Run dialog: uncommitted files no longer block a run; fixes in place |
| [#59](https://github.com/assafcaf/flowbench/pull/59) | Run page: read agents as they write (question answers, result, report view) |
| [#60](https://github.com/assafcaf/flowbench/pull/60) | Runs: an agent hears only the workflow's words; the engine reads how a turn ended |
| [#61](https://github.com/assafcaf/flowbench/pull/61) | Run page: commands, paths and errors read as any harness saves them |
| [#62](https://github.com/assafcaf/flowbench/pull/62) | Engine fixes from a real stress run; stress workflow |
| [#63](https://github.com/assafcaf/flowbench/pull/63) | Engine brief: after a fan-out, read every item's file |
| [#64](https://github.com/assafcaf/flowbench/pull/64) | Launch plan: a finished run is not counted open |
| [#65](https://github.com/assafcaf/flowbench/pull/65) | Engine walks copies of nested workflows; no harness block for engine agents |
| [#66](https://github.com/assafcaf/flowbench/pull/66) | Catalog: a browser with empty storage never replaces the server's project list |
| [#67](https://github.com/assafcaf/flowbench/pull/67) | Runs: halts and questions name the step and copy; one gate section; wording |
| [#68](https://github.com/assafcaf/flowbench/pull/68) | No protocol in the harness: terminal runs use the engine, agents read only the workflow |
| [#70](https://github.com/assafcaf/flowbench/pull/70) | Assistant can set what an agent step needs |
| [#71](https://github.com/assafcaf/flowbench/pull/71) | Run agents get only the workflow's tools; a copy's finished scripts and checks don't run again |
| [#72](https://github.com/assafcaf/flowbench/pull/72) | Run steps on Codex and Pi; a step's tracker tools are only the repo's pick; continued turns count their cost |
| [#73](https://github.com/assafcaf/flowbench/pull/73) | Runs: fixes from stress test 1 |
| [#74](https://github.com/assafcaf/flowbench/pull/74) | Runs: tokens per agent; fixes from stress test 2 |
| [#75](https://github.com/assafcaf/flowbench/pull/75) | Runs: same page for every run, faster Run dialog, iteration 3 fixes |
| [#76](https://github.com/assafcaf/flowbench/pull/76) | Runs: live context per agent, and iteration 4 fixes (copies, conflicts, Retry) |
| [#77](https://github.com/assafcaf/flowbench/pull/77) | Engine: no automatic redo on a merge conflict |
| [#78](https://github.com/assafcaf/flowbench/pull/78) | Runs: pinned graph per project, honest end notice, lane tokens across tries, restart fidelity, parallel Retry |
| [#80](https://github.com/assafcaf/flowbench/pull/80) | Runs: say when a retried copy waits for a place; Restart names its version |
| [#88](https://github.com/assafcaf/flowbench/pull/88) | Windows: script arguments reach a script exactly (MSYS=noglob) |
| [#97](https://github.com/assafcaf/flowbench/pull/97) | Assistant service: each person's agent conversations, behind the Gateway |
| [#102](https://github.com/assafcaf/flowbench/pull/102) | Windows: a stopped bash script ends with everything it started |
| [#106](https://github.com/assafcaf/flowbench/pull/106) | Registry and Library store tests: one claim each, and a hang guard instead of the 5 s default |
| [#107](https://github.com/assafcaf/flowbench/pull/107) | exact-args.sh: bash's job notices never reach a script's output |
| [#108](https://github.com/assafcaf/flowbench/pull/108) | Dependabot: skip major bumps of @types/node, typescript and @xyflow/react |
| [#109](https://github.com/assafcaf/flowbench/pull/109) | CI: run each check once per PR |
| [#111](https://github.com/assafcaf/flowbench/pull/111) | Registry and Library keep idempotency keys 7 days, as the engine does |
| [#112](https://github.com/assafcaf/flowbench/pull/112) | Editor Assistant on the Assistant service (assistant-api/1.1) |
| [#115](https://github.com/assafcaf/flowbench/pull/115) | npm run app: run FlowBench on a machine with one command |
| [#120](https://github.com/assafcaf/flowbench/pull/120) | Assistant follow-ups: agent name and tokens per answer, workflow tools in Docker, old studio path removed |
| [#121](https://github.com/assafcaf/flowbench/pull/121) | Make runs work in Docker: the Run dialog through the Gateway with a launch grant |
| [#123](https://github.com/assafcaf/flowbench/pull/123) | Engine runs a dressed harness as written: script args, run kit, start inputs, need bindings |
| [#124](https://github.com/assafcaf/flowbench/pull/124) | Delete a workflow from its own page |
| [#125](https://github.com/assafcaf/flowbench/pull/125) | Work fully in Docker: Assistant settings and Find on the Assistant service, a screens e2e |
| [#128](https://github.com/assafcaf/flowbench/pull/128) | Agent prompts name run files as the workflow wrote them (ADR-0038) |
| [#131](https://github.com/assafcaf/flowbench/pull/131) | Fix Docker run gaps: settle Dress conflicts in the Run dialog, fast repo reads, calmer runs polling, server to |
| [#132](https://github.com/assafcaf/flowbench/pull/132) | The engine lists a halted run as halted, not running (engine-api/1.3) |
| [#133](https://github.com/assafcaf/flowbench/pull/133) | Fix save toast version, abandoned steps reading needs-you, question answer chips |
| [#134](https://github.com/assafcaf/flowbench/pull/134) | Halt card renders the agent's report as Markdown; message box note no longer goes stale |
| [#135](https://github.com/assafcaf/flowbench/pull/135) | Run page: copies on one clock, rounds named, merges as their own phase |
| [#136](https://github.com/assafcaf/flowbench/pull/136) | Run files reachable from every worktree; run.env base= is the branch again (base_commit= the pinned id) |
| [#138](https://github.com/assafcaf/flowbench/pull/138) | Merges lane counts each copy's branch wherever it lands; test rounds on engine data |
| [#139](https://github.com/assafcaf/flowbench/pull/139) | Docker: pulls reach the dev web server; an ended run opens whole the first time |
| [#141](https://github.com/assafcaf/flowbench/pull/141) | Add repositories from the app: clone or create them in the repositories folder (ADR-0044) |
| [#164](https://github.com/assafcaf/flowbench/pull/164) | Fields say what empty means under them, never as a placeholder |
| [#165](https://github.com/assafcaf/flowbench/pull/165) | Switching projects keeps the open draft |
| [#167](https://github.com/assafcaf/flowbench/pull/167) | Contract check: an opened version constant keeps a union option the same |
| [#168](https://github.com/assafcaf/flowbench/pull/168) | tests/ui: find the import dialog as an open <dialog> (main's UI step) |
| [#172](https://github.com/assafcaf/flowbench/pull/172) | Runs name every block from their plan, copied workflows included (no id in visible text) |
| [#175](https://github.com/assafcaf/flowbench/pull/175) | QA phase 6: one answer for a workflow that cannot run yet; three minors |
| [#177](https://github.com/assafcaf/flowbench/pull/177) | Pin the real Claude Code ACP transcript; recorder starts the engine's own agent; repeated usage is no news (AD |
| [#178](https://github.com/assafcaf/flowbench/pull/178) | Run graph: stretch it taller; a click on a block opens its panel read only |
| [#187](https://github.com/assafcaf/flowbench/pull/187) | QA P6-4 + P9: old refused starts leave the runs list; a loop's re-entered try is told what it carries |
| [#188](https://github.com/assafcaf/flowbench/pull/188) | tabs test: each broken-worker case proves its own path, deterministically |
| [#193](https://github.com/assafcaf/flowbench/pull/193) | Engine: keep a run's harness file whole while other runs of its version start |
| [#195](https://github.com/assafcaf/flowbench/pull/195) | The engine image carries uvx, so the Library's Jira API-token plugin runs in Docker |
| [#196](https://github.com/assafcaf/flowbench/pull/196) | One pinned harness hash per document: every Compiler query compiles the engine form (QA P13-5) |
| [#197](https://github.com/assafcaf/flowbench/pull/197) | A run command never hangs its card: 30 s answer deadline; Retry clears its halt card live (QA P15-3) |
| [#202](https://github.com/assafcaf/flowbench/pull/202) | No engine variable reaches a process the workflow defines (QA P15-5) |
| [#204](https://github.com/assafcaf/flowbench/pull/204) | A run says what its agents act as; a server can keep to the run's repository (QA P15-6, ADR-0047 amendment 1) |
| [#210](https://github.com/assafcaf/flowbench/pull/210) | ADR-0056 Known limits: git stash/checkout inside a run and the harness's skip-worktree files |
| [#213](https://github.com/assafcaf/flowbench/pull/213) | Run at most two test files at once on Windows |
| [#214](https://github.com/assafcaf/flowbench/pull/214) | Run the whole-stack test files on their own, after every other file |
| [#218](https://github.com/assafcaf/flowbench/pull/218) | A version that cannot run says why on its page and row, in the Registry's words |
| [#220](https://github.com/assafcaf/flowbench/pull/220) | Install 7, 8 tests; Agents ready says a key is set, not signed in (row 1) |
| [#222](https://github.com/assafcaf/flowbench/pull/222) | Rule codes never show as text: problems are sentences, the code a field |
| [#231](https://github.com/assafcaf/flowbench/pull/231) | Closing an agent waits for its process to exit; the engine waits for its readiness checks (Windows EPERM, bug |
| [#232](https://github.com/assafcaf/flowbench/pull/232) | docs: ADR-0060 (Proposed) a person steers a running run's pace; approve AC29 |
