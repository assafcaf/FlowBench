/** What the Library refuses, and how it says so (docs/failure-modes/library.md, "Requests"). */
import { LIBRARY_CONTRACT, LIBRARY_LIMITS } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { KEY_DAYS, Library, SqliteLibraryStore, keptSince, type LibraryStore } from '../src/index.js';
import { catalogOf, changed, clock, entity, envelope, ids, refused, rig, testJudge, testRanker } from './support.js';

const create = (r: ReturnType<typeof rig>, name = 'architect') => r.must('entity.create', { kind: 'agent', definition: entity('agent', name), note: '' });

describe('the envelope', () => {
  it('is proven before anything reads it (LIB17)', async () => {
    const { library } = rig();
    for (const raw of [undefined, null, 'entity.list', {}, { ...envelope('entity.list', {}), by: {} }, { ...envelope('entity.list', {}), at: 'yesterday' }, { ...envelope('entity.list', {}), extra: 1 }]) {
      const r = await library.handle(raw);
      expect(r.ok ? '' : r.error.code).toBe('invalid');
      if (!r.ok) expect(r.error.message).toMatch(/^The request is not a FlowBench request: /);
    }
  });

  it('names an unknown type and what the Library knows (LIB18)', async () => {
    const e = await refused(rig().library.handle(envelope('entity.purge', {})));
    expect(e.code).toBe('invalid');
    expect(e.message).toContain('does not know the request "entity.purge"');
    expect(e.message).toContain('find.workflows');
  });

  it('refuses another body version as incompatible (LIB19)', async () => {
    const e = await refused(rig().library.handle({ ...envelope('entity.list', { kind: 'agent' }), v: 2 }));
    expect(e).toMatchObject({ code: 'incompatible' });
    expect(e.message).toContain(LIBRARY_CONTRACT);
  });

  it('a command needs an idempotency key (LIB20)', async () => {
    const { idempotencyKey: dropped, ...noKey } = envelope('entity.create', { kind: 'agent', definition: entity('agent', 'architect'), note: '' });
    expect(dropped).toBeDefined();
    const e = await refused(rig().library.handle(noKey));
    expect(e).toMatchObject({ code: 'invalid', message: 'entity.create changes state, so it needs an idempotencyKey: the same key twice does it once.' });
  });

  it('every body is proven by its type, naming the field (LIB21)', async () => {
    const r = rig();
    const cases: Array<[string, unknown, string]> = [
      ['entity.create', { kind: 'model', definition: { name: 'x' }, note: '' }, 'kind'],
      ['entity.create', { kind: 'agent', definition: { name: 'Bad Name' }, note: '' }, 'definition.name'],
      ['entity.create', { kind: 'agent', definition: { description: 'no name' }, note: '' }, 'definition.name'],
      ['entity.create', { kind: 'agent', definition: { name: 'x' }, note: 'n'.repeat(LIBRARY_LIMITS.noteChars + 1) }, 'note'],
      ['entity.publish', { kind: 'agent', name: 'x', expectedRevision: 0, definition: { name: 'x' }, note: '' }, 'expectedRevision'],
      ['entity.retire', { kind: 'agent', name: 'x' }, 'expectedRevision'],
      ['entity.list', { kind: 'agent', limit: LIBRARY_LIMITS.page + 1 }, 'limit'],
      ['entity.list', {}, 'kind'],
      ['entity.get', { kind: 'agent', name: 'x', more: 1 }, 'the request'],
      ['entity.versions', { kind: 'agent', name: 'x', before: 0 }, 'before'],
      ['entity.version', { kind: 'agent', name: 'x', version: 0 }, 'version'],
      ['entity.match', { kind: 'agent' }, 'definition'],
      ['find.entities', { query: '   ' }, 'query'],
      ['find.entities', { query: 'x', limit: LIBRARY_LIMITS.hits + 1 }, 'limit'],
      ['find.workflows', { query: 'q'.repeat(LIBRARY_LIMITS.queryChars + 1) }, 'query'],
      ['find.workflows', { query: 'x', project: 'Bad Id' }, 'project'],
      ['events.read', { after: -1 }, 'after'],
    ];
    for (const [type, body, field] of cases) {
      const e = await refused(r.library.handle(envelope(type, body)));
      expect(e.code, `${type} ${JSON.stringify(body)}`).toBe('invalid');
      expect(e.message, `${type} ${JSON.stringify(body)}`).toMatch(new RegExp(`^${type.replace('.', '\\.')}: ${field.replace('.', '\\.')}: `));
    }
  });
});

describe('a definition', () => {
  it('must be JSON within its bounds (LIB22, L1)', async () => {
    const r = rig();
    const big = { name: 'big', description: 'x'.repeat(LIBRARY_LIMITS.definitionBytes) };
    const e = await refused(r.send('entity.create', { kind: 'skill', definition: big, note: '' }));
    expect(e.code).toBe('invalid');
    expect(e.message).toMatch(/^entity\.create: (the request|definition) is \d+ bytes as JSON; the most it may be is \d+\.$/);
    let deep: unknown = 'leaf';
    for (let i = 0; i < LIBRARY_LIMITS.definitionDepth; i++) deep = { d: deep };
    const d = await refused(r.send('entity.create', { kind: 'skill', definition: { name: 'deep', deep }, note: '' }));
    expect(d.message).toMatch(/^entity\.create: definition\.deep(\.d)+ nests deeper than 3[23] levels\.$/);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, () => 1, 10n, new Date(0)]) {
      const n = await refused(r.library.handle(envelope('entity.create', { kind: 'skill', definition: { name: 'n', bad }, note: '' })));
      expect(n.code).toBe('invalid');
      expect(n.message).toMatch(/definition\.bad is |bad: /);
    }
    const one = { name: 'one', description: 'x'.repeat(LIBRARY_LIMITS.definitionBytes - 100) };
    const just = await refused(r.send('entity.create', { kind: 'skill', definition: { ...one, description: `${one.description}${'y'.repeat(200)}` }, note: '' }));
    expect(just.message).toContain('definition is');
  });
});

describe('the state', () => {
  it('a missing entity is not_found; a taken name is refused (LIB23)', async () => {
    const r = rig();
    for (const [type, body] of [
      ['entity.get', { kind: 'agent', name: 'ghost' }],
      ['entity.versions', { kind: 'agent', name: 'ghost' }],
      ['entity.version', { kind: 'agent', name: 'ghost', version: 1 }],
      ['entity.publish', { kind: 'agent', name: 'ghost', expectedRevision: 1, definition: { name: 'ghost' }, note: '' }],
      ['entity.retire', { kind: 'agent', name: 'ghost', expectedRevision: 1 }],
    ] as const) {
      const e = await refused(r.send(type, body));
      expect(e, type).toMatchObject({ code: 'not_found', message: 'There is no agent ghost in the Library.' });
    }
    await create(r);
    const e = await refused(r.send('entity.create', { kind: 'agent', definition: changed(entity('agent', 'architect'), 'another'), note: '' }));
    expect(e.code).toBe('refused');
  });

  it('a stale revision is a conflict for every command that changes an entity (LIB24, L12)', async () => {
    const r = rig();
    await create(r);
    await r.must('entity.publish', { kind: 'agent', name: 'architect', expectedRevision: 1, definition: changed(entity('agent', 'architect'), 'x'), note: '' });
    for (const [type, body] of [
      ['entity.publish', { kind: 'agent', name: 'architect', expectedRevision: 1, definition: changed(entity('agent', 'architect'), 'y'), note: '' }],
      ['entity.retire', { kind: 'agent', name: 'architect', expectedRevision: 1 }],
    ] as const) {
      const e = await refused(r.send(type, body));
      expect(e, type).toMatchObject({ code: 'conflict', message: 'The agent architect changed since you read it: you read revision 1, it is now at 2. Read it again, then make your change.', details: { revision: 2 } });
    }
  });

  it('an entity at its most versions refuses another (LIB25, L3)', async () => {
    const r = rig();
    await create(r);
    const row = await r.store.entity('agent', 'architect');
    if (row === undefined) throw new Error('no row');
    const at = { ...row, revision: 2, latest: LIBRARY_LIMITS.versions, latestHash: `sha256:${'b'.repeat(64)}` };
    const out = await r.store.write({ key: 'jump', requestHash: 'h', answer: null, at: row.createdAt, since: '1970-01-01T00:00:00.000Z', expected: 1, entity: at, event: { id: 'x', v: 1, at: row.createdAt, stream: 'library', type: 'EntityRetired', body: { kind: 'agent', name: 'architect', revision: 2 } } });
    expect(out.kind).toBe('written');
    const e = await refused(r.send('entity.publish', { kind: 'agent', name: 'architect', expectedRevision: 2, definition: changed(entity('agent', 'architect'), 'one more'), note: '' }));
    expect(e).toMatchObject({ code: 'refused' });
    expect(e.message).toContain('holds 10000 versions');
  });

  it('a Library at its most entities refuses another, counting retired ones (LIB26, L3)', async () => {
    const store = new SqliteLibraryStore(':memory:');
    const db = (store as unknown as { db: { prepare: (s: string) => { run: (...a: unknown[]) => unknown } } }).db;
    const insert = db.prepare(`INSERT INTO entities (kind, name, description, revision, latest, latest_hash, created_at, updated_at, retired_at) VALUES ('script', ?, '', 1, 1, 'h', 't', 't', 't')`);
    for (let i = 0; i < LIBRARY_LIMITS.entities; i++) insert.run(`s${String(i)}`);
    const r = rig({ store });
    const e = await refused(r.send('entity.create', { kind: 'agent', definition: entity('agent', 'architect'), note: '' }));
    expect(e).toMatchObject({ code: 'refused', message: 'The Library holds 10000 entities, the most it may hold. Retired ones count, since their names are never reused.' });
  });
});

describe('idempotency', () => {
  it('the same key and request answers what it answered first, and does it once (LIB27, L7)', async () => {
    const r = rig();
    const body = { kind: 'agent', definition: entity('agent', 'architect'), note: '' };
    const a = await r.must('entity.create', body, { key: 'once' });
    const b = await r.must('entity.create', body, { key: 'once' });
    expect(b).toEqual(a);
    const p = { kind: 'agent', name: 'architect', expectedRevision: 1, definition: changed(entity('agent', 'architect'), 'x'), note: '' };
    expect(await r.must('entity.publish', p, { key: 'p' })).toEqual(await r.must('entity.publish', p, { key: 'p' }));
    expect((await r.must('events.read', { after: 0 })).items).toHaveLength(2);
  });

  it('the same key with another request is refused (LIB28, L7)', async () => {
    const r = rig();
    await r.must('entity.create', { kind: 'agent', definition: entity('agent', 'architect'), note: '' }, { key: 'k' });
    const e = await refused(r.send('entity.create', { kind: 'agent', definition: entity('agent', 'reviewer'), note: '' }, { key: 'k' }));
    expect(e).toMatchObject({ code: 'refused', message: 'The idempotency key "k" was used for a different request. Use a new key for a new request.' });
  });

  it('a key is kept 7 days, then forgotten, as the engine keeps its own (LIB67, L7, P11)', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    let t = Date.UTC(2026, 11, 2, 9, 0, 0);
    const r = rig({ now: () => new Date(t).toISOString() });
    const body = { kind: 'agent', definition: entity('agent', 'architect'), note: '' };
    const first = await r.must('entity.create', body, { key: 'k' });
    const other = { kind: 'agent', definition: entity('agent', 'reviewer'), note: '' };
    // exactly KEY_DAYS later the key still holds: the same request replays, another is refused
    t += KEY_DAYS * DAY;
    expect(await r.must('entity.create', body, { key: 'k' })).toEqual(first);
    expect((await refused(r.send('entity.create', other, { key: 'k' }))).code).toBe('refused');
    // a moment later it is forgotten: the key names a new request, done once
    t += 1;
    await r.must('entity.create', other, { key: 'k' });
    expect((await r.must('events.read', { after: 0 })).items).toHaveLength(2);
    const kept = await r.store.recall('k', '1970-01-01T00:00:00.000Z');
    expect(kept?.answer).toMatchObject({ name: 'reviewer' });
  });

  it('the age is worked out from the clock it is given, and a clock that is not ISO 8601 is a fault (LIB68, L7)', () => {
    expect(KEY_DAYS).toBe(7);
    expect(keptSince('2026-12-09T09:00:00.000Z')).toBe('2026-12-02T09:00:00.000Z');
    expect(() => keptSince('yesterday')).toThrow('now() gave "yesterday", which is not an ISO 8601 time.');
  });

  it('a request that lands while another works is settled inside the write: replayed, taken, full, stale or refused (LIB29)', async () => {
    // Two Libraries on one store: the second decides from a read made before the first one wrote.
    const store = new SqliteLibraryStore(':memory:');
    const slow: LibraryStore = Object.create(store) as LibraryStore;
    let hold: (() => Promise<void>) | undefined;
    slow.write = async (change) => {
      if (hold !== undefined) {
        const h = hold;
        hold = undefined;
        await h();
      }
      return store.write(change);
    };
    const r = rig({ store: slow });
    const other = rig({ store, ids: 'o' });
    const body = { kind: 'agent', definition: entity('agent', 'architect'), note: '' };
    // replayed: the same key wrote first
    hold = async () => {
      await other.must('entity.create', body, { key: 'same' });
    };
    expect((await r.must('entity.create', body, { key: 'same' })).name).toBe('architect');
    // refused: the same key, another request, wrote first
    hold = async () => {
      await other.must('entity.create', { kind: 'agent', definition: entity('agent', 'reviewer'), note: '' }, { key: 'k2' });
    };
    expect((await refused(r.send('entity.create', { kind: 'agent', definition: entity('agent', 'implementer'), note: '' }, { key: 'k2' }))).code).toBe('refused');
    // taken: another key made the same name first
    hold = async () => {
      await other.must('entity.create', { kind: 'agent', definition: entity('agent', 'researcher'), note: '' });
    };
    const t = await refused(r.send('entity.create', { kind: 'agent', definition: entity('agent', 'researcher'), note: '' }));
    expect(t.message).toContain('named researcher already');
    // stale: another publish moved the entity first
    hold = async () => {
      await other.must('entity.publish', { kind: 'agent', name: 'architect', expectedRevision: 1, definition: changed(entity('agent', 'architect'), 'a'), note: '' });
    };
    expect((await refused(r.send('entity.publish', { kind: 'agent', name: 'architect', expectedRevision: 1, definition: changed(entity('agent', 'architect'), 'b'), note: '' }))).code).toBe('conflict');
  });
});

describe('what the Library relies on', () => {
  it('a judge that breaks its contract fails the command loudly and changes nothing (LIB30)', async () => {
    for (const answer of [undefined, { ok: 'yes' }, { ok: false, problems: [] }, { ok: true, extra: 1 }]) {
      const errors: Error[] = [];
      const store = new SqliteLibraryStore(':memory:');
      const library = new Library({ store, judge: { judge: 'bad judge', check: () => Promise.resolve(answer) }, catalog: catalogOf([]), ranker: testRanker(), now: clock(), newId: ids(), onError: (e) => errors.push(e), version: '0.1.0' });
      const e = await refused(library.handle(envelope('entity.create', { kind: 'agent', definition: entity('agent', 'architect'), note: '' })));
      expect(e.code).toBe('unavailable');
      expect(e.message).toMatch(/^The judge bad judge answered in a shape the Library does not read: .*\. Nothing was changed\.$/);
      expect(errors).toHaveLength(1);
      expect(await store.events(0, 10)).toEqual([]);
    }
  });

  it('a store that fails answers unavailable, reports it, and is not ready (LIB31)', async () => {
    const store = new SqliteLibraryStore(':memory:');
    const r = rig({ store });
    store.close();
    const e = await refused(r.send('entity.list', { kind: 'agent' }));
    expect(e).toMatchObject({ code: 'unavailable', message: 'The Library could not reach its database. Nothing was changed. Try again; if it keeps failing, the Library is not ready (see /readyz).' });
    expect(r.errors).toHaveLength(1);
    const ready = await r.library.ready();
    expect(ready.ok && ready.value.ready).toBe(false);
    const thrower: LibraryStore = Object.create(store) as LibraryStore;
    thrower.check = () => Promise.reject(new Error('gone'));
    expect(await rig({ store: thrower }).library.ready()).toMatchObject({ ok: true, value: { ready: false, checks: [{ name: 'database', ok: false, reason: 'The Library database does not answer: gone' }] } });
    const notError: LibraryStore = Object.create(store) as LibraryStore;
    // a driver that rejects with something that is not an Error (the lint rightly forbids writing one directly)
    const rejectText: (reason: string) => Promise<never> = Promise.reject.bind(Promise);
    notError.recall = () => rejectText('a string');
    const n = rig({ store: notError });
    await refused(n.send('entity.create', { kind: 'agent', definition: entity('agent', 'architect'), note: '' }));
    expect(n.errors[0]?.message).toBe('A value that is not an Error was thrown: a string');
  });

  it('what the store gives back that does not hold is a fault, never passed on (LIB32)', async () => {
    const r = rig();
    await create(r);
    const lying: LibraryStore = Object.create(r.store) as LibraryStore;
    lying.version = () => Promise.resolve(undefined);
    expect((await refused(rig({ store: lying }).send('entity.get', { kind: 'agent', name: 'architect' }))).code).toBe('unavailable');
    const other: LibraryStore = Object.create(r.store) as LibraryStore;
    const real = await r.store.version('agent', 'architect', 1);
    if (real === undefined) throw new Error('no version');
    other.version = () => Promise.resolve({ ...real, hash: `sha256:${'c'.repeat(64)}` });
    const g = rig({ store: other });
    expect((await refused(g.send('entity.get', { kind: 'agent', name: 'architect' }))).code).toBe('unavailable');
    expect(g.errors[0]?.message).toContain('says its newest version hashes to');
  });

  it('the hello takes the same major at a minor it speaks (LIB33)', () => {
    const { library } = rig();
    expect(library.hello({ service: 'library', contract: 'library/1.0', client: 'web', capabilities: [] })).toEqual({ ok: true, contract: LIBRARY_CONTRACT, capabilities: [] });
    expect(library.hello({ service: 'library', contract: 'library/2.0', client: 'web', capabilities: [] }).ok).toBe(false);
  });
});

describe('the judge is the only door', () => {
  it('names the problem without a place when the judge gives none (LIB34)', async () => {
    const r = rig({ judge: { ...testJudge(), check: () => Promise.resolve({ ok: false, problems: [{ message: 'Not an agent.' }] }), calls: 0 } });
    const e = await refused(r.send('entity.create', { kind: 'agent', definition: entity('agent', 'architect'), note: '' }));
    expect(e.message).toBe('entity.create: the agent architect is not valid. Not an agent.');
  });
});
