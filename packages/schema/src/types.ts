/**
 * @flowbench/schema · types.ts — THE FROZEN CONTRACT.
 *
 * Every package meets on these types: core validates and compiles a `WorkflowFile` into a
 * `FileTree`, the CLI writes that tree to disk and dresses a target repo with it, the web app
 * edits a `WorkflowFile` and previews the `FileTree`. Changing anything here is a P2 task
 * (docs/02-dev-workflow.md) that pauses every dependent task.
 *
 * Vocabulary follows the compiler model (flowbench/model/compiler-model.md): primitives Agent,
 * Skill, Rule, Artifact, Script (a ScriptResource); blocks Trigger, Agent step, Script,
 * Script · pass/fail (kind "check"), Gate, Workflow (nested), End; connection kinds handoff,
 * dispatch, message, after, loop. See docs/04-architecture.md for semantics and rules.
 *
 * Conventions
 * - Names and ids are slugs: /^[a-z][a-z0-9-]{0,47}$/ (they become file and agent names).
 * - Port names and gate decisions: /^[a-z][a-z0-9_-]{0,47}$/ (a decision is the gate output it becomes).
 * - All optional fields have a documented default; core applies defaults, never the editor.
 * - No timestamps anywhere in compile input or output (compile is deterministic).
 * - The zod schema in ./zod.ts must satisfy `z.ZodType<WorkflowFile>` (type test enforces it);
 *   ./workflow.schema.json is generated from zod with z.toJSONSchema (draft 2020-12).
 */

/* ════════════════════════════ 1 · Workflow input ════════════════════════════ */

/** A slug: lower-case letters, digits and dashes, starting with a letter, ≤ 48 chars. */
export type Slug = string;
/** A port name (also a gate decision): lower-case letters, digits, dashes and underscores, starting with a letter, ≤ 48 chars. */
export type PortName = string;

export const WORKFLOW_FORMAT = 'flowbench.workflow/v1' as const;

/**
 * The whole input: one file, self-contained. It is what the editor saves, what the CLI reads,
 * and it is copied verbatim (canonically formatted) into the harness as `harness.json`.
 */
export interface WorkflowFile {
  format: typeof WORKFLOW_FORMAT;
  harness: HarnessMeta;
  /** Values substituted into text as `{{name}}`. Default []. */
  params?: Param[];
  /** Every primitive the workflows use. Blocks reference these by name; nothing is inline. */
  library: Library;
  /** The root workflow and any nested ones. Nested workflows are referenced by id from a
   *  `WorkflowStep`; they are separate entries, never inlined. */
  workflows: Workflow[];
  /** Id of the main workflow. Each workflow has one Trigger (C26); every started one is a slash command. */
  root: Slug;
}

export interface HarnessMeta {
  /** Harness name; also the lock key in a dressed repo (one harness per repo in v1). */
  name: Slug;
  /** Semver of this harness; bump it to upgrade dressed repos. */
  version: string;
  description: string;
  /**
   * Optional prefix put in front of every emitted agent and skill name (e.g. "fb-") so the
   * harness cannot collide with a target repo's own `.claude/agents` or `.claude/skills`.
   * Default "" (names as authored, PAD style).
   */
  namespace?: string;
  /**
   * The coding-agent CLIs to compile for (docs/research/harness-targets.md). Default
   * [{id: "claude"}]. `flowbench compile|dress|diff --target a,b` overrides the ids.
   */
  targets?: TargetConfig[];
}

/** The targets this compiler can emit. */
export const TARGET_IDS = ['claude', 'codex', 'pi'] as const;
export type TargetId = (typeof TARGET_IDS)[number];

/** One target of a harness. */
export interface TargetConfig {
  /** "claude", "codex" or "pi"; T1 judges anything else. */
  id: string;
  /** native = the CLI's own subagents (Claude only); exec = `fb.sh dispatch` runs each agent
   *  step headless through the target's launcher (Codex and Pi). Default: claude native, the
   *  others exec. */
  orchestration?: 'native' | 'exec';
  /** Model alias or id as authored → this target's model, e.g. {"sonnet": "gpt-5.5"}. An
   *  agent's own `models[<target>]` wins over it. */
  models?: Record<string, string>;
  /** Effort → this target's reasoning level (Codex model_reasoning_effort, Pi --thinking). */
  effort?: Partial<Record<Effort, string>>;
}

export interface Param {
  name: Slug;
  description: string;
  /**
   * compile: substituted into prose and scripts at compile time (baked in; the v1 relaxation).
   * target:  per repo; written to `.flowbench/config.env` on dress (user-owned once
   *          written, overridable with `flowbench dress --set name=value`), read at run time
   *          by `fb.sh config <name>`. Prose that uses `{{name}}` says where to read it.
   */
  scope: 'compile' | 'target';
  /** Required for scope "compile"; the default for scope "target". */
  value?: string;
  /** scope "target": the setting may be left empty in a repo (preflight does not ask for it; prose
   *  says it may be empty). Absent: it must be set. */
  optional?: boolean;
}

/* ──────────────── Library (primitives) ──────────────── */

export interface Library {
  agents: AgentDef[];
  skills: SkillDef[];
  rules: RuleDef[];
  artifacts: ArtifactType[];
  scripts: ScriptDef[];
  /** Outside tools (MCP servers) agents can use, e.g. Jira. Optional: a file without plugins
   *  omits the key, so existing files and their hashes are unchanged. */
  plugins?: PluginDef[];
  /**
   * Where each copy came from: per collection, the shared Library version a copy was taken from
   * or saved as, with that version's content hash (ADR-0015 provenance; the tech lead on authoring
   * QA). Not part of any entity, so a Library match is unchanged; the compiler ignores it. The
   * hash is what counts: a base is recognised only by a Library that holds that content.
   * Optional: a file without it omits the key.
   */
  from?: LibraryProvenance;
}

/** The Library version a copy came from: its number there and its content hash ("sha256:…"). */
export interface LibraryBase {
  version: number;
  hash: string;
}

export type LibraryProvenance = Partial<Record<'agents' | 'skills' | 'rules' | 'artifacts' | 'scripts' | 'plugins', Record<Slug, LibraryBase>>>;

/**
 * Library Plugin: brings an outside system's tools (one or more MCP servers) to the agents that
 * list it. Abstract like the rest of the Library: it says how to reach Jira, never whose Jira or
 * with what key. Credentials are never stored here: a header or env value names an environment
 * variable as `${NAME}` (F16 refuses a literal secret), and remote servers may sign in with
 * OAuth instead (`/mcp` in Claude Code), with nothing in the file at all.
 */
export interface PluginDef {
  name: Slug;
  /** What it gives agents, one line. */
  description: string;
  servers: McpServerDef[];
  /** Where to read how to set it up (sign-in, tokens). Shown on the plugin page and in the README. */
  docs?: string;
  /** The kinds of need it can fill, e.g. ["tracker"]: an agent step that `needs` one of them gets
   *  this plugin in a repo that picks it (`use_<need>` in `.flowbench/config.env`). Free words. */
  provides?: Slug[];
}

/** One MCP server, in Claude Code's `.mcp.json` shape. Its tools are `mcp__<name>__<tool>`. */
export interface McpServerDef {
  /** Server name in `.mcp.json`; unique across the Library's plugins (F2). */
  name: Slug;
  /** http = Streamable HTTP (remote); sse = legacy remote; stdio = a local process. */
  transport: 'http' | 'sse' | 'stdio';
  /** http/sse: the server's address. May use `${NAME}`. */
  url?: string;
  /** http/sse: request headers, e.g. {"Authorization": "Bearer ${GITHUB_TOKEN}"}. Values that
   *  carry a credential must be `${NAME}` references (F16). Omit for OAuth. */
  headers?: Record<string, string>;
  /** stdio: the program to start, e.g. "npx" or "uvx". */
  command?: string;
  args?: string[];
  /** stdio: environment for the process; credentials only as `${NAME}` (F16). */
  env?: Record<string, string>;
}

/** A file carried with an agent or skill. `path` is relative to the entity's folder. */
export interface BundledFile {
  path: string;
  content: string;
  executable?: boolean; // default false
}

/** A model alias Claude Code understands, or a full id ("claude-opus-5-5"). */
export type ModelRef = 'inherit' | 'sonnet' | 'opus' | 'haiku' | (string & {});
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** Claude Code settings.json `permissions` shape (rule strings such as "Bash(git status)"). */
export interface PermissionSet {
  allow?: string[];
  ask?: string[];
  deny?: string[];
}

export interface HookDef {
  /** Claude Code hook event: "PreToolUse", "PostToolUse", "Stop", "SubagentStop", ... */
  event: string;
  /** Tool matcher, e.g. "Bash" or "Edit|Write". Default "". */
  matcher?: string;
  /** Name of a library script to run. */
  script: Slug;
}

/** Library Agent: the abstract definition, unaware of any workflow (no task, no ports). */
export interface AgentDef {
  name: Slug;
  /** What Claude reads to pick it; becomes the agent file's `description`. */
  description: string;
  /** Becomes the agent file body (role prompt), Markdown. May use `{{param}}`. */
  system: string;
  model?: ModelRef; // default "inherit"
  effort?: Effort; // default: omitted from frontmatter
  /**
   * The coding-agent CLI this agent runs on (a target id: "claude", "codex" or "pi"). Absent: the
   * workflow's first target (`harness.targets`, default Claude Code). The compiler emits that
   * target's files whether or not `harness.targets` lists it, and the run plan names it for each
   * of the agent's steps, so the engine starts that CLI for them (ADR-0043).
   */
  harness?: string;
  /** Claude Code tool names ("Read", "Bash", "mcp__server__tool"). Omitted = inherit all.
   *  The compiler adds Agent (dispatch), SendMessage (message) and Bash (fb.sh) when the
   *  agent's steps need them, and says so in the origin map. */
  tools?: string[];
  disallowedTools?: string[];
  /** Unioned into the target's `.claude/settings.json` (session-wide; deny wins). */
  permissions?: PermissionSet;
  /** Library skill names preloaded into the agent (`skills:` frontmatter). */
  skills?: Slug[];
  /** Library rule names; their text is baked into the agent body. */
  rules?: Slug[];
  /** Library plugin names: their MCP servers are this agent's (`mcpServers:` frontmatter; the
   *  servers go to the repo's `.mcp.json`). */
  plugins?: Slug[];
  hooks?: HookDef[];
  /** `maxTurns` frontmatter. `maxTokens`: what one try of a step may spend, enforced by the engine (ADR-0069). */
  limits?: { maxTurns?: number; maxTokens?: number };
  /** shared = default; worktree = `isolation: worktree`; readonly = Edit/Write/NotebookEdit
   *  added to disallowedTools. */
  workspace?: 'shared' | 'worktree' | 'readonly';
  memory?: 'none' | 'project' | 'user' | 'local'; // default "none"
  /** Files copied to `.flowbench/files/<agent>/`; the body is told where they are. */
  files?: BundledFile[];
  /** Model per target id, e.g. {"codex": "gpt-5.5-pro", "pi": "anthropic/claude-sonnet-5"}.
   *  Lookup per target: models[target], then the target's alias map applied to `model`, then
   *  `model` itself when the target takes it (claude), else the CLI default (T2 warns). */
  models?: Record<string, string>;
}

/** Library Skill: a SKILL.md folder. */
export interface SkillDef {
  name: Slug;
  description: string;
  /** SKILL.md body. */
  instructions: string;
  /** auto = model only (`user-invocable: false`), manual = user only
   *  (`disable-model-invocation: true`), both = default. */
  invocation?: 'auto' | 'manual' | 'both';
  allowedTools?: string[];
  context?: 'inline' | 'fork'; // default "inline"
  files?: BundledFile[];
}

/** Library Rule: a constraint in words, optionally enforced by a script. */
export interface RuleDef {
  name: Slug;
  /** The rule as one or a few sentences. */
  text: string;
  /** Agent names it applies to, or "*" for every agent in the harness. */
  appliesTo: Slug[] | '*';
  /** Library script the agent must run (exit 0 = rule kept) before it reports. */
  check?: Slug;
}

export type ArtifactFormat = 'markdown' | 'json' | 'code' | 'diff' | 'file' | 'link';

/** Library Artifact type: what a port carries and where it lives during a run. */
export interface ArtifactType {
  name: Slug;
  description: string;
  format: ArtifactFormat;
  /**
   * Where an instance lives, repo-relative. Variables: {run} (run id), {step} (producing
   * step id), {item} (dispatch item index), {attempt}. Default ".work/runs/{run}/{name}.md"
   * (".json" for json). Never absolute, never "..".
   */
  path?: string;
  /** Optional template written to `.flowbench/artifacts/<name>.md`; producers follow it. */
  template?: string;
  /** Library script that validates an instance (exit 0 = valid); run by the producer. */
  validator?: Slug;
  /** When the artifact is a list that a dispatch runs once per item: a regular expression
   *  (JavaScript/ERE syntax) that matches each item line, e.g. "^- T[0-9]+:". Other lines
   *  are not items. Without it, every list line (or JSON array element) is an item. */
  items?: string;
}

/** Library Script (a ScriptResource): something that runs. Exit code is its verdict. */
export interface ScriptDef {
  name: Slug;
  description: string;
  runtime: 'bash' | 'python3' | 'node';
  /** Full file content (shebang optional; the compiler adds one per runtime). May use
   *  `{{param}}` for compile-scope params only. */
  body: string;
}

/* ──────────────── Workflow, steps, connections ──────────────── */

export interface Workflow {
  /** Unique across `workflows`. */
  id: Slug;
  name: string;
  description: string;
  steps: Step[];
  connections: Connection[];
  /** Canvas only; excluded from hashes. */
  layout?: Layout;
}

export interface Layout {
  positions: Record<Slug, { x: number; y: number }>;
  collapsed?: Slug[];
}

export interface Port {
  name: PortName;
  /** Library artifact type name. Omitted only on ports of kind-fixed blocks that the compiler
   *  types itself (check pass/fail, gate decisions inherit the input's type). */
  artifact?: Slug;
  required?: boolean; // inputs only; default true
}

export type StepKind = 'trigger' | 'agent' | 'script' | 'check' | 'gate' | 'workflow' | 'end';

interface StepBase {
  /** Unique inside its workflow, stable across versions; used in file names and counters. */
  id: Slug;
  kind: StepKind;
  /** The person's own name for the block. Absent: the name is derived from what the block uses
   *  (its workflow, agent or script; a gate from what it decides on), see `stepName` in core
   *  (ADR-0052). */
  name?: string;
  description?: string;
  inputs?: Port[];
  outputs?: Port[];
  /** Artifact types read for context only (never wake the step; the mock's `read` edge). */
  reads?: Slug[];
}

/** Where a flow starts. Outputs only. In the root workflow each Trigger is a slash command. */
export interface TriggerStep extends StepBase {
  kind: 'trigger';
  /** manual = slash command; called = start of a nested workflow; schedule/event compile as a
   *  manual command with a warning (no scheduler in v1). */
  on: 'manual' | 'called' | 'schedule' | 'event';
  /** Slash command name; default = step id. Any started workflow (not `called`). */
  command?: Slug;
  /** `argument-hint` of the entry skill, e.g. "<ticket key or file>". */
  argumentHint?: string;
  /** Kept for later versions; shown in prose only. */
  schedule?: string;
  event?: string;
}

export interface DoneWhen {
  /** The criterion in words. */
  text: string;
  /** Id of a check or gate step in the same workflow that judges it. */
  judgedBy?: Slug;
}

/** A station run by a Library Agent: always a fresh subagent session. */
export interface AgentStep extends StepBase {
  kind: 'agent';
  /** Library agent name. */
  agent: Slug;
  /** What this station does (Markdown). The engine sends it as the step's first message (its brief), never into the agent file. */
  task: string;
  doneWhen?: DoneWhen[];
  /** Max turns for this station; overrides the agent's. `maxTokens` (ADR-0069): what one try may spend, input + cache writes + output, enforced by the engine at the end of each turn; overrides the agent's. */
  limits?: { maxTurns?: number; maxTokens?: number };
  /** If false (default) the agent's questions go to whoever dispatched it. */
  canAskHuman?: boolean;
  /** Other agent step ids it may SendMessage with no connection between them (mirrored). */
  peers?: Slug[];
  /** Extra library rules for this station only (EXTENDS the agent's). */
  rules?: Slug[];
  /** Extra library skills for this station only, named in its brief. */
  skills?: Slug[];
  /** Kinds of outside tool this station needs, never a vendor: "tracker" (or `{capability,
   *  optional}`). Each repo picks the plugin that fills it (a Library plugin that `provides` it);
   *  the engine gives that plugin's servers to this station's session only. */
  needs?: StepNeed[];
  /** What each new try of this step works in when a loop sends the work back to it (ADR-0063):
   *  `fresh` (default) a new session from its brief; `keep` the session its last try worked in,
   *  told what the loop carries. Never inferred: absent is `fresh`. */
  session?: 'fresh' | 'keep';
}

/** A need of an agent step: a word (required), or the word and `optional: true` (the station
 *  runs without it in a repo that picked none). */
export type StepNeed = Slug | { capability: Slug; optional?: boolean };

/** Runs a library script; no session. Its outputs are files the script writes. */
export interface ScriptStep extends StepBase {
  kind: 'script';
  script: Slug;
  /** Arguments; may reference ports as {{in.<port>}} / {{out.<port>}} (resolved to paths). */
  args?: string[];
  /** Output port → path the script writes, or "stdout" (captured to the port's path).
   *  Default: the port's artifact path, passed as {{out.<port>}}. */
  writes?: Record<PortName, string>;
  timeoutSeconds?: number;
}

/**
 * Script · pass/fail. Runs a library script; exit 0 follows the `pass` port, anything else
 * the `fail` port. Ports are fixed: input `in`, outputs `pass` (same artifact as `in`) and
 * `fail` (artifact "report" if the library has one, else untyped). Authors don't declare them.
 */
export interface CheckStep extends StepBase {
  kind: 'check';
  script: Slug;
  args?: string[];
  timeoutSeconds?: number;
}

/** A human decision taken in the Claude Code session. Each decision is an output port. */
export interface GateStep extends StepBase {
  kind: 'gate';
  /** What the human is asked, shown with the input artifacts. */
  question: string;
  /** Default ["approve", "reject"]. Each becomes an output port of the same name. */
  decisions?: PortName[];
  /** Names only, baked into prose ("Ask Dana or the tech lead"). Default: whoever runs it. */
  approvers?: string[];
}

/** A nested workflow used as one block. Its ports are the inner `called` Trigger's outputs
 *  and the inner Ends' inputs (same names). */
export interface WorkflowStep extends StepBase {
  kind: 'workflow';
  /** Id of another entry in `WorkflowFile.workflows`. */
  workflow: Slug;
}

/** Where a flow finishes. Inputs only. */
export interface EndStep extends StepBase {
  kind: 'end';
  result?: 'success' | 'failure' | 'cancelled'; // default "success"
  /** What to do with the inputs, in words ("open a PR with the change"). */
  deliver?: string;
}

export type Step = TriggerStep | AgentStep | ScriptStep | CheckStep | GateStep | WorkflowStep | EndStep;

export interface PortRef {
  step: Slug;
  /** Omitted for `after` (node-level). */
  port?: PortName;
}

export const CONNECTION_KINDS = ['handoff', 'dispatch', 'message', 'after', 'loop'] as const;
export type ConnectionKind = (typeof CONNECTION_KINDS)[number];
/** The kinds a person picks when connecting two blocks; a loop is inferred, never picked. */
export const PICKED_KINDS = ['handoff', 'dispatch', 'message', 'after'] as const satisfies readonly ConnectionKind[];

export interface Connection {
  /** Unique inside its workflow; used for loop counters (`fb.sh attempt <run> <id>`). */
  id: Slug;
  /**
   * handoff  the artifact passes on; the target starts when all its incoming handoff/after
   *          sources are done (join all).
   * dispatch the source starts one or more new instances of the target and waits (join).
   * message  a note to a running step (SendMessage + run channel); never starts a step.
   * after    order only, no artifact, no ports.
   * loop     go back; must start at a check `fail` port or a gate decision; needs maxAttempts.
   */
  kind: ConnectionKind;
  from: PortRef;
  to: PortRef;
  /** Free-text condition for prose. Derived for check/gate ports; never needed there. */
  when?: string;
  /* loop only */
  maxAttempts?: number; // 1..20, or 1..100 with maxTokens
  /** ADR-0069: what the steps the loop runs over may spend, in tokens (1,000..100,000,000), before it goes back no more. */
  maxTokens?: number;
  /** Step to go to when attempts run out. Default: halt the run and ask the human. */
  onExhausted?: Slug;
  /* dispatch only */
  /** "one per item in <port>": the source's output that lists the items (a markdown list or
   *  JSON array). Omitted = exactly one instance. */
  forEach?: PortName;
  /** Max instances at once. Default 1 (serial). */
  fanOut?: number;
  /** When the source continues: all instances done (default) or the first. */
  join?: 'all' | 'first';
}

/* ════════════════════════════ 2 · Diagnostics ════════════════════════════ */

/** Rule ids: "S0" (schema), "C<n>" (compiler-model rules), "F<n>" (this compiler's rules).
 *  The catalogue with texts is docs/04-architecture.md §3 and core/src/validate/rules.ts. */
export type RuleId = string;

export interface Diagnostic {
  rule: RuleId;
  level: 'error' | 'warning';
  /** Plain words: what is wrong and how to fix it. Names steps and entities by name, never by
   *  internal path. */
  message: string;
  /** Where it points; the editor badges this target, the CLI prints it. */
  at: DiagnosticTarget;
  /** A one-click fix the editor can offer, when the fix is a pick. */
  fix?: { action: 'pick-agent' | 'pick-artifact' | 'set-max-attempts' | 'connect-port' | 'remove' | 'split-workflow'; hint?: string };
}

export interface DiagnosticTarget {
  workflow?: Slug;
  step?: Slug;
  connection?: Slug;
  port?: PortName;
  entity?: { kind: 'agent' | 'skill' | 'rule' | 'artifact' | 'script' | 'plugin' | 'param'; name: Slug };
  /** JSON pointer into the WorkflowFile, e.g. "/workflows/0/steps/3/agent". */
  pointer?: string;
}

/* ════════════════════════════ 3 · FileTree + origins ════════════════════════════ */

/** What produced a file or a line. `kit` = fixed runtime-kit content; `harness` = generated
 *  from HarnessMeta; `compiler` = structural boilerplate the compiler writes for everyone. */
export type OriginKind =
  | 'step' | 'connection' | 'workflow'
  | 'agent' | 'skill' | 'rule' | 'artifact' | 'script' | 'plugin' | 'param'
  | 'harness' | 'kit' | 'compiler';

export interface Origin {
  kind: OriginKind;
  /** Step/connection id, entity name, kit file path, or "" for harness/compiler. */
  id: string;
  /** Set for step, connection and workflow origins. */
  workflow?: Slug;
  /** Which field the text came from, e.g. "task", "system", "maxAttempts". */
  field?: string;
}

/** Lines `from..to` (1-based, inclusive) of a file came from `origin`. Ranges in one file are
 *  sorted, non-overlapping and cover every line (tests enforce full coverage). */
export interface LineOrigin {
  from: number;
  to: number;
  origin: Origin;
}

/**
 * How dressing treats a file (docs/04-architecture.md §6). Only files under `payload/` are
 * dressed; `harness-only` files stay in the harness repo.
 *   managed      we own it; updated on re-dress, 3-way merged if the user edited it
 *   once         user-owned once written (config.env); never touched after create
 *   json-merge   merged into an existing JSON file (settings.json): lists unioned, scalars kept
 *   md-block     a marked block inside a user file (CLAUDE.md)
 *   lines        lines appended if absent (.gitignore, .gitattributes)
 *   harness-only not dressed (install.sh, README.md, harness.json, ...)
 */
export type FilePolicy = 'managed' | 'once' | 'json-merge' | 'md-block' | 'lines' | 'harness-only';

export interface FileEntry {
  /** Path inside the harness repo, POSIX, e.g. "payload/claude/agents/planner.md". */
  path: string;
  /** For payload files: where it lands in the target, e.g. ".claude/agents/planner.md".
   *  Undefined for harness-only files. */
  target?: string;
  /** UTF-8 text, LF line endings, ends with a newline. */
  content: string;
  executable: boolean;
  policy: FilePolicy;
  /** Per-line origins (full coverage). */
  lines: LineOrigin[];
  /** Distinct origins of the file (for "Came from" and block → file marks). */
  sources: Origin[];
  /** Lower-case hex sha256 of `content`. */
  sha256: string;
}

export interface FileTree {
  /** Sorted by `path` (byte order). */
  files: FileEntry[];
  /** sha256 over "path\0(755|644)\0sha256\n" for every file, in order. */
  hash: string;
  /** sha256 of the canonical WorkflowFile (layout removed, keys sorted). */
  sourceHash: string;
}

/** The fixed runtime kit, passed in by the caller (core never reads disk). Built by
 *  @flowbench/kit from packages/kit/files/** plus the bundled dresser. */
export interface KitFiles {
  version: string;
  /** Path relative to the harness root, e.g. "payload/flowbench/bin/fb.sh",
   *  "bin/dress.mjs". */
  files: Record<string, { content: string; executable: boolean }>;
}

export interface CompileOptions {
  kit: KitFiles;
  /** Target ids that replace `harness.targets` (config per id is kept when the file has one). */
  targets?: string[];
  /** @flowbench/core version, written into VERSION, the manifest and the harness lock. */
  compilerVersion: string;
  /**
   * Who gives agents their plugins' tool servers (ADR-0047). `harness` (the default): the harness
   * carries them in `.mcp.json`, for a harness installed in a repository and used outside FlowBench.
   * `engine`: FlowBench's engine gives every server through ACP, so the harness carries none.
   */
  servers?: 'harness' | 'engine';
  /**
   * ADR-0068: `skill` adds the suggested way of working, a skill `<namespace>way-of-working`
   * written from the workflow. Honoured only with `servers: 'harness'` (the installable harness);
   * an install-time choice, never part of the document, so pins and stored builds never move.
   */
  wayOfWorking?: 'skill';
}

export interface CompileResult {
  /** False when any diagnostic is an error; then `tree` and `manifest` are undefined. */
  ok: boolean;
  diagnostics: Diagnostic[];
  tree?: FileTree;
  manifest?: Manifest;
}

/* ════════════════════════════ 4 · Manifest (machine twin of the prose) ════════════════════════════ */

export const MANIFEST_FORMAT = 'flowbench.manifest/v1' as const;

/** Written to `.flowbench/manifest.json`. Everything the orchestrator prose says about
 *  control flow is here too; the kit's preflight and a future runtime read it. */
export interface Manifest {
  format: typeof MANIFEST_FORMAT;
  harness: { name: Slug; version: string; sourceHash: string; compilerVersion: string; kitVersion: string };
  /** Run state root; `{run}` is the id `fb.sh run-start` prints. */
  runDir: '.work/runs/{run}';
  /** One per root Trigger: the slash command and the orchestrator it starts. */
  entries: Array<{ trigger: Slug; command: string; skill: string; workflow: Slug }>;
  workflows: ManifestWorkflow[];
  agents: Array<{ name: string; file: string; model: ModelRef; tools?: string[] }>;
  artifacts: Array<{ name: Slug; format: ArtifactFormat; path: string; template?: string; items?: string }>;
  /** The only scripts `fb.sh check|script` runs, by name. */
  scripts: Array<{ name: Slug; file: string; runtime: ScriptDef['runtime'] }>;
  /** Target-scope params, with defaults; preflight checks each is set in config.env. `workflows`:
   *  the workflows that use it (also through a workflow they call); `preflight --workflow <id>`
   *  checks only those. Absent in manifests from before 2026-11-30: every workflow uses it.
   *  `need`/`choices`: the setting is a need's pick (`use_<need>`), one of these plugin names. */
  params: Array<{ name: Slug; default?: string; workflows?: Slug[]; optional?: true; need?: Slug; choices?: Slug[] }>;
  /** The settings.json permission rules this harness needs (preflight checks each). */
  permissions: Required<PermissionSet>;
  /** Plugins the agents use: their `.mcp.json` server names and the environment variables they
   *  read (names only; preflight warns when one is not set). Absent when there are none. */
  plugins?: Array<{ name: Slug; servers: Slug[]; env: string[] }>;
}

export interface ManifestWorkflow {
  id: Slug;
  name: string;
  /** `<namespace><id>-run`: a name for the workflow, kept for readers of older manifests (no skill of that name is emitted). */
  skill: string;
  /** Topological stages over starting connections (handoff, dispatch, after), loops removed.
   *  Steps in one stage with no edge between them may run in parallel. */
  stages: Slug[][];
  steps: ManifestStep[];
  connections: ManifestConnection[];
  loops: ManifestLoop[];
  gates: ManifestGate[];
}

export interface ManifestStep {
  id: Slug;
  kind: StepKind;
  name: string;
  /** Index into `stages`. */
  stage: number;
  agent?: string; // emitted agent name (namespace applied)
  script?: string; // ".flowbench/scripts/<name>.<ext>"
  workflow?: Slug; // nested workflow id
  inputs: Array<{ port: PortName; artifact?: Slug; path?: string }>;
  outputs: Array<{ port: PortName; artifact?: Slug; path?: string }>;
  /** The last line this step's performer prints, as a regex the orchestrator table keys on,
   *  e.g. "^REPORT plan (DONE|BLOCKED)( .*)?$" or "^VERDICT (PASS|FAIL) tests-red$". */
  reportLine: string;
  /** Number of dispatch hops from the main session (0 = run by the orchestrator). ≤ 3. */
  depth: number;
}

export interface ManifestConnection {
  id: Slug;
  kind: ConnectionKind;
  from: PortRef;
  to: PortRef;
  /** The report/verdict/decision value that selects it ("DONE", "PASS", "FAIL", "approve"). */
  on?: string;
  artifact?: Slug;
  forEach?: PortName;
  fanOut?: number;
  join?: 'all' | 'first';
}

export interface ManifestLoop {
  connection: Slug;
  from: Slug;
  to: Slug;
  maxAttempts: number;
  /** Counter file under the run dir, incremented by `fb.sh attempt`. */
  counter: string; // "loops/<connection>.count"
  /** Step id, or "halt" (stop and ask the human). */
  onExhausted: Slug; // or 'halt'
}

export interface ManifestGate {
  step: Slug;
  question: string;
  approvers: string[];
  /** `advances`: the decision moves the run on (its connection is not a loop); `fb.sh gate`
   *  records the gate `done` for it, else `rejected`. */
  decisions: Array<{ decision: PortName; connection: Slug; to: Slug; advances: boolean }>;
}

/* ════════════════════════════ 5 · Dressing (plan + lock) ════════════════════════════ */

/** What `planDress` (pure, in core) decides per target path. */
export type DressAction =
  | 'create'    // absent in target → write
  | 'update'    // ours, unedited since last dress, new content differs → overwrite
  | 'skip'      // already identical
  | 'merge'     // ours, user edited, upstream changed, 3-way merge clean → write merged
  | 'conflict'  // cannot write safely; nothing written for this path (see reason)
  | 'keep'      // user-owned (once) or user edited and upstream unchanged → leave
  | 'delete'    // ours, gone from the new harness, unedited → remove
  | 'orphan'    // ours, gone from the new harness, user edited → leave, report
  | 'backup';   // --force on a conflict: copy to <path>.bak, then overwrite

export interface DressStep {
  /** Target-relative POSIX path. */
  path: string;
  action: DressAction;
  policy: FilePolicy;
  /** Plain words: why, e.g. "you edited this file; upstream also changed it". */
  reason: string;
  /** New content to write (create/update/merge/backup, json-merge and md-block results). */
  content?: string;
  executable?: boolean;
}

export interface DressPlan {
  harness: { name: Slug; version: string; hash: string };
  /** The lock found in the target, if any (upgrade / re-dress). */
  previous?: { name: Slug; version: string; hash: string };
  steps: DressStep[];
  /** Counts per action, for the one summary line ("+12 new · ~2 changed · 0 removed"). */
  summary: Record<DressAction, number>;
  /** Refusals that stop the whole dress (dirty tree, other harness dressed, bad JSON). */
  blockers: string[];
  /** The lock that will be written last if applied. */
  lock: DressLock;
  /** The steps' needs and what this repo picks for each (config.env after the dress; '' = not
   *  picked yet). Absent when the harness has none. */
  needs?: Array<{ need: Slug; key: string; choices: Slug[]; value: string; optional?: true }>;
}

export const LOCK_FORMAT = 'flowbench.lock/v2' as const;
/** Kit 0.3 and early 0.4 locks: `settings` and `claudeMd` instead of `merges`, no owners. */
export const LOCK_FORMAT_V1 = 'flowbench.lock/v1' as const;

/** One file a dress merges into rather than owns: our entries of a JSON file, or our block of a
 *  Markdown file. Undress removes exactly these. */
export type DressMerge =
  | { path: string; policy: 'json-merge'; owner: string; added: Array<{ pointer: string; value: unknown }>; created: boolean }
  | { path: string; policy: 'md-block'; owner: string; block: string; sha256: string; created: boolean };

/** `.flowbench/lock.json` in a dressed repo. Written last, so a half dress is never
 *  recorded. Base copies of managed files live in `.claude/flowbench.base/` for 3-way merge. */
export interface DressLock {
  format: typeof LOCK_FORMAT | typeof LOCK_FORMAT_V1;
  harness: { name: Slug; version: string; hash: string; sourceHash: string; compilerVersion: string; kitVersion: string };
  /** The targets this repo is dressed for (v2; a v1 lock is Claude's). */
  targets?: string[];
  /** One per managed/once file we wrote (target paths), with the sha256 we wrote and the target
   *  it belongs to ("shared" = every target; v2). */
  files: Array<{ path: string; sha256: string; policy: 'managed' | 'once'; owner?: string }>;
  /** Every JSON merge and Markdown block we made (v2), e.g. .claude/settings.json, CLAUDE.md,
   *  AGENTS.md, .codex/hooks.json. */
  merges?: DressMerge[];
  /** v1 only: entries we added to settings.json. */
  settings?: { path: string; added: Array<{ pointer: string; value: unknown }>; created: boolean };
  /** v1 only: the CLAUDE.md block marker id and whether we created the file. */
  claudeMd?: { path: string; block: string; sha256: string; created: boolean };
  /** Lines we appended to .gitignore. */
  gitignore: { added: string[]; created: boolean };
  /** Lines we appended to .gitattributes (LF for the managed files). Absent in an older lock,
   *  and when the harness has no such lines and none were added before. */
  gitattributes?: { added: string[]; created: boolean };
  /** An installed harness only (part 2b): whose it is, by ids. A run's dress never writes it. */
  installed?: { project: string; workflow: string; version: number };
}

/** What the planner needs to know about a target repo. Read by the CLI / bin/dress.mjs (from
 *  disk) or the web app (folder picked read-only); `planDress` itself never reads disk. */
export interface TargetSnapshot {
  /** The parsed `.flowbench/lock.json`, if present and valid (else kit 0.3's
   *  `.claude/flowbench.lock.json`). */
  lock?: DressLock;
  /** Where `lock` was read; `.claude/flowbench.lock.json` means the next apply moves it. */
  lockPath?: string;
  /** Target-relative path → current content, for every path the harness or the lock names
   *  (absent paths are simply missing), plus settings.json, CLAUDE.md, .gitignore and
   *  .gitattributes. */
  files: Record<string, string>;
  /** Target-relative path → base copy from `.claude/flowbench.base/` (what we last wrote). */
  base: Record<string, string>;
  git: { isRepo: boolean; dirtyPaths: string[] };
}

export interface DressOptions {
  dryRun?: boolean;
  force?: boolean;
  /** Managed files whose conflict is settled by writing the harness's version over yours (no
   *  `.flowbench-new`, no backup: a committed file of yours stays in git history). Only conflicts
   *  of managed files are settled this way; other paths are ignored. */
  replace?: readonly string[];
  allowDirty?: boolean;
  noGit?: boolean;
  /** Target-scope param values (`--set k=v`), used only when config.env is created. */
  set?: Record<string, string>;
}
