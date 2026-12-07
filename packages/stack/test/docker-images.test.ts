import { DEPLOYMENT_VERSION } from '@flowbench/service-node';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  engineLimits,
  infoArgs,
  CODE_FILE,
  deploymentIn,
  composeDeployment,
  createPruner,
  DEPLOYMENT_SOURCE,
  danglingArgs,
  eventsArgs,
  IMAGE_LABEL,
  IMAGE_SOURCES,
  idsOf,
  inspectArgs,
  isSetupFile,
  parseCommand,
  PRUNE_SETTLE_MS,
  pruneArgs,
  restartNote,
  runningArgs,
  runningInspectArgs,
  runningOf,
  setupChanges,
  setupOf,
  staleNotes,
  unlabelledFlowBench,
  updateGate,
  updatePlan,
  USAGE,
  waitNote,
  workingArgs,
  workingOf,
} from '../src/docker-images.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');

/** A timer the test fires by hand: no waiting on a clock. */
function handTimer(): { readonly timer: { set: (run: () => void, ms: number) => number; clear: (h: number) => void }; readonly pending: Map<number, { run: () => void; ms: number }>; fire: () => void } {
  const pending = new Map<number, { run: () => void; ms: number }>();
  let next = 0;
  return {
    pending,
    timer: {
      set: (run, ms) => {
        next += 1;
        pending.set(next, { run, ms });
        return next;
      },
      clear: (h) => {
        pending.delete(h);
      },
    },
    fire: () => {
      const all = [...pending.values()];
      pending.clear();
      for (const p of all) p.run();
    },
  };
}

/** A prune the test finishes by hand. */
function handPrune(): { readonly prune: () => Promise<void>; readonly calls: () => number; finish: (fail?: boolean) => Promise<void> } {
  const waiting: { resolve: () => void; reject: (e: Error) => void }[] = [];
  let calls = 0;
  return {
    prune: () =>
      new Promise<void>((resolve, reject) => {
        calls += 1;
        waiting.push({ resolve, reject });
      }),
    calls: () => calls,
    finish: async (fail = false) => {
      const w = waiting.shift();
      if (w === undefined) throw new Error('no prune is running');
      if (fail) w.reject(new Error('docker said no'));
      else w.resolve();
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

describe('FlowBench images (docker-images)', () => {
  it('IMG1: every Dockerfile stage the images start from carries the label the prune filters on', () => {
    const dockerfile = readFileSync(join(ROOT, 'Dockerfile'), 'utf8');
    const [key, value] = IMAGE_LABEL.split('=');
    const label = `LABEL ${String(key)}="${String(value)}"`;
    // gateway builds on base; engine, assistant and web on tools
    for (const stage of ['FROM ${NODE_IMAGE} AS base', 'FROM ${TOOLS_IMAGE} AS tools']) {
      const at = dockerfile.indexOf(stage);
      expect(at).toBeGreaterThanOrEqual(0);
      const next = dockerfile.indexOf('\nFROM ', at + 1);
      expect(dockerfile.slice(at, next < 0 ? undefined : next)).toContain(label);
    }
    for (const target of ['gateway', 'engine', 'assistant', 'web']) {
      expect(dockerfile).toMatch(new RegExp(`^FROM (base|tools) AS ${target}\\r?$`, 'mu'));
    }
  });

  it('IMG2: the prune removes only untagged images with the label; events name only FlowBench container starts', () => {
    expect(pruneArgs()).toEqual(['image', 'prune', '--force', '--filter', 'label=io.flowbench.project=flowbench']);
    expect(pruneArgs()).not.toContain('--all');
    expect(eventsArgs()).toEqual(['events', '--format', '{{.Actor.Attributes.name}}', '--filter', 'type=container', '--filter', 'event=start', '--filter', 'label=io.flowbench.project=flowbench']);
    expect(danglingArgs()).toEqual(['image', 'ls', '--quiet', '--no-trunc', '--filter', 'dangling=true']);
    expect(inspectArgs(['sha256:a', 'sha256:b'])).toEqual(['image', 'inspect', '--format', '{{json .Id}} {{json .Config}}', 'sha256:a', 'sha256:b']);
    expect(idsOf('sha256:a\r\n\n  sha256:b \n')).toEqual(['sha256:a', 'sha256:b']);
  });

  it('IMG3: images built before the label are found by their FLOWBENCH_ settings, never another project\'s', () => {
    const line = (id: string, config: unknown): string => `${JSON.stringify(id)} ${JSON.stringify(config)}`;
    const out = [
      line('sha256:old', { Env: ['PATH=/usr/bin', 'FLOWBENCH_ENGINE_PORT=7431'], Labels: null }),
      line('sha256:new', { Env: ['FLOWBENCH_ENGINE_PORT=7431'], Labels: { 'io.flowbench.project': 'flowbench' } }),
      line('sha256:otherlabel', { Env: ['FLOWBENCH_X=1'], Labels: { 'io.flowbench.project': 'someone-else' } }),
      line('sha256:theirs', { Env: ['PATH=/usr/bin', 'APP=1'], Labels: { maintainer: 'x' } }),
      line('sha256:noenv', { Labels: {} }),
      line('sha256:null', null),
      line('sha256:oddenv', { Env: [7, 'NOT_FLOWBENCH_X=1'] }),
    ].join('\n');
    expect(unlabelledFlowBench(out)).toEqual(['sha256:old', 'sha256:otherlabel']);
    expect(unlabelledFlowBench('')).toEqual([]);
    expect(() => unlabelledFlowBench('sha256:x')).toThrow(/no configuration/u);
    expect(() => unlabelledFlowBench('7 {}')).toThrow(/not text/u);
  });

  it('IMG4: the command line: prune, up and dev, and nothing else', () => {
    expect(parseCommand(['prune'])).toEqual({ kind: 'prune', unlabelled: false });
    expect(parseCommand(['prune', '--unlabelled'])).toEqual({ kind: 'prune', unlabelled: true });
    expect(parseCommand(['prune', '--all'])).toBeUndefined();
    expect(parseCommand(['prune', '--unlabelled', 'x'])).toBeUndefined();
    expect(parseCommand(['up'])).toEqual({ kind: 'up', compose: ['compose', 'up', '-d', '--build', '--wait'] });
    expect(parseCommand(['up', 'engine'])).toEqual({ kind: 'up', compose: ['compose', 'up', '-d', '--build', '--wait', 'engine'] });
    expect(parseCommand(['dev'])).toEqual({ kind: 'dev', compose: ['compose', '-f', 'compose.yaml', '-f', 'compose.dev.yaml', 'up', '--build', '--watch'] });
    expect(parseCommand(['update'])).toEqual({ kind: 'update', up: ['compose', 'up', '-d', '--build', '--wait'], dev: ['compose', '-f', 'compose.yaml', '-f', 'compose.dev.yaml', 'up', '--build', '--watch'] });
    expect(parseCommand(['update', 'engine'])).toBeUndefined();
    expect(parseCommand([])).toBeUndefined();
    expect(parseCommand(['rmi'])).toBeUndefined();
    expect(USAGE).toContain('prune');
  });

  it('IMG5: starts that come together prune once, the settle time after the first', async () => {
    const t = handTimer();
    const p = handPrune();
    const pruner = createPruner(p.prune, t.timer);
    pruner.poke();
    pruner.poke();
    pruner.poke();
    expect(t.pending.size).toBe(1);
    expect([...t.pending.values()][0]?.ms).toBe(PRUNE_SETTLE_MS);
    expect(p.calls()).toBe(0);
    t.fire();
    expect(p.calls()).toBe(1);
    await p.finish();
    expect(p.calls()).toBe(1);
    expect(t.pending.size).toBe(0);
  });

  it('IMG6: a start while a prune runs prunes once more after it, even when the first failed', async () => {
    const t = handTimer();
    const p = handPrune();
    const pruner = createPruner(p.prune, t.timer, 5);
    pruner.poke();
    t.fire();
    pruner.poke();
    t.fire();
    pruner.poke();
    t.fire();
    expect(p.calls()).toBe(1);
    await p.finish(true);
    expect(p.calls()).toBe(2);
    await p.finish();
    expect(p.calls()).toBe(2);
  });

  it('IMG7: after stop nothing more is pruned; a running prune finishes', async () => {
    const t = handTimer();
    const p = handPrune();
    const pruner = createPruner(p.prune, t.timer);
    pruner.poke();
    pruner.stop();
    expect(t.pending.size).toBe(0);
    pruner.poke();
    expect(t.pending.size).toBe(0);

    const q = handPrune();
    const second = createPruner(q.prune, t.timer);
    second.poke();
    t.fire();
    second.poke();
    t.fire();
    second.stop();
    second.stop();
    await q.finish();
    expect(q.calls()).toBe(1);
  });
});

describe('a running FlowBench older than the checkout is named, never run stale (ADR-0055)', () => {
  const env = (d?: number): string => JSON.stringify(['PATH=/usr/bin', ...(d === undefined ? [] : [`FLOWBENCH_DEPLOYMENT=${String(d)}`])]);
  const line = (name: string, commit: string | undefined, d?: number, files?: string): string =>
    `${JSON.stringify(`/${name}`)} ${JSON.stringify({ 'io.flowbench.project': 'flowbench', ...(commit !== undefined ? { 'io.flowbench.commit': commit } : {}), ...(files !== undefined ? { 'com.docker.compose.project.config_files': files } : {}) })} ${env(d)}`;
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);

  it('IMG10: reads compose.yaml\'s deployment and the running containers of one project', () => {
    expect(composeDeployment(readFileSync(join(ROOT, 'compose.yaml'), 'utf8'))).toBeGreaterThanOrEqual(1);
    expect(composeDeployment('services: {}')).toBeUndefined();
    expect(runningArgs('fb')).toEqual(['ps', '--quiet', '--filter', `label=${IMAGE_LABEL}`, '--filter', 'label=com.docker.compose.project=fb']);
    expect(runningInspectArgs(['x'])).toEqual(['inspect', '--format', '{{json .Name}} {{json .Config.Labels}} {{json .Config.Env}}', 'x']);
    expect(runningOf([line('fb-engine-1', A, 1, 'D:\\fb\\compose.yaml,D:\\fb\\compose.dev.yaml'), line('fb-web-1', undefined), line('fb-gw-1', 'unknown', 2, '/fb/compose.yaml')].join('\n'))).toEqual([
      { name: 'fb-engine-1', commit: A, deployment: 1, dev: true },
      { name: 'fb-web-1', commit: undefined, deployment: 0, dev: false },
      { name: 'fb-gw-1', commit: undefined, deployment: 2, dev: false },
    ]);
    // a deployment that is not a number reads as the oldest
    expect(runningOf(`"/fb-x-1" ${JSON.stringify({ 'io.flowbench.project': 'flowbench' })} ${JSON.stringify(['FLOWBENCH_DEPLOYMENT=x'])}`)).toEqual([{ name: 'fb-x-1', commit: undefined, deployment: 0, dev: false }]);
    expect(staleNotes(runningOf(line('fb-engine-1', 'v1', 3)), { commit: 'v2', deployment: 3 }, false)).toEqual(['The running images were built from v1; this checkout is v2: rebuilding them.']);
    expect(() => runningOf('not docker')).toThrow(/not a container/);
  });

  it('IMG11: an older setup or older images are said before starting again; the same stack says nothing', () => {
    const running = runningOf([line('fb-engine-1', A, 0), line('fb-web-1', A, 0)].join('\n'));
    expect(staleNotes(running, { commit: B, deployment: 1 }, true)).toEqual([
      'FlowBench is running with an older setup (deployment 0; this checkout\'s is 1): starting it again with this checkout\'s.',
      'If an older docker:dev (or docker compose up --watch) is still running in another window, stop it: it keeps the old setup.',
      'The running images were built from aaaaaaa; this checkout is bbbbbbb: rebuilding them.',
    ]);
    expect(staleNotes(running, { commit: B, deployment: 0 }, false)).toEqual(['The running images were built from aaaaaaa; this checkout is bbbbbbb: rebuilding them.']);
    expect(staleNotes(running, { commit: A, deployment: 0 }, true)).toEqual([]);
    // outside a git checkout nothing is compared by commit
    expect(staleNotes(running, { commit: undefined, deployment: 0 }, true)).toEqual([]);
  });
});

describe('docker:dev keeps its setup, and npm run update is one command (ADR-0055 item 5)', () => {
  it('IMG12: the setup is the compose files, .env, the tool servers\' env file, the deployment version and the images\' sources', () => {
    for (const f of ['compose.yaml', 'compose.dev.yaml', 'compose.override.yml', '.env', 'docker/tools.env', DEPLOYMENT_SOURCE, '.\\compose.yaml', ...IMAGE_SOURCES]) expect(isSetupFile(f)).toBe(true);
    for (const f of ['.env.example', 'README.md', 'docker/smoke.sh', 'packages/service-node/src/index.ts', 'packages/stack/package.json', 'compose.yaml.bak', CODE_FILE]) expect(isSetupFile(f)).toBe(false);
    // the code's deployment source counts only for its version; line ends do not count
    const before = setupOf({ 'compose.yaml': 'a\r\nb\n', [DEPLOYMENT_SOURCE]: '// x\nexport const DEPLOYMENT_VERSION = 3;\n', 'README.md': 'ignored' });
    expect(before).toEqual({ 'compose.yaml': 'a\nb\n', [DEPLOYMENT_SOURCE]: '3' });
    expect(setupChanges(before, setupOf({ 'compose.yaml': 'a\nb\n', [DEPLOYMENT_SOURCE]: '// y\nexport const DEPLOYMENT_VERSION = 3;\n' }))).toEqual([]);
    expect(setupChanges(before, setupOf({ 'compose.yaml': 'a\nb\n', [DEPLOYMENT_SOURCE]: 'export const DEPLOYMENT_VERSION = 4;', '.env': 'X=1' }))).toEqual(['.env', DEPLOYMENT_SOURCE]);
    // a file that went counts; one that cannot be read reads as empty
    expect(setupChanges(before, setupOf({ [DEPLOYMENT_SOURCE]: 'export const DEPLOYMENT_VERSION = 3;', '.env': undefined }))).toEqual(['compose.yaml']);
    expect(setupOf({ [DEPLOYMENT_SOURCE]: 'no version here' })).toEqual({ [DEPLOYMENT_SOURCE]: '' });
    expect(restartNote(['.env', 'compose.yaml'])).toBe('the setup changed (.env, compose.yaml): starting FlowBench again from this checkout. Steps that are running finish first; runs waiting on a person go on once it is up.');
    expect(restartNote(['package-lock.json'], 'c'.repeat(40))).toBe('the setup changed (package-lock.json): building the images again and starting FlowBench again from this checkout (ccccccc). Steps that are running finish first; runs waiting on a person go on once it is up.');
  });

  it('IMG17: docker:dev asks the engine itself, through compose exec, how many steps a restart would cut off', () => {
    const args = workingArgs(['compose', '-f', 'compose.yaml', '-f', 'compose.dev.yaml', 'up', '--build', '--watch']);
    expect(args.slice(0, 10)).toEqual(['compose', '-f', 'compose.yaml', '-f', 'compose.dev.yaml', 'exec', '-T', 'engine', 'node', '-e']);
    expect(args[10]).toContain('/readyz');
    expect(workingOf('{"service":"engine","working":2}')).toBe(2);
    expect(workingOf('{"service":"engine","working":0}')).toBe(0);
    for (const bad of ['', 'not json', '{"service":"engine"}', '{"working":-1}', '{"working":1.5}', 'null']) expect(workingOf(bad)).toBeUndefined();
    expect(waitNote(1)).toBe('waiting for 1 running step to finish before starting again (an update never interrupts a working run)');
    expect(waitNote(3)).toContain('3 running steps');
  });

  it('IMG15: the images\' sources are rebuilt by docker:dev, not by compose watch, which would keep the commit compose started with (QA P8-5)', () => {
    const devYaml = readFileSync(join(ROOT, 'compose.dev.yaml'), 'utf8');
    expect(devYaml).not.toContain('action: rebuild');
    for (const f of IMAGE_SOURCES) expect(readFileSync(join(ROOT, f), 'utf8').length).toBeGreaterThan(0);
  });

  it('IMG13: update starts the stack, leaves it to a docker:dev that runs, or takes over one from before it could restart itself', () => {
    const up = { name: 'fb-engine-1', commit: undefined, deployment: 3, dev: false };
    const dev = { ...up, dev: true };
    expect(updatePlan([], false)).toBe('up');
    expect(updatePlan([up], true)).toBe('up');
    expect(updatePlan([dev, up], true)).toBe('dev-runs');
    expect(updatePlan([dev], false)).toBe('dev');
  });

  it('IMG17: npm run update reads the deployment of what it fetched before applying it, and waits for running steps when the setup changes or the stack starts (QA P16-1)', () => {
    const here = readFileSync(join(ROOT, DEPLOYMENT_SOURCE), 'utf8');
    expect(deploymentIn(here)).toBe(DEPLOYMENT_VERSION);
    expect(deploymentIn('export const DEPLOYMENT_VERSION = 12;')).toBe(12);
    expect(deploymentIn('nothing here')).toBeUndefined();
    expect(deploymentIn(undefined)).toBeUndefined();
    // a change of setup waits and says so, whatever runs
    for (const plan of ['up', 'dev', 'dev-runs'] as const) expect(updateGate(3, 4, plan)).toEqual({ wait: true, note: expect.stringMatching(/deployment 3 → 4\): it is applied once running steps finish/u) as string });
    expect(updateGate(undefined, 4, 'dev-runs').note).toMatch(/deployment \? → 4/u);
    // the same setup: a running docker:dev syncs the code as it is; a start recreates the engine, so it waits
    expect(updateGate(3, 3, 'dev-runs')).toEqual({ wait: false });
    expect(updateGate(3, 3, 'up')).toEqual({ wait: true });
    expect(updateGate(3, 3, 'dev')).toEqual({ wait: true });
  });

  it('IMG14: the dev compose file names the code file to every service, and the file is never committed or built in', () => {
    const devYaml = readFileSync(join(ROOT, 'compose.dev.yaml'), 'utf8');
    expect(devYaml).toContain(`FLOWBENCH_CODE_FILE: /app/${CODE_FILE}`);
    expect(devYaml.match(/environment: \*dev-env|<<: \*dev-env/gu)).toHaveLength(4);
    expect(readFileSync(join(ROOT, '.gitignore'), 'utf8')).toContain(`/${CODE_FILE}`);
    expect(readFileSync(join(ROOT, '.dockerignore'), 'utf8')).toContain(CODE_FILE);
    expect((JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts['update']).toBe('node packages/stack/src/docker-images-main.ts update');
  });
});

describe("the engine's limits leave room for the control plane (ADR-0061)", () => {
  const GB = 1024 * 1024 * 1024;
  it('works out all cores but one and the memory less 15%, at least 1.5 GB', () => {
    expect(infoArgs()).toEqual(['info', '--format', '{{.NCPU}} {{.MemTotal}}']);
    expect(engineLimits(`8 ${16 * GB}\n`, undefined, {})).toEqual({ FLOWBENCH_ENGINE_CPUS: '7', FLOWBENCH_ENGINE_MEMORY: `${16 * 1024 - Math.floor(16 * 1024 * 0.15)}m` });
    expect(engineLimits(`4 ${8 * GB}`, undefined, {})).toEqual({ FLOWBENCH_ENGINE_CPUS: '3', FLOWBENCH_ENGINE_MEMORY: `${8 * 1024 - 1536}m` });
    // a small machine still gives runs one core and 1 GB
    expect(engineLimits(`1 ${2 * GB}`, undefined, {})).toEqual({ FLOWBENCH_ENGINE_CPUS: '1', FLOWBENCH_ENGINE_MEMORY: '1024m' });
  });
  it('leaves a limit the person set in the shell or .env to them', () => {
    expect(engineLimits(`8 ${16 * GB}`, 'FLOWBENCH_ENGINE_CPUS=2\n# FLOWBENCH_ENGINE_MEMORY=6g\n', {})).toEqual({ FLOWBENCH_ENGINE_MEMORY: `${16 * 1024 - Math.floor(16 * 1024 * 0.15)}m` });
    expect(engineLimits(`8 ${16 * GB}`, undefined, { FLOWBENCH_ENGINE_CPUS: '0', FLOWBENCH_ENGINE_MEMORY: '0' })).toEqual({});
  });
  it('sets none when docker does not say', () => {
    expect(engineLimits('', undefined, {})).toEqual({});
    expect(engineLimits('<no value> 0', undefined, {})).toEqual({});
  });
});
