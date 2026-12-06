/**
 * The machine's setup and readiness for runs (ADR-0046), through the door to the Gateway (GW18):
 * which agent runs each harness and whether it is signed in (a fact or "can't tell"), and the
 * secrets tool servers read as `${NAME}`. The engine keeps all of it; a secret's value is sent
 * once and never read back. `harnessRow` is the pure part the page draws.
 */
import { harnessName, type HarnessReadiness, type MachineReadiness, type ServerFacts, type SetupHarness, type SetupView } from '@flowbench/contracts';
import { GatewayClient } from '@flowbench/gateway-client';
import { DOOR } from '../runs/api';
import { value } from '../runs/talks';
import type { BadgeTone } from '../ui/Chip';

/** What the page calls (the app's Gateway client; tests hand in a fake). */
export type MachinePort = Pick<GatewayClient, 'engineReadiness' | 'engineSetup' | 'putHarness' | 'removeHarness' | 'putSecret' | 'removeSecret' | 'runsElsewhere'>;

let client: GatewayClient | undefined;
const gateway = (): MachinePort => (client ??= new GatewayClient({ url: DOOR, client: 'web' }));

/** The machine's readiness, also answering for the secrets and programs of the servers given (the open project's Library plugins). */
export const readReadiness = (fresh: boolean, servers: readonly ServerFacts[] = [], port: MachinePort = gateway()): Promise<MachineReadiness> =>
  value(port.engineReadiness({ fresh, secrets: [...new Set(servers.flatMap((x) => x.secrets))], programs: [...new Set(servers.flatMap((x) => (x.program === undefined ? [] : [x.program])))] }));
export const readSetup = (port: MachinePort = gateway()): Promise<SetupView> => value(port.engineSetup());
export const saveHarness = (harness: string, def: SetupHarness, port: MachinePort = gateway()): Promise<SetupView> => value(port.putHarness(harness, def));
export const resetHarness = (harness: string, port: MachinePort = gateway()): Promise<SetupView> => value(port.removeHarness(harness));
export const saveSecret = (name: string, secret: string, port: MachinePort = gateway()): Promise<SetupView> => value(port.putSecret(name, secret));
export const removeSecret = (name: string, port: MachinePort = gateway()): Promise<SetupView> => value(port.removeSecret(name));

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
}

export function harnessRow(h: HarnessReadiness): HarnessRow {
  const name = harnessName(h.harness);
  const detail = `${h.command}${h.version !== undefined ? ` · version ${h.version}` : ''}`;
  const base = { harness: h.harness, name, detail };
  if (!h.found) return { ...base, state: 'Not installed', tone: 'failed', todo: `"${h.command}" is not on this machine. Install it, or set the program FlowBench starts for ${name}.` };
  if (!h.started) return { ...base, state: "Didn't start", tone: 'failed', todo: h.reason ?? `${name}'s agent did not answer. Check its program and arguments.` };
  if (h.signIn === 'signed-in') return { ...base, state: 'Signed in', tone: 'done' };
  if (h.signIn === 'signed-out') return { ...base, state: 'Not signed in', tone: 'failed', todo: `Sign ${name} in where FlowBench runs it (docs/docker.md, "Sign in"), then check again.` };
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
  state: string;
  tone: BadgeTone;
}

const TRANSPORT: Readonly<Record<ServerFacts['transport'], string>> = { stdio: 'Local program', http: 'Remote (HTTP)', sse: 'Remote (SSE)' };

export function serverRow(lib: ServerFacts & { plugin: string }, r: MachineReadiness): ServerRow {
  // a machine's own definition by the same name is the one its runs use
  const own = r.servers.find((s) => s.name === lib.name);
  const x = own ?? lib;
  const present = new Map(r.secrets.map((s) => [s.name, s.present]));
  const found = new Map(r.programs.map((p) => [p.command, p.found]));
  const secrets = x.secrets.map((name) => ({ name, set: present.get(name) === true }));
  const program = x.program === undefined ? undefined : { command: x.program, found: found.get(x.program) === true };
  const missing = secrets.filter((s) => !s.set).length + (program !== undefined && !program.found ? 1 : 0);
  return { server: x.name, plugin: lib.plugin, transport: TRANSPORT[x.transport], secrets, ...(program !== undefined ? { program } : {}), overridden: own !== undefined, state: missing === 0 ? 'Ready' : 'Missing something', tone: missing === 0 ? 'done' : 'failed' };
}
