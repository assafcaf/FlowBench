/** T09 Dress / export: the zip is the CLI's FileTree byte for byte with exec bits; plans from a
 *  folder snapshot, a sample repo or a pasted --json. */
import { planDress } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { unzipSync, strFromU8 } from 'fflate';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileDoc } from '../../src/preview/compile';
import { ACTION, consequences, mergeLines, orderSteps, parsePlan, pathsToRead, planFor, planLine, prText, sampleSnapshot, snapshotFromDir, type DirLike } from '../../src/export/target';
import { runEntries, startCommand } from '../../src/export/run';
import { zipTree } from '../../src/export/zip';

const root = join(__dirname, '..', '..', '..', '..');
const doc = JSON.parse(readFileSync(join(root, 'fixtures', 'pad-like', 'workflow.json'), 'utf8')) as WorkflowFile;
const tree = compileDoc(doc).tree!;

/** Unix modes from the zip's central directory (external attributes >> 16). */
function modes(zip: Uint8Array): Record<string, number> {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let e = zip.length - 22;
  while (v.getUint32(e, true) !== 0x06054b50) e--;
  let p = v.getUint32(e + 16, true);
  const n = v.getUint16(e + 10, true);
  const out: Record<string, number> = {};
  for (let i = 0; i < n; i++) {
    const nameLen = v.getUint16(p + 28, true);
    const extra = v.getUint16(p + 30, true);
    const comment = v.getUint16(p + 32, true);
    const made = v.getUint8(p + 5);
    const attrs = v.getUint32(p + 38, true);
    const name = strFromU8(zip.subarray(p + 46, p + 46 + nameLen));
    out[name] = made === 3 ? (attrs >>> 16) & 0o777 : -1;
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

describe('zip', () => {
  const zip = zipTree(tree);
  it('holds exactly the FileTree at harness paths', () => {
    const files = unzipSync(zip);
    expect(Object.keys(files).sort()).toEqual(tree.files.map((f) => f.path).sort());
    for (const f of tree.files) expect(strFromU8(files[f.path]!)).toBe(f.content);
    expect(Object.keys(files)).toContain('harness.json');
    expect(Object.keys(files)).toContain('harness.lock.json');
  });
  it('keeps exec bits (755 for every executable, every .sh)', () => {
    const m = modes(zip);
    for (const f of tree.files) expect(m[f.path]).toBe(f.executable ? 0o755 : 0o644);
    for (const f of tree.files.filter((x) => x.path.endsWith('.sh'))) expect(m[f.path]).toBe(0o755);
  });
  it('is deterministic', () => {
    expect(zipTree(tree)).toEqual(zip);
  });
});

/** An in-memory folder with the DirLike API. */
function fakeDir(files: Record<string, string>, name = 'repo'): DirLike {
  const sub = (prefix: string, nm: string): DirLike => ({
    kind: 'directory',
    name: nm,
    async getDirectoryHandle(n) {
      const p = prefix + n + '/';
      if (!Object.keys(files).some((k) => k.startsWith(p))) throw new Error('NotFound');
      return sub(p, n);
    },
    async getFileHandle(n) {
      const p = prefix + n;
      if (!(p in files)) throw new Error('NotFound');
      return { getFile: async () => ({ text: async () => files[p]! }) };
    },
  });
  return sub('', name);
}

describe('dress plan', () => {
  it('reads a picked folder into the snapshot planDress needs', async () => {
    const snap = await snapshotFromDir(fakeDir({ '.git/HEAD': 'ref: refs/heads/main\n', 'CLAUDE.md': '# x\n', '.claude/settings.json': '{}\n' }), tree);
    expect(snap.git.isRepo).toBe(true);
    expect(Object.keys(snap.files).sort()).toEqual(['.claude/settings.json', 'CLAUDE.md']);
    const p = planFor(tree, snap);
    expect(p.blockers).toEqual([]);
    expect(p.summary.create).toBeGreaterThan(0);
    expect(p.harness.hash).toBe(tree.hash);
    expect(pathsToRead(tree)).toContain('.gitignore');
  });

  it('a re-dress reads the lock and base copies', async () => {
    const first = planDress(tree, { files: {}, base: {}, git: { isRepo: true, dirtyPaths: [] } });
    const repo: Record<string, string> = { '.git/HEAD': 'x', '.flowbench/lock.json': JSON.stringify(first.lock) };
    for (const s of first.steps) if (s.content !== undefined) {
      repo[s.path] = s.content;
      repo['.flowbench/base/' + s.path + '.base'] = s.content;
    }
    const snap = await snapshotFromDir(fakeDir(repo), tree);
    expect(snap.lock?.harness.hash).toBe(tree.hash);
    const again = planFor(tree, snap);
    expect(again.steps.every((s) => s.action === 'skip' || s.action === 'keep')).toBe(true);
  });

  it('sample repo: conflicts first, merges into settings', () => {
    const plan = planFor(tree, sampleSnapshot(tree));
    const rows = orderSteps(plan.steps);
    expect(rows[0]!.action).toBe('conflict');
    expect(rows.map((r) => ACTION[r.action].order)).toEqual([...rows.map((r) => ACTION[r.action].order)].sort((a, b) => a - b));
    expect(prText(plan, 'UNDO')).toContain('Conflicts to resolve');
    expect(prText(plan, 'UNDO')).toContain('Undo with `UNDO`');
    expect(planLine(plan)).toBe(`${plan.summary.create} to create, ${(plan.summary.update ?? 0) + (plan.summary.merge ?? 0) + (plan.summary.backup ?? 0)} to update, 1 conflict`);
  });

  it('reads a pasted --json plan and refuses junk', () => {
    const plan = planFor(tree, sampleSnapshot(tree));
    const r = parsePlan(JSON.stringify(plan));
    expect(r.ok && r.plan.harness.hash).toBe(tree.hash);
    expect(parsePlan('{"plan":' + JSON.stringify(plan) + '}').ok).toBe(true);
    expect(parsePlan('nope').ok).toBe(false);
    expect(parsePlan('{"a":1}').ok).toBe(false);
  });
});

describe('plan as consequences', () => {
  it('a merged settings.json keeps every entry of yours (nothing marked removed) and marks ours', () => {
    const snap = sampleSnapshot(tree);
    const plan = planFor(tree, snap);
    const s = plan.steps.find((x) => x.path === '.claude/settings.json')!;
    const lines = mergeLines(snap.files['.claude/settings.json']!, s.content!)!;
    expect(lines.map((l) => l.text).join('\n') + '\n').toBe(s.content);
    expect(lines.find((l) => l.text.includes('Bash(npm test)'))!.ours).toBe(false);
    expect(lines.find((l) => l.text.includes('"model": "sonnet"'))!.ours).toBe(false);
    expect(lines.find((l) => l.text.includes('git commit'))!.ours).toBe(true);
  });

  it('lists new grants, blocks and agent hooks as their own rows; rules you have are not new', () => {
    const snap = sampleSnapshot(tree);
    const c = consequences(planFor(tree, snap), snap.files);
    const of = (k: string) => c.find((x) => x.key === k)?.items.map((i) => i.text) ?? [];
    expect(of('grants')).toContain('git commit *');
    // the platform grants itself nothing (ADR-0042)
    expect(of('grants').join(' ')).not.toMatch(/fb\.sh|git merge|git branch/);
    expect(of('grants')).not.toContain('npm test');
    expect(of('blocks')).toContain('git push *');
    expect(of('exec')).toContain('.flowbench/bin/fb.sh');
    // owner.md is a conflict in the sample (not written), so its hook shows on a fresh repo only
    expect(of('hooks').some((h) => h.startsWith('owner:'))).toBe(false);
    const fresh = consequences(planFor(tree, { files: {}, base: {}, git: { isRepo: true, dirtyPaths: [] } }));
    expect(fresh.find((x) => x.key === 'hooks')!.items.some((h) => h.text === 'owner: PreToolUse on Edit|Write')).toBe(true);
  });
});

describe('run it', () => {
  it('reads the entries and stops from manifest.json, in order, with gates, loops and nested stops', () => {
    const [e] = runEntries(tree);
    expect(e!.command).toBe('/ship');
    expect(e!.stops.map((s) => s.kind)[0]).toBe('trigger');
    expect(e!.stops.at(-1)!.kind).toBe('end');
    const gate = e!.stops.find((s) => s.kind === 'gate')!;
    expect(gate.loop?.max).toBeGreaterThan(0);
    expect(e!.stops.find((s) => s.kind === 'workflow')!.inner!.some((s) => s.fanOut)).toBe(true);
    expect(startCommand('claude', e!)).toEqual({ cli: 'claude', type: '/ship <request>' });
    expect(startCommand('codex', e!).type).toBe('$ship <request>');
  });
});
