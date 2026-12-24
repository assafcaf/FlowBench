/** A query changes nothing (S42, the envelope's rule): no query path writes, whatever it is asked. */
import type { RegistryQueries } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { SqliteRegistryStore, type RegistryStore } from '../src/index.js';
import { changed, doc, envelope, rig } from './support.js';

describe('queries', () => {
  it('never write: every query type, answered or refused, leaves the store as it was (REG17)', async () => {
    const inner = new SqliteRegistryStore(':memory:');
    let writes = 0;
    const store: RegistryStore = Object.assign(Object.create(inner) as SqliteRegistryStore, {
      write: (...a: Parameters<RegistryStore['write']>) => {
        writes++;
        return inner.write(...a);
      },
      recordResult: (...a: Parameters<RegistryStore['recordResult']>) => {
        writes++;
        return inner.recordResult(...a);
      },
      withdrawResult: (...a: Parameters<RegistryStore['withdrawResult']>) => {
        writes++;
        return inner.withdrawResult(...a);
      },
      writeProposal: (...a: Parameters<RegistryStore['writeProposal']>) => {
        writes++;
        return inner.writeProposal(...a);
      },
    });
    const r = rig({ store });
    await r.must('project.create', { project: 'mini', name: 'Mini', doc: doc(), note: '' });
    await r.must('draft.save', { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'broken') });
    await r.must('version.publish', { project: 'mini', expectedRevision: 2, note: '' });
    const before = { writes, events: await r.must('events.read', { after: 0 }), project: await r.must('project.get', { project: 'mini' }), compiles: r.definitions.calls };
    const bodies: Record<keyof typeof RegistryQueries, unknown[]> = {
      'project.list': [{}, { after: 'a', limit: 1 }, { limit: 0 }],
      'project.get': [{ project: 'mini' }, { project: 'nope' }],
      'draft.get': [{ project: 'mini' }, { project: 'nope' }],
      'version.list': [{ project: 'mini' }, { project: 'nope' }, { project: 'mini', before: 1 }],
      'version.get': [{ project: 'mini', version: 1 }, { project: 'mini', version: 7 }],
      'version.plan': [{ project: 'mini', version: 1 }, { project: 'mini', version: 2 }, { project: 'mini', version: 7 }],
      'version.build': [{ project: 'mini', version: 1 }, { project: 'mini', version: 2 }, { project: 'mini', version: 7 }],
      'catalog.list': [{}, { limit: 1 }],
      'result.list': [{ project: 'mini', version: 1 }, { project: 'mini', version: 2 }, { project: 'mini', version: 1, before: 3, limit: 1 }],
      'result.summary': [{ project: 'mini', version: 1 }, { project: 'mini', version: 1, by: 'model' }, { project: 'mini', version: 2 }, { project: 'nope', version: 1 }],
      'proposal.list': [{ project: 'mini' }, { project: 'nope' }],
      'proposal.get': [{ project: 'mini', proposal: 'idea' }, { project: 'nope', proposal: 'idea' }],
      'events.read': [{ after: 0 }, { after: 99 }],
    };
    for (const [type, list] of Object.entries(bodies)) for (const body of list) await r.registry.handle(envelope(type, body));
    // a query with a key is still a query
    await r.registry.handle({ ...envelope('project.get', { project: 'mini' }), idempotencyKey: 'q' });
    expect(writes).toBe(before.writes);
    expect(r.definitions.calls).toBe(before.compiles);
    expect(await r.must('events.read', { after: 0 })).toEqual(before.events);
    expect(await r.must('project.get', { project: 'mini' })).toEqual(before.project);
    expect(await r.store.recall('q', '1970-01-01T00:00:00.000Z')).toBeUndefined();
  });
});
