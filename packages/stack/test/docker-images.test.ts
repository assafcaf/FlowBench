import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createPruner,
  danglingArgs,
  eventsArgs,
  IMAGE_LABEL,
  idsOf,
  inspectArgs,
  parseCommand,
  PRUNE_SETTLE_MS,
  pruneArgs,
  unlabelledFlowBench,
  USAGE,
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
    expect(parseCommand(['dev'])).toEqual({ kind: 'dev', compose: ['compose', '-f', 'compose.yaml', '-f', 'compose.dev.yaml', 'up', '--watch'] });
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
