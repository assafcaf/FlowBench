# Authoring feedback from a live run on Windows (Sonnet agent via MCP, 29 calls, built a /fix workflow)
1. F12 "judged by X, which runs before it" fires while the workflow is half built (before connections exist): misleading during incremental building.
2. Agent didn't know where a retry loop should land; added an optional `feedback` input to the fixer. Skill should say: point the loop at the step's existing work input; the failure report goes along as feedback.
3. `connect` silently added an `approve` input to End and only mentioned it in `notes`.
4. Every edit returns all diagnostics: noisy while building (return new/changed ones + counts).
Windows: "compiles like the CLI" MCP test and some CLI/kit tests fail on Windows because the exec bit isn't kept on checkout (hash differs). Demo calls `cat`, fails in PowerShell.

# Cloud eval (agent built a bug-fix workflow via MCP: 52 calls, 3 failed, valid in the end; orchestrator quality good)
Biggest: parallel fixers all wrote the same diff.md silently. Warn when a dispatched step's output path lacks {item}; document fan-out paths.
Confusions: doneWhen can't forward-reference a gate not yet added (allow forward refs or say order); param error should offer both options at once (compile param vs fb.sh config); forEach must name the source port (undocumented); disconnect param named `connection` though described "by id" (rename to id); loop semantics undocumented (loop carries feedback; target port is only re-entry; types needn't match); connect-created ports named after the decision (approve) not the artifact; check fail report requires args ["{{out.fail}}"] (undocumented).
Small: F1 unknown artifact doesn't list valid types; inconsistent location strings ("main.plan, connection c2"); refusals reuse key `valid` (list) vs success `valid: true` → use `validNames`; C22 suggests "loop back" even for approve; new_workflow trigger has no outputs and root description missing → "Starts a run of "bug-fix": ."; get_schema lacks field descriptions; compile_preview content map undocumented.
Nice to have: add-block-with-connections tool; explain_rule(id).

# Fix round (2026-11-29): what changed for each item

| Item | Fix |
|---|---|
| Parallel fixers wrote one diff.md | New warning **F18**: a step dispatched `forEach` item whose output artifact path has no `{item}`; the message gives the path to use. Skill reference has a "Dispatch and fan-out" section (forEach = the source output port, fanOut, join, `{item}` paths, worktree). |
| Where a retry loop lands | Skill + reference "Loops": point the loop at the step's existing work input; the target port is only re-entry; types need not match; the report / reviewer's words go along as feedback. `connect`/`set_loop` descriptions say the same; `connect` without a port picks the one input of the carried type. |
| Check fail report | Documented: `args: ["{{out.fail}}"]` gives the script the report path; otherwise the last output lines are the feedback (`fb.sh feedback`). |
| doneWhen forward refs | `add_step`/`update_step` accept a judge that is not added yet (a note; F1 until it exists, and F1 says it may be added later). A judge that is a non-check/gate block is still refused. |
| F12 on half-built graphs | Says "is not connected after it yet. Connect …" unless the judge really runs before the step (loops ignored). |
| Every edit returns all diagnostics | Edits return `errors`/`warnings` totals, `resolved`, and only new or changed `diagnostics` (`diagnosticsShown: "new"`); `allDiagnostics: true` gives all. |
| `connect` added an `approve` input to End | A created input is named after the artifact (`done.diff`), and `did` says what was added. |
| `valid` reused for refusals | Refusals carry `validNames` (ToolError keeps a deprecated `valid` getter). |
| `disconnect` param `connection` | `id` (and on `set_loop`); `connection` still works. |
| new_workflow: no trigger output, empty root description | `input: {name, artifact?, description?, format?}` adds the Trigger output and its artifact type; `description` also becomes the root workflow's (`rootDescription` to differ). |
| Messages incomplete | F1 lists the names to pick from (artifacts, agents, scripts, ports, workflows, judges); C4 offers compile and target scopes at once; C22 suggests forward for the first decision, loop back for the others. |
| Location strings | One format, workflow first: `main › step.port`, `main › connection c2 (port plan)`, `agent planner`. |
| get_schema lacks descriptions | `get_schema` returns `fields` (one line per field); `part: "connection"` etc. narrows it. |
| compile_preview shape | In its description and the skill reference. |
| Nice to have | `explain_rule {id}` → level, summary, why, fix. `add_step` takes `connectFrom` / `connectTo` / `connectKind`. |
| Windows hashes | `readHarness` on Windows takes exec bits from the harness (`executablesOf`: harness.json's bundled files, compiled scripts, kit `.sh`), the compiler's own rule, instead of `#!` (which wrongly marked `bin/dress.mjs`). Tested on Linux against compile output; mode assertions in tests are POSIX-only. |
| Demo calls `cat` | Prints files with Node. |

# Mini trial after the fix round (scripted agent over stdio, same intents on both servers)

The bug-fix workflow (report → triage → dispatch forEach bug, fanOut 3, worktree fixers → tests with
`{{out.fail}}` report, retry ≤3 → review gate, reject ≤2 → End), built by one Node MCP client script
against `packages/mcp/dist/server.js`, before (3afec6d) and after this round. The script recovers
from a refusal the way the trial agents did and acts on warnings.

| | before | after |
|---|---|---|
| Tool calls | 25 | 20 |
| Refused calls | 1 (judge named before the gate) | 0 |
| Diagnostic lines returned while building | 94 | 21 |
| Parallel fixers writing one `diff.md` | not caught | F18, fixed with one `update_library_entry` |
| End input name | `approve` | `diff` |
| Extra `feedback` input on the fixer | yes | no (loop into `fix.bug`) |
| Root workflow description | empty | the harness description |
| Final | valid, compiles | valid, compiles |
