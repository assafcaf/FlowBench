/**
 * explain_rule: what a rule id means and how to fix it with the tools. The id, level and summary
 * come from core's RULES; this adds the why and the usual fix. A test keeps every rule covered.
 */
import { RULES } from '@flowbench/core';
import { ToolError } from './ops.js';

export interface RuleHelp {
  why: string;
  fix: string;
}

export const RULE_HELP: Record<string, RuleHelp> = {
  S0: { why: 'The file is not flowbench.workflow/v1 (unknown key, bad slug, wrong type); nothing else is checked until it is.', fix: 'Use the field names get_schema lists. The tools refuse edits that would cause it.' },
  F1: { why: 'A name points at nothing: an agent, skill, rule, artifact type, script, workflow, step, port, peer, judge or onExhausted step.', fix: 'Pick a name from the list in the message, or add the entry first (add_library_entry, add_step, add_workflow). A doneWhen judge may be named before its block exists; add it later.' },
  C16: { why: 'Ids are how connections, counters and files find a step; two of the same make that ambiguous.', fix: 'Rename one (update_step set.id renames every reference).' },
  F2: { why: 'Library names become file names; two of the same would clash.', fix: 'Rename one (update_library_entry set.name renames every reference).' },
  F3: { why: 'Two emitted agents or skills would land on the same path.', fix: 'Rename one, or set_harness namespace (e.g. "fb-").' },
  F4: { why: 'An emitted name equals a Claude Code built-in agent or command and would shadow it.', fix: 'Rename it or set a name prefix (set_harness namespace). Warning only.' },
  C26: { why: 'Every workflow has exactly one Trigger and at least one End: one Trigger is one way in (a block enters there; a manual one is one slash command). Several ways in are several workflows. The main workflow must be one people start (manual); called = only as a block.', fix: 'Add the missing Trigger or End, or fix trigger.on. For more than one Trigger, move each extra Trigger, with the steps only it reaches, into its own workflow (the editor\'s "split" fix; core splitWorkflow). Its command stays the same.' },
  C25: { why: 'Triggers only produce, Ends only receive; check and gate ports are fixed by the kind.', fix: 'Remove the authored ports named in the message.' },
  C12: { why: 'A required input with nothing feeding it would wait forever.', fix: 'connect something into it (handoff, dispatch or loop), or update_step the port to required: false.' },
  C13: { why: 'The two ends of a connection must carry the same artifact type (loops are exempt: they carry feedback), and every kind but after needs a port at both ends.', fix: 'Connect ports of the same type, or change one port\'s artifact.' },
  C14: { why: 'An output nobody reads is work thrown away.', fix: 'Connect it (often to the End) or remove it. Warning only.' },
  C27: { why: 'A step nothing starts never runs.', fix: 'connect it from an earlier step (handoff, dispatch, after or loop).' },
  F5: { why: 'A step from which no path reaches an End leaves the run hanging there.', fix: 'Connect it on towards an End. Warning only.' },
  F6: { why: 'A cycle of forward connections would never stop.', fix: 'Make the connection that goes back a loop: set_loop with maxAttempts.' },
  C2: { why: 'A loop needs a bound.', fix: 'set_loop with maxAttempts 1–20.' },
  C1: { why: 'Only a Script · pass/fail or a Gate decides pass or fail, so only they may send work back.', fix: 'Start the loop at a check\'s "fail" port or a gate decision (usually "reject"). Point it at the existing work input of the step that should redo the work; the failure report or the reviewer\'s words travel along as feedback.' },
  F7: { why: 'A loop from a check goes back on failure.', fix: 'Start it at the check\'s "fail" port.' },
  F8: { why: 'A check must say where to go on both verdicts.', fix: 'connect pass forward and fail to a loop back, a Gate or an End.' },
  C22: { why: 'Each gate decision is a branch; it needs exactly one way out.', fix: 'Connect the first decision (approve) forward or to the End; the others (reject) usually loop back to the work step.' },
  F21: { why: 'A Gate or a Script · pass/fail decides whether the work after it may start. Another path from a step before it to a step after it (over handoff, dispatch or after) starts that step without the decision.', fix: 'Remove the connection that goes around (disconnect), or feed what it carries into the gate or check instead. A loop back and extra outputs into an End are fine.' },
  C21: { why: 'Some fields belong to one connection kind only.', fix: 'forEach/fanOut/join only on dispatch; maxAttempts/onExhausted only on loop. Remove the field or change the kind.' },
  F9: { why: 'forEach must name an OUTPUT PORT of the dispatch source (the list of items), fanOut is 1–16, and an item pattern must be a regular expression.', fix: 'Set forEach to the source port name (usually the from port), fanOut 1–16.' },
  F18: { why: 'A step dispatched forEach item runs once per item; if its output artifact path has no {item}, every instance writes the same file and the last one wins.', fix: 'update_library_entry the artifact path to include {item}, e.g. .work/runs/{run}/diff-{item}.md. Warning only.' },
  F19: { why: 'The harness ships the script body only. A body that just runs a file from another repository (exec .pad/scripts/x.sh) fails wherever that file is missing, and nobody can read the real logic in the Library.', fix: 'Read the file it runs (ask the person to attach it if you cannot) and update_library_entry the script body with that full content. Warning only.' },
  F20: { why: 'A sub-workflow (its Trigger is called) runs only as a block; if no workflow uses it, it never runs.', fix: 'Use it from a Workflow block, set its Trigger to manual so people can start it, or delete it. Warning only.' },
  F10: { why: 'Claude Code nests subagents at most 3 deep, and an agent that dispatches needs the Agent tool.', fix: 'Dispatch from a higher step, or remove Agent from disallowedTools.' },
  C18: { why: 'Peers talk with SendMessage; only other agent steps of the same workflow can.', fix: 'Pick another agent step or remove the peer.' },
  C19: { why: 'Peers that are also connected are linked twice.', fix: 'Keep the peer or the connection.' },
  C29: { why: 'A workflow that contains itself never ends.', fix: 'Remove the workflow block that closes the circle.' },
  C24: { why: 'A script step may only write its own outputs.', fix: 'Add the port to outputs, or remove the writes key.' },
  F12: { why: 'A judge decides after the work is done, so it must come after the step.', fix: 'Connect the step (or a step after it) to the judge, or pick a check or gate that comes after.' },
  C4: { why: '{{name}} must be a param; compile params need a value; script bodies cannot see target params.', fix: 'set_harness params: scope "compile" with a value (baked in), or scope "target" (per repository; agents get its value from the engine, a script reads it with `bash .flowbench/bin/fb.sh config <name>`).' },
  F13: { why: 'Artifacts live in the repo, outside .claude/ (the harness), and per run; a path may name only the variables the engine fills ({run}, {step}, {item}, {attempt}).', fix: 'Use a repo-relative path such as .work/runs/{run}/<name>.md, with no other {…}. A nested workflow run as copies keeps each copy\'s files apart by itself.' },
  F14: { why: 'Claude Code needs a model it knows.', fix: 'sonnet, opus, haiku, inherit, or a claude-… id.' },
  F15: { why: 'An unknown tool name or hook event does nothing.', fix: 'Use a Claude Code tool name or mcp__server__tool. Warning only.' },
  F16: { why: 'This version has no scheduler.', fix: 'Nothing to do: it compiles as a slash command people start. Warning only.' },
  T1: { why: 'A harness compiles for claude, codex and pi only, each once; agent models and harnesses name those ids.', fix: 'set_harness targets with ids from claude, codex, pi; fix the keys of the agent\'s models, or its harness.' },
  T2: { why: 'Without a model for a target, that CLI runs the agent on its own default model.', fix: 'Add the agent\'s model to the target\'s models map, or set agent.models.<target>. Warning only.' },
  T3: { why: 'A tool that has no counterpart on a target is dropped there.', fix: 'Accept it, or remove the tool from the agent. Warning only.' },
  T4: { why: 'Some targets cannot enforce some permission rules (path rules on Codex); there the rule is advice in the agent\'s prompt.', fix: 'Accept it, or guard the path another way (a hook script). Warning only.' },
  T5: { why: 'A feature (memory, a hook event, live messages, JSON item lists) has no counterpart on a target.', fix: 'Accept the degraded behaviour, or remove the feature. Warning only.' },
  T6: { why: 'Claude runs agent steps as native subagents; Codex and Pi run them through fb.sh dispatch, which cannot run a dispatched nested workflow.', fix: 'Remove orchestration from the target, or hand off to the Workflow block instead of dispatching it.' },
  T7: { why: 'A name a target already uses (a Codex built-in agent, a Pi command) would be shadowed.', fix: 'set_harness namespace, or rename the entity. Warning only.' },
  F22: { why: 'A remote MCP server is reached at its URL; a local one is a command the coding agent starts. A field of the other kind is never used.', fix: 'Set url for http/sse servers, command (and args) for stdio servers, and remove the fields of the other kind.' },
  F23: { why: 'A workflow is shared, versioned and copied into every repo it dresses, so a token in it leaks. Claude Code expands ${NAME} in .mcp.json from the environment it starts in.', fix: 'Replace the value with a ${NAME} reference (e.g. "Bearer ${GITHUB_TOKEN}") and tell the person to set NAME where Claude Code runs; for a server with OAuth, drop the header and sign in with /mcp.' },
  F24: { why: 'A need is filled per repo by a Library plugin that provides it; with none the repo has nothing to pick. Its pick is the repo setting use_<need>, so a param of that name would clash.', fix: 'Add a plugin with provides: ["<need>"] (or add the word to an existing plugin), or change the need to a kind the Library has; rename a param called use_<need>.' },
  F25: { why: 'Each repo picks its own plugin for a need, so text that names one vendor (Jira) is wrong in a repo that picked another (Linear).', fix: 'Say "the tracker" (the need) instead of the vendor in the task, the agent\'s system text or its skills. Warning only.' },
  F26: { why: 'The platform does its own plumbing (ADR-0042): the engine runs a rule\'s check after the turn, fills repository settings into the agent\'s files and gives run files by their paths. Text that tells an agent to run fb.sh mixes the platform\'s plumbing into the user\'s intent, and an agent without a shell stops on it.', fix: 'Say only what the agent must do or never do. Put a check script in the rule\'s check field (the engine runs it), name a setting as {{name}}, and a run file by its path.' },
  F27: { why: 'An agent can only do what its tools allow. A command needs Bash; an output or a question for the person needs a way to write a file (Write, Edit or Bash, and Write/Edit are denied in a read-only workspace); extra skills need Skill and peers need SendMessage, which the platform never adds against a denial. A mismatch would only show up mid-run, as an agent that stops.', fix: 'Give the agent the tool, or change the text or the step so it no longer needs it.' },
  F28: { why: 'Every rule above passed, yet the run plan the engine would get does not hold: a path or text names a {…} the engine does not fill where it stands, for example {attempt} in a list a dispatch reads. Such a version would publish as runnable and stop at the start of a run.', fix: 'Change the artifact paths or texts the message names so each {…} is one the engine fills there ({run} everywhere; {attempt} only where a step writes or checks; {item} only in a step run per item).' },
  F29: { why: 'An input with no type takes the type of the wires into it (ADR-0052). When they carry different types the input has none, and the platform never picks one for you.', fix: 'Give the input a type, or change one of the wires so they all carry the same type.' },
  F30: { why: 'Runs, the inbox and the run page name blocks by name, so two blocks with one name cannot be told apart there. Names a block gets from what it runs are numbered apart; only typed names can repeat (ADR-0052).', fix: 'Rename one of them, or clear its name so it shows the name it gets from what it runs.' },
  F31: { why: 'A workflow with only its Trigger and End compiles to a run that does nothing: an empty stub would pass as ready.', fix: 'Add a block on the wire between the Trigger and the End (an agent step, a script, a gate or a workflow).' },
  F32: { why: 'An agent step\'s task is what its agent is told to do; with none, the agent gets only its role and the inputs.', fix: 'Write the task: what this step does, in a few sentences.' },
  F33: { why: 'An agent\'s role prompt says who it is and how it works; with none, every block that runs it works from its task alone. It still runs, so this is a warning.', fix: 'Write the role prompt on the agent\'s Library page.' },
  F34: { why: 'A run starts at one started workflow. One with no step between its Trigger and its End cannot be started, but while another started workflow of the version has steps, runs start there: the version still runs, so this is a warning.', fix: 'Add a block on its wire to run it, or remove its Trigger if it is not meant to start runs.' },
  T9: { why: 'The engine gives an agent step its tool servers (its needs\' and its agent\'s plugins\') through its harness\'s ACP agent, and this harness takes none (Pi\'s pi-acp drops them), so the step would run without those tools.', fix: 'Run the agent on a harness that takes tool servers (set_agent harness), or take the needs or plugins off it.' },
  T10: { why: 'This agent has hooks, and its harness runs no hooks in an engine run (Codex runs a hook only after a person reviewed it in its own app), so the rule the hook keeps would silently not hold.', fix: 'Move the rule to a permission (set_agent permissions), or run the agent on a harness that enforces hooks (Claude Code or Pi).' },
  M1: { why: 'Checked against the machine it would run on (Settings › Runs): a harness the workflow\'s agents run on has no agent there, or its agent program is not installed. A run would stop at its first step on that harness.', fix: 'Add the agent for that harness in Settings › Runs (or FLOWBENCH_ENGINE_AGENTS), install its program, or run those agents on another harness.' },
  M2: { why: 'The harness\'s agent says it is not signed in where FlowBench runs it (ACP auth/status, or its readiness command). Every step on it would fail.', fix: 'Sign it in (docs/docker.md, "Sign in"), then press Check again in Settings › Runs.' },
  M3: { why: 'The harness\'s agent does not say whether it is signed in, and no readiness command is set, so FlowBench cannot tell. It is a warning: the run may still work.', fix: 'Give the harness a readiness command in Settings › Runs (one that exits 0 when signed in), or check its sign-in yourself.' },
  M4: { why: 'A tool server the run gives an agent is remote (HTTP or SSE), and that harness\'s agent said in ACP initialize that it takes only local (stdio) servers.', fix: 'Run that agent on a harness that takes remote servers, or use a plugin with a local server.' },
  M5: { why: 'A tool server the run binds reads a secret as ${NAME}, and the machine has no value for it, so the server would start without its credential.', fix: 'Set the secret in Settings › Runs (or in the engine\'s environment).' },
  M6: { why: 'A tool server the run binds is defined neither by the machine nor by the Library, or it is a local server whose program is not installed on the machine.', fix: 'Pick a plugin that provides the need for this repository, or install the program (or set a local path for it in FLOWBENCH_ENGINE_SERVERS).' },
  M7: { why: 'FlowBench connected to the tool server as an MCP client (initialize and tools/list, no tool called, no model) and it did not serve: it answered HTTP 401/403, or could not be reached. A step that needs it would run without its tools.', fix: 'Set or renew the token it reads in Settings › Runs, or start the server, then press Check in Settings › Runs.' },
  M8: { why: "A tool server a run's agents are given acts as a token whose shape says it reaches everything its owner can reach (a classic GitHub token, a GitLab personal token, an Atlassian or Linear API key). The run's agents can act on all of it, not only the run's repository.", fix: 'Replace it with a fine-grained token limited to the repositories runs need, in Settings › Runs.' },
  F17: { why: 'A message to a step that may already have finished only waits in the channel.', fix: 'Send it to a step that runs at the same time or later, or make them peers. Warning only.' },
};

export function explainRule(id: string): { id: string; level: string; summary: string } & RuleHelp {
  const want = id.trim().toUpperCase();
  const info = (RULES as Record<string, { id: string; level: string; summary: string }>)[want];
  if (!info) throw new ToolError(`There is no rule "${id}". Rule ids look like F1, C22 or S0.`, Object.keys(RULES));
  return { id: info.id, level: info.level, summary: info.summary, ...(RULE_HELP[want] ?? { why: info.summary, fix: 'See docs/04-architecture.md §3.' }) };
}
