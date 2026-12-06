/**
 * The pinned harness (QA P13-5): the hash a version is published with is a pure function of the
 * document, the compiler and its kit. Publish (`plan.compile`, the Registry's Definitions port), the
 * harness shown (`harness.compile`) and the Check before a run (`dress.reads`, `dress.plan` with the
 * run's settings) compile one way and answer one hash. Nothing a run picks enters it.
 */
import type { WorkflowDocument } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { ask, compiler, doc, reversed, snapshotOf, tempDir } from './support.js';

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
      // the lock names it by its bare hex
      if (planned.runnable) expect(`sha256:${planned.harness.hash}`).toBe(published.harness);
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
});
