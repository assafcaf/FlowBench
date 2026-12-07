/**
 * The pinned harness (QA P13-5): the hash a version is published with is a pure function of the
 * document, the compiler and its kit. Publish (`plan.compile`, the Registry's Definitions port), the
 * harness shown (`harness.compile`) and the Check before a run (`dress.reads`, `dress.plan` with the
 * run's settings) compile one way and answer one hash. Nothing a run picks enters it.
 */
import type { WorkflowDocument } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { NODE_MINIMUM } from '@flowbench/contracts';
import { openCompiler } from '../src/index.js';
import { ask, compiler, doc, kit, reversed, snapshotOf, tempDir, treeHashOf } from './support.js';

const { compiler: c, errors } = await compiler();

/** `mini` with a Library plugin its agent uses: a stdio tool server with its own env, providing a tracker. */
function withPlugin(): WorkflowDocument {
  const d = structuredClone(doc('mini')) as WorkflowDocument & { library: { agents: Array<{ plugins?: string[] }>; plugins?: unknown[] } };
  d.library.plugins = [{ name: 'mock-tracker', description: 'A tracker for tests', provides: ['tracker'], servers: [{ name: 'tracker', transport: 'stdio', command: 'node', args: ['tracker.mjs'], env: { TRACKER_DIR: '.tracker' } }] }];
  const agent = d.library.agents[0];
  if (agent === undefined) throw new Error('mini has no agent');
  agent.plugins = ['mock-tracker'];
  return d;
}

describe('one pinned harness hash per document (QA P13-5)', () => {
  it.each([
    ['without a plugin', () => doc('mini')],
    ['with a stdio plugin an agent uses', withPlugin],
  ])('%s: publish, show and Check (with the run’s settings) answer the same hash, and Check accepts it', (_, make) => {
    const d = make();
    const published = ask(c, 'plan.compile', { doc: d });
    if (!published.runnable) throw new Error('did not compile');
    const shown = ask(c, 'harness.compile', { doc: d });
    if (!shown.runnable) throw new Error('did not compile');
    expect(shown.harness).toBe(published.harness);

    const target = tempDir();
    const reads = ask(c, 'dress.reads', { doc: d, harness: published.harness, locks: snapshotOf(target, []).locks });
    expect(reads.runnable).toBe(true);
    if (!reads.runnable) return;
    const repo = snapshotOf(target, reads.files);
    for (const options of [{}, { set: { test_command: 'npm run gate', use_tracker: 'mock-tracker' } }, { force: true }]) {
      const planned = ask(c, 'dress.plan', { doc: d, harness: published.harness, repo, options });
      expect(planned.runnable).toBe(true);
      // the lock names the whole tree by its bare hex; the pin is that tree's intent (ADR-0058)
      if (planned.runnable) expect(`sha256:${planned.harness.hash}`).toBe(treeHashOf(shown.files));
    }
    expect(errors).toEqual([]);
  });

  it('the engine gives tool servers to the sessions: the pinned harness writes none into .mcp.json (ADR-0047)', () => {
    const shown = ask(c, 'harness.compile', { doc: withPlugin() });
    if (!shown.runnable) throw new Error('did not compile');
    expect(shown.files.map((f) => f.path).filter((p) => p.endsWith('.mcp.json'))).toEqual([]);
  });

  it('the same document read twice, keys in another order, hashes the same', () => {
    const a = ask(c, 'plan.compile', { doc: withPlugin() });
    const b = ask(c, 'plan.compile', { doc: reversed(withPlugin()) });
    expect(a.runnable && b.runnable && a.harness === b.harness).toBe(true);
  });

  it('a pin is the intent hash: a compiler on another kit (other fb.sh, other version) answers the same pin and dresses a version published before it (ADR-0058)', async () => {
    const k = (await kit()) as { version: string; files: Record<string, { content: string; executable: boolean }> };
    const other = { ...k, version: '99.0.0', files: { ...k.files, 'payload/flowbench/bin/fb.sh': { content: '#!/usr/bin/env bash\necho other\n', executable: true } } };
    const opened = openCompiler({ nodeVersion: NODE_MINIMUM, env: {}, kit: other, onError: (e) => errors.push(e), version: '0.1.0' });
    if (!opened.ok) throw new Error(opened.error.message);
    const published = ask(c, 'plan.compile', { doc: doc('mini') });
    const later = ask(opened.value, 'plan.compile', { doc: doc('mini') });
    if (!published.runnable || !later.runnable) throw new Error('did not compile');
    expect(later.harness).toBe(published.harness);
    const reads = ask(opened.value, 'dress.reads', { doc: doc('mini'), harness: published.harness, locks: [] });
    expect(reads.runnable).toBe(true);
  });

  it('reads a pin made before ADR-0058 (the whole tree\'s hash) until the Registry re-pins it', () => {
    const shown = ask(c, 'harness.compile', { doc: doc('mini') });
    if (!shown.runnable) throw new Error('did not compile');
    const reads = ask(c, 'dress.reads', { doc: doc('mini'), harness: treeHashOf(shown.files), locks: [] });
    expect(reads.runnable).toBe(true);
  });
});
