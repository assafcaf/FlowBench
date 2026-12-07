/**
 * The machine's setup and readiness for runs (ADR-0046), through the door to the Gateway (GW18):
 * which agent runs each harness and whether it is signed in (a fact or "can't tell"), and the
 * secrets tool servers read as `${NAME}`. The engine keeps all of it; a secret's value is sent
 * once and never read back. `harnessRow` is the pure part the page draws.
 */
import { GATEWAY_CONTRACT, HEALTH_PATHS, OAUTH_CALLBACK_PATH, Readiness, compatibility, harnessName, partTitle, readAnswer, unlistedServers, type Capacity, type HarnessReadiness, type MachineReadiness, type PlanServer, type ServerFacts, type SetupHarness, type SetupView } from '@flowbench/contracts';
import { GatewayClient } from '@flowbench/gateway-client';
import { DOOR } from '../runs/api';
import { value } from '../runs/talks';
import type { McpServerDef } from '@flowbench/schema';
import { SLUG_RE } from '@flowbench/schema';
import type { BadgeTone } from '../ui/Chip';

/** What the page calls (the app's Gateway client; tests hand in a fake). */
export type MachinePort = Pick<GatewayClient, 'engineReadiness' | 'engineSetup' | 'putHarness' | 'removeHarness' | 'putSecret' | 'removeSecret' | 'putCapacity' | 'runsElsewhere' | 'signInStart' | 'signInForget'>;

let client: GatewayClient | undefined;
const gateway = (): MachinePort => (client ??= new GatewayClient({ url: DOOR, client: 'web' }));

/**
 * The machine's readiness, also answering for the secrets and programs of the servers given (the
 * open project's Library plugins) and their last checks (P7-3): a page load reads the kept ones,
 * Check checks them now.
 */
export const readReadiness = (fresh: boolean, servers: ReadonlyArray<ServerFacts & { def?: PlanServer }> = [], port: MachinePort = gateway()): Promise<MachineReadiness> => {
  const tools = servers.flatMap((x) => (x.def === undefined ? [] : [{ server: x.name, def: x.def }]));
  return value(port.engineReadiness({ fresh, secrets: [...new Set(servers.flatMap((x) => x.secrets))], programs: [...new Set(servers.flatMap((x) => (x.program === undefined ? [] : [x.program])))], ...(tools.length > 0 ? { tools: { servers: tools, check: fresh ? ('now' as const) : ('kept' as const) } } : {}) }));
};
export const readSetup = (port: MachinePort = gateway()): Promise<SetupView> => value(port.engineSetup());
export const saveHarness = (harness: string, def: SetupHarness, port: MachinePort = gateway()): Promise<SetupView> => value(port.putHarness(harness, def));
export const resetHarness = (harness: string, port: MachinePort = gateway()): Promise<SetupView> => value(port.removeHarness(harness));
export const saveSecret = (name: string, secret: string, port: MachinePort = gateway()): Promise<SetupView> => value(port.putSecret(name, secret));
export const removeSecret = (name: string, port: MachinePort = gateway()): Promise<SetupView> => value(port.removeSecret(name));
export const saveCapacity = (slots: number | null, port: MachinePort = gateway()): Promise<SetupView> => value(port.putCapacity(slots));

/**
 * ADR-0061: the steps at once as the page says it: the number in force and where it comes from,
 * what the machine is (the derived number's reason), and the load now.
 */
export function capacityLines(c: Capacity): { steps: string; why: string; now: string } {
  const gb = (mb: number) => `${(mb / 1024).toFixed(mb < 10 * 1024 ? 1 : 0)} GB`;
  const plural = (n: number, w: string) => `${String(n)} ${w}${n === 1 ? '' : 's'}`;
  const derived = `${plural(c.derived.slots, 'step')} from ${plural(c.derived.cores, 'core')} and ${gb(c.derived.memoryMb)}`;
  return {
    steps: plural(c.slots, 'step'),
    why: c.from === 'setup' ? `Set by you (this machine would take ${derived}).` : `Worked out for this machine: ${derived}. A step also waits while less than ${gb(c.memoryFloorMb)} of memory is free.`,
    now: `${String(c.busy)} of ${String(c.slots)} busy${c.waiting > 0 ? ` · ${String(c.waiting)} waiting` : ''} · ${gb(c.availableMb)} free`,
  };
}

/** ADR-0057: where the person's browser comes back after a tool server's sign-in: the door's callback on this page's own origin. */
export const signInReturn = (origin: string): string => `${origin}${DOOR}${OAUTH_CALLBACK_PATH}`;
/** ADR-0057: starts a server's sign-in; the address the person opens to consent. */
export const startSignIn = async (server: string, def: PlanServer, origin: string, port: MachinePort = gateway()): Promise<string> => (await value(port.signInStart(server, def, signInReturn(origin)))).authorizationUrl;
/** ADR-0057: forgets a server's sign-in. */
export const forgetSignIn = async (url: string, port: MachinePort = gateway()): Promise<void> => {
  await value(port.signInForget(url));
};

/** A run of the person's that the engine's store does not have: it was written to another engine store (QA P6-4). */
export interface ElsewhereRun {
  rid: string;
  project?: string;
  createdAt: string;
}

/** The person's runs kept in another engine store: how many in all, and the newest page of them. */
export async function readElsewhere(port: MachinePort = gateway()): Promise<{ count: number; runs: ElsewhereRun[] }> {
  const page = await value(port.runsElsewhere());
  const runs = page.runs.map((r) => ({ rid: r.runId, ...(r.project !== undefined ? { project: r.project } : {}), createdAt: r.createdAt }));
  return { count: page.count ?? runs.length, runs };
}

/** The one line Settings › Runs shows for them; none when there are none. */
export const elsewhereLine = (count: number): string | null => (count === 0 ? null : count === 1 ? '1 run belongs to another engine store' : `${String(count)} runs belong to another engine store`);

/** One harness as the page shows it: its name, a state in words with its tone, and what to do. */
export interface HarnessRow {
  harness: string;
  name: string;
  state: string;
  tone: BadgeTone;
  /** Program and version, as the agent said. */
  detail: string;
  /** What to do, when something is: never shown as "works" when FlowBench cannot tell. */
  todo?: string;
  /** What "signed in" rests on, where it is not yet proven (a key the engine signed in with, AC21). */
  note?: string;
  /** What it cannot do in a run, whatever its state: hooks it does not run (QA P15-5). */
  limit?: string;
}

export function harnessRow(h: HarnessReadiness): HarnessRow {
  const name = harnessName(h.harness);
  const detail = `${h.command}${h.version !== undefined ? ` · version ${h.version}` : ''}`;
  const base = { harness: h.harness, name, detail, ...(h.hooks === 'none' ? { limit: `${name} runs no hooks in a run, so an agent with hooks does not compile for it. Keep such a rule as a permission, or run that agent on another harness.` } : {}) };
  if (!h.found) return { ...base, state: 'Not installed', tone: 'failed', todo: `"${h.command}" is not on this machine. Install it, or set the program FlowBench starts for ${name}.` };
  if (!h.started) return { ...base, state: "Didn't start", tone: 'failed', todo: h.reason ?? `${name}'s agent did not answer. Check its program and arguments.` };
  if (h.signIn === 'signed-in') return { ...base, state: 'Signed in', tone: 'done', ...(h.signedInWith !== undefined && h.signedInWith.length > 0 ? { note: `Signed in with ${h.signedInWith.join(' and ')} (checked when a step first runs).` } : {}) };
  if (h.signIn === 'signed-out') return { ...base, state: 'Not signed in', tone: 'failed', todo: h.reason !== undefined ? `${name} ${h.reason.replace(/^it /u, '')}. Then check again.` : `Sign ${name} in where FlowBench runs it (docs/docker.md, "Sign in"), then check again.` };
  return { ...base, state: "Can't tell", tone: 'neutral', todo: h.signInBy === 'none' ? `${name}'s agent does not say whether it is signed in. Give it a readiness command (one that exits 0 when signed in) to check.` : (h.reason ?? `${name}'s check did not say.`) };
}

/** One tool server as the page shows it (ADR-0047): how it is reached, each secret it reads set or not, its program found or not. */
export interface ServerRow {
  server: string;
  plugin: string;
  transport: string;
  secrets: Array<{ name: string; set: boolean }>;
  program?: { command: string; found: boolean };
  /** This machine's own definition replaces the Library's (FLOWBENCH_ENGINE_SERVERS). */
  overridden: boolean;
  /** What its last check found, or how to check it. */
  note?: string;
  state: string;
  tone: BadgeTone;
  /** ADR-0057: Sign in (through the person's browser) or Sign out, for a remote server the engine signs in to. */
  signIn?: { act: 'sign-in' } | { act: 'sign-out'; url: string };
}

/** P14-2: what a server that reads no token and refuses FlowBench needs, when FlowBench cannot sign in to it itself (ADR-0057 covers remote HTTP servers). */
export const NO_SIGN_IN = "It needs a sign-in FlowBench can't do for a server reached this way. Use a token-based server for it, one that reads its token as ${NAME}.";
/** ADR-0057 condition 4: a plugin that sets its own Authorization header keeps it; FlowBench offers no sign-in over it. */
export const OWN_HEADER = "Its plugin sets its own Authorization header, which FlowBench keeps, so it doesn't sign in here. Fix that header's value, or remove it from the plugin to sign in through your browser.";

const TRANSPORT: Readonly<Record<ServerFacts['transport'], string>> = { stdio: 'Local program', http: 'Remote (HTTP)', sse: 'Remote (SSE)' };

export function serverRow(lib: ServerFacts & { plugin: string; def?: PlanServer }, r: MachineReadiness): ServerRow {
  // a machine's own definition by the same name is the one its runs use
  const own = r.servers.find((s) => s.name === lib.name);
  const x = own ?? lib;
  const present = new Map(r.secrets.map((s) => [s.name, s.present]));
  const found = new Map(r.programs.map((p) => [p.command, p.found]));
  const secrets = x.secrets.map((name) => ({ name, set: present.get(name) === true }));
  const program = x.program === undefined ? undefined : { command: x.program, found: found.get(x.program) === true };
  const missing = secrets.filter((s) => !s.set).length + (program !== undefined && !program.found ? 1 : 0);
  const base = { server: x.name, plugin: lib.plugin, transport: TRANSPORT[x.transport], secrets, ...(program !== undefined ? { program } : {}), overridden: own !== undefined };
  if (missing > 0) return { ...base, state: 'Missing something', tone: 'failed' };
  // P7-3: "Ready" only once a client listed its tools; defined and set up is not yet working
  const c = r.toolChecks?.find((t) => t.server === x.name);
  // ADR-0057: a remote server the engine signed in to, or can sign in to through the person's browser
  const s = c?.signIn;
  const url = lib.def !== undefined && lib.def.transport !== 'stdio' ? lib.def.url : undefined;
  const signedIn = s?.state === 'signed-in' ? `Signed in${s.issuer !== undefined ? ` on ${s.issuer}` : ''}${s.until !== undefined ? `, until ${new Date(s.until).toLocaleString()}` : ''}.` : undefined;
  const signOut = signedIn !== undefined && url !== undefined ? { signIn: { act: 'sign-out' as const, url } } : {};
  if (c?.state === 'reachable') {
    const lists = `Lists ${String(c.tools ?? 0)} tool${c.tools === 1 ? '' : 's'}.`;
    if (signedIn !== undefined) return { ...base, state: 'Ready', tone: 'done', note: `${lists} ${signedIn}`, ...signOut };
    // P15-2: a server with credentials of its own lists tools with any of them; its service judges them on the first tool call, which a check never makes
    if (x.secrets.length > 0) return { ...base, state: 'Answers', tone: 'done', note: `${lists} Its sign-in (${x.secrets.join(', ')}) is checked by the service on first use.` };
    return { ...base, state: 'Ready', tone: 'done', note: lists };
  }
  // P14-2: a server that reads no token signs in some other way (OAuth), which the engine can't do yet
  if (c?.state === 'needs-sign-in' && s?.state === 'conflict') return { ...base, state: 'Needs sign-in', tone: 'failed', note: `${capital(c.reason ?? 'it refused FlowBench')}. ${OWN_HEADER}` };
  if (c?.state === 'needs-sign-in' && (s?.state === 'offered' || s?.state === 'lapsed'))
    return { ...base, state: 'Needs sign-in', tone: 'failed', note: s.state === 'lapsed' ? `Its sign-in${s.issuer !== undefined ? ` on ${s.issuer}` : ''} lapsed. Sign in again; the runs that need it stop before their step until then.` : 'It signs in through your browser: Sign in, approve FlowBench there, then come back. FlowBench keeps the sign-in on the engine, never in this browser.', signIn: { act: 'sign-in' } };
  if (c?.state === 'needs-sign-in' && signedIn !== undefined) return { ...base, state: 'Needs sign-in', tone: 'failed', note: `${capital(c.reason ?? 'it refused FlowBench')}, though ${signedIn.charAt(0).toLowerCase()}${signedIn.slice(1)} Sign out and sign in again.`, ...signOut };
  if (c?.state === 'needs-sign-in') return { ...base, state: 'Needs sign-in', tone: 'failed', note: `${capital(c.reason ?? 'it refused FlowBench')}. ${x.secrets.length > 0 ? 'Set its token, then check again.' : NO_SIGN_IN}` };
  if (c?.state === 'unreachable') return { ...base, state: "Can't reach", tone: 'failed', note: `${capital(c.reason ?? 'it did not answer')}. Check that it runs and its address, then check again.` };
  return { ...base, state: 'Not checked', tone: 'neutral', note: c?.reason !== undefined && c.reason !== 'not checked yet: press Check' ? capital(c.reason) : 'Press Check again to connect to it and list its tools.' };
}

function capital(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A server the engine defines and the Library does not (P13-2), as the page shows it: what is wrong, and the Library definition it offers, when its name can be one. */
export interface UnlistedRow {
  server: string;
  transport: string;
  message: string;
  /** The plugin server to define in the Library; absent when the engine's name is not a Library name. */
  def?: McpServerDef;
  /** Why it can't be offered, when it can't. */
  todo?: string;
}

/** A variable or header name as a `${NAME}` slot: letters, digits and `_`, not starting with a digit. */
const slotName = (k: string): string => {
  const n = k.toUpperCase().replace(/[^A-Z0-9_]+/gu, '_');
  return /^[0-9]/u.test(n) ? `_${n}` : n;
};

/**
 * The Library server made from a machine's own (P13-2): its name, its program or bare address,
 * and each variable or header read as a `${NAME}` slot, never a value. The engine's entry replaces
 * it by name when a step runs (ADR-0047), so the values and arguments stay where they are.
 */
export function libraryDefOf(f: ServerFacts): McpServerDef {
  const slots = Object.fromEntries((f.keys ?? []).map((k) => [k, `\${${slotName(k)}}`]));
  if (f.transport === 'stdio') return { name: f.name, transport: 'stdio', command: f.program ?? f.name, ...(Object.keys(slots).length > 0 ? { env: slots } : {}) };
  return { name: f.name, transport: f.transport, url: f.url ?? '', ...(Object.keys(slots).length > 0 ? { headers: slots } : {}) };
}

/** Every server the engine defines that no Library server of the open project does (`library`: their names). */
export function unlistedRows(r: MachineReadiness, library: readonly string[]): UnlistedRow[] {
  return unlistedServers(r, library).flatMap((g): UnlistedRow[] => {
    const f = r.servers.find((x) => x.name === g.server);
    if (f === undefined) return [];
    const base = { server: f.name, transport: TRANSPORT[f.transport], message: g.message };
    if (!SLUG_RE.test(f.name)) return [{ ...base, todo: `A Library name is lower-case letters, digits and dashes, starting with a letter (at most 48). Rename "${f.name}" on the engine first, so the two names match.` }];
    return [{ ...base, def: libraryDefOf(f) }];
  });
}

/** One part of FlowBench as Settings › Runs shows it (ADR-0055): whether it answers and speaks the version the others need, in plain words. */
export interface ServiceRow {
  name: string;
  ok: boolean;
  /** What is wrong and which side to restart; absent when it is fine. */
  reason?: string;
}

/**
 * What the Gateway says of the services behind it (`/readyz`: each one ready and speaking the
 * contracts the Gateway reads, ADR-0055), and whether this app and the Gateway speak the same
 * major (`compatibility()`), read through the door. An answer that is not a readiness answer is
 * itself a row: FlowBench never reports "fine" when it could not tell.
 */
/** A check the Gateway's readiness names, as a person reads it: its own database, else the part it is. */
const checkTitle = (name: string): string => (name === 'store' ? "The Gateway's database" : partTitle(name));

export function serviceRows(status: number, body: unknown): ServiceRow[] {
  const r = readAnswer(Readiness, body);
  if (!r.ok) return [{ name: 'The Gateway', ok: false, reason: `The Gateway's readiness answer could not be read (HTTP ${String(status)}): ${r.error.message}` }];
  const app = r.value.contracts === undefined ? undefined : compatibility('web', GATEWAY_CONTRACT, 'gateway', r.value.contracts);
  const own: ServiceRow = app === undefined || app.ok ? { name: 'This app and the Gateway', ok: true } : { name: 'This app and the Gateway', ok: false, reason: app.error.message };
  return [own, ...r.value.checks.map((c): ServiceRow => (c.ok ? { name: checkTitle(c.name), ok: true } : { name: checkTitle(c.name), ok: false, reason: c.reason }))];
}

export async function readServices(get: (path: string) => Promise<{ status: number; body: unknown }> = doorGet): Promise<ServiceRow[]> {
  const r = await get(HEALTH_PATHS.ready);
  return serviceRows(r.status, r.body);
}

async function doorGet(path: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${DOOR}${path}`, { headers: { 'flowbench-client': 'web' } });
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  return { status: res.status, body };
}
