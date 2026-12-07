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
import { SignInState } from './engine-api.js';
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

export const SecretReadiness = z.strictObject({ name: SecretName, present: z.boolean(), from: SetupSource.optional() });
export type SecretReadiness = z.infer<typeof SecretReadiness>;

export const ProgramReadiness = z.strictObject({ command: name, found: z.boolean() });
export type ProgramReadiness = z.infer<typeof ProgramReadiness>;

/** A tool server as the machine defines it: enough to judge it, no value of a secret. */
export const ServerFacts = z.strictObject({
  name,
  transport: z.enum(['stdio', 'http', 'sse']),
  secrets: z.array(SecretName).max(100),
  program: name.optional(),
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

/** A pinned server definition as facts: its transport, the secrets it needs (slots with no default), a local server's program. */
export function factsOfServer(name: string, def: PlanServer): ServerFacts {
  const values = def.transport === 'stdio' ? [def.command, ...def.args, ...Object.values(def.env)] : [def.url, ...Object.values(def.headers)];
  const secrets: string[] = [];
  for (const v of values) for (const m of v.matchAll(SLOT)) if (m[1] !== undefined && m[2] === undefined && m[1] !== STEP_DIR_SLOT && !secrets.includes(m[1])) secrets.push(m[1]);
  return { name, transport: def.transport, secrets, ...(def.transport === 'stdio' ? { program: def.command } : {}) };
}

/** Whether a tool server can serve, as an MCP client found it (P7-3, AC23): it lists its tools, it needs a sign-in (HTTP 401/403), it cannot be reached, or nobody checked it yet. */
export const ToolServerState = z.enum(['reachable', 'needs-sign-in', 'unreachable', 'unchecked']);
export type ToolServerState = z.infer<typeof ToolServerState>;

/** One tool server's last check (`initialize` and `tools/list`, no tool called). */
export const ToolServerCheck = z.strictObject({
  server: name,
  state: ToolServerState,
  /** How many tools it lists, when it answered. */
  tools: z.number().int().min(0).optional(),
  /** Why it cannot serve, or why it was not checked, in people's words. */
  reason: z.string().max(2000).optional(),
  checkedAt: z.iso.datetime({ offset: true }).optional(),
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
export const SetupView = z.strictObject({
  harnesses: z.array(z.strictObject({ harness: HarnessId, command: name, args: z.array(z.string()), readiness: z.strictObject({ command: name, args: z.array(z.string()) }).optional(), toolServers: ToolServers.optional(), folderSlots: z.array(SecretName).max(20).optional(), from: SetupSource })).max(20),
  secrets: z.array(z.strictObject({ name: SecretName, from: SetupSource })).max(500),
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

export type GapKind = 'harness' | 'program' | 'sign-in' | 'transport' | 'secret' | 'server-program' | 'server-check';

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
    if (s.program !== undefined && programs.get(s.program) === false)
      once(`p:${s.server}`, { level: 'error', kind: 'server-program', server: s.server, message: `The tool server "${s.server}" (${s.usedBy}) runs "${s.program}", which is not on this machine. Install it, or set a local path for "${s.server}" in FLOWBENCH_ENGINE_SERVERS.` });
    const c = checks.get(s.server);
    if (c?.state === 'needs-sign-in') once(`c:${s.server}`, { level: 'error', kind: 'server-check', server: s.server, message: `The tool server "${s.server}" (${s.usedBy}) needs a sign-in${c.reason ? `: ${c.reason}` : ''}. ${s.secrets.length > 0 ? 'Set its token in Settings › Runs, then check again.' : "It reads no token, so it signs in some other way (such as OAuth in a browser), which this machine can't do yet. Use a token-based server for it."}` });
    else if (c?.state === 'unreachable') once(`c:${s.server}`, { level: 'error', kind: 'server-check', server: s.server, message: `The tool server "${s.server}" (${s.usedBy}) cannot be reached${c.reason ? `: ${c.reason}` : ''}. Check that it runs and its address, then check again.` });
  }
  return out;
}
