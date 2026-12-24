/**
 * @flowbench/schema · zod.ts — the runtime mirror of types.ts §1 (workflow input).
 *
 * Only shape is checked here (rule S0): field names, field types, enums and slug patterns.
 * Everything the validation rules of docs/04-architecture.md §3 judge (unknown references,
 * ranges such as maxAttempts 1–20, paths, models, wiring) is deliberately left to
 * @flowbench/core's validate(), so each rule keeps its own id and message.
 *
 * Objects are strict: an unknown key is an S0 error (catches typos such as "maxAttempt").
 */
import { z } from 'zod';
import type {
  AgentDef,
  AgentStep,
  ArtifactType,
  BundledFile,
  CheckStep,
  Connection,
  DoneWhen,
  EndStep,
  GateStep,
  HarnessMeta,
  TargetConfig,
  HookDef,
  Layout,
  Library,
  LibraryBase,
  LibraryProvenance,
  McpServerDef,
  ModelRef,
  Param,
  PermissionSet,
  PluginDef,
  Port,
  PortRef,
  RuleDef,
  ScriptDef,
  ScriptStep,
  SkillDef,
  Step,
  TriggerStep,
  Workflow,
  WorkflowFile,
  WorkflowStep,
} from './types.js';
import { CONNECTION_KINDS, WORKFLOW_FORMAT } from './types.js';

export const SLUG_RE = /^[a-z][a-z0-9-]{0,47}$/;
/** Port names and gate decisions share one pattern: a gate's decisions are its output ports.
 *  Lower-case letters, digits, dashes and underscores, starting with a letter, ≤ 48 chars. They
 *  never become file names or shell variables (only fb.sh keys and values, which allow both). */
export const PORT_RE = /^[a-z][a-z0-9_-]{0,47}$/;
/** = PORT_RE: a decision ("not-merged") is the name of the gate output it becomes. */
export const DECISION_RE = PORT_RE;
/** Semver 2.0.0 (no leading "v"). */
export const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
/** Namespace prefix: empty, or a slug start that may end in a dash ("fb-"). */
/** Param names: a slug that may also use underscores ("test_command", as in the docs' examples);
 *  they appear as {{name}} in text and as shell variable names in config.env. */
export const PARAM_RE = /^[a-z][a-z0-9_-]{0,47}$/;
export const NAMESPACE_RE = /^(?:[a-z][a-z0-9-]{0,23})?$/;

const slug = () => z.string().regex(SLUG_RE, 'must be a slug: lower-case letters, digits and dashes, starting with a letter');
const portName = () =>
  z.string().regex(PORT_RE, 'must be a port name: lower-case letters, digits, dashes and underscores, starting with a letter');

export const BundledFileSchema = z.strictObject({
  path: z.string().min(1),
  content: z.string(),
  executable: z.boolean().exactOptional(),
}) satisfies z.ZodType<BundledFile>;

/** Any string; the known aliases are documented in types.ts, F14 judges the rest. */
export const ModelRefSchema: z.ZodType<ModelRef, ModelRef> = z.string();

export const PermissionSetSchema = z.strictObject({
  allow: z.array(z.string()).exactOptional(),
  ask: z.array(z.string()).exactOptional(),
  deny: z.array(z.string()).exactOptional(),
}) satisfies z.ZodType<PermissionSet>;

export const HookDefSchema = z.strictObject({
  event: z.string().min(1),
  matcher: z.string().exactOptional(),
  script: slug(),
}) satisfies z.ZodType<HookDef>;

export const AgentDefSchema = z.strictObject({
  name: slug(),
  description: z.string(),
  system: z.string(),
  model: ModelRefSchema.exactOptional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).exactOptional(),
  harness: z.string().exactOptional(),
  tools: z.array(z.string()).exactOptional(),
  disallowedTools: z.array(z.string()).exactOptional(),
  permissions: PermissionSetSchema.exactOptional(),
  skills: z.array(slug()).exactOptional(),
  rules: z.array(slug()).exactOptional(),
  plugins: z.array(slug()).exactOptional(),
  hooks: z.array(HookDefSchema).exactOptional(),
  limits: z.strictObject({ maxTurns: z.number().int().positive().exactOptional(), maxTokens: z.number().int().positive().exactOptional() }).exactOptional(),
  workspace: z.enum(['shared', 'worktree', 'readonly']).exactOptional(),
  memory: z.enum(['none', 'project', 'user', 'local']).exactOptional(),
  files: z.array(BundledFileSchema).exactOptional(),
  models: z.record(z.string(), z.string()).exactOptional(),
}) satisfies z.ZodType<AgentDef>;

export const SkillDefSchema = z.strictObject({
  name: slug(),
  description: z.string(),
  instructions: z.string(),
  invocation: z.enum(['auto', 'manual', 'both']).exactOptional(),
  allowedTools: z.array(z.string()).exactOptional(),
  context: z.enum(['inline', 'fork']).exactOptional(),
  files: z.array(BundledFileSchema).exactOptional(),
}) satisfies z.ZodType<SkillDef>;

export const RuleDefSchema = z.strictObject({
  name: slug(),
  text: z.string(),
  appliesTo: z.union([z.array(slug()), z.literal('*')]),
  check: slug().exactOptional(),
}) satisfies z.ZodType<RuleDef>;

export const ArtifactTypeSchema = z.strictObject({
  name: slug(),
  description: z.string(),
  format: z.enum(['markdown', 'json', 'code', 'diff', 'file', 'link']),
  path: z.string().exactOptional(),
  template: z.string().exactOptional(),
  validator: slug().exactOptional(),
  items: z.string().min(1).exactOptional(),
}) satisfies z.ZodType<ArtifactType>;

export const ScriptDefSchema = z.strictObject({
  name: slug(),
  description: z.string(),
  runtime: z.enum(['bash', 'python3', 'node']),
  body: z.string(),
}) satisfies z.ZodType<ScriptDef>;

export const McpServerDefSchema = z.strictObject({
  name: slug(),
  transport: z.enum(['http', 'sse', 'stdio']),
  url: z.string().min(1).exactOptional(),
  headers: z.record(z.string(), z.string()).exactOptional(),
  command: z.string().min(1).exactOptional(),
  args: z.array(z.string()).exactOptional(),
  env: z.record(z.string(), z.string()).exactOptional(),
}) satisfies z.ZodType<McpServerDef>;

export const PluginDefSchema = z.strictObject({
  name: slug(),
  description: z.string(),
  servers: z.array(McpServerDefSchema),
  docs: z.string().exactOptional(),
  provides: z.array(slug()).exactOptional(),
}) satisfies z.ZodType<PluginDef>;

export const LibraryBaseSchema = z.strictObject({
  version: z.number().int().min(1),
  hash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
}) satisfies z.ZodType<LibraryBase>;

const baseMap = () => z.record(slug(), LibraryBaseSchema).exactOptional();
export const LibraryProvenanceSchema = z.strictObject({
  agents: baseMap(),
  skills: baseMap(),
  rules: baseMap(),
  artifacts: baseMap(),
  scripts: baseMap(),
  plugins: baseMap(),
}) satisfies z.ZodType<LibraryProvenance>;

export const LibrarySchema = z.strictObject({
  agents: z.array(AgentDefSchema),
  skills: z.array(SkillDefSchema),
  rules: z.array(RuleDefSchema),
  artifacts: z.array(ArtifactTypeSchema),
  scripts: z.array(ScriptDefSchema),
  plugins: z.array(PluginDefSchema).exactOptional(),
  from: LibraryProvenanceSchema.exactOptional(),
}) satisfies z.ZodType<Library>;

export const LayoutSchema = z.strictObject({
  positions: z.record(z.string(), z.strictObject({ x: z.number(), y: z.number() })),
  collapsed: z.array(slug()).exactOptional(),
}) satisfies z.ZodType<Layout>;

export const PortSchema = z.strictObject({
  name: portName(),
  artifact: slug().exactOptional(),
  required: z.boolean().exactOptional(),
}) satisfies z.ZodType<Port>;

const stepBase = {
  id: slug(),
  name: z.string().min(1).exactOptional(),
  description: z.string().exactOptional(),
  inputs: z.array(PortSchema).exactOptional(),
  outputs: z.array(PortSchema).exactOptional(),
  reads: z.array(slug()).exactOptional(),
};

export const TriggerStepSchema = z.strictObject({
  ...stepBase,
  kind: z.literal('trigger'),
  on: z.enum(['manual', 'called', 'schedule', 'event']),
  command: slug().exactOptional(),
  argumentHint: z.string().exactOptional(),
  schedule: z.string().exactOptional(),
  event: z.string().exactOptional(),
}) satisfies z.ZodType<TriggerStep>;

export const DoneWhenSchema = z.strictObject({
  text: z.string(),
  judgedBy: slug().exactOptional(),
}) satisfies z.ZodType<DoneWhen>;

export const AgentStepSchema = z.strictObject({
  ...stepBase,
  kind: z.literal('agent'),
  agent: slug(),
  task: z.string(),
  doneWhen: z.array(DoneWhenSchema).exactOptional(),
  limits: z.strictObject({ maxTurns: z.number().int().positive().exactOptional(), maxTokens: z.number().int().positive().exactOptional() }).exactOptional(),
  canAskHuman: z.boolean().exactOptional(),
  peers: z.array(slug()).exactOptional(),
  rules: z.array(slug()).exactOptional(),
  skills: z.array(slug()).exactOptional(),
  needs: z.array(z.union([slug(), z.strictObject({ capability: slug(), optional: z.boolean().exactOptional() })])).exactOptional(),
  session: z.enum(['fresh', 'keep']).exactOptional(),
}) satisfies z.ZodType<AgentStep>;

export const ScriptStepSchema = z.strictObject({
  ...stepBase,
  kind: z.literal('script'),
  script: slug(),
  args: z.array(z.string()).exactOptional(),
  writes: z.record(z.string(), z.string()).exactOptional(),
  timeoutSeconds: z.number().positive().exactOptional(),
}) satisfies z.ZodType<ScriptStep>;

export const CheckStepSchema = z.strictObject({
  ...stepBase,
  kind: z.literal('check'),
  script: slug(),
  args: z.array(z.string()).exactOptional(),
  timeoutSeconds: z.number().positive().exactOptional(),
}) satisfies z.ZodType<CheckStep>;

export const GateStepSchema = z.strictObject({
  ...stepBase,
  kind: z.literal('gate'),
  question: z.string(),
  decisions: z.array(z.string().regex(DECISION_RE, 'must be a decision name: lower-case letters, digits, dashes and underscores, starting with a letter')).exactOptional(),
  approvers: z.array(z.string()).exactOptional(),
}) satisfies z.ZodType<GateStep>;

export const WorkflowStepSchema = z.strictObject({
  ...stepBase,
  kind: z.literal('workflow'),
  workflow: slug(),
}) satisfies z.ZodType<WorkflowStep>;

export const EndStepSchema = z.strictObject({
  ...stepBase,
  kind: z.literal('end'),
  result: z.enum(['success', 'failure', 'cancelled']).exactOptional(),
  deliver: z.string().exactOptional(),
}) satisfies z.ZodType<EndStep>;

export const StepSchema = z.discriminatedUnion('kind', [
  TriggerStepSchema,
  AgentStepSchema,
  ScriptStepSchema,
  CheckStepSchema,
  GateStepSchema,
  WorkflowStepSchema,
  EndStepSchema,
]) satisfies z.ZodType<Step>;

export const PortRefSchema = z.strictObject({
  step: slug(),
  port: portName().exactOptional(),
}) satisfies z.ZodType<PortRef>;

export const ConnectionSchema = z.strictObject({
  id: slug(),
  kind: z.enum(CONNECTION_KINDS),
  from: PortRefSchema,
  to: PortRefSchema,
  when: z.string().exactOptional(),
  maxAttempts: z.number().exactOptional(),
  maxTokens: z.number().exactOptional(),
  onExhausted: slug().exactOptional(),
  forEach: portName().exactOptional(),
  fanOut: z.number().exactOptional(),
  join: z.enum(['all', 'first']).exactOptional(),
}) satisfies z.ZodType<Connection>;

export const WorkflowSchema = z.strictObject({
  id: slug(),
  name: z.string().min(1),
  description: z.string(),
  steps: z.array(StepSchema),
  connections: z.array(ConnectionSchema),
  layout: LayoutSchema.exactOptional(),
}) satisfies z.ZodType<Workflow>;

export const TargetConfigSchema = z.strictObject({
  id: z.string().min(1),
  orchestration: z.enum(['native', 'exec']).exactOptional(),
  models: z.record(z.string(), z.string()).exactOptional(),
  effort: z.partialRecord(z.enum(['low', 'medium', 'high', 'xhigh', 'max']), z.string()).exactOptional(),
}) satisfies z.ZodType<TargetConfig>;

export const HarnessMetaSchema = z.strictObject({
  name: slug(),
  version: z.string().regex(SEMVER_RE, 'must be a semver version such as 0.1.0'),
  description: z.string(),
  namespace: z.string().regex(NAMESPACE_RE, 'must be empty or a short prefix such as "fb-"').exactOptional(),
  targets: z.array(TargetConfigSchema).exactOptional(),
}) satisfies z.ZodType<HarnessMeta>;

export const ParamSchema = z.strictObject({
  name: z.string().regex(PARAM_RE, 'must be a param name: lower-case letters, digits, dashes and underscores, starting with a letter'),
  description: z.string(),
  scope: z.enum(['compile', 'target']),
  value: z.string().exactOptional(),
  optional: z.boolean().exactOptional(),
}) satisfies z.ZodType<Param>;

export const WorkflowFileSchema = z.strictObject({
  format: z.literal(WORKFLOW_FORMAT),
  harness: HarnessMetaSchema,
  params: z.array(ParamSchema).exactOptional(),
  library: LibrarySchema,
  workflows: z.array(WorkflowSchema),
  root: slug(),
}) satisfies z.ZodType<WorkflowFile>;

/** The JSON Schema (draft 2020-12) of flowbench.workflow/v1, generated from the zod schema.
 *  The committed copy is ../workflow.schema.json (`npm run schema -w @flowbench/schema`). */
export function workflowJsonSchema(): Record<string, unknown> {
  const generated = z.toJSONSchema(WorkflowFileSchema, { target: 'draft-2020-12', io: 'input' }) as Record<string, unknown>;
  const { $schema, ...rest } = generated;
  return { $schema, title: 'FlowBench workflow (flowbench.workflow/v1)', ...rest };
}
