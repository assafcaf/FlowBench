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
  | { readonly kind: 'dev'; readonly compose: readonly string[] };

export const USAGE = [
  'Usage:',
  '  docker-images prune [--unlabelled]   remove FlowBench\'s untagged images no container uses',
  '                                        (--unlabelled: also those built before images were labelled)',
  '  docker-images up [compose args]       docker compose up -d --build --wait, then prune',
  '  docker-images dev [compose args]      dev mode (compose.dev.yaml, up --build --watch), pruning after every rebuild',
].join('\n');

/** Reads the command line; `undefined` when it is not one this tool knows (print `USAGE`). */
export function parseCommand(argv: readonly string[]): Command | undefined {
  const [verb, ...rest] = argv;
  if (verb === 'prune') {
    if (rest.length === 0) return { kind: 'prune', unlabelled: false };
    if (rest.length === 1 && rest[0] === '--unlabelled') return { kind: 'prune', unlabelled: true };
    return undefined;
  }
  if (verb === 'up') return { kind: 'up', compose: ['compose', 'up', '-d', '--build', '--wait', ...rest] };
  // always built (ADR-0055): the build cache makes an unchanged image cheap, and a changed one is never run stale
  if (verb === 'dev') return { kind: 'dev', compose: ['compose', '-f', 'compose.yaml', '-f', 'compose.dev.yaml', 'up', '--build', '--watch', ...rest] };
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
    return { name: typeof name === 'string' ? name.replace(/^\//u, '') : String(name), commit, deployment: Number.isInteger(deployment) ? deployment : 0 };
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
