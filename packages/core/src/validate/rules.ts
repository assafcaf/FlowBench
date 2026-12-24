/** The validation rule catalogue (docs/04-architecture.md §3). `C` = compiler-model rule,
 *  `F` = this compiler's rule, `S0` = schema. Message templates live with each check. */
import type { Diagnostic, RuleId } from '@flowbench/schema';

export interface RuleInfo {
  id: RuleId;
  level: Diagnostic['level'];
  summary: string;
}

const r = (id: RuleId, summary: string, level: Diagnostic['level'] = 'error'): RuleInfo => ({ id, level, summary });

export const RULES: Readonly<Record<RuleId, RuleInfo>> = Object.fromEntries(
  [
    r('S0', 'The file matches flowbench.workflow/v1'),
    r('F1', 'Every reference resolves (agent, skill, rule, artifact, script, plugin, workflow, step, port, peer, judgedBy, onExhausted)'),
    r('C16', 'Step and connection ids are unique per workflow; workflow ids are unique'),
    r('F2', 'Library names are unique per kind, plugin server names across plugins; param names are unique'),
    r('F3', 'No two emitted files share a target path (after the name prefix)'),
    r('F4', 'An emitted name shadows a Claude Code built-in agent or command', 'warning'),
    r('C26', 'Exactly one Trigger and at least one End per workflow (several ways in are several workflows); the main workflow can be started (a manual/schedule/event Trigger); a block enters at its workflow\'s Trigger'),
    r('C25', 'Triggers have no inputs, Ends no outputs; check and gate decision ports are not authored'),
    r('C12', 'Every required input has an incoming handoff, dispatch or loop'),
    r('C13', 'Both ends of a connection carry the same artifact type; after has no ports, the others need both'),
    r('C14', 'An output nobody reads', 'warning'),
    r('C27', 'Every step is reachable from a Trigger'),
    r('F5', 'Every step reaches an End', 'warning'),
    r('F6', 'No cycle of non-loop connections'),
    r('C2', 'A loop has maxAttempts from 1 to 20, or to 100 with a token budget (maxTokens)'),
    r('C1', 'A loop starts at a step that decides pass or fail (a check or a gate)'),
    r('F7', "A loop from a check starts at its 'fail' port"),
    r('F8', 'A check has both pass and fail connected'),
    r('C22', 'Every gate decision has exactly one outgoing connection'),
    r('F21', 'Nothing before a gate or check reaches the steps after it without going through it'),
    r('C21', 'forEach/fanOut/join only on dispatch; maxAttempts/onExhausted only on loop'),
    r('F35', 'An agent step that keeps its session between tries does not work in a worktree (each try has its own folder)'),
    r('F36', 'An agent step that keeps its session between tries is gone back to by a loop of its workflow', 'warning'),
    r('F37', 'A token limit (an agent\'s or a step\'s `limits.maxTokens`, or a loop\'s `maxTokens`) is a whole number from 1,000 to 100,000,000 (ADR-0069)'),
    r('F9', "forEach names an output of the dispatch source; fanOut from 1 to 16; an artifact's item pattern is a regular expression"),
    r('F10', 'Dispatch depth at most 3 below the main session; an agent that dispatches keeps the Agent tool'),
    r('C18', 'Peers are other agent steps of the same workflow'),
    r('C19', 'Peers have no connection between them'),
    r('C29', 'A workflow does not contain itself'),
    r('C24', 'A script step writes only its output ports'),
    r('F12', 'doneWhen.judgedBy is a check or gate downstream of the step'),
    r('C4', 'Every {{name}} is a param; compile params have a value; script bodies do not use target params'),
    r('F13', 'Artifact paths are repo-relative, outside .claude/, runs paths contain {run}, and name no variable but {run}, {step}, {item} and {attempt}'),
    r('F14', 'Agent model is an alias or a claude- model id'),
    r('F15', 'Tool names and hook events are known to Claude Code', 'warning'),
    r('F16', 'schedule/event triggers compile as slash commands people start', 'warning'),
    r('F17', "A message's receiver can be running when it is sent", 'warning'),
    r('F18', 'A step dispatched once per item writes its outputs to paths with {item}', 'warning'),
    r('T1', 'targets names known targets (claude, codex, pi) without repeats; agent models and harnesses name known targets'),
    r('T2', 'An agent has a model on each exec target (the target model map or its own models)', 'warning'),
    r('T3', 'An agent\'s tool list holds on each target (Codex has none per agent; Pi drops tools it does not have)', 'warning'),
    r('T4', 'A permission rule can be enforced on each target (else it is advisory there)', 'warning'),
    r('T5', 'A feature works on each target: memory, hook events, live messages and peers, JSON item lists', 'warning'),
    r('T6', 'The orchestration asked for works on the target; exec targets cannot run a dispatched workflow block'),
    r('T7', 'An emitted name shadows a built-in of an exec target (Codex bundled skills, Pi commands)', 'warning'),
    r('F19', 'A script carries its own logic, not only a call to a file the harness does not ship', 'warning'),
    r('F20', 'A sub-workflow (its Trigger is called) is used as a block somewhere, else it never runs', 'warning'),
    r('F22', 'A plugin server can be reached: a remote one has a url, a local one a command, and no fields of the other kind'),
    r('F23', 'A plugin holds no credential: a token, key or password is only named, as ${NAME}, and set where the agent runs'),
    r('T9', 'An agent step is given tool servers (its needs\', its agent\'s plugins\') only on a harness that takes them, by capability: the machine\'s readiness, else the harness\'s default (Pi: none)'),
    r('T10', 'An agent with hooks runs only on a harness that runs its hooks in an engine run, as FlowBench proves per harness (Codex runs none headless); its permissions are not affected'),
    r('T11', 'An agent step that keeps its session between tries runs on a harness that can continue a session (its ACP agent offers resume or load)'),
    r('F24', 'A step needs a kind of tool some Library plugin provides; its repo setting (use_<need>) is not also a param'),
    r('F25', 'A step that needs a kind of tool does not name one vendor of it in its task, agent or skills', 'warning'),
    r('F26', 'Text an agent reads names none of the platform\'s plumbing (fb.sh, .flowbench/bin, SCRIPT OK): the engine runs checks, fills settings and gives run files'),
    r('F27', 'An agent can do what it is told: a command its text gives needs Bash, an output its step writes needs Write or Edit, a need or plugin needs its server\'s tools not denied'),
    r('F28', 'A workflow that passes every other rule makes a run plan the engine accepts, so a valid workflow can always run'),
    r('F29', 'The wires into an input with no type carry one artifact type, so the input takes it'),
    r('F30', 'No two blocks of a workflow show the same name (runs show blocks by name)', 'warning'),
    r('F31', 'A workflow has a step between its Trigger and its End, so a run of it does some work'),
    r('F32', 'An agent step has a task: what its agent is told to do'),
    r('F33', 'An agent some block runs has a role prompt', 'warning'),
    r('F34', 'A started workflow with no step cannot be started, while another started workflow of the version has steps; runs start at those (per entry, ADR-0048 amendment)', 'warning'),
    r('M1', 'The machine it runs on runs an agent for every harness the workflow uses, and that agent\'s program is there'),
    r('M2', 'Every harness the workflow uses is signed in where it runs, when its agent can say'),
    r('M3', 'FlowBench can tell whether each harness the workflow uses is signed in (it can\'t when the agent does not say and no readiness command is set)', 'warning'),
    r('M4', 'Every agent given a remote tool server runs on a harness that takes remote servers'),
    r('M5', 'Every secret a bound tool server reads (${NAME}) has a value on the machine'),
    r('M6', 'Every tool server a run binds is defined, and a local one\'s program is on the machine'),
    r('M7', 'Every tool server a run binds, where it was checked, can serve: it lists its tools, needs no sign-in, and can be reached'),
    r('M8', 'Every token a run\'s tool server acts as is limited to what runs need: a token whose shape says it reaches all its owner can reach is said', 'warning'),
    r('M9', 'Every tool server the machine defines (FLOWBENCH_ENGINE_SERVERS) is defined by a Library plugin too: the machine\'s entry only replaces one by name', 'warning'),
  ].map((x) => [x.id, x]),
);

/** Claude Code built-in subagent names (F4), compared case-insensitively. */
export const BUILTIN_AGENTS = ['general-purpose', 'explore', 'plan', 'statusline-setup', 'output-style-setup'];

/** Claude Code built-in slash commands and bundled skills (F4). */
export const BUILTIN_COMMANDS = [
  'add-dir', 'agents', 'bashes', 'bug', 'clear', 'compact', 'config', 'context', 'cost', 'doctor', 'exit', 'export',
  'help', 'hooks', 'ide', 'init', 'install-github-app', 'login', 'logout', 'mcp', 'memory', 'model', 'output-style',
  'permissions', 'plugin', 'pr-comments', 'privacy-settings', 'release-notes', 'resume', 'review', 'rewind', 'sandbox',
  'security-review', 'status', 'statusline', 'terminal-setup', 'todos', 'upgrade', 'usage', 'vim',
];

/** Claude Code tool names (F15). MCP tools (`mcp__server__tool`) are always accepted. */
export const KNOWN_TOOLS = [
  'Agent', 'AskUserQuestion', 'Bash', 'BashOutput', 'Edit', 'ExitPlanMode', 'Glob', 'Grep', 'KillShell', 'LS',
  'MultiEdit', 'NotebookEdit', 'NotebookRead', 'Read', 'SendMessage', 'Skill', 'SlashCommand', 'Task', 'TodoWrite',
  'WebFetch', 'WebSearch', 'Write',
];

/** Claude Code hook events (F15). */
export const HOOK_EVENTS = [
  'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'Notification', 'UserPromptSubmit', 'Stop',
  'SubagentStart', 'SubagentStop', 'PreCompact', 'SessionStart', 'SessionEnd',
];

/** Model aliases Claude Code understands (F14); otherwise a full `claude-…` id. */
export const MODEL_ALIASES = ['inherit', 'sonnet', 'opus', 'haiku'];
export const MODEL_ID_RE = /^claude-[a-z0-9][a-z0-9.-]*$/;
