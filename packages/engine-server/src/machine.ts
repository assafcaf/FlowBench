/**
 * The machine's setup and its readiness (ADR-0046). The engine is the only process that starts
 * agents and holds their secrets, so it keeps what this machine runs in its own store
 * (`setup.db`): the agent per harness and the secret values tool servers read as `${NAME}`. The
 * environment seeds it (`FLOWBENCH_ENGINE_AGENT(S)`, the engine's variables) and stays valid: a
 * harness or a secret the store does not hold is read from there. Secret values are written and
 * never read back over the API (ADR-0023).
 *
 * `readiness` answers one question for every screen and for admit: per harness, whether its
 * program is here, what it said in ACP `initialize`, and whether it is signed in (a fact or
 * `unknown`); per secret asked, present or not; per program asked, found or not.
 */
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { type Capacity, KeptPick, KeptValue, needKey, SetupHarness, TOKEN_SHAPES, tokenReach, usesRepository, type HarnessReadiness, type MachineReadiness, type PlanServer, type ProgramReadiness, type ReadinessAsk, type SecretReadiness, type ServerFacts, type SetupView, type ToolServerCheck } from '@flowbench/contracts';
import { join } from 'node:path';
import { AgentCommand, SignIns, agentEnv, agentsByHarness, asPlanServer, checkServer, envRefsOf, fillEnv, fillParams, findProgram, harnessOf, probeHarness, serverFacts, specOf, spawnAgent, ToolChecks, type AgentCommands, type MachineSetup, type Probed, type ServerDefs, type ToolCheck, type ToolServerSpec, type KeptToken, type SignInEvent, type SignInStore } from '@flowbench/agent-acp';
import type { EngineConfig } from './config.js';
import { availableMb, derivedSlots, machineSize, MachineRoom, MEMORY_FLOOR_MB, type MachineSize } from './room.js';

const SCHEMA_VERSION = '1';

/** P17-1's one-time fix: the picks and setting values of runs started before the engine kept them. */
export const SEED_PICKS = 'seed-picks';

/** What a run's first line holds that a pick is read from. */
const Started = z.looseObject({
  project: z.string().min(1),
  place: z.looseObject({ repo: z.string().min(1) }),
  bindings: z.array(z.looseObject({ capability: z.string().min(1), plugin: z.string().min(1).optional() })),
  params: z.record(z.string(), z.string()),
  secrets: z.record(z.string(), z.string()).optional(),
  plan: z.unknown().optional(),
});

/** What a plan holds that says which params are secret: each step's brief params (only agent steps have a brief). */
const PlanParams = z.looseObject({ workflows: z.record(z.string(), z.looseObject({ steps: z.record(z.string(), z.looseObject({ brief: z.looseObject({ params: z.array(z.looseObject({ name: z.string(), secret: z.boolean().optional() })) }).optional() })) })) });

/** A kept token as the store holds it (agent-acp `KeptToken`). */
const StoredToken = z.strictObject({ url: z.string(), issuer: z.string(), redirectUri: z.string(), access: z.string(), refresh: z.string().exactOptional(), expiresAt: z.number().exactOptional(), lapsed: z.boolean().exactOptional() });

/** A value that names a `${NAME}` slot: a secret's place, never a setting's own value. */
const NAMES_SECRET = /\$\{[A-Za-z_][A-Za-z0-9_]*(:-[^}]*)?\}/;

/**
 * A start's params the Run dialog could offer again (`KeptValue`), and, by name only, the ones
 * not kept because they are or name a secret: a param the plan marks secret or the start gives as
 * a secret (`secret`), a value naming a `${NAME}` slot, or a value shaped like a credential
 * (`TOKEN_SHAPES`). A value that is not one line of at most 1000 characters is not kept either.
 */
export function keptValues(params: Readonly<Record<string, string>>, secret: ReadonlySet<string>): { values: KeptValue[]; secrets: string[] } {
  const values: KeptValue[] = [];
  const secrets: string[] = [];
  for (const [name, value] of Object.entries(params)) {
    if (secret.has(name) || NAMES_SECRET.test(value) || TOKEN_SHAPES.some((t) => t.pattern.test(value))) {
      secrets.push(name);
      continue;
    }
    const v = KeptValue.safeParse({ name, value });
    if (v.success) values.push(v.data);
  }
  return { values, secrets };
}

/**
 * The names a start holds as secrets: the params its plan's agent steps mark secret, and the ones
 * it gives as secrets. A plan this cannot read marks none; the value checks of `keptValues` still hold.
 */
export function secretNames(plan: unknown, secrets: Readonly<Record<string, string>> = {}): Set<string> {
  const out = new Set(Object.keys(secrets));
  const p = PlanParams.safeParse(plan);
  if (p.success) for (const w of Object.values(p.data.workflows)) for (const st of Object.values(w.steps)) for (const x of st.brief?.params ?? []) if (x.secret === true) out.add(x.name);
  return out;
}

/** The store of what this machine is set up with: one row per harness, one per secret. */
export class SetupStore implements SignInStore {
  private readonly db: Database.Database;

  constructor(path: string, posix: boolean) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    try {
      this.db.pragma('journal_mode = WAL');
      this.db.pragma('synchronous = FULL');
      // one transaction: one sync to disk, not one per statement (each would wait on the disk, slow on Windows)
      this.db.transaction(() => this.db.exec(`
        CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
        INSERT OR IGNORE INTO meta (k, v) VALUES ('schema', '${SCHEMA_VERSION}');
        CREATE TABLE IF NOT EXISTS harnesses (harness TEXT PRIMARY KEY, def TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS picks (project TEXT NOT NULL, repo TEXT NOT NULL, capability TEXT NOT NULL, plugin TEXT NOT NULL, PRIMARY KEY (project, repo, capability));
        CREATE TABLE IF NOT EXISTS oauth_clients (issuer TEXT NOT NULL, redirect TEXT NOT NULL, client TEXT NOT NULL, PRIMARY KEY (issuer, redirect));
        CREATE TABLE IF NOT EXISTS oauth_tokens (url TEXT PRIMARY KEY, token TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS kept_values (project TEXT NOT NULL, repo TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (project, repo, name));
      `))();
      const v = (this.db.prepare("SELECT v FROM meta WHERE k = 'schema'").get() as { v: string } | undefined)?.v;
      if (v !== SCHEMA_VERSION) throw new Error(`The setup store ${path} has schema ${String(v)}; this engine reads schema ${SCHEMA_VERSION}.`);
      // the secrets' values live here: only the engine's own user reads the file (ADR-0023)
      if (posix && path !== ':memory:') for (const f of [path, `${path}-wal`, `${path}-shm`]) chmodQuiet(f);
    } catch (e) {
      this.db.close();
      throw e;
    }
  }

  harnesses(): Map<string, SetupHarness> {
    const rows = this.db.prepare('SELECT harness, def FROM harnesses ORDER BY harness').all() as Array<{ harness: string; def: string }>;
    return new Map(rows.map((r) => [r.harness, SetupHarness.parse(JSON.parse(r.def))]));
  }

  putHarness(harness: string, def: SetupHarness): void {
    this.db.prepare('INSERT INTO harnesses (harness, def) VALUES (?, ?) ON CONFLICT(harness) DO UPDATE SET def = excluded.def').run(harness, JSON.stringify(def));
  }

  removeHarness(harness: string): boolean {
    return this.db.prepare('DELETE FROM harnesses WHERE harness = ?').run(harness).changes > 0;
  }

  secret(name: string): string | undefined {
    return (this.db.prepare('SELECT value FROM secrets WHERE name = ?').get(name) as { value: string } | undefined)?.value;
  }

  secretNames(): string[] {
    return (this.db.prepare('SELECT name FROM secrets ORDER BY name').all() as Array<{ name: string }>).map((r) => r.name);
  }

  putSecret(name: string, value: string): void {
    this.db.prepare('INSERT INTO secrets (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value').run(name, value);
  }

  removeSecret(name: string): boolean {
    return this.db.prepare('DELETE FROM secrets WHERE name = ?').run(name).changes > 0;
  }

  /** (P17-1) The plugin picked for each need of `project` on the repository `repo`, by capability. */
  picks(project: string, repo: string): KeptPick[] {
    return z.array(KeptPick).parse(this.db.prepare('SELECT capability, plugin FROM picks WHERE project = ? AND repo = ? ORDER BY capability').all(project, repo));
  }

  /** ADR-0061: the steps at once the person set on this machine, or undefined (the derived number). */
  slots(): number | undefined {
    const v = (this.db.prepare("SELECT v FROM meta WHERE k = 'setting:slots'").get() as { v: string } | undefined)?.v;
    const n = v === undefined ? NaN : Number(v);
    return Number.isInteger(n) && n >= 1 ? n : undefined;
  }

  putSlots(n: number | undefined): void {
    if (n === undefined) this.db.prepare("DELETE FROM meta WHERE k = 'setting:slots'").run();
    else this.db.prepare("INSERT INTO meta (k, v) VALUES ('setting:slots', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(String(n));
  }

  /** Whether the one-time fix `fix` was done on this store. */
  fixDone(fix: string): boolean {
    return this.db.prepare('SELECT 1 FROM meta WHERE k = ?').get(`fix:${fix}`) !== undefined;
  }

  /** Records the one-time fix `fix` as done, with what it did. */
  markFixDone(fix: string, record: string): void {
    this.db.prepare('INSERT OR IGNORE INTO meta (k, v) VALUES (?, ?)').run(`fix:${fix}`, record);
  }

  /** Keeps each pick, replacing the one kept for the same need; a need not picked now keeps its earlier pick. */
  putPicks(project: string, repo: string, picks: readonly KeptPick[]): void {
    const put = this.db.prepare('INSERT INTO picks (project, repo, capability, plugin) VALUES (?, ?, ?, ?) ON CONFLICT(project, repo, capability) DO UPDATE SET plugin = excluded.plugin');
    this.db.transaction(() => {
      for (const p of picks) put.run(project, repo, p.capability, p.plugin);
    })();
  }

  /** (P17-1) Each repository setting's value at `project`'s last start on the repository `repo`, by name. */
  values(project: string, repo: string): KeptValue[] {
    return z.array(KeptValue).parse(this.db.prepare('SELECT name, value FROM kept_values WHERE project = ? AND repo = ? ORDER BY name').all(project, repo));
  }

  /** Keeps each value, replacing the one kept under the same name; a setting not given now keeps its earlier value. */
  putValues(project: string, repo: string, values: readonly KeptValue[]): void {
    const put = this.db.prepare('INSERT INTO kept_values (project, repo, name, value) VALUES (?, ?, ?, ?) ON CONFLICT(project, repo, name) DO UPDATE SET value = excluded.value');
    this.db.transaction(() => {
      for (const v of values) put.run(project, repo, v.name, v.value);
    })();
  }

  /** (ADR-0057) The OAuth client registered with `issuer` for `redirectUri`, as registered (JSON). */
  client(issuer: string, redirectUri: string): string | undefined {
    return z.object({ client: z.string() }).optional().parse(this.db.prepare('SELECT client FROM oauth_clients WHERE issuer = ? AND redirect = ?').get(issuer, redirectUri))?.client;
  }

  putClient(issuer: string, redirectUri: string, client: string): void {
    this.db.prepare('INSERT INTO oauth_clients (issuer, redirect, client) VALUES (?, ?, ?) ON CONFLICT(issuer, redirect) DO UPDATE SET client = excluded.client').run(issuer, redirectUri, client);
  }

  /** (ADR-0057) The token kept for a server's address: a secret, kept as secrets are (0600 store), never read back out of the engine. */
  token(url: string): KeptToken | undefined {
    const row = z.object({ token: z.string() }).optional().parse(this.db.prepare('SELECT token FROM oauth_tokens WHERE url = ?').get(url));
    if (row === undefined) return undefined;
    const t = StoredToken.safeParse(JSON.parse(row.token));
    return t.success ? t.data : undefined;
  }

  putToken(t: KeptToken): void {
    this.db.prepare('INSERT INTO oauth_tokens (url, token) VALUES (?, ?) ON CONFLICT(url) DO UPDATE SET token = excluded.token').run(t.url, JSON.stringify(t));
  }

  forgetToken(url: string): boolean {
    return this.db.prepare('DELETE FROM oauth_tokens WHERE url = ?').run(url).changes > 0;
  }

  close(): void {
    this.db.close();
  }
}

function chmodQuiet(f: string): void {
  try {
    chmodSync(f, 0o600);
  } catch (e) {
    // the -wal and -shm files exist only while the database is open in WAL mode
    if (!(e instanceof Error && 'code' in e && e.code === 'ENOENT')) throw e;
  }
}

export interface MachineOptions {
  /** The environment's default agent and the others (ADR-0043): the seed. */
  agent: AgentCommand;
  agents: AgentCommands;
  /** The engine's environment: the seed for secret values. */
  env: Readonly<Record<string, string | undefined>>;
  store: SetupStore;
  /** The tool servers this machine defines (FLOWBENCH_ENGINE_SERVERS), as facts. */
  servers: readonly ServerFacts[];
  /** The same servers as defined: one asked about by name is checked as the machine defines it (ADR-0047). */
  defs?: ServerDefs;
  /** The tool-server checks (P7-3), kept and shared; the runner asks the same before a turn. */
  tools: ToolChecks;
  /** Checks one harness's agent now (agent-acp `probeHarness`), started in `cwd`; `signal` ends it at once. */
  probe: (harness: string, cmd: AgentCommand, cwd: string, signal: AbortSignal) => Promise<Probed>;
  /** Whether a program is on this machine. */
  programFound: (command: string) => Promise<boolean>;
  /** An empty folder of its own the checks start agents in. */
  cwd: string;
  now: () => string;
  /** ADR-0061: the machine's size as the engine sees it, the memory available now, and the floor under which a step waits. */
  size?: () => MachineSize;
  available?: () => number;
  memoryFloorMb?: number;
  /** (ADR-0057) What happened to an OAuth sign-in, for the engine's log; never a token. */
  signInEvent?: (e: SignInEvent) => void;
  /** (ADR-0057) How the engine reaches authorization servers (tests answer them). */
  fetchFn?: ConstructorParameters<typeof SignIns>[0]['fetchFn'];
  /** (ADR-0057) The clock of sign-ins, in ms (tests fix it). */
  nowMs?: () => number;
  /** (ADR-0057) The `state` of a new sign-in (tests fix it). */
  signInState?: () => string;
}

/** The machine as the engine knows it: its setup (the runner reads it each turn) and its readiness. */
export class Machine implements MachineSetup {
  private readonly checked = new Map<string, HarnessReadiness>();
  private readonly checking = new Map<string, Promise<HarnessReadiness>>();
  private storeClosed = false;
  /** Readiness answers in flight, each settled either way: `stop` waits for them. */
  private readonly answering = new Set<Promise<void>>();
  /** Aborted by `close`: ends the checks in flight. */
  private readonly stopping = new AbortController();

  /** ADR-0061: the room every run on this engine shares for its turns and scripts. */
  readonly room: MachineRoom;

  /** (ADR-0057) The OAuth sign-ins of remote tool servers, kept in the setup store. */
  private readonly signIns: SignIns;

  constructor(private readonly o: MachineOptions) {
    const fetchFn = o.fetchFn;
    const state = o.signInState;
    this.signIns = new SignIns({ store: o.store, now: o.nowMs ?? (() => Date.now()), event: o.signInEvent ?? (() => undefined), ...(fetchFn !== undefined ? { fetchFn } : {}), ...(state !== undefined ? { state } : {}) });
    this.room = new MachineRoom({ slots: () => this.capacity().slots, floorMb: this.floorMb(), available: () => (this.o.available ?? availableMb)() });
  }

  /** ADR-0061: the steps at once in force, where it comes from, and the room's load now. */
  capacity(): Capacity {
    const size = (this.o.size ?? machineSize)();
    const derived = derivedSlots(size);
    const set = this.o.store.slots();
    return { slots: set ?? derived, from: set !== undefined ? 'setup' : 'derived', derived: { slots: derived, cores: size.cores, memoryMb: size.memoryMb }, memoryFloorMb: this.floorMb(), availableMb: (this.o.available ?? availableMb)(), ...this.room.load() };
  }

  /** ADR-0061: the person's steps at once, or null to go back to the derived number; waiting steps look again at once. */
  setSlots(n: number | null): void {
    this.o.store.putSlots(n ?? undefined);
    this.room.changed();
  }

  private floorMb(): number {
    return this.o.memoryFloorMb ?? MEMORY_FLOOR_MB;
  }

  /** (ADR-0057) The definition a server is used with: the machine's own by name, else the one asked about. */
  private defOf(server: string, def: PlanServer): PlanServer {
    const own = this.o.defs?.[server];
    return own !== undefined ? asPlanServer(own) : def;
  }

  /** (ADR-0057) Starts a sign-in to `server`; answers the address the person opens. */
  startSignIn(server: string, def: PlanServer, redirectUri: string): Promise<string> {
    return this.signIns.start(server, this.defOf(server, def), redirectUri);
  }

  /** (ADR-0057) Finishes a sign-in from the browser's return. */
  finishSignIn(r: { state: string; code?: string | undefined; iss?: string | undefined; error?: string | undefined }): Promise<{ server: string; url: string }> {
    return this.signIns.finish(r);
  }

  /** (ADR-0057) Forgets the sign-in kept for a server's address. */
  forgetSignIn(url: string): boolean {
    return this.signIns.forget(url);
  }

  /** (ADR-0057) A server as a step is given it, with the engine's token for its address where it has one. */
  signedIn(spec: ToolServerSpec): Promise<ToolServerSpec> {
    return this.signIns.withToken(spec);
  }

  /** The agents by harness, the default first: the environment's, each replaced or joined by the store's. */
  agents(): ReadonlyMap<string, AgentCommand> {
    const seed = agentsByHarness(this.o.agent, this.o.agents);
    const out = new Map<string, AgentCommand>();
    const stored = this.o.store.harnesses();
    for (const [h, a] of seed) out.set(h, a);
    for (const [h, def] of stored) out.set(h, this.command(h, def, seed.get(h)));
    return out;
  }

  private command(harness: string, def: SetupHarness, seed: AgentCommand | undefined): AgentCommand {
    // what the store does not say (session meta, options) is the seed's for the same harness
    return AgentCommand.parse({ ...(seed ?? {}), command: def.command, args: def.args, env: def.env, target: harness, ...(def.readiness !== undefined ? { readiness: def.readiness } : seed?.readiness !== undefined ? { readiness: seed.readiness } : {}), ...(def.toolServers !== undefined ? { toolServers: def.toolServers } : seed?.toolServers !== undefined ? { toolServers: seed.toolServers } : {}), ...(def.folderSlots !== undefined ? { folderSlots: def.folderSlots } : seed?.folderSlots !== undefined ? { folderSlots: seed.folderSlots } : {}) });
  }

  /** A secret value: the store's, else the environment's; an empty value is none. */
  value(name: string): string | undefined {
    const v = this.o.store.secret(name) ?? this.o.env[name];
    return v === undefined || v === '' ? undefined : v;
  }

  /** What the machine is set up with, without a secret's value. */
  view(): SetupView {
    const stored = this.o.store.harnesses();
    const harnesses = [...this.agents()].map(([harness, a]) => ({ harness, command: a.command, args: a.args, ...(a.readiness !== undefined ? { readiness: a.readiness } : {}), ...(a.toolServers !== undefined ? { toolServers: a.toolServers } : {}), ...(a.folderSlots !== undefined ? { folderSlots: a.folderSlots } : {}), from: stored.has(harness) ? ('setup' as const) : ('environment' as const) }));
    return { harnesses, secrets: this.o.store.secretNames().map((name) => ({ name, from: 'setup' as const })), capacity: this.capacity() };
  }

  putHarness(harness: string, def: SetupHarness): void {
    this.o.store.putHarness(harness, def);
    this.checked.delete(harness);
  }

  /** Back to what the environment says (or no agent, when it says none). */
  removeHarness(harness: string): boolean {
    this.checked.delete(harness);
    return this.o.store.removeHarness(harness);
  }

  putSecret(name: string, value: string): void {
    this.o.store.putSecret(name, value);
  }

  removeSecret(name: string): boolean {
    return this.o.store.removeSecret(name);
  }

  /** (P17-1) The plugins the person picked for `project`'s needs on `repo`, at its last start there. */
  picks(project: string, repo: string): KeptPick[] {
    return this.o.store.picks(project, repo);
  }

  /** (P17-1) Keeps the plugin of each binding that names one: the person's pick, offered again at the next start. */
  keepPicks(project: string, repo: string, bindings: readonly { capability: string; plugin?: string | undefined }[]): void {
    this.o.store.putPicks(project, repo, bindings.flatMap((b) => (b.plugin === undefined ? [] : [{ capability: b.capability, plugin: b.plugin }])));
  }

  /** (P17-1) Each repository setting's value at `project`'s last start on `repo`. */
  values(project: string, repo: string): KeptValue[] {
    return this.o.store.values(project, repo);
  }

  /**
   * (P17-1) Keeps each of a start's repository settings (its params) that the Run dialog could
   * offer again: one line, at most 1000 characters, not empty, and never a secret (`keptValues`).
   * An empty one keeps the earlier value. Answers the names it did not keep as secrets.
   */
  keepValues(project: string, repo: string, params: Readonly<Record<string, string>>, secret: ReadonlySet<string>): string[] {
    const { values, secrets } = keptValues(params, secret);
    this.o.store.putValues(project, repo, values);
    return secrets;
  }

  /**
   * (P17-1) Once per store: the picks and setting values of starts made before the engine kept
   * them, read from the runs that used them (each run's `RunStarted`, oldest first, so the newest
   * start's stays). A binding names its plugin from now on; an older one is read from the run's
   * `use_<need>` setting. Answers how many picks and values it kept.
   */
  async seedPicks(starts: () => Promise<unknown[]>): Promise<{ picks: number; values: number }> {
    const s = this.o.store;
    const kept = { picks: 0, values: 0 };
    if (s.fixDone(SEED_PICKS)) return kept;
    for (const raw of await starts()) {
      const r = Started.safeParse(raw);
      if (!r.success) continue; // not a start the engine can read a pick from: nothing to carry
      const { project, place, bindings, params, plan, secrets } = r.data;
      const picks = bindings.flatMap((b) => {
        const plugin = (b.plugin ?? params[needKey(b.capability)] ?? '').trim();
        return plugin === '' ? [] : [{ capability: b.capability, plugin }];
      });
      const { values } = keptValues(params, secretNames(plan, secrets));
      s.putPicks(project, place.repo, picks);
      s.putValues(project, place.repo, values);
      kept.picks += picks.length;
      kept.values += values.length;
    }
    s.markFixDone(SEED_PICKS, JSON.stringify(kept));
    return kept;
  }

  /** Whether `close` (or `stop`) ran. */
  closed(): boolean {
    return this.stopping.signal.aborted;
  }

  /**
   * Ends every check in flight and waits until their agent processes have exited and every
   * readiness answer that asked them is done (each bounded by
   * the connection's own exit wait, never a check's deadline), then closes the store. On Windows a
   * process holds its working folder (`readiness/`) until it exits, so the engine's data folder can
   * be removed or reused only after this.
   */
  async stop(): Promise<void> {
    const inFlight = [...this.checking.values(), ...this.answering];
    this.stopping.abort();
    await Promise.allSettled(inFlight);
    this.close();
  }

  /** Ends every check in flight (its agent process with it) without waiting, then closes the store. */
  close(): void {
    this.stopping.abort();
    this.room.close();
    if (this.storeClosed) return;
    this.storeClosed = true;
    this.o.store.close();
  }

  /** One harness checked now; checks asked at once share one. */
  private async probe(harness: string, cmd: AgentCommand): Promise<HarnessReadiness> {
    const running = this.checking.get(harness);
    if (running !== undefined) return running;
    const from = this.o.store.harnesses().has(harness) ? ('setup' as const) : ('environment' as const);
    const p = this.o
      .probe(harness, cmd, this.o.cwd, this.stopping.signal)
      .then((r): HarnessReadiness => ({ ...r, from, checkedAt: this.o.now() }))
      .finally(() => this.checking.delete(harness));
    this.checking.set(harness, p);
    const r = await p;
    this.checked.set(harness, r);
    return r;
  }

  /**
   * The machine's readiness. Every harness is answered from its last check, unless `fresh` or
   * named in `harnesses` (checked now) or never checked; the secrets and programs asked, those of
   * the machine's own servers, and the secrets the store holds, are answered now. `stop` waits for
   * every readiness answer in flight.
   */
  readiness(ask: Partial<ReadinessAsk> = {}): Promise<MachineReadiness> {
    if (this.stopping.signal.aborted) return Promise.reject(new Error('The engine is stopping.'));
    const p = this.readinessNow(ask);
    const tracked = p.then(
      () => undefined,
      () => undefined,
    );
    this.answering.add(tracked);
    void tracked.then(() => this.answering.delete(tracked));
    return p;
  }

  private async readinessNow(ask: Partial<ReadinessAsk>): Promise<MachineReadiness> {
    mkdirSync(this.o.cwd, { recursive: true });
    const harnesses = await Promise.all(
      [...this.agents()].map(([h, a]) => {
        const kept = this.checked.get(h);
        const again = ask.fresh === true || (ask.harnesses?.includes(h) ?? false) || kept === undefined || kept.command !== a.command;
        return again ? this.probe(h, a) : Promise.resolve(kept);
      }),
    );
    // the machine's own servers' secrets and programs are always answered: it runs them as it defines them
    const names = [...new Set([...(ask.secrets ?? []), ...this.o.servers.flatMap((x) => x.secrets), ...this.o.store.secretNames()])];
    const secrets: SecretReadiness[] = names.map((name) => {
      const inStore = this.o.store.secret(name) !== undefined;
      const value = this.value(name);
      if (value === undefined) return { name, present: false };
      // ADR-0047 amendment 1: what the value's shape says it reaches, never the value
      const reach = tokenReach(value);
      return { name, present: true, from: inStore ? ('setup' as const) : ('environment' as const), ...(reach !== undefined ? { reach } : {}) };
    });
    const programs: ProgramReadiness[] = await Promise.all([...new Set([...(ask.programs ?? []), ...this.o.servers.flatMap((x) => (x.program === undefined ? [] : [x.program]))])].map(async (command) => ({ command, found: await this.o.programFound(command) })));
    const toolChecks = ask.tools === undefined ? undefined : await Promise.all(ask.tools.servers.map((x) => this.toolCheck(x.server, x.def, ask.tools?.check ?? 'kept')));
    return { harnesses, secrets, programs, servers: [...this.o.servers], ...(toolChecks !== undefined ? { toolChecks } : {}), checkedAt: this.o.now() };
  }

  /**
   * One tool server, as it would be given to a step (P7-3): the machine's own definition by name,
   * else the one asked about, filled with the machine's values and the checks' folder as the step's.
   * A server that reads a run's own secret (`{param:…}`) or a value the machine lacks is not checked
   * here: the step that needs it is (the runner), and the missing value is its own gap (M5).
   */
  private async toolCheck(server: string, def: PlanServer, check: 'kept' | 'due' | 'now'): Promise<ToolServerCheck> {
    const tools = this.o.tools;
    const used = this.defOf(server, def);
    // ADR-0047 amendment 1: a server limited to a run's repository has no repository until a run gives it one
    if (usesRepository(used)) return { server, state: 'unchecked', reason: "it is limited to each run's repository, so the step that needs it checks it" };
    let spec: ToolServerSpec;
    try {
      spec = specOf(server, used, (v) => fillParams(fillEnv(v, (n) => this.value(n), server, { cwd: this.o.cwd, slots: this.folderSlots() }), new Map(), true));
    } catch (e) {
      return { server, state: 'unchecked', reason: `it is checked before the step that needs it: ${e instanceof Error ? e.message : String(e)}` };
    }
    // ADR-0057: checked as a step is given it, with the engine's token where it has one
    spec = await this.signIns.withToken(spec);
    const kept = check === 'kept' ? tools.keptFor(spec) : await tools.check(spec, check === 'now');
    const signIn = this.signIns.view(used, kept?.state === 'needs-sign-in');
    const view: ToolServerCheck = kept === undefined ? { server, state: 'unchecked', reason: 'not checked yet: press Check' } : checkView(server, kept);
    return signIn === undefined ? view : { ...view, signIn };
  }

  /** Whether a server, as a step is given it, can serve: the runner's check before a turn (P7-3). */
  checkTool(spec: ToolServerSpec): Promise<ToolCheck> {
    return this.o.tools.check(spec);
  }

  private folderSlots(): string[] {
    return [...new Set([...this.agents().values()].flatMap((a) => a.folderSlots ?? []))];
  }
}

/**
 * The machine of a real engine: its store in the data folder, its agents checked with real
 * processes (agent-acp `probeHarness`), its programs looked up on `PATH`.
 */
export function machineOf(cfg: Pick<EngineConfig, 'dataDir' | 'agent' | 'agents' | 'servers'> & Partial<Pick<EngineConfig, 'memoryFloorMb'>>, env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform, signInEvent?: (e: SignInEvent) => void): Machine {
  const found = async (command: string): Promise<boolean> => (await findProgram(command, env, platform)) !== undefined;
  return new Machine({
    agent: cfg.agent,
    agents: cfg.agents,
    env,
    store: new SetupStore(join(cfg.dataDir, 'setup.db'), platform !== 'win32'),
    servers: serverFacts(cfg.servers),
    defs: cfg.servers,
    tools: new ToolChecks({ check: checkServer, now: () => Date.now(), cwd: join(cfg.dataDir, 'readiness'), env: agentEnv(env, envRefsOf(cfg.servers)) }),
    probe: (harness, cmd, cwd, signal) => probeHarness({ env, servers: cfg.servers, installed: (a) => found(a.command) }, harness, cmd, spawnAgent, cwd, undefined, undefined, signal),
    programFound: found,
    cwd: join(cfg.dataDir, 'readiness'),
    now: () => new Date().toISOString(),
    ...(cfg.memoryFloorMb !== undefined ? { memoryFloorMb: cfg.memoryFloorMb } : {}),
    ...(signInEvent !== undefined ? { signInEvent } : {}),
  });
}

/** A kept check as readiness answers it. */
function checkView(server: string, c: ToolCheck): ToolServerCheck {
  return { server, state: c.state, ...(c.tools !== undefined ? { tools: c.tools } : {}), ...(c.reason !== undefined ? { reason: c.reason } : {}), checkedAt: new Date(c.at).toISOString() };
}

export { harnessOf, ToolChecks };
