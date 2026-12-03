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
  '  docker-images dev [compose args]      dev mode (compose.dev.yaml, up --watch), pruning after every rebuild',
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
  if (verb === 'dev') return { kind: 'dev', compose: ['compose', '-f', 'compose.yaml', '-f', 'compose.dev.yaml', 'up', '--watch', ...rest] };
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
