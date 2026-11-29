/**
 * Harness targets in the editor: turning targets on and off (at least one), each target's model
 * map, an agent's model per target and where it comes from, each target's T-rule findings, and
 * the compile preview's files grouped by owner (shared once, then each target).
 */
import { describe, expect, it } from 'vitest';
import type { WorkflowFile } from '@flowbench/schema';
import { exampleDoc } from '../../src/store/persist';
import { compileDoc, diffTrees, displayTree } from '../../src/preview/compile';
import { aliasesInUse, degrades, modelOn, ownerOfFile, setTargetModel, targetIds, targetsOf, toggleTarget } from '../../src/targets/targets';

const withTargets = (ids: Array<'claude' | 'codex' | 'pi'>): WorkflowFile => {
  const d = structuredClone(exampleDoc());
  for (const id of ids) toggleTarget(d, id, true);
  if (!ids.includes('claude')) toggleTarget(d, 'claude', false);
  return d;
};

describe('targets on the workflow', () => {
  it('defaults to Claude Code, adds in a fixed order, keeps at least one, and drops back to the default', () => {
    const d = structuredClone(exampleDoc());
    expect(targetIds(d)).toEqual(['claude']);
    toggleTarget(d, 'pi', true);
    toggleTarget(d, 'codex', true);
    expect(targetIds(d)).toEqual(['claude', 'codex', 'pi']);
    toggleTarget(d, 'claude', false);
    toggleTarget(d, 'codex', false);
    toggleTarget(d, 'pi', false); // the last one stays
    expect(targetIds(d)).toEqual(['pi']);
    toggleTarget(d, 'claude', true);
    toggleTarget(d, 'pi', false);
    expect(d.harness.targets).toBeUndefined(); // only Claude Code, nothing set: the default
  });

  it('keeps a model map per target, and an agent resolves its model per target', () => {
    const d = withTargets(['claude', 'codex', 'pi']);
    const aliases = aliasesInUse(d);
    expect(aliases.length).toBeGreaterThan(0);
    const alias = aliases[0]!;
    setTargetModel(d, 'codex', alias, 'gpt-5.5-codex');
    const agent = d.library.agents.find((a) => a.model === alias)!;
    const [claude, codex, pi] = targetsOf(d);
    expect(modelOn(agent, claude!)).toEqual({ model: alias, from: 'agent' });
    expect(modelOn(agent, codex!)).toEqual({ model: 'gpt-5.5-codex', from: 'alias map' });
    expect(modelOn(agent, pi!)).toEqual({ model: alias, from: 'model as pattern' });
    expect(modelOn({ ...agent, models: { pi: 'anthropic/claude-sonnet-5' } }, pi!)).toEqual({ model: 'anthropic/claude-sonnet-5', from: 'agent' });
    expect(modelOn({ model: 'inherit' }, codex!)).toEqual({ from: 'CLI default' });
    expect(modelOn({}, claude!)).toEqual({ from: 'session' });
    setTargetModel(d, 'codex', alias, '');
    expect(d.harness.targets!.find((t) => t.id === 'codex')!.models).toBeUndefined();
  });

  it('lists what each target cannot carry (T rules), per target', () => {
    const d = withTargets(['claude', 'codex', 'pi']);
    d.library.agents[0]!.memory = 'project';
    const deg = degrades(d);
    expect(Object.keys(deg)).toEqual(['claude', 'codex', 'pi']);
    expect(deg.claude!.every((x) => /^T/.test(x.rule))).toBe(true);
    expect(deg.codex!.some((x) => x.rule === 'T5' && /memory/.test(x.message))).toBe(true);
    expect(deg.pi!.some((x) => x.rule === 'T5')).toBe(true);
    expect(deg.claude!.some((x) => x.rule === 'T5' && /memory/.test(x.message))).toBe(false);
  });
});

describe('compile preview by owner', () => {
  it('groups repo files into Shared and one section per target, each file once', () => {
    const d = withTargets(['claude', 'codex']);
    const r = compileDoc(d, undefined, targetIds(d));
    expect(r.ok).toBe(true);
    const tree = r.tree!;
    const shown = displayTree(tree, diffTrees(undefined, tree));
    expect(shown.groups.map((g) => g.owner)).toEqual(['shared', 'claude', 'codex']);
    const count = (dir: (typeof shown.groups)[number]['dir']): number => dir.files.length + dir.dirs.reduce((n, x) => n + count(x), 0);
    const inGroups = shown.groups.reduce((n, g) => n + count(g.dir), 0);
    expect(inGroups).toBe(tree.files.filter((f) => f.target).length);
    for (const f of tree.files.filter((x) => x.target)) expect(['shared', 'claude', 'codex']).toContain(ownerOfFile(f));
    expect(ownerOfFile({})).toBe('harness');
  });

  it('a Claude-only workflow has no target sections beyond shared and claude', () => {
    const d = structuredClone(exampleDoc());
    const tree = compileDoc(d).tree!;
    const owners = displayTree(tree, diffTrees(undefined, tree)).groups.map((g) => g.owner);
    expect(owners.every((o) => o === 'shared' || o === 'claude')).toBe(true);
  });
});
