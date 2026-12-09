/**
 * `flowbench-node`, the node agent's command line (FLOW-5, ADR-0058; `run` FLOW-6, ADR-0059):
 *
 *   flowbench-node enrol <fleet-url> <code> [--data-dir <dir>]
 *   flowbench-node run [--data-dir <dir>] [--slots <n>]
 *
 * It makes this machine's key if there is none, enrols the public key with Fleet using the
 * one-time code, and pins Fleet's key by the fingerprint the code carries. It writes `fleet.json`
 * only after Fleet's key matches that fingerprint and Fleet has signed this enrolment's nonce;
 * on any failure it writes no pin and exits non-zero. A message names the step that failed, never
 * the code.
 *
 * `run` links this machine to the Fleet it pinned (`socket.ts`), offering `--slots` (2 unless
 * said), and keeps it linked until stopped (exit 0) or refused (exit 1, with the reason). It
 * exits 1 at once when the machine has not enrolled. The work a node runs arrives with FLOW-7.
 *
 * The data folder is `--data-dir`, then `FLOWBENCH_NODE_DATA`, then `~/.flowbench-node` (FL7).
 * This file is not one `check:standard` scans as a request door (REQUEST_DOORS): `FleetEnrolAnswer`,
 * which it reads strictly, is marked a command in `fleet-api.ts`, and the contract tests prove it.
 */
import { join } from 'node:path';
import { KeyFault, machineIdOf, newNonce, signedText, verifyChallenge, type SigningKey } from '@flowbench/fleet';
import { CONTRACT_HEADER, FLEET_API_CONTRACT, FleetEnrolAnswer, readCommand } from '@flowbench/contracts';
import { z } from 'zod';
import { IdentityFault, PIN_FILE, loadIdentity, readPin, savePin, type FleetPin } from './identity.js';
import { machineStats, runNode, type NodeRunDeps } from './socket.js';

export const USAGE = 'Usage: flowbench-node enrol <fleet-url> <code> [--data-dir <dir>]\n       flowbench-node run [--data-dir <dir>] [--slots <n>]';
/** The slots a node offers unless `--slots` says otherwise. */
export const DEFAULT_SLOTS = 2;
const MAX_SLOTS = 1000;
/** FL7: where the node keeps its key and its pinned Fleet when nothing else is said. */
export const DEFAULT_DATA_DIR = '.flowbench-node';
export const DATA_ENV = 'FLOWBENCH_NODE_DATA';

export interface CliDeps {
  env: Readonly<Record<string, string | undefined>>;
  /** The user's home folder, for the default data folder. */
  home: () => string;
  fetch: typeof fetch;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Stops `run` (the process's SIGINT and SIGTERM). */
  signal?: AbortSignal;
  /** `run`'s timing and figures, for tests (defaults: every 10 s, 1 s to 30 s, the machine's own). */
  link?: Partial<Pick<NodeRunDeps, 'heartbeatMs' | 'backoff' | 'random' | 'stats'>>;
}

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

/** What Fleet says when it refuses: read tolerantly, only its words. */
const Refusal = z.looseObject({ message: z.string().max(1000) });

/** Runs the command `argv` (without `node` and the script); its exit code. */
export async function runCli(argv: readonly string[], d: CliDeps): Promise<number> {
  const [command, ...rest] = argv;
  if (command === 'run') {
    const r = parseRun(rest);
    if (r === undefined) {
      d.err(USAGE);
      return EXIT_USAGE;
    }
    return run(r.dataDir ?? d.env[DATA_ENV] ?? join(d.home(), DEFAULT_DATA_DIR), r.slots, d);
  }
  if (command !== 'enrol') {
    d.err(USAGE);
    return EXIT_USAGE;
  }
  const args = parseEnrol(rest);
  if (args === undefined) {
    d.err(USAGE);
    return EXIT_USAGE;
  }
  const dir = args.dataDir ?? d.env[DATA_ENV] ?? join(d.home(), DEFAULT_DATA_DIR);
  return enrol(args.url, args.code, dir, d);
}

function parseEnrol(rest: readonly string[]): { url: string; code: string; dataDir?: string } | undefined {
  const positional: string[] = [];
  let dataDir: string | undefined;
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i] ?? '';
    if (a === '--data-dir') {
      const v = rest[i + 1];
      if (v === undefined || v.length === 0) return undefined;
      dataDir = v;
      i += 1;
    } else if (a.startsWith('--')) return undefined;
    else positional.push(a);
  }
  const [url, code] = positional;
  if (positional.length !== 2 || url === undefined || code === undefined) return undefined;
  return { url, code, ...(dataDir !== undefined ? { dataDir } : {}) };
}

function parseRun(rest: readonly string[]): { dataDir?: string; slots: number } | undefined {
  let dataDir: string | undefined;
  let slots = DEFAULT_SLOTS;
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, v] = [rest[i], rest[i + 1]];
    if (v === undefined || v.length === 0) return undefined;
    if (flag === '--data-dir') dataDir = v;
    else if (flag === '--slots' && /^[1-9]\d{0,3}$/u.test(v) && Number(v) <= MAX_SLOTS) slots = Number(v);
    else return undefined;
  }
  return { ...(dataDir !== undefined ? { dataDir } : {}), slots };
}

async function run(dir: string, slots: number, d: CliDeps): Promise<number> {
  const fail = (line: string): number => {
    d.err(line);
    return EXIT_FAILED;
  };
  let pin: FleetPin | undefined;
  let identity: SigningKey;
  try {
    pin = await readPin(dir);
    if (pin === undefined) return fail(`This machine has not enrolled with a Fleet (no ${PIN_FILE} in ${dir}): enrol first, with flowbench-node enrol <fleet-url> <code>.`);
    identity = await loadIdentity(dir);
  } catch (e) {
    if (e instanceof IdentityFault) return fail(e.message);
    throw e;
  }
  if (identity.id !== pin.machine) return fail(`This machine's key is not the one enrolled with Fleet (machine ${pin.machine}). Enrol it again.`);
  d.out(`Linking machine ${identity.id} to Fleet at ${pin.url}, offering ${String(slots)} slots.`);
  const end = await runNode({ identity, pin, info: { slots, harnesses: [] }, stats: machineStats(dir), log: d.out, ...(d.signal !== undefined ? { signal: d.signal } : {}), ...d.link });
  if (end.kind === 'refused') return fail(`${end.reason} The node stopped; it will not try again.`);
  d.out('Stopped.');
  return EXIT_OK;
}

async function enrol(given: string, code: string, dir: string, d: CliDeps): Promise<number> {
  const fail = (line: string): number => {
    d.err(line);
    return EXIT_FAILED;
  };
  // 1. the URL and the code, before anything is made or sent
  let fleet: URL;
  try {
    fleet = new URL(given);
  } catch {
    return fail(`"${given}" is not a URL. Give Fleet's address, for example http://fleet.example:7433.`);
  }
  if (fleet.protocol !== 'http:' && fleet.protocol !== 'https:') return fail(`Fleet's address must start with http:// or https://; it starts with ${fleet.protocol}//.`);
  const at = code.lastIndexOf('.');
  const fingerprint = code.slice(at + 1);
  if (at <= 0 || !/^[A-Za-z0-9_-]+$/u.test(code.slice(0, at)) || !/^[0-9a-f]{64}$/u.test(fingerprint)) return fail('The enrolment code is not in the form Fleet gives (<secret>.<fingerprint>). Copy it again from Fleet.');

  // 2. this machine's key
  let identity: SigningKey;
  try {
    identity = await loadIdentity(dir);
  } catch (e) {
    if (e instanceof IdentityFault) return fail(e.message);
    return fail(`This machine's key cannot be made or read in ${dir}: ${e instanceof Error ? e.message : String(e)}`);
  }

  // 3. enrol with Fleet
  const nonce = newNonce();
  const base = fleet.href.replace(/\/+$/u, '');
  let res: Response;
  try {
    res = await d.fetch(`${base}/v1/enrol`, { method: 'POST', headers: { 'content-type': 'application/json', [CONTRACT_HEADER]: FLEET_API_CONTRACT }, body: JSON.stringify({ code, publicKey: identity.publicKeyPem, nonce }) });
  } catch (e) {
    return fail(`Could not reach Fleet at ${base}: ${e instanceof Error ? e.message : String(e)}`);
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return fail(`Fleet at ${base} answered ${String(res.status)} with something that is not JSON. Check the address.`);
  }
  if (res.status !== 200) {
    const r = Refusal.safeParse(json);
    return fail(`Fleet refused the enrolment (${String(res.status)}): ${r.success ? r.data.message : 'no reason given'}`);
  }
  const answer = readCommand(FleetEnrolAnswer, json);
  if (!answer.ok) return fail(`Fleet's answer is not one this node understands: ${answer.error.message}`);

  // 4. pin Fleet only when its key is the one the code names and it signed this enrolment's nonce
  let fleetId: string;
  try {
    fleetId = machineIdOf(answer.value.fleetPublicKey);
  } catch (e) {
    if (!(e instanceof KeyFault)) throw e;
    return fail(`Fleet's key is not one FlowBench uses: ${e.message}`);
  }
  if (fleetId !== fingerprint) return fail("Fleet's key does not match the fingerprint in the code: this is not the Fleet that made the code. Nothing was saved.");
  if (!verifyChallenge(answer.value.fleetPublicKey, signedText({ role: 'fleet', nonce }), answer.value.fleetSignature)) return fail('Fleet did not sign this enrolment with its key. Nothing was saved.');
  if (answer.value.machine !== identity.id) return fail(`Fleet enrolled machine ${answer.value.machine}, but this machine is ${identity.id}. Nothing was saved.`);

  await savePin(dir, { url: base, fingerprint, fleetPublicKey: answer.value.fleetPublicKey, machine: identity.id });
  d.out(`Enrolled as machine ${identity.id}.`);
  d.out(`Fleet at ${base} is pinned by its key's fingerprint ${fingerprint}.`);
  return EXIT_OK;
}
