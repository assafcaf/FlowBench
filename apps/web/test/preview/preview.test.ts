/** T09 Compile preview: compile cache, the real kit, baseline markers, display tree, origins, line diff. */
import { compile, sourceHash } from '@flowbench/core';
import { KIT } from '@flowbench/kit';
import type { WorkflowFile } from '@flowbench/schema';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMPILER_VERSION, baselineFor, compileDoc, diffTrees, displayTree, filesOfStep, lineDiff, marksIn, viewOrigin } from '../../src/preview/compile';

const root = join(__dirname, '..', '..', '..', '..');
const load = (f: string) => JSON.parse(readFileSync(join(root, 'fixtures', 'pad-like', f), 'utf8')) as WorkflowFile;

describe('compile preview', () => {
  it('uses the real kit and the core package version, so the tree is the CLI tree', () => {
    const core = JSON.parse(readFileSync(join(root, 'packages', 'core', 'package.json'), 'utf8')) as { version: string };
    expect(COMPILER_VERSION).toBe(core.version);
    const doc = load('workflow.json');
    const r = compileDoc(doc);
    expect(r.ok).toBe(true);
    expect(r.tree!.hash).toBe(compile(doc, { kit: KIT, compilerVersion: core.version }).tree!.hash);
    expect(r.tree!.files.some((f) => f.path === 'bin/dress.mjs' && f.content === KIT.files['bin/dress.mjs']!.content)).toBe(true);
  });

  it('caches on the source hash (layout moves do not recompile)', () => {
    const doc = load('workflow.json');
    const a = compileDoc(doc);
    const moved = structuredClone(doc);
    for (const w of moved.workflows) w.layout = { positions: Object.fromEntries(w.steps.map((s, i) => [s.id, { x: i * 300, y: 7 }])) };
    expect(sourceHash(moved)).toBe(sourceHash(doc));
    expect(compileDoc(moved)).toBe(a);
  });

  it('marks + ~ - against the previous compile', () => {
    let mem: object = {};
    const store = { read: () => mem as never, write: (s: object) => void (mem = s) };
    const v1 = compileDoc(load('workflow.json')).tree!;
    const v2 = compileDoc(load('workflow.v2.json')).tree!;
    expect(baselineFor(v1, store)).toBeUndefined();
    expect(baselineFor(v1, store)).toBeUndefined(); // same hash again: still nothing before it
    const base = baselineFor(v2, store)!;
    expect(base.hash).toBe(v1.hash);
    expect(baselineFor(v2, store)!.hash).toBe(v1.hash); // re-render keeps the window
    const diff = diffTrees(base, v2);
    const shown = displayTree(v2, diff, base);
    const n = { ...marksIn(shown.repo) };
    const h = marksIn(shown.harness);
    expect(n['+'] + h['+']).toBe(diff.summary.added);
    expect(n['~'] + h['~']).toBe(diff.summary.changed);
    expect(n['-'] + h['-']).toBe(diff.summary.removed);
    expect(diff.summary.changed).toBeGreaterThan(0);
  });

  it('shows payload files at their repo paths and harness-only files apart', () => {
    const t = compileDoc(load('workflow.json')).tree!;
    const s = displayTree(t, diffTrees(undefined, t));
    const top = s.repo.dirs.map((d) => d.name);
    expect(top).toContain('.claude');
    expect(s.repo.files.map((f) => f.name)).toContain('.gitignore');
    expect(s.repo.files.map((f) => f.name)).not.toContain('CLAUDE.md');
    expect(s.harness.files.map((f) => f.name)).toContain('install.sh');
    expect(s.files.every((f) => f.mark === '+')).toBe(true);
  });

  it('links blocks to files and labels origins with names', () => {
    const doc = load('workflow.json');
    const t = compileDoc(doc).tree!;
    const wf = doc.workflows.find((w) => w.id === doc.root)!;
    const step = wf.steps.find((s) => s.kind === 'agent')!;
    const files = filesOfStep(t, { workflow: wf.id, step: step.id });
    expect(files.size).toBeGreaterThan(0);
    const mine = (l: { origin: { kind: string; id: string } }) => l.origin.kind === 'step' && l.origin.id === step.id;
    const f = t.files.find((x) => files.has(x.path) && x.lines.some(mine))!;
    const o = f.lines.find(mine)!.origin;
    expect(viewOrigin(o, doc).label).toBe(step.name);
  });

  it('diffs lines', () => {
    const d = lineDiff('a\nb\nc\n', 'a\nB\nc\nd\n');
    expect(d.map((l) => l.op + l.text)).toEqual([' a', '-b', '+B', ' c', '+d']);
  });
});
