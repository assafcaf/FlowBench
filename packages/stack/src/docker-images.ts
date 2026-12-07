/**
 * FlowBench's own Docker images on a machine (ADR-0039, docs/docker.md "Old images"). Every image the
 * Dockerfile builds carries one label, `IMAGE_LABEL`. A rebuild moves a tag such as
 * `flowbench/engine:local` to the new image and leaves the old one untagged ("dangling"); these
 * helpers remove exactly those: untagged, carrying FlowBench's label, and used by no container.
 * Tagged images, other projects' images, containers, volumes and the build cache are never touched.
 *
 * Pure: no process is started here. `docker-images-main.ts` runs the commands these build.
 */

/** The label every FlowBench image carries (the Dockerfile's `base` and `tools` stages set it). */
export const IMAGE_LABEL_KEY = 'io.flowbench.project';
export const IMAGE_LABEL_VALUE = 'flowbench';
export const IMAGE_LABEL = `${IMAGE_LABEL_KEY}=${IMAGE_LABEL_VALUE}`;

/** After a FlowBench container starts, wait this long for its siblings (compose recreates them one by one) before pruning once. */
export const PRUNE_SETTLE_MS = 15_000;

/** Removes FlowBench's untagged images that no container uses; `docker image prune` never removes a tagged one. */
export function pruneArgs(): readonly string[] {
  return ['image', 'prune', '--force', '--filter', `label=${IMAGE_LABEL}`];
}

/**
 * One line per FlowBench container that starts: compose recreates a service's container after it
 * rebuilds its image, so a start is when the image it replaced stops being used. Containers carry
 * their image's labels, so the filter names FlowBench's containers under any compose project name.
 */
export function eventsArgs(): readonly string[] {
  return ['events', '--format', '{{.Actor.Attributes.name}}', '--filter', 'type=container', '--filter', 'event=start', '--filter', `label=${IMAGE_LABEL}`];
}

/** The untagged images on the machine, one id per line (labelled or not). */
export function danglingArgs(): readonly string[] {
  return ['image', 'ls', '--quiet', '--no-trunc', '--filter', 'dangling=true'];
}

/** Each image's configuration as one JSON line, for `unlabelledFlowBench`. */
export function inspectArgs(ids: readonly string[]): readonly string[] {
  return ['image', 'inspect', '--format', '{{json .Id}} {{json .Config}}', ...ids];
}

/** The image ids in `docker image ls --quiet` output. */
export function idsOf(output: string): readonly string[] {
  return output.split(/\r?\n/u).map((l) => l.trim()).filter((l) => l.length > 0);
}

/**
 * Untagged images FlowBench built before its images were labelled: their configuration sets a
 * `FLOWBENCH_` variable (every target of the Dockerfile does, other projects' images do not) and
 * names no FlowBench label. `lines` is `inspectArgs` output. A line that is not what docker prints
 * is refused, never guessed at.
 */
export function unlabelledFlowBench(lines: string): readonly string[] {
  const found: string[] = [];
  for (const line of idsOf(lines)) {
    const space = line.indexOf(' ');
    if (space < 0) throw new Error(`docker image inspect printed a line with no configuration: ${line}`);
    const id: unknown = JSON.parse(line.slice(0, space));
    const config: unknown = JSON.parse(line.slice(space + 1));
    if (typeof id !== 'string') throw new Error(`docker image inspect printed an id that is not text: ${line}`);
    if (isFlowBenchConfig(config) && !hasLabel(config)) found.push(id);
  }
  return found;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFlowBenchConfig(config: unknown): boolean {
  if (!isRecord(config)) return false;
  const env = config['Env'];
  return Array.isArray(env) && env.some((e) => typeof e === 'string' && e.startsWith('FLOWBENCH_'));
}

function hasLabel(config: unknown): boolean {
  if (!isRecord(config)) return false;
  const labels = config['Labels'];
  return isRecord(labels) && labels[IMAGE_LABEL_KEY] === IMAGE_LABEL_VALUE;
}

/** What the command line asked for. */
export type Command =
  | { readonly kind: 'prune'; readonly unlabelled: boolean }
  | { readonly kind: 'up'; readonly compose: readonly string[] }
  | { readonly kind: 'dev'; readonly compose: readonly string[] }
  | { readonly kind: 'update'; readonly up: readonly string[]; readonly dev: readonly string[] };

export const USAGE = [
  'Usage:',
  '  docker-images prune [--unlabelled]   remove FlowBench\'s untagged images no container uses',
  '                                        (--unlabelled: also those built before images were labelled)',
  '  docker-images up [compose args]       docker compose up -d --build --wait, then prune',
  '  docker-images dev [compose args]      dev mode (compose.dev.yaml, up --build --watch), pruning after every rebuild;',
  '                                        it starts the stack again by itself when the setup changes',
  '  docker-images update                  git pull, then up (or, when dev mode runs, leaves it to it)',
].join('\n');

const upArgs = (rest: readonly string[]): readonly string[] => ['compose', 'up', '-d', '--build', '--wait', ...rest];
// always built (ADR-0055): the build cache makes an unchanged image cheap, and a changed one is never run stale
const devArgs = (rest: readonly string[]): readonly string[] => ['compose', '-f', 'compose.yaml', '-f', 'compose.dev.yaml', 'up', '--build', '--watch', ...rest];

/** Reads the command line; `undefined` when it is not one this tool knows (print `USAGE`). */
export function parseCommand(argv: readonly string[]): Command | undefined {
  const [verb, ...rest] = argv;
  if (verb === 'prune') {
    if (rest.length === 0) return { kind: 'prune', unlabelled: false };
    if (rest.length === 1 && rest[0] === '--unlabelled') return { kind: 'prune', unlabelled: true };
    return undefined;
  }
  if (verb === 'up') return { kind: 'up', compose: upArgs(rest) };
  if (verb === 'dev') return { kind: 'dev', compose: devArgs(rest) };
  if (verb === 'update' && rest.length === 0) return { kind: 'update', up: upArgs([]), dev: devArgs([]) };
  return undefined;
}

/** A timer the pruner can set and clear; the composition root passes `setTimeout`'s. */
export interface Timer<H> {
  set(run: () => void, ms: number): H;
  clear(handle: H): void;
}

/** Runs the prune at most once at a time, and once more if a start came while it ran. */
export interface Pruner {
  /** A FlowBench container started: prune `PRUNE_SETTLE_MS` after the first start not yet pruned for. */
  poke(): void;
  /** No prune is scheduled after this; one already running finishes. */
  stop(): void;
}

export function createPruner<H>(prune: () => Promise<void>, timer: Timer<H>, settleMs: number = PRUNE_SETTLE_MS): Pruner {
  let handle: H | undefined;
  let running = false;
  let again = false;
  let stopped = false;

  const fire = (): void => {
    handle = undefined;
    if (running) {
      again = true;
      return;
    }
    running = true;
    const after = (): void => {
      running = false;
      if (again && !stopped) {
        again = false;
        fire();
      }
    };
    // a failed prune is reported by `prune` itself; the next start tries again
    void prune().then(after, after);
  };

  return {
    poke(): void {
      // the first start sets the time; later ones join it, so a container that keeps restarting
      // cannot hold the prune off for ever
      if (stopped || handle !== undefined) return;
      handle = timer.set(fire, settleMs);
    },
    stop(): void {
      stopped = true;
      again = false;
      if (handle !== undefined) timer.clear(handle);
      handle = undefined;
    },
  };
}

/** The label compose puts on a container: the compose files it was started from, comma-separated. */
export const COMPOSE_FILES_LABEL = 'com.docker.compose.project.config_files';

/** The label an image carries: the commit it was built from (the Dockerfile's FLOWBENCH_COMMIT, ADR-0055). */
export const COMMIT_LABEL_KEY = 'io.flowbench.commit';

/** The deployment version compose.yaml sets up (its `x-deployment` anchor), or undefined when it names none. */
export function composeDeployment(composeYaml: string): number | undefined {
  const m = /^x-deployment:\s*&deployment\s*"?(\d+)"?\s*$/mu.exec(composeYaml);
  return m?.[1] === undefined ? undefined : Number(m[1]);
}

/** The containers of one compose project that run a FlowBench image, by id. */
export function runningArgs(project: string): readonly string[] {
  return ['ps', '--quiet', '--filter', `label=${IMAGE_LABEL}`, '--filter', `label=com.docker.compose.project=${project}`];
}

/** Each container's name, labels and environment as one line, for `runningOf`. */
export function runningInspectArgs(ids: readonly string[]): readonly string[] {
  return ['inspect', '--format', '{{json .Name}} {{json .Config.Labels}} {{json .Config.Env}}', ...ids];
}

/** A running FlowBench container: the commit its image was built from and the setup it was started with. */
export interface Running {
  readonly name: string;
  /** undefined: its image names no commit (built before ADR-0055, or with none given). */
  readonly commit: string | undefined;
  /** 0: started by a compose file from before deployments were versioned. */
  readonly deployment: number;
  /** Started in dev mode (its compose files include compose.dev.yaml). */
  readonly dev: boolean;
}

/** The containers in `runningInspectArgs` output. A line that is not what docker prints is refused. */
export function runningOf(lines: string): readonly Running[] {
  return idsOf(lines).map((line) => {
    const m = /^("(?:[^"\\]|\\.)*") (\{.*\}|null) (\[.*\]|null)$/u.exec(line);
    if (m === null) throw new Error(`docker inspect printed a line that is not a container: ${line}`);
    const name: unknown = JSON.parse(m[1] ?? '""');
    const labels: unknown = JSON.parse(m[2] ?? 'null');
    const env: unknown = JSON.parse(m[3] ?? 'null');
    const commit = isRecord(labels) && typeof labels[COMMIT_LABEL_KEY] === 'string' && labels[COMMIT_LABEL_KEY] !== 'unknown' ? labels[COMMIT_LABEL_KEY] : undefined;
    const set = Array.isArray(env) ? env.find((e): e is string => typeof e === 'string' && e.startsWith('FLOWBENCH_DEPLOYMENT=')) : undefined;
    const deployment = set === undefined ? 0 : Number(set.slice('FLOWBENCH_DEPLOYMENT='.length));
    const files = isRecord(labels) && typeof labels[COMPOSE_FILES_LABEL] === 'string' ? labels[COMPOSE_FILES_LABEL] : '';
    const dev = files.split(',').some((f) => /(?:^|[\\/])compose\.dev\.ya?ml$/u.test(f.trim()));
    return { name: typeof name === 'string' ? name.replace(/^\//u, '') : String(name), commit, deployment: Number.isInteger(deployment) ? deployment : 0, dev };
  });
}

const short = (commit: string): string => (/^[0-9a-f]{40}$/u.test(commit) ? commit.slice(0, 7) : commit);

/**
 * What to say before starting when FlowBench is already running from an older setup or older
 * images (ADR-0055): never silent. `commit` and `deployment` are this checkout's.
 */
export function staleNotes(running: readonly Running[], want: { readonly commit: string | undefined; readonly deployment: number | undefined }, dev: boolean): readonly string[] {
  const notes: string[] = [];
  const setups = [...new Set(running.map((r) => r.deployment))].filter((d) => want.deployment !== undefined && d !== want.deployment);
  if (setups.length > 0) {
    notes.push(`FlowBench is running with an older setup (deployment ${setups.join(', ')}; this checkout's is ${String(want.deployment)}): starting it again with this checkout's.`);
    if (dev) notes.push('If an older docker:dev (or docker compose up --watch) is still running in another window, stop it: it keeps the old setup.');
  }
  const builds = [...new Set(running.map((r) => r.commit ?? 'an unnamed commit'))].filter((c) => want.commit !== undefined && c !== want.commit);
  if (builds.length > 0) notes.push(`The running images were built from ${builds.map(short).join(', ')}; this checkout is ${short(want.commit ?? '')}: rebuilding them.`);
  return notes;
}

/* ─────────── the setup docker:dev keeps (ADR-0055 item 5) ─────────── */

/** Where the files of the setup live, relative to the checkout: what `docker:dev` watches. */
export const SETUP_DIRS = ['.', 'docker', 'packages/service-node/src'] as const;

/**
 * What the images are built from beyond the synced sources. docker:dev rebuilds them itself (not
 * compose watch's `rebuild`, which keeps the commit compose started with), so each rebuild is
 * labelled with the checkout's commit at that rebuild (QA P8-5).
 */
export const IMAGE_SOURCES = ['package.json', 'package-lock.json', 'Dockerfile', 'docker/entrypoint.sh', 'docker/build.mjs', 'docker/graph.mjs', 'docker/dev-run.mjs'] as const;

/**
 * Whether a file is part of the setup the stack was started with: a change to it takes effect only
 * when the stack starts again. The compose files, the person's .env, the tool servers' env file,
 * the code's deployment version and the images' sources.
 */
export function isSetupFile(rel: string): boolean {
  const path = rel.split('\\').join('/').replace(/^\.\//u, '');
  return /^compose(?:\.[A-Za-z0-9_-]+)*\.ya?ml$/u.test(path) || path === '.env' || path === 'docker/tools.env' || path === DEPLOYMENT_SOURCE || (IMAGE_SOURCES as readonly string[]).includes(path);
}

/** The file that holds the code's `DEPLOYMENT_VERSION`. */
export const DEPLOYMENT_SOURCE = 'packages/service-node/src/deployment.ts';

/** A setup as compared: each file's text (line ends as \n), and of the deployment source only its version. */
export function setupOf(files: Readonly<Record<string, string | undefined>>): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [path, text] of Object.entries(files)) {
    if (!isSetupFile(path)) continue;
    if (text === undefined) out[path] = '';
    else if (path === DEPLOYMENT_SOURCE) out[path] = /export const DEPLOYMENT_VERSION = (\d+);/u.exec(text)?.[1] ?? '';
    else out[path] = text.replace(/\r\n/gu, '\n');
  }
  return out;
}

/** The files whose setup changed between two readings, sorted: a file that came or went counts. */
export function setupChanges(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): readonly string[] {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...names].filter((n) => (before[n] ?? '') !== (after[n] ?? '')).sort();
}

/** What `docker:dev` says when it starts the stack again. */
export function restartNote(changed: readonly string[], commit?: string): string {
  const at = commit === undefined ? 'this checkout' : `this checkout (${commit.slice(0, 7)})`;
  const builds = changed.some((c) => (IMAGE_SOURCES as readonly string[]).includes(c));
  return `the setup changed (${changed.join(', ')}): ${builds ? 'building the images again and ' : ''}starting FlowBench again from ${at}. Steps that are running finish first; runs waiting on a person go on once it is up.`;
}

/**
 * Asks the engine, inside its container, for its own /readyz: `working` is the steps it has work in
 * flight for, which a restart would halt (ADR-0055 item 5). The engine port is not published, so
 * the question goes through `docker compose exec`.
 */
export function workingArgs(compose: readonly string[]): readonly string[] {
  const files = compose.flatMap((a, i) => (a === '-f' && compose[i + 1] !== undefined ? ['-f', compose[i + 1] as string] : []));
  const ask = "fetch('http://127.0.0.1:'+(process.env.FLOWBENCH_ENGINE_PORT||7431)+'/readyz').then(r=>r.text()).then(t=>process.stdout.write(t),()=>process.exit(1))";
  return ['compose', ...files, 'exec', '-T', 'engine', 'node', '-e', ask];
}

/** The engine's `working` from its /readyz answer; undefined when it gave none (not up, or from before the count). */
export function workingOf(out: string): number | undefined {
  try {
    const w = (JSON.parse(out) as { working?: unknown }).working;
    return typeof w === 'number' && Number.isInteger(w) && w >= 0 ? w : undefined;
  } catch {
    return undefined;
  }
}

/** How often docker:dev asks again while steps are running. */
export const WORKING_POLL_MS = 3000;

/** What docker:dev says while a setup change waits for running steps. */
export function waitNote(n: number): string {
  return `waiting for ${String(n)} running ${n === 1 ? 'step' : 'steps'} to finish before starting again (an update never interrupts a working run)`;
}

/** The contracts' change files, and the script that works their versions out from them (ADR-0055 item 7). */
export const CHANGES_DIR = 'packages/contracts/changes';
export const VERSIONS_SCRIPT = 'packages/contracts/versions.mjs';

/** Dev mode: the synced file where docker:dev writes the commit of the checkout (FLOWBENCH_CODE_FILE in compose.dev.yaml). */
export const CODE_FILE = 'packages/.flowbench-code';

/** The file a running `docker:dev` keeps its process id in, so `update` knows it is there. */
export const DEV_PID_FILE = '.work/docker-dev.pid';

/**
 * What `npm run update` does after it pulled: start or refresh the stack (`up`), leave it to the
 * `docker:dev` that runs (it syncs the code and starts again when the setup changed), or become that
 * `docker:dev` when one started before it could restart itself runs (its containers are dev ones).
 */
/** The deployment version a checkout's code expects, from the text of `DEPLOYMENT_SOURCE`; undefined when it names none. */
export function deploymentIn(text: string | undefined): number | undefined {
  const v = text === undefined ? undefined : /export const DEPLOYMENT_VERSION = (\d+);/u.exec(text)?.[1];
  return v === undefined ? undefined : Number(v);
}

/**
 * What `npm run update` does with what it fetched, before it applies it (QA P16-1). A change of
 * deployment is applied only once running steps have finished, and FlowBench starts again with it:
 * applied earlier, the services would run the new code under the old setup (read-only until then).
 * Starting the stack (`up`, or dev mode taking over) also waits, since it recreates the engine.
 * A code-only update to a running docker:dev is synced as it is.
 */
export function updateGate(now: number | undefined, next: number | undefined, plan: 'up' | 'dev-runs' | 'dev'): { readonly wait: boolean; readonly note?: string } {
  if (now !== next)
    return { wait: true, note: `this update changes FlowBench's setup (deployment ${now === undefined ? '?' : String(now)} → ${next === undefined ? '?' : String(next)}): it is applied once running steps finish, and FlowBench starts again with it` };
  return { wait: plan !== 'dev-runs' };
}

export function updatePlan(running: readonly Running[], devAlive: boolean): 'up' | 'dev-runs' | 'dev' {
  const dev = running.some((r) => r.dev);
  if (dev && devAlive) return 'dev-runs';
  if (dev) return 'dev';
  return 'up';
}

/** What docker has: its cores and memory (`docker info`), read for the engine's limits (ADR-0061). */
export function infoArgs(): readonly string[] {
  return ['info', '--format', '{{.NCPU}} {{.MemTotal}}'];
}

/** The engine's limits a person sets: in the shell or in .env, these win over what is worked out. */
export const ENGINE_LIMITS = ['FLOWBENCH_ENGINE_CPUS', 'FLOWBENCH_ENGINE_MEMORY'] as const;

/** The memory left for the Gateway, the Registry, the web app and the Assistant: 15%, at least 1.5 GB. */
const CONTROL_PLANE_MB = 1536;

/**
 * The engine container's limits worked out from what docker has (ADR-0061): all cores but one, and
 * the memory less what the control plane keeps. A limit the person set (shell or .env) is left to
 * them; docker that does not answer gives none, and compose then sets no limit.
 */
export function engineLimits(info: string, envFile: string | undefined, shell: Readonly<Record<string, string | undefined>>): Readonly<Record<string, string>> {
  const m = /^\s*(\d+)\s+(\d+)\s*$/u.exec(info);
  if (m === null) return {};
  const cores = Number(m[1]);
  const mb = Math.floor(Number(m[2]) / 1024 / 1024);
  if (cores < 1 || mb < 1) return {};
  const worked: Record<(typeof ENGINE_LIMITS)[number], string> = {
    FLOWBENCH_ENGINE_CPUS: String(Math.max(1, cores - 1)),
    FLOWBENCH_ENGINE_MEMORY: `${Math.max(1024, mb - Math.max(CONTROL_PLANE_MB, Math.floor(mb * 0.15)))}m`,
  };
  const out: Record<string, string> = {};
  for (const key of ENGINE_LIMITS) {
    const inFile = envFile !== undefined && new RegExp(`^\\s*${key}\\s*=`, 'mu').test(envFile);
    if (shell[key] === undefined && !inFile) out[key] = worked[key];
  }
  return out;
}
