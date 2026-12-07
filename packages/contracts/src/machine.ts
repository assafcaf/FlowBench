/**
 * The machine a run executes on, as the engine knows it (ADR-0046): what it is set up with, and
 * one readiness answer every screen and the engine's own admit read. A fact is a fact or
 * `unknown`, never a guess: a harness that does not say whether it is signed in is "can't tell".
 *
 * `machineGaps` is the one function that holds what a version (or a run's plan) needs against a
 * readiness answer. The compiler (validate against a target), the Run dialog, Settings, MCP and the
 * engine's admit all call it, so a start is refused for exactly the reasons the screens showed.
 */
import { z } from 'zod';
import { SignInState, type RunCredential, type RunPush } from './engine-api.js';
import { PlanServer } from './runplan.js';

const name = z.string().min(1).max(200);
/** A harness id (a compile target such as "claude", "codex", "pi"); also a path segment of the setup API. */
export const HarnessId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'a harness is a lowercase word such as "claude" or "codex"');
export type HarnessId = z.infer<typeof HarnessId>;

/** A secret's name, as a tool server writes it in `${NAME}`: also how the engine stores it. */

export const SecretName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, 'a secret name is letters, digits and "_", starting with a letter or "_"');
export type SecretName = z.infer<typeof SecretName>;

/** Who answered whether a harness is signed in: its agent (over ACP `auth/status`, or by opening a session just to check, AC21), its readiness command's exit code, or nobody. */
export const SignInSource = z.enum(['agent', 'command', 'none']);
export type SignInSource = z.infer<typeof SignInSource>;

/** Where a setting the engine uses comes from: its own setup store, or the environment that seeded it. */
export const SetupSource = z.enum(['setup', 'environment']);
export type SetupSource = z.infer<typeof SetupSource>;

/**
 * What tool servers a harness's agent takes (ADR-0047): none, local (stdio) ones only, or remote
 * ones too. Declared in the harness's configuration where ACP cannot say it (pi-acp drops every
 * session server: `none`); otherwise read from ACP `initialize`.
 */
export const ToolServers = z.enum(['none', 'stdio', 'http']);
export type ToolServers = z.infer<typeof ToolServers>;

/**
 * Whether a harness's agent runs the harness's own hooks in an engine run, where nobody sits at it
 * (QA P15-5): `enforced`, or `none` (it skips them, so a rule kept by a hook does not hold there).
 */
export const HookEnforcement = z.enum(['enforced', 'none']);
export type HookEnforcement = z.infer<typeof HookEnforcement>;

/**
 * What each harness FlowBench compiles for does with its hooks in an engine run, as
 * tests/docker/harnesses.ts proves in the shipped image with a real tool call per harness: a
 * compiled deny hook blocks it on Claude Code and Pi, and codex-acp 0.16.0 runs no hook at all
 * (Codex runs a hook only after a person reviewed it in its own app). A change here goes with that
 * test, never before it.
 */
export const HOOKS_HEADLESS: Readonly<Record<string, HookEnforcement>> = { claude: 'enforced', pi: 'enforced', codex: 'none' };

/** What `harness` does with its hooks in an engine run; undefined for a harness not proven either way. */
export const hooksOn = (harness: string): HookEnforcement | undefined => (Object.hasOwn(HOOKS_HEADLESS, harness) ? HOOKS_HEADLESS[harness] : undefined);

/** One harness's agent on this machine, as last checked. */
export const HarnessReadiness = z.strictObject({
  harness: HarnessId,
  /** The program the engine starts for it. */
  command: name,
  /** The program is on this machine. */
  found: z.boolean(),
  /** It started and answered ACP `initialize`. */
  started: z.boolean(),
  /** What it said its version is, when it said. */
  version: z.string().max(200).optional(),
  /** The tool-server transports it takes besides stdio (ACP `mcpCapabilities`); absent when it never answered. */
  transports: z.strictObject({ http: z.boolean(), sse: z.boolean() }).optional(),
  /** The tool servers it takes (ADR-0047): stdio, as ACP requires of every agent, plus what `transports` announced; its configuration may declare less (`toolServers`), never more. Absent when it never answered. */
  toolServers: ToolServers.optional(),
  /** The slots its configuration maps to the step's folder besides `${FLOWBENCH_STEP_DIR}` (Claude Code: `CLAUDE_PROJECT_DIR`), so a plugin written for that harness works. */
  folderSlots: z.array(SecretName).max(20).optional(),
  /** Whether it runs the harness's hooks in an engine run (`HOOKS_HEADLESS`); absent for a harness not proven either way. */
  hooks: HookEnforcement.optional(),
  /** The sign-in methods it names (ACP `authMethods`), by id. */
  authMethods: z.array(z.string().max(200)).max(20),
  signIn: SignInState,
  signInBy: SignInSource,
  /** The variables the engine signed it in with for that check (ACP `env_var`, AC21): the key is used, not yet proven, until a step first calls the model. */
  signedInWith: z.array(SecretName).max(20).optional(),
  /** Why it is not ready, or why sign-in is unknown, in people's words. */
  reason: z.string().max(2000).optional(),
  from: SetupSource,
  checkedAt: z.iso.datetime({ offset: true }),
});
export type HarnessReadiness = z.infer<typeof HarnessReadiness>;

export const SecretReadiness = z.strictObject({
  name: SecretName,
  present: z.boolean(),
  from: SetupSource.optional(),
  /** What its value's shape says it reaches, where the shape tells (`TOKEN_SHAPES`): a warning, never the value. */
  reach: z.string().min(1).max(200).optional(),
});
export type SecretReadiness = z.infer<typeof SecretReadiness>;

export const ProgramReadiness = z.strictObject({ command: name, found: z.boolean() });
export type ProgramReadiness = z.infer<typeof ProgramReadiness>;

/** A tool server as the machine defines it: enough to judge it, no value of a secret. */
export const ServerFacts = z.strictObject({
  name,
  transport: z.enum(['stdio', 'http', 'sse']),
  secrets: z.array(SecretName).max(100),
  program: name.optional(),
  /** (1.15) A machine's own remote server: its address with no sign-in, query or fragment, so a Library plugin can be made from it (P13-2). */
  url: z.string().max(4000).optional(),
  /** (1.15) A machine's own server: the names of its environment variables (local) or headers (remote), never their values (P13-2). */
  keys: z.array(z.string().min(1).max(200)).max(100).optional(),
});
export type ServerFacts = z.infer<typeof ServerFacts>;

/**
 * A `${NAME}` slot in a server's definition (Claude Code's `.mcp.json` syntax): `${NAME}` needs a
 * value; `${NAME:-default}` falls back to the default. `${FLOWBENCH_STEP_DIR}` is the folder the
 * step works in, filled by the engine, never a secret. A harness's own name for that folder
 * (Claude Code's `CLAUDE_PROJECT_DIR`) is mapped in that harness's configuration (`folderSlots`),
 * never by the engine for every harness (ADR-0026).
 */
export const SLOT = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;
export const STEP_DIR_SLOT = 'FLOWBENCH_STEP_DIR';
/**
 * ADR-0047 amendment 1 (QA P15-6): the run's repository as `owner/name`, filled by the engine for
 * the run it serves (`RunStarted.repository`). A server whose definition uses it can limit itself
 * to that repository; never a secret.
 */
export const REPOSITORY_SLOT = 'FLOWBENCH_REPOSITORY';
/** A repository as a host names it: `owner/name` (a group path, `group/sub/name`, too). */
export const RepositoryName = z.string().regex(/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)+$/).max(300);

/** Slots the engine fills itself, never a secret the machine holds. */
const PLATFORM_SLOTS: ReadonlySet<string> = new Set([STEP_DIR_SLOT, REPOSITORY_SLOT]);

/** Whether a pinned definition reads the run's repository (`${FLOWBENCH_REPOSITORY}`): a server that can limit itself to it. */
export function usesRepository(def: PlanServer): boolean {
  const values = def.transport === 'stdio' ? [def.command, ...def.args, ...Object.values(def.env)] : [def.url, ...Object.values(def.headers)];
  return values.some((v) => [...v.matchAll(SLOT)].some((m) => m[1] === REPOSITORY_SLOT));
}

/**
 * Shapes of real credentials, as data (ADR-0047 amendment 1): F23 refuses any of them in a
 * workflow, and `reach` says, where the shape alone tells, that a token reaches everything its
 * owner can (a classic GitHub token, unlike a fine-grained one). Adding a vendor is one row.
 */
export const TOKEN_SHAPES: ReadonlyArray<{ pattern: RegExp; what: string; reach?: string }> = [
  { pattern: /\bgh[po]_[A-Za-z0-9]{20,}/, what: 'a classic GitHub token', reach: 'every repository its owner can reach' },
  { pattern: /\bgh[usr]_[A-Za-z0-9]{20,}/, what: 'a GitHub App token' },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}/, what: 'a fine-grained GitHub token' },
  { pattern: /\bglpat-[A-Za-z0-9_-]{16,}/, what: 'a GitLab personal token', reach: 'every project its owner can reach' },
  { pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/, what: 'a Slack token' },
  { pattern: /\bsk-[A-Za-z0-9_-]{20,}/, what: 'an API key' },
  { pattern: /\bATATT[A-Za-z0-9_=-]{20,}/, what: 'an Atlassian API token', reach: 'everything its owner can reach in Atlassian' },
  { pattern: /\blin_api_[A-Za-z0-9]{20,}/, what: 'a Linear API key', reach: 'everything its owner can reach in Linear' },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/, what: 'an AWS access key' },
  { pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, what: 'a signed token (JWT)' },
  { pattern: /:\/\/[^/\s:@]+:[^/\s@]+@/, what: 'a password in an address' },
  { pattern: /[?&](token|api_?key|key|secret|password|access_token)=(?!\$\{)[^&\s]+/i, what: 'a credential in an address' },
];

/** What the shape of a secret's value says of its reach, where it says (never the value). */
export function tokenReach(value: string): string | undefined {
  return TOKEN_SHAPES.find((t) => t.reach !== undefined && t.pattern.test(value))?.reach;
}

/** A pinned server definition as facts: its transport, the secrets it needs (slots with no default), a local server's program. */
export function factsOfServer(name: string, def: PlanServer): ServerFacts {
  const values = def.transport === 'stdio' ? [def.command, ...def.args, ...Object.values(def.env)] : [def.url, ...Object.values(def.headers)];
  const secrets: string[] = [];
  for (const v of values) for (const m of v.matchAll(SLOT)) if (m[1] !== undefined && m[2] === undefined && !PLATFORM_SLOTS.has(m[1]) && !secrets.includes(m[1])) secrets.push(m[1]);
  return { name, transport: def.transport, secrets, ...(def.transport === 'stdio' ? { program: def.command } : {}) };
}

/** An address with no sign-in (`user:pass@`), query or fragment: the parts that may hold a value; a text that is not a URL gives none. */
export function bareUrl(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  const u = new URL(url);
  return `${u.protocol}//${u.host}${u.pathname}`;
}

/**
 * A machine's own server as facts (`MachineReadiness.servers`, P13-2): `factsOfServer`, plus the
 * address with no part that may hold a value and the names (never the values) of its variables or
 * headers, enough to define it in the Library, where the machine's entry then replaces it by name.
 */
export function machineServerFacts(name: string, def: PlanServer): ServerFacts {
  const f = factsOfServer(name, def);
  const url = def.transport === 'stdio' ? undefined : bareUrl(def.url);
  return { ...f, ...(url !== undefined ? { url } : {}), keys: Object.keys(def.transport === 'stdio' ? def.env : def.headers) };
}

/** Whether a tool server can serve, as an MCP client found it (P7-3, AC23): it lists its tools, it needs a sign-in (HTTP 401/403), it cannot be reached, or nobody checked it yet. */
export const ToolServerState = z.enum(['reachable', 'needs-sign-in', 'unreachable', 'unchecked']);
export type ToolServerState = z.infer<typeof ToolServerState>;

/**
 * ADR-0057: where a remote tool server's OAuth sign-in stands on this machine, never a token.
 * `signed-in`: the engine holds a token for the server's address (`issuer` signed it, valid `until`);
 * `offered`: the server asks for a sign-in and the engine can sign in to it through the person's
 * browser; `lapsed`: its token expired or could not be refreshed, so it needs a sign-in again;
 * `conflict`: the server's definition sets its own Authorization header, which wins (ADR-0041/0042),
 * so no sign-in is offered.
 */
export const ServerSignIn = z.strictObject({
  state: z.enum(['signed-in', 'offered', 'lapsed', 'conflict']),
  issuer: z.string().min(1).max(300).optional(),
  until: z.iso.datetime({ offset: true }).optional(),
});
export type ServerSignIn = z.infer<typeof ServerSignIn>;

/** One tool server's last check (`initialize` and `tools/list`, no tool called). */
export const ToolServerCheck = z.strictObject({
  server: name,
  state: ToolServerState,
  /** How many tools it lists, when it answered. */
  tools: z.number().int().min(0).optional(),
  /** Why it cannot serve, or why it was not checked, in people's words. */
  reason: z.string().max(2000).optional(),
  checkedAt: z.iso.datetime({ offset: true }).optional(),
  /** (ADR-0057) Its OAuth sign-in, for a remote server that has or asks for one. */
  signIn: ServerSignIn.optional(),
});
export type ToolServerCheck = z.infer<typeof ToolServerCheck>;

/** The machine's readiness: every harness it runs, the secrets and programs asked about (and the ones it holds). */
export const MachineReadiness = z.strictObject({
  harnesses: z.array(HarnessReadiness).max(20),
  secrets: z.array(SecretReadiness).max(500),
  programs: z.array(ProgramReadiness).max(500),
  /** The tool servers this machine defines itself (FLOWBENCH_ENGINE_SERVERS), by name: how each is reached and the `${NAME}`s it reads, never a value. */
  servers: z.array(ServerFacts).max(500),
  /** The tool servers asked about (`ReadinessAsk.tools`), each as last checked (P7-3). */
  toolChecks: z.array(ToolServerCheck).max(500).optional(),
  checkedAt: z.iso.datetime({ offset: true }),
});
export type MachineReadiness = z.infer<typeof MachineReadiness>;

/** `POST /v1/readiness`: the secrets and programs to answer for besides the engine's own, and whether to check every harness afresh. */
export const ReadinessAsk = z.strictObject({
  secrets: z.array(SecretName).max(500).default([]),
  programs: z.array(name).max(500).default([]),
  harnesses: z.array(HarnessId).max(20).optional(),
  fresh: z.boolean().default(false),
  /**
   * Tool servers to answer for (P7-3), by name with the definition the run pins (the machine's own,
   * by name, replaces it). `kept`: the last check, if young enough, else unchecked (a page load);
   * `due`: checked now unless young enough (a run's start); `now`: checked now (Check).
   */
  tools: z.strictObject({ servers: z.array(z.strictObject({ server: name, def: PlanServer })).max(100), check: z.enum(['kept', 'due', 'now']) }).optional(),
}).meta({ direction: 'command' });
export type ReadinessAsk = z.infer<typeof ReadinessAsk>;

/** A harness's agent as the setup store holds it (ADR-0026, ADR-0043), with an optional readiness command (ADR-0046 §3). */
export const SetupHarness = z.strictObject({
  command: name,
  args: z.array(z.string().max(4000)).max(100).default([]),
  env: z.record(z.string().min(1).max(200), z.string().max(4000)).default({}),
  /** A program whose exit code says whether the agent is signed in (0 = signed in), e.g. `codex login status`. */
  readiness: z.strictObject({ command: name, args: z.array(z.string().max(4000)).max(100).default([]) }).optional(),
  /** Less than its agent announces, where the agent drops what it says it takes (ADR-0047, pi-acp: none); never more. Absent: as its agent says in `initialize`. */
  toolServers: ToolServers.optional(),
  /** Slots this harness's plugins use for the step's folder (Claude Code: `CLAUDE_PROJECT_DIR`). */
  folderSlots: z.array(SecretName).max(20).optional(),
}).meta({ direction: 'command' });
export type SetupHarness = z.infer<typeof SetupHarness>;

/** `GET /v1/setup`: what the machine is set up with. Secret values are never read back. */
/**
 * ADR-0061: how much this machine does at once. A workflow's fan-out is its intent; how many agent
 * and script steps run at the same time on this machine is the platform's, and the person sets it.
 * `slots` is the number in force: the person's (`from: 'setup'`), else the one worked out from the
 * cores and memory the engine sees (`derived`). A step also waits while the memory available is
 * under `memoryFloorMb`. `busy` and `waiting` are the steps holding and waiting for a slot now.
 */
export const Capacity = z.strictObject({
  slots: z.number().int().min(1).max(256),
  from: z.enum(['setup', 'derived']),
  derived: z.strictObject({ slots: z.number().int().min(1).max(256), cores: z.number().int().min(1), memoryMb: z.number().int().nonnegative() }),
  memoryFloorMb: z.number().int().nonnegative(),
  availableMb: z.number().int().nonnegative(),
  busy: z.number().int().nonnegative(),
  waiting: z.number().int().nonnegative(),
});
export type Capacity = z.infer<typeof Capacity>;

/** `PUT /v1/setup/capacity`: the steps at once the person sets, or `null` to go back to the derived number. */
export const CapacityWrite = z.strictObject({ slots: z.number().int().min(1).max(256).nullable() }).meta({ direction: 'command' });
export type CapacityWrite = z.infer<typeof CapacityWrite>;

export const SetupView = z.strictObject({
  harnesses: z.array(z.strictObject({ harness: HarnessId, command: name, args: z.array(z.string()), readiness: z.strictObject({ command: name, args: z.array(z.string()) }).optional(), toolServers: ToolServers.optional(), folderSlots: z.array(SecretName).max(20).optional(), from: SetupSource })).max(20),
  secrets: z.array(z.strictObject({ name: SecretName, from: SetupSource })).max(500),
  /** ADR-0061 (engine-api 1.x): absent from an engine that does not limit steps at once. */
  capacity: Capacity.optional(),
});
export type SetupView = z.infer<typeof SetupView>;

/** `PUT /v1/setup/secrets/<name>`: a secret's value, written and never read back (ADR-0023). */
export const SecretWrite = z.strictObject({ value: z.string().min(1).max(16 * 1024) }).meta({ direction: 'command' });
export type SecretWrite = z.infer<typeof SecretWrite>;

/** What a version or a run's plan needs of the machine it runs on. */
export interface MachineDemand {
  /** Every harness an agent step runs on. */
  harnesses: readonly string[];
  /** Every tool server a turn may be given: for which step need or agent plugin, on which harnesses, with what. */
  servers: ReadonlyArray<{
    /** The server's name, as its plugin names it. */
    server: string;
    /** Who uses it, in people's words: `the tracker of "Write code"`, `plugin "jira" of agent "coder"`. */
    usedBy: string;
    transport: 'stdio' | 'http' | 'sse';
    /** The harnesses of the agents given it. */
    harnesses: readonly string[];
    /** The `${NAME}`s it reads. */
    secrets: readonly string[];
    /** A stdio server's program. */
    program?: string;
  }>;
}

export type GapKind = 'harness' | 'program' | 'sign-in' | 'transport' | 'secret' | 'server-program' | 'server-check' | 'secret-reach' | 'server-unlisted';

/** One reason a version cannot run on this machine as it stands, with its fix. */
export interface MachineGap {
  level: 'error' | 'warning';
  kind: GapKind;
  harness?: string;
  server?: string;
  secret?: string;
  message: string;
}

const HARNESS_NAME: Readonly<Record<string, string>> = { claude: 'Claude Code', codex: 'Codex', pi: 'Pi' };
/** A harness as people know it. */
export const harnessName = (h: string): string => HARNESS_NAME[h] ?? h;

/**
 * What stops `d` on the machine `r` describes: a harness it does not run, an agent program it
 * lacks, an agent that says it is signed out (error) or cannot say (warning), a server whose
 * transport a harness does not take, a secret the machine does not hold, a stdio program it lacks,
 * a server that was checked and needs a sign-in or cannot be reached (an unchecked one is no gap).
 * A harness that never answered `initialize` is not judged on transports (its own gap says why).
 */
export function machineGaps(d: MachineDemand, r: MachineReadiness): MachineGap[] {
  const out: MachineGap[] = [];
  const byHarness = new Map(r.harnesses.map((h) => [h.harness, h]));
  for (const h of [...new Set(d.harnesses)]) {
    const x = byHarness.get(h);
    const who = harnessName(h);
    if (x === undefined) {
      out.push({ level: 'error', kind: 'harness', harness: h, message: `This workflow runs agents on ${who}, and this machine runs no ${who} agent. Add it in Settings › Runs (or FLOWBENCH_ENGINE_AGENTS).` });
      continue;
    }
    if (!x.found) {
      out.push({ level: 'error', kind: 'program', harness: h, message: `${who}'s agent program "${x.command}" is not on this machine. Install it, or change its program in Settings › Runs.` });
      continue;
    }
    if (x.signIn === 'signed-out') out.push({ level: 'error', kind: 'sign-in', harness: h, message: `${who} is not signed in where FlowBench runs it${x.reason ? ` (${x.reason})` : ''}. Sign it in (docs/docker.md, "Sign in"), then check again in Settings › Runs.` });
    else if (x.signIn === 'unknown') out.push({ level: 'warning', kind: 'sign-in', harness: h, message: `FlowBench can't tell if ${who} is signed in${x.reason ? ` (${x.reason})` : ''}. If it is not, its first step stops. ${x.signInBy === 'none' ? `Give it a readiness command in Settings › Runs to check.` : ''}`.trim() });
  }
  const secrets = new Map(r.secrets.map((s) => [s.name, s.present]));
  const reach = new Map(r.secrets.flatMap((s) => (s.present && s.reach !== undefined ? [[s.name, s.reach] as const] : [])));
  const programs = new Map(r.programs.map((p) => [p.command, p.found]));
  const checks = new Map((r.toolChecks ?? []).map((c) => [c.server, c]));
  const said = new Set<string>();
  const once = (key: string, g: MachineGap): void => {
    if (said.has(key)) return;
    said.add(key);
    out.push(g);
  };
  for (const s of d.servers) {
    for (const h of s.harnesses)
      if (byHarness.get(h)?.toolServers === 'none') once(`n:${s.server}:${h}`, { level: 'error', kind: 'transport', harness: h, server: s.server, message: `${s.usedBy} is the tool server "${s.server}", and ${harnessName(h)}'s agent takes no tool servers. Run that agent on another harness, or take the plugin or need off it.` });
    if (s.transport !== 'stdio')
      for (const h of s.harnesses) {
        const x = byHarness.get(h);
        const t = x?.transports;
        if ((t !== undefined && !t[s.transport]) || x?.toolServers === 'stdio') once(`t:${s.server}:${h}`, { level: 'error', kind: 'transport', harness: h, server: s.server, message: `${s.usedBy} is the tool server "${s.server}", reached over ${s.transport.toUpperCase()}, and ${harnessName(h)}'s agent takes only local (stdio) servers. Run that agent on another harness, or use a local server for it.` });
      }
    // a slot every harness given the server maps to the step's folder is no secret there
    const folder = (n: string) => s.harnesses.length > 0 && s.harnesses.every((h) => byHarness.get(h)?.folderSlots?.includes(n) === true);
    for (const n of s.secrets)
      if (!folder(n) && secrets.get(n) !== true) once(`s:${n}`, { level: 'error', kind: 'secret', server: s.server, secret: n, message: `The tool server "${s.server}" (${s.usedBy}) needs ${n}, and this machine has no value for it. Set ${n} in Settings › Runs.` });
    // ADR-0047 amendment 1: a token whose shape says it reaches all its owner can reach, said, never refused
    for (const n of s.secrets) {
      const x = reach.get(n);
      if (x !== undefined) once(`r:${n}`, { level: 'warning', kind: 'secret-reach', server: s.server, secret: n, message: `${n}, which the tool server "${s.server}" (${s.usedBy}) acts as, is a token that reaches ${x}, and the run's agents can act on all of it. Set a fine-grained token limited to the repositories runs need in Settings › Runs.` });
    }
    if (s.program !== undefined && programs.get(s.program) === false)
      once(`p:${s.server}`, { level: 'error', kind: 'server-program', server: s.server, message: `The tool server "${s.server}" (${s.usedBy}) runs "${s.program}", which is not on this machine. Install it, or set a local path for "${s.server}" in FLOWBENCH_ENGINE_SERVERS.` });
    const c = checks.get(s.server);
    if (c?.state === 'needs-sign-in') once(`c:${s.server}`, { level: 'error', kind: 'server-check', server: s.server, message: `The tool server "${s.server}" (${s.usedBy}) needs a sign-in${c.reason ? `: ${c.reason}` : ''}. ${s.secrets.length > 0 ? 'Set its token in Settings › Runs, then check again.' : "It reads no token, so it signs in some other way (such as OAuth in a browser), which this machine can't do yet. Use a token-based server for it."}` });
    else if (c?.state === 'unreachable') once(`c:${s.server}`, { level: 'error', kind: 'server-check', server: s.server, message: `The tool server "${s.server}" (${s.usedBy}) cannot be reached${c.reason ? `: ${c.reason}` : ''}. Check that it runs and its address, then check again.` });
  }
  return out;
}

/**
 * ADR-0047 amendment 1: every credential a run's agents will hold, per tool server of `demand` that
 * reads a secret: the secret's name and what its shape reaches (`r`), and `repository` where the
 * server's definition (`defs`) limits itself to it. A server that reads no secret holds none.
 */
export function credentialsOf(demand: MachineDemand, r: Pick<MachineReadiness, 'secrets'>, defs: ReadonlyMap<string, PlanServer>, repository?: string): RunCredential[] {
  const reach = new Map(r.secrets.map((s) => [s.name, s.reach]));
  return demand.servers
    .filter((s) => s.secrets.length > 0)
    .map((s) => {
      const def = defs.get(s.server);
      const limited = repository !== undefined && def !== undefined && usesRepository(def);
      return {
        server: s.server,
        usedBy: s.usedBy,
        secrets: s.secrets.map((name) => {
          const x = reach.get(name);
          return { name, ...(x !== undefined ? { reach: x } : {}) };
        }),
        ...(limited ? { limitedTo: repository } : {}),
      };
    });
}

/** A list in people's words: `a`, `a and b`, `a, b and c`. */
function listed(xs: readonly string[]): string {
  return xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.slice(-1).join('')}`;
}

/**
 * One credential the run's agents will hold, in people's words (ADR-0047 amendment 1): the Run
 * dialog's Check lists one per tool server, and starting the run consents to them.
 * `github (the run's tracker): acts as the token in GITHUB_TOKEN, on whatever that token can reach`.
 */
export function credentialWords(c: RunCredential): string {
  const names = c.secrets.map((s) => s.name);
  const tokens = `${names.length === 1 ? 'the token' : 'the tokens'} in ${listed(names)}`;
  const reaches = [...new Set(c.secrets.flatMap((s) => (s.reach !== undefined ? [s.reach] : [])))];
  const on = reaches.length > 0 ? listed(reaches) : `whatever ${names.length === 1 ? 'that token' : 'those tokens'} can reach`;
  const kept = c.limitedTo !== undefined ? `; it is told to keep to ${c.limitedTo}` : '';
  return `${c.server} (${c.usedBy}): acts as ${tokens}, on ${on}${kept}`;
}

/**
 * ADR-0048 amendment 5: where a run can push, in people's words, as the Run dialog says it next to
 * the credentials: `p` is the check's `push` (absent: the repository has no origin) and `secret`
 * the one the person granted, if any. A wide token says so (M9); the engine never pretends to
 * limit a token's reach.
 */
export function pushWords(p: RunPush | undefined, secret?: string): string {
  if (p === undefined) return "Can't push: the repository has no origin, so a push has nowhere to go";
  if (p.host === undefined) {
    // a folder on this machine (a path or file://) takes no credential; anything else reached without one is SSH or git://
    const local = /^file:\/\//i.test(p.origin) || !/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(p.origin) && !/^[^/\\]+:/.test(p.origin.replace(/^[A-Za-z]:[\\/]/, '/'));
    if (local) return `Can push to ${p.origin}, a folder on this machine: git asks no credential for it`;
    return `This origin uses SSH; FlowBench pushes only over https with a granted token. Change the origin to https to grant one`;
  }
  if (secret === undefined) return `Can't push to ${p.origin}: no credential is granted, so a push there fails in git's own words`;
  const reach = p.secrets.find((s) => s.name === secret)?.reach;
  return `Can push to ${p.origin} as the token in ${secret}${reach !== undefined ? `, a token that reaches ${reach}` : ''}`;
}

/**
 * P13-2 (ADR-0047): a server the machine defines (FLOWBENCH_ENGINE_SERVERS) that no Library plugin
 * defines. The machine's entry only replaces a Library definition of the same name, so no step can
 * be given it: a setup fault, said as one. `library` is every server name the Library's plugins define.
 */
export function unlistedServers(r: Pick<MachineReadiness, 'servers'>, library: Iterable<string>): MachineGap[] {
  const known = new Set(library);
  return r.servers
    .filter((x) => !known.has(x.name))
    .map((x) => ({ level: 'warning' as const, kind: 'server-unlisted' as const, server: x.name, message: `"${x.name}" is set on the engine but no Library plugin defines it, so no step can use it. Define it in the Library (Settings › Runs offers it), and the engine's entry replaces that definition when a step runs.` }));
}

/** ADR-0057: where the person's browser returns from a tool server's sign-in, under the Gateway's address (the web app's door to it). */
export const OAUTH_CALLBACK_PATH = '/v1/engine/oauth/callback';

/**
 * ADR-0057: start a remote tool server's OAuth sign-in. `def` is the server as the plan pins it
 * (the machine's own definition by name replaces it, as in a readiness ask); `redirectUri` is the
 * Gateway's callback as the person's browser reaches it: https, or http on a loopback host only
 * (OAuth 2.1), and its path ends in `OAUTH_CALLBACK_PATH`.
 */
export const OAuthStart = z
  .strictObject({ server: name, def: PlanServer, redirectUri: z.url().max(2000) })
  .refine((s) => s.def.transport === 'http', { error: 'Only a server reached over HTTP signs in with OAuth; a local one reads its credentials from its environment.', path: ['def'] })
  .refine((s) => redirectAllowed(s.redirectUri), { error: `The sign-in returns only to the Gateway's ${OAUTH_CALLBACK_PATH}, over https or over http on this machine (127.0.0.1, localhost or [::1]).`, path: ['redirectUri'] })
  .meta({ direction: 'command' });
export type OAuthStart = z.infer<typeof OAuthStart>;

/** Whether a sign-in may return to `uri`: the callback path, over https, or http on a loopback host. */
export function redirectAllowed(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (!u.pathname.endsWith(OAUTH_CALLBACK_PATH) || u.search !== '' || u.hash !== '' || u.username !== '' || u.password !== '') return false;
  return u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname));
}

/** The address to open in the person's browser, where they consent. */
export const OAuthStarted = z.strictObject({ authorizationUrl: z.url().max(8000) });
export type OAuthStarted = z.infer<typeof OAuthStarted>;

/** ADR-0057 condition 2: what the browser's return carries, and nothing else. */
export const OAuthCallback = z
  .strictObject({ state: z.string().min(1).max(500), code: z.string().min(1).max(4000).optional(), iss: z.string().min(1).max(2000).optional(), error: z.string().min(1).max(200).optional() })
  .meta({ direction: 'command' });
export type OAuthCallback = z.infer<typeof OAuthCallback>;

/** A finished sign-in: which server, by name and address. */
export const OAuthFinished = z.strictObject({ server: name, url: z.url().max(2000) });
export type OAuthFinished = z.infer<typeof OAuthFinished>;

/** Forget the sign-in kept for a server's address. */
export const OAuthForget = z.strictObject({ url: z.url().max(2000) }).meta({ direction: 'command' });
export type OAuthForget = z.infer<typeof OAuthForget>;
/** A forget's answer: nothing to say (forgetting what is not kept is not an error). */
export const OAuthForgotten = z.strictObject({});
export type OAuthForgotten = z.infer<typeof OAuthForgotten>;
