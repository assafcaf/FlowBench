/**
 * The installable harness (compiler-spec §2, part 2b): the harness for Claude Code used directly, its
 * tool servers in `.mcp.json`. Its own artifact with its own hash, never compared with the pin; the
 * pin only proves the version. Its lock names whose it is by ids (bug n).
 */
import type { WorkflowDocument } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { apply, ask, compiler, doc, refused, req, snapshotOf, tempDir, treeOf, writeTree } from './support.js';

const { compiler: c, errors } = await compiler();

/** `mini` with a Library plugin its agent uses: a stdio tool server. */
function withPlugin(): WorkflowDocument {
  const d = structuredClone(doc('mini')) as WorkflowDocument & { library: { agents: Array<{ plugins?: string[] }>; plugins?: unknown[] } };
  d.library.plugins = [{ name: 'mock-tracker', description: 'A tracker for tests', provides: ['tracker'], servers: [{ name: 'tracker', transport: 'stdio', command: 'node', args: ['tracker.mjs'] }] }];
  const agent = d.library.agents[0];
  if (agent === undefined) throw new Error('mini has no agent');
  agent.plugins = ['mock-tracker'];
  return d;
}

const MINE = { project: 'p-1', workflow: 'mini', version: 3 };

/** Install `d` on `target` through the contract: the pin, reads, snapshot, plan. */
function install(d: WorkflowDocument, target: string, installed = MINE, extra: { wayOfWorking?: 'skill' } = {}) {
  const pin = ask(c, 'plan.compile', { doc: d });
  if (!pin.runnable) throw new Error('did not compile');
  const reads = ask(c, 'install.reads', { doc: d, harness: pin.harness, ...extra, locks: snapshotOf(target, []).locks });
  if (!reads.runnable) throw new Error('did not compile');
  const a = ask(c, 'install.plan', { doc: d, harness: pin.harness, ...extra, installed, repo: snapshotOf(target, reads.files), options: {} });
  if (!a.runnable) throw new Error('did not compile');
  return { answer: a, pin: pin.harness };
}

describe('install.plan: the installable harness', () => {
  it('has its own hash, never the pin, and puts the tool servers in .mcp.json', () => {
    const target = tempDir();
    writeTree(target, { 'README.md': '# A repo\n' });
    const { answer, pin } = install(withPlugin(), target);
    expect(`sha256:${answer.harness.hash}`).not.toBe(pin);
    expect(answer.blockers).toEqual([]);
    apply(target, answer.effects);
    const files = treeOf(target);
    expect(JSON.parse(files['.mcp.json'] ?? '{}')).toMatchObject({ mcpServers: { tracker: { command: 'node' } } });
    expect(JSON.parse(files['.flowbench/lock.json'] ?? '{}')).toMatchObject({ installed: MINE, harness: { hash: answer.harness.hash } });
    expect(errors).toEqual([]);
  });

  it('never shares a hash with the pin, even where its files are the same (no tool server to move)', () => {
    const { answer, pin } = install(doc('mini'), tempDir());
    expect(`sha256:${answer.harness.hash}`).not.toBe(pin);
    expect(answer.lock.harness.hash).toBe(answer.harness.hash);
  });

  it('installing the same version again changes nothing', () => {
    const target = tempDir();
    writeTree(target, { 'README.md': '# A repo\n' });
    apply(target, install(withPlugin(), target).answer.effects);
    const again = install(withPlugin(), target).answer;
    expect(again.noop).toBe(true);
    expect(again.effects).toEqual([]);
  });

  it('a newer version of the same workflow updates it and names the new version', () => {
    const target = tempDir();
    apply(target, install(doc('mini'), target).answer.effects);
    const next = install(withPlugin(), target, { ...MINE, version: 4 }).answer;
    expect(next.blockers).toEqual([]);
    apply(target, next.effects);
    expect(JSON.parse(treeOf(target)['.flowbench/lock.json'] ?? '{}')).toMatchObject({ installed: { ...MINE, version: 4 } });
  });

  it('bug n: two projects with the same name are two harnesses; the other one is never taken for this one', () => {
    const target = tempDir();
    apply(target, install(doc('mini'), target, { project: 'p-1', workflow: 'mini', version: 1 }).answer.effects);
    const before = treeOf(target);
    const other = install(doc('mini'), target, { project: 'p-2', workflow: 'mini', version: 1 }).answer;
    expect(other.noop).toBe(false);
    expect(other.effects).toEqual([]);
    expect(other.blockers.join(' ')).toMatch(/installed harness of another workflow \(project p-1, workflow mini, v1\)/);
    expect(treeOf(target)).toEqual(before);
  });

  it('ADR-0068: the suggested way of working is chosen at install, the pin never moves, and a later install without it takes it off', () => {
    const target = tempDir();
    writeTree(target, { 'README.md': '# A repo\n' });
    const plain = install(doc('mini'), tempDir());
    const way = install(doc('mini'), target, MINE, { wayOfWorking: 'skill' });
    expect(way.pin).toBe(plain.pin);
    expect(way.answer.harness.hash).not.toBe(plain.answer.harness.hash);
    apply(target, way.answer.effects);
    expect(treeOf(target)['.claude/skills/way-of-working/SKILL.md']).toContain('disable-model-invocation: true');
    const off = install(doc('mini'), target);
    apply(target, off.answer.effects);
    expect(treeOf(target)['.claude/skills/way-of-working/SKILL.md']).toBeUndefined();
    expect(refused(c.handle(req('install.reads', { doc: doc('mini'), harness: plain.pin, wayOfWorking: 'always', locks: [] })), 'invalid')).toMatch(/wayOfWorking/);
  });

  it('ADR-0068: a run dressed over an install that carries the suggested way of working does not keep it', () => {
    const target = tempDir();
    writeTree(target, { 'README.md': '# A repo\n' });
    const { pin, answer } = install(doc('mini'), target, MINE, { wayOfWorking: 'skill' });
    apply(target, answer.effects);
    const reads = ask(c, 'dress.reads', { doc: doc('mini'), harness: pin, locks: snapshotOf(target, []).locks });
    if (!reads.runnable) throw new Error('did not compile');
    const run = ask(c, 'dress.plan', { doc: doc('mini'), harness: pin, repo: snapshotOf(target, reads.files), options: {} });
    if (!run.runnable) throw new Error('did not compile');
    apply(target, run.effects);
    expect(treeOf(target)['.claude/skills/way-of-working/SKILL.md']).toBeUndefined();
  });

  it('is refused when the document no longer compiles to the pinned harness', () => {
    const target = tempDir();
    const other = `sha256:${'0'.repeat(64)}`;
    expect(refused(c.handle(req('install.plan', { doc: doc('mini'), harness: other, installed: MINE, repo: snapshotOf(target, []), options: {} })), 'refused')).toMatch(/than the version was published with/);
    expect(refused(c.handle(req('install.reads', { doc: doc('mini'), harness: other, locks: [] })), 'refused')).toMatch(/than the version was published with/);
  });

  it('a run dress never writes `installed`', () => {
    const target = tempDir();
    const pin = ask(c, 'plan.compile', { doc: doc('mini') });
    if (!pin.runnable) throw new Error('did not compile');
    const a = ask(c, 'dress.plan', { doc: doc('mini'), harness: pin.harness, repo: snapshotOf(target, []), options: {} });
    if (!a.runnable) throw new Error('did not compile');
    expect(a.lock.installed).toBeUndefined();
  });
});
