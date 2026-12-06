/** Import workflows into a file that has its own (authoring QA 9): the Library merged by content,
 *  a real clash decided by the person, never by the importer. Fixture: fixtures/pad-like. */
import { describe, expect, it } from 'vitest';
import type { WorkflowFile } from '@flowbench/schema';
import { baseOf, clashKey, importClashes, importRefusal, importWorkflows, setBase, validate, type ClashChoice } from '../../src/index.js';
import { padLike } from '../validate/helpers.js';
import { must } from '../../src/fault.js';

const errors = (d: WorkflowFile) => validate(d).filter((x) => x.level === 'error').map((x) => x.message);
const first = (d: WorkflowFile) => must(d.library.agents[0], 'an agent in pad-like');
const none = new Map<string, ClashChoice>();
const agentsOf = (d: WorkflowFile, wf: string) => d.workflows.filter((w) => w.id === wf).flatMap((w) => w.steps.flatMap((s) => (s.kind === 'agent' ? [s.agent] : [])));

describe('importWorkflows', () => {
  it('the same Library content is the same entity: kept once, nothing to decide', () => {
    const here = padLike();
    const { file, root, workflows, added, same } = importWorkflows(here, padLike(), none);
    expect(importClashes(here, padLike())).toEqual([]);
    expect(added).toEqual([]);
    expect(same.length).toBeGreaterThan(0);
    expect(file.library).toEqual(here.library);
    // every imported workflow got a free id and name, the root first; the open file's root stays
    expect(root).not.toBe(here.root);
    expect(workflows[0]).toBe(root);
    expect(file.root).toBe(here.root);
    expect(new Set(file.workflows.map((w) => w.id)).size).toBe(here.workflows.length * 2);
    expect(new Set(file.workflows.map((w) => w.name)).size).toBe(here.workflows.length * 2);
    // nested workflow blocks follow their workflow's new id
    const nested = file.workflows.filter((w) => workflows.includes(w.id)).flatMap((w) => w.steps.flatMap((s) => (s.kind === 'workflow' ? [s.workflow] : [])));
    for (const id of nested) expect(workflows).toContain(id);
    expect(errors(file)).toEqual([]);
  });

  it('leaves both inputs as they were', () => {
    const here = padLike();
    const them = padLike();
    first(them).system = 'theirs';
    const before = [structuredClone(here), structuredClone(them)];
    importWorkflows(here, them, new Map([[clashKey({ kind: 'agent', name: first(them).name }), 'rename']]));
    expect([here, them]).toEqual(before);
  });

  it('a name used for different content is a clash; nothing is imported until the person decides it', () => {
    const here = padLike();
    const them = padLike();
    const name = first(them).name;
    first(them).system = 'A different role.';
    const clashes = importClashes(here, them);
    expect(clashes).toEqual([{ kind: 'agent', name }]);
    expect(importRefusal(clashes, none)).toBe(`Choose what to do with the agent "${name}": both files have one by that name, with different content.`);
    expect(() => importWorkflows(here, them, none)).toThrow(/Choose what to do/);
  });

  it('rename adds theirs under a free name, and only the imported blocks use it', () => {
    const here = padLike();
    const them = padLike();
    const name = must(them.library.agents.find((a) => agentsOf(them, them.root).includes(a.name)), 'an agent the root uses').name;
    must(them.library.agents.find((a) => a.name === name), name).system = 'A different role.';
    const r = importWorkflows(here, them, new Map([[`agent:${name}`, 'rename']]));
    expect(r.renamed).toEqual([{ kind: 'agent', name, to: `${name}-2` }]);
    expect(r.added).toEqual([{ kind: 'agent', name: `${name}-2` }]);
    expect(r.file.library.agents.find((a) => a.name === `${name}-2`)?.system).toBe('A different role.');
    expect(r.file.library.agents.find((a) => a.name === name)).toEqual(here.library.agents.find((a) => a.name === name));
    expect(agentsOf(r.file, r.root)).toContain(`${name}-2`);
    expect(agentsOf(r.file, r.root)).not.toContain(name);
    expect(agentsOf(r.file, here.root)).toEqual(agentsOf(here, here.root));
    expect(errors(r.file)).toEqual([]);
  });

  it('mine keeps the entity here, and the imported blocks use it', () => {
    const here = padLike();
    const them = padLike();
    const name = first(them).name;
    first(them).system = 'A different role.';
    const r = importWorkflows(here, them, new Map([[`agent:${name}`, 'mine']]));
    expect(r.kept).toEqual([{ kind: 'agent', name }]);
    expect(r.file.library).toEqual(here.library);
    expect(errors(r.file)).toEqual([]);
  });

  it('a new entity is added; a parameter clash can only keep the one here', () => {
    const here = padLike();
    const them = padLike();
    them.library.rules.push({ name: 'only-theirs', text: 'Say hello.', appliesTo: '*' });
    them.params = [...(them.params ?? []), { name: 'zz_new', description: 'new', scope: 'compile', value: '1' }];
    const r = importWorkflows(here, them, none);
    expect(r.added).toEqual([{ kind: 'rule', name: 'only-theirs' }, { kind: 'param', name: 'zz_new' }]);
    const p = padLike();
    p.params = [{ name: 'shared_p', description: 'theirs', scope: 'compile', value: 'b' }];
    const h = padLike();
    h.params = [{ name: 'shared_p', description: 'mine', scope: 'compile', value: 'a' }];
    expect(importRefusal(importClashes(h, p), new Map([['param:shared_p', 'rename']]))).toMatch(/can only keep the one here/);
    expect(importWorkflows(h, p, new Map([['param:shared_p', 'mine']])).file.params).toEqual(h.params);
  });

  it('a started workflow brought in gets a slash command no workflow here uses', () => {
    const here = padLike();
    const r = importWorkflows(here, padLike(), none);
    const cmds = r.file.workflows.flatMap((w) => w.steps.flatMap((s) => (s.kind === 'trigger' && s.on !== 'called' ? [s.command ?? s.id] : [])));
    expect(new Set(cmds).size).toBe(cmds.length);
  });
});

describe('importWorkflows: where copies came from', () => {
  const H = `sha256:${'a'.repeat(64)}`;
  it('travels with an added entity, under its new name when it was renamed; the same content keeps ours', () => {
    const here = padLike();
    const them = padLike();
    const a = first(them);
    a.system = 'theirs';
    setBase(them, 'agent', a.name, { version: 4, hash: H });
    setBase(them, 'skill', 'write-plan', { version: 2, hash: H });
    const { file, renamed } = importWorkflows(here, them, new Map([[clashKey({ kind: 'agent', name: a.name }), 'rename']]));
    const to = must(renamed[0], 'the renamed agent').to;
    expect(baseOf(file, 'agent', to)).toEqual({ version: 4, hash: H });
    expect(baseOf(file, 'agent', a.name)).toBeUndefined();
    // same content here, no base here: theirs is taken
    expect(baseOf(file, 'skill', 'write-plan')).toEqual({ version: 2, hash: H });
  });
});
