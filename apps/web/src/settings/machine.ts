/**
 * The machine's setup and readiness for runs (ADR-0046), through the door to the Gateway (GW18):
 * which agent runs each harness and whether it is signed in (a fact or "can't tell"), and the
 * secrets tool servers read as `${NAME}`. The engine keeps all of it; a secret's value is sent
 * once and never read back. `harnessRow` is the pure part the page draws.
 */
import { harnessName, type HarnessReadiness, type MachineReadiness, type SetupHarness, type SetupView } from '@flowbench/contracts';
import { GatewayClient } from '@flowbench/gateway-client';
import { DOOR } from '../runs/api';
import { value } from '../runs/talks';
import type { BadgeTone } from '../ui/Chip';

/** What the page calls (the app's Gateway client; tests hand in a fake). */
export type MachinePort = Pick<GatewayClient, 'engineReadiness' | 'engineSetup' | 'putHarness' | 'removeHarness' | 'putSecret' | 'removeSecret'>;

let client: GatewayClient | undefined;
const gateway = (): MachinePort => (client ??= new GatewayClient({ url: DOOR, client: 'web' }));

export const readReadiness = (fresh: boolean, port: MachinePort = gateway()): Promise<MachineReadiness> => value(port.engineReadiness({ fresh }));
export const readSetup = (port: MachinePort = gateway()): Promise<SetupView> => value(port.engineSetup());
export const saveHarness = (harness: string, def: SetupHarness, port: MachinePort = gateway()): Promise<SetupView> => value(port.putHarness(harness, def));
export const resetHarness = (harness: string, port: MachinePort = gateway()): Promise<SetupView> => value(port.removeHarness(harness));
export const saveSecret = (name: string, secret: string, port: MachinePort = gateway()): Promise<SetupView> => value(port.putSecret(name, secret));
export const removeSecret = (name: string, port: MachinePort = gateway()): Promise<SetupView> => value(port.removeSecret(name));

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
