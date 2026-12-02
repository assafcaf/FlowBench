/** The compiler's side of the Library's ports: the Judge and the Ranker answer as library/1.0's ports read them. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DefinitionProblem, FindReason } from '@flowbench/contracts';
import { parseWorkflow, type WorkflowFile } from '@flowbench/schema';
import { describe, expect, it } from 'vitest';
import { judgeEntity, rankCatalog } from '../../src/index.js';

const read = (name: string): WorkflowFile => {
  const parsed = parseWorkflow(JSON.parse(readFileSync(fileURLToPath(new URL(`../../../../examples/dogfood/${name}.workflow.json`, import.meta.url)), 'utf8')));
  if (!parsed.ok) throw new Error(`examples/dogfood/${name} is not a workflow file`);
  return parsed.value;
};
const feature = read('feature');
const mini = read('mini');

describe('judgeEntity', () => {
  it('passes every entity of a real workflow, of every kind it holds', () => {
    const lib = feature.library;
    const all: Array<['agent' | 'skill' | 'rule' | 'artifact' | 'script', { name: string }[]]> = [
      ['agent', lib.agents],
      ['skill', lib.skills],
      ['rule', lib.rules],
      ['artifact', lib.artifacts],
      ['script', lib.scripts],
    ];
    for (const [kind, list] of all) for (const e of list) expect(judgeEntity(kind, e), `${kind} ${e.name}`).toEqual({ ok: true });
  });

  it('names what breaks the schema of the kind, by field', () => {
    const r = judgeEntity('agent', { name: 'x', description: 'd', system: 's', model: 'sonnet', colour: 'red' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    for (const p of r.problems) expect(DefinitionProblem.safeParse(p).success).toBe(true);
    const missing = judgeEntity('skill', { name: 'x' });
    expect(missing.ok ? [] : missing.problems.map((p) => p.where)).toContain('description');
  });

  it('refuses a plugin that holds a credential or cannot be reached, and passes one that names it (F22, F23)', () => {
    const server = { name: 'gh', transport: 'http', url: 'https://api.githubcopilot.com/mcp/' };
    expect(judgeEntity('plugin', { name: 'github', description: 'GitHub', servers: [{ ...server, headers: { Authorization: 'Bearer ${GITHUB_TOKEN}' } }] })).toEqual({ ok: true });
    const secret = judgeEntity('plugin', { name: 'github', description: 'GitHub', servers: [{ ...server, headers: { Authorization: 'Bearer ghp_abcdefghijklmnopqrstuvwxyz0123' } }] });
    expect(secret.ok).toBe(false);
    if (!secret.ok) {
      expect(secret.problems[0]?.message).toContain('holds a credential');
      expect(secret.problems[0]?.where).toBe('servers.0.headers.Authorization');
    }
    const bad = judgeEntity('plugin', { name: 'github', servers: [server] });
    expect(bad.ok ? [] : bad.problems.map((p) => p.where)).toContain('description');
    const notObject = judgeEntity('rule', 'just text');
    expect(notObject.ok ? 'passed' : notObject.problems[0]?.where).toBeUndefined();
    const none = judgeEntity('plugin', { name: 'empty', description: 'Nothing', servers: [] });
    expect(none.ok ? '' : none.problems[0]?.message).toContain('has no server');
  });
});

describe('rankCatalog', () => {
  const candidates = [
    { project: 'shop', projectName: 'Shop', version: 2, doc: feature },
    { project: 'mini', projectName: 'Mini', version: 1, doc: mini },
    { project: 'odd', projectName: 'Odd', version: 1, doc: { workflows: 'not a list' } },
  ];

  it('ranks workflows by their words, naming the project and the workflow, in the shape the Library proves', () => {
    const hits = rankCatalog('feature', candidates, 5);
    expect(hits[0]).toMatchObject({ project: 'shop', workflow: 'main' });
    for (const h of hits) {
      expect(h.score).toBeGreaterThan(0);
      expect(h.coverage).toBeGreaterThanOrEqual(0);
      expect(h.coverage).toBeLessThanOrEqual(1);
      expect(h.reasons.length).toBeLessThanOrEqual(3);
      for (const r of h.reasons) expect(FindReason.safeParse(r).success).toBe(true);
    }
    expect(rankCatalog('zzzzqqq', candidates, 5)).toEqual([]);
    const long = { ...feature, workflows: feature.workflows.map((w) => ({ ...w, name: `Release ${'train '.repeat(60)}`, description: `${'filler words here '.repeat(30)} ships the zebra release ${'more filler '.repeat(30)}` })) };
    const [hit] = rankCatalog('zebra', [{ project: 'long', projectName: 'Long', version: 1, doc: long }], 1);
    expect(hit?.project).toBe('long');
    expect(hit?.name.length).toBe(200);
    expect(hit?.reasons.some((r) => r.snippet?.includes('zebra'))).toBe(true);
    expect(rankCatalog('feature', candidates, 1)).toHaveLength(1);
  });
});
