/** Queries never write (docs/library-spec.md §4). */
import type { LibraryQueries } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { catalogEntry, catalogOf, entity, rig } from './support.js';

describe('queries', () => {
  it('never write: every query type, answered or refused, leaves the store as it was (LIB61)', async () => {
    const r = rig({ catalog: catalogOf([catalogEntry('shop')]) });
    await r.must('entity.create', { kind: 'agent', definition: entity('agent', 'architect'), note: '' });
    const before = JSON.stringify(await r.must('events.read', { after: 0 }));
    const bodies: Record<keyof typeof LibraryQueries, unknown[]> = {
      'entity.list': [{ kind: 'agent' }, { kind: 'x' }],
      'entity.get': [{ kind: 'agent', name: 'architect' }, { kind: 'agent', name: 'ghost' }],
      'entity.versions': [{ kind: 'agent', name: 'architect' }, { kind: 'agent', name: 'ghost' }],
      'entity.version': [{ kind: 'agent', name: 'architect', version: 1 }, { kind: 'agent', name: 'architect', version: 2 }],
      'entity.match': [{ kind: 'agent', definition: entity('agent', 'architect') }, { kind: 'agent', definition: {} }],
      'find.entities': [{ query: 'architect' }, { query: '' }],
      'find.workflows': [{ query: 'feature' }, { query: 'feature', project: 'X' }],
      'events.read': [{ after: 0 }, { after: 'x' }],
    };
    let answered = 0;
    let refused = 0;
    for (const [type, list] of Object.entries(bodies)) {
      for (const body of list) {
        const a = await r.send(type as keyof typeof LibraryQueries, body);
        if (a.ok) answered++;
        else refused++;
      }
    }
    expect([answered, refused]).toEqual([8, 8]);
    expect(JSON.stringify(await r.must('events.read', { after: 0 }))).toBe(before);
    expect(r.judge.calls).toBe(1);
  });
});
