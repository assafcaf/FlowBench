/** Find: the Library's entities by their words, and every project's workflows through the Registry's catalog (docs/library-spec.md §5). */
import { LIBRARY_LIMITS, type EntitySummary } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { CATALOG_PAGES, findEntities, readCatalog, snippetOf, wordsOf } from '../src/index.js';
import { catalogEntry, catalogOf, changed, doc, entity, plugin, refused, rig, testRanker } from './support.js';

async function stocked() {
  const r = rig();
  for (const n of ['researcher', 'architect', 'implementer', 'reviewer']) await r.must('entity.create', { kind: 'agent', definition: entity('agent', n), note: '' });
  await r.must('entity.create', { kind: 'plugin', definition: plugin('jira', 'Find, create and move Jira issues for the tracker'), note: '' });
  await r.must('entity.create', { kind: 'plugin', definition: plugin('linear', 'Linear issues: the tracker for small teams'), note: '' });
  await r.must('entity.create', { kind: 'rule', definition: entity('rule', 'tests-with-change'), note: '' });
  return r;
}

describe('find.entities', () => {
  it('holds every word: in the name first, then the description, whole words above their start (LIB44)', async () => {
    const r = await stocked();
    const t = await r.must('find.entities', { query: 'tracker issues' });
    expect(t.items.map((h) => h.name)).toEqual(['jira', 'linear']);
    expect(t.items[0]?.reasons).toEqual([{ label: 'Description', snippet: 'Find, create and move Jira issues for the tracker', marks: ['tracker', 'issues'] }]);
    const name = await r.must('find.entities', { query: 'jira' });
    expect(name.items.map((h) => [h.name, h.score])).toEqual([['jira', 12]]);
    expect(name.items[0]?.reasons[0]).toEqual({ label: 'Name', marks: ['jira'] });
    const prefix = await r.must('find.entities', { query: 'rev' });
    expect(prefix.items.map((h) => h.name)).toEqual(['reviewer']);
    expect(await r.must('find.entities', { query: 'tracker nothing' })).toEqual({ items: [] });
  });

  it('keeps to one kind when asked, and to its limit, ties by kind then name (LIB45)', async () => {
    const r = await stocked();
    expect((await r.must('find.entities', { query: 'tracker', kind: 'agent' })).items).toEqual([]);
    const all = await r.must('find.entities', { query: 'e' });
    expect(all.items.length).toBeGreaterThan(2);
    const kinds = all.items.map((h) => h.kind);
    expect(kinds.indexOf('rule')).toBeGreaterThan(kinds.lastIndexOf('agent'));
    expect((await r.must('find.entities', { query: 'e', limit: 2 })).items).toHaveLength(2);
  });

  it('ranks the same entities and words the same way every time (LIB46, L14)', () => {
    const at = '2026-12-02T09:00:00.000Z';
    const e = (kind: EntitySummary['kind'], name: string, description: string): EntitySummary => ({ kind, name, description, revision: 1, latest: 1, hash: `sha256:${'a'.repeat(64)}`, createdAt: at, updatedAt: at });
    const list = [e('script', 'plan-check', 'Checks the plan'), e('agent', 'planner', 'Writes the plan'), e('skill', 'write-plan', ''), e('agent', 'replanner', 'Plans again'), e('agent', 'plan', '')];
    const once = findEntities('plan', list, 10);
    expect(once.map((h) => [h.kind, h.name, h.score])).toEqual([
      ['agent', 'plan', 12],
      ['skill', 'write-plan', 4],
      ['script', 'plan-check', 4],
      ['agent', 'planner', 2],
      ['agent', 'replanner', 1],
    ]);
    expect(findEntities('plan', [...list].reverse(), 10)).toEqual(once);
    expect(findEntities('!!!', list, 10)).toEqual([]);
    expect(findEntities('plan', list, 10)[0]?.reasons).toEqual([{ label: 'Name', marks: ['plan'] }]);
  });

  it('cuts a long description to a window around the first word it found (LIB47)', () => {
    const text = `${'lorem '.repeat(60)}the tracker sits here ${'ipsum '.repeat(60)}`;
    const s = snippetOf(text, new Set(['tracker']));
    expect(s.length).toBeLessThanOrEqual(162);
    expect(s).toContain('tracker');
    expect(s.startsWith('…')).toBe(true);
    expect(s.endsWith('…')).toBe(true);
    expect(snippetOf('short', new Set(['x']))).toBe('short');
    expect(snippetOf('word '.repeat(60), new Set(['absent'])).startsWith('word')).toBe(true);
    expect(snippetOf(`${'x '.repeat(80)}end.*`, new Set(['end.*'])).length).toBeGreaterThan(0);
    expect(wordsOf('Jira, GitHub-Issues & 3 Müller')).toEqual(['jira', 'github', 'issues', '3', 'müller']);
  });
});

describe('find.workflows', () => {
  it('ranks the workflows of every live project at its newest version (LIB48)', async () => {
    const catalog = catalogOf([catalogEntry('shop', 'Shop'), catalogEntry('mini', 'Mini', doc('mini'), 3)]);
    const ranker = testRanker();
    const r = rig({ catalog, ranker });
    const all = await r.must('find.workflows', { query: 'feature' });
    expect(all).toEqual({ items: [{ project: 'shop', projectName: 'Shop', version: 1, workflow: 'main', name: 'Feature', score: 1, coverage: 1, reasons: [{ label: 'Name', marks: ['Feature'] }] }], searched: 2, complete: true });
    expect(ranker.asked).toEqual([{ query: 'feature', projects: ['mini', 'shop'], limit: 20 }]);
    const mini = await r.must('find.workflows', { query: 'mini', limit: 5 });
    expect(mini.items.map((h) => [h.project, h.version])).toEqual([['mini', 3]]);
  });

  it('searches one project when asked, and none that is not live (LIB49)', async () => {
    const many = Array.from({ length: 250 }, (_, i) => catalogEntry(`p${String(i).padStart(3, '0')}`));
    const catalog = catalogOf(many);
    const ranker = testRanker();
    const r = rig({ catalog, ranker });
    const one = await r.must('find.workflows', { query: 'feature', project: 'p120' });
    expect(one.items.map((h) => h.project)).toEqual(['p120']);
    expect(one.searched).toBe(1);
    expect(catalog.pages).toBe(2);
    const none = await r.must('find.workflows', { query: 'feature', project: 'p1200' });
    expect(none).toEqual({ items: [], searched: 0, complete: true });
    const past = await r.must('find.workflows', { query: 'feature', project: 'zzz' });
    expect(past).toEqual({ items: [], searched: 0, complete: true });
    expect(ranker.asked).toHaveLength(1);
  });

  it('says when the catalog holds more projects than one search reads, never cutting silently (LIB50, L15)', async () => {
    const many = Array.from({ length: LIBRARY_LIMITS.catalogProjects + 5 }, (_, i) => catalogEntry(`p${String(i).padStart(4, '0')}`));
    const r = rig({ catalog: catalogOf(many) });
    const a = await r.must('find.workflows', { query: 'feature', limit: 1 });
    expect(a).toMatchObject({ searched: LIBRARY_LIMITS.catalogProjects, complete: false });
    expect(a.items).toHaveLength(1);
  });

  it('a catalog that breaks its contract fails the search as unavailable, reported (LIB51)', async () => {
    const page = (p: unknown) => ({ page: () => Promise.resolve(p) });
    const entry = catalogEntry('a');
    let calls = 0;
    const endless = { page: () => Promise.resolve({ items: [catalogEntry(`p${String(++calls).padStart(6, '0')}`)], next: 'x' }) };
    for (const [catalog, words] of [
      [page({ items: 'none' }), "The Registry's catalog answered in a shape the Library does not read"],
      [page({ items: [entry, entry] }), 'gave a after a; its pages must rise in id order'],
      [page({ items: [], next: 'a' }), 'gave an empty page with a next page after it'],
      [endless, `gave more than ${String(CATALOG_PAGES)} pages without ending`],
    ] as const) {
      const r = rig({ catalog });
      const e = await refused(r.send('find.workflows', { query: 'x', project: 'zzzzzzz' }));
      expect(e.code).toBe('unavailable');
      expect(e.message).toContain(words);
      expect(r.errors).toHaveLength(1);
    }
    await expect(readCatalog(page({ items: [] }), undefined)).resolves.toEqual({ candidates: [], complete: true });
  });

  it('a ranker can never invent a workflow, repeat one, or give more than asked (LIB52)', async () => {
    const bad = (answer: unknown) => ({ ranker: 'bad ranker', asked: [], rank: () => Promise.resolve(answer) });
    const hit = { project: 'shop', workflow: 'main', name: 'Feature', score: 1, coverage: 1, reasons: [] };
    for (const [answer, words] of [
      [[{ ...hit, score: 0 }], 'answered in a shape the Library does not read'],
      [[{ ...hit, project: 'elsewhere' }], 'named project elsewhere, which was not searched'],
      [[{ ...hit, workflow: 'made-up' }], 'named workflow made-up, which shop v1 does not hold'],
      [[hit, hit], 'named shop/main twice'],
      [[hit, hit, hit], 'gave 3 hits where at most 2 were asked for'],
    ] as const) {
      const r = rig({ catalog: catalogOf([catalogEntry('shop')]), ranker: bad(answer) });
      const e = await refused(r.send('find.workflows', { query: 'x', limit: 2 }));
      expect(e.code).toBe('unavailable');
      expect(e.message).toContain(words);
    }
  });

  it('asks no ranker when there is nothing to search (LIB53)', async () => {
    const ranker = testRanker();
    const r = rig({ ranker });
    expect(await r.must('find.workflows', { query: 'anything' })).toEqual({ items: [], searched: 0, complete: true });
    expect(ranker.asked).toEqual([]);
    expect(changed({ name: 'x' }, 'y')).toEqual({ name: 'x', description: 'y' });
  });
});
