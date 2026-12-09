/** What the Registry refuses, and how it says so (docs/failure-modes/registry.md, "Requests"). */
import { REGISTRY_CONTRACT, REGISTRY_LIMITS } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { KEY_DAYS, Registry, SqliteRegistryStore, keptSince, type RegistryStore } from '../src/index.js';
import { changed, clock, doc, envelope, goldenDefinitions, ids, rig } from './support.js';

const create = (r: ReturnType<typeof rig>, project = 'mini') => r.must('project.create', { project, name: project === 'mini' ? 'Mini' : `Mini ${project}`, doc: doc(), note: '' });

async function refused(p: Promise<{ ok: true } | { ok: false; error: { code: string; message: string } }>): Promise<{ code: string; message: string }> {
  const r = await p;
  if (r.ok) throw new Error('expected a refusal, got an answer');
  return r.error;
}

describe('the envelope', () => {
  it('is proven before anything reads it (REG18)', async () => {
    const { registry } = rig();
    for (const raw of [undefined, null, 'project.list', {}, { ...envelope('project.list', {}), by: {} }, { ...envelope('project.list', {}), at: 'yesterday' }, { ...envelope('project.list', {}), extra: 1 }]) {
      const r = await registry.handle(raw);
      expect(r.ok ? '' : r.error.code).toBe('invalid');
      if (!r.ok) expect(r.error.message).toMatch(/^The request is not a FlowBench request: /);
    }
  });

  it('names an unknown type and what the Registry knows (REG19)', async () => {
    const { registry } = rig();
    const e = await refused(registry.handle(envelope('project.purge', {})));
    expect(e.code).toBe('invalid');
    expect(e.message).toContain('does not know the request "project.purge"');
    expect(e.message).toContain('version.plan');
  });

  it('refuses another body version as incompatible (REG20)', async () => {
    const { registry } = rig();
    const e = await refused(registry.handle({ ...envelope('project.list', {}), v: 2 }));
    expect(e).toMatchObject({ code: 'incompatible' });
    expect(e.message).toContain(REGISTRY_CONTRACT);
  });

  it('a command needs an idempotency key (REG21)', async () => {
    const { registry } = rig();
    const { idempotencyKey: _dropped, ...noKey } = envelope('project.create', { project: 'x', name: 'X', doc: doc(), note: '' });
    expect(_dropped).toBeDefined();
    const e = await refused(registry.handle(noKey));
    expect(e).toMatchObject({ code: 'invalid', message: 'project.create changes state, so it needs an idempotencyKey: the same key twice does it once.' });
  });

  it('every body is proven by its type, naming the field (REG22)', async () => {
    const r = rig();
    const cases: Array<[string, unknown, string]> = [
      ['project.create', { project: 'Bad Id', name: 'X', doc: doc(), note: '' }, 'project'],
      ['project.create', { project: 'x', name: ' ', doc: doc(), note: '' }, 'name'],
      ['project.create', { project: 'x', name: 'X', doc: { ...doc(), format: 'other' }, note: '' }, 'doc.format'],
      ['project.create', { project: 'x', name: 'X', doc: doc(), note: 'n'.repeat(REGISTRY_LIMITS.noteChars + 1) }, 'note'],
      ['draft.save', { project: 'x', expectedRevision: 0, doc: doc() }, 'expectedRevision'],
      ['version.publish', { project: 'x', expectedRevision: 1 }, 'note'],
      ['project.list', { limit: REGISTRY_LIMITS.page + 1 }, 'limit'],
      ['version.get', { project: 'x', version: 0 }, 'version'],
      ['events.read', { after: -1 }, 'after'],
      ['catalog.list', { extra: true }, 'the request'],
      ['project.get', { project: 'Bad' }, 'project'],
      ['draft.get', {}, 'project'],
      ['version.plan', { project: 'x' }, 'version'],
    ];
    for (const [type, body, field] of cases) {
      const r2 = await r.send(type as 'project.list', body);
      expect(r2.ok ? '' : r2.error.code, `${type} ${field}`).toBe('invalid');
      if (!r2.ok) expect(r2.error.message.startsWith(`${type}: ${field}`), r2.error.message).toBe(true);
    }
  });
});

describe('a document', () => {
  it('must be JSON within its bounds (REG23, G1, G10)', async () => {
    const r = rig();
    const deep: Record<string, unknown> = {};
    let at = deep;
    for (let i = 0; i < REGISTRY_LIMITS.docDepth + 1; i++) {
      const next: Record<string, unknown> = {};
      at['n'] = next;
      at = next;
    }
    const cases: Array<[unknown, string]> = [
      [{ ...doc(), extra: Number.NaN }, 'project.create: doc.extra is a number JSON cannot carry (NaN or infinite)'],
      [{ ...doc(), extra: [1, undefined] }, 'doc.extra[1] is undefined, which JSON cannot carry'],
      [{ ...doc(), extra: new Date(0) }, 'doc.extra is a non-plain object, which JSON cannot carry'],
      [{ ...doc(), extra: () => 1 }, 'doc.extra is a function, which JSON cannot carry'],
      [{ ...doc(), extra: 1n }, 'doc.extra is a bigint, which JSON cannot carry'],
      [{ ...doc(), extra: deep }, `nests deeper than ${String(REGISTRY_LIMITS.docDepth)} levels`],
      [{ ...doc(), extra: 'x'.repeat(REGISTRY_LIMITS.docBytes) }, `the most it may be is ${String(REGISTRY_LIMITS.docBytes)}`],
    ];
    for (const [d, words] of cases) {
      const e = await refused(r.send('project.create', { project: 'x', name: 'X', doc: d, note: '' }));
      expect(e.code).toBe('invalid');
      expect(e.message).toContain(words);
    }
    expect((await r.must('project.list', {})).items).toEqual([]);
  });

  it('a key whose value is undefined counts as absent, as JSON writes it (G10)', async () => {
    const r = rig();
    const p = await r.must('project.create', { project: 'x', name: 'X', doc: { ...doc(), extra: undefined }, note: '' });
    expect(p.draftChanged).toBe(false);
    expect((await r.must('version.get', { project: 'x', version: 1 })).hash).toBe((await r.must('draft.get', { project: 'x' })).hash);
  });

  it('each document is held to the document bound, inside a request\'s wider one (REG23, G1)', async () => {
    const r = rig();
    await create(r);
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < REGISTRY_LIMITS.docDepth; i++) deep = { n: deep };
    const tooDeep = { ...doc(), extra: deep };
    const words = `nests deeper than ${String(REGISTRY_LIMITS.docDepth)} levels`;
    expect((await refused(r.send('draft.save', { project: 'mini', expectedRevision: 1, doc: tooDeep }))).message).toMatch(new RegExp(`^draft.save: doc\\.extra(\\.n)+ ${words}`));
    const imp = (versions: unknown[], draft: unknown) => r.send('project.import', { project: 'i', name: 'I', versions, draft });
    const one = (d: unknown) => [{ version: 1, at: '2026-11-20T10:00:00.000Z', note: '', doc: d }];
    expect((await refused(imp(one(doc()), tooDeep))).message).toMatch(/^project.import: draft\.extra/);
    // a version three levels down in its request: the request's depth bound is the document's, so the request names it
    expect((await refused(imp(one(tooDeep), doc()))).message).toMatch(/^project.import: versions\[0\]\.doc\.extra/);
    const big = { ...doc(), extra: 'x'.repeat(REGISTRY_LIMITS.docBytes) };
    expect((await refused(imp(one(big), doc()))).message).toMatch(/^project.import: v1 doc is \d+ bytes as JSON; the most it may be is 4194304\.$/);
  });

  it('is refused in every command that takes one, and a bad import version is named (REG23)', async () => {
    const r = rig();
    await create(r);
    expect((await refused(r.send('draft.save', { project: 'mini', expectedRevision: 1, doc: { ...doc(), x: Number.POSITIVE_INFINITY } }))).message).toContain('draft.save: doc.x is a number');
    const imp = (versions: unknown[], draft: unknown) => r.send('project.import', { project: 'i', name: 'I', versions, draft });
    expect((await refused(imp([{ version: 1, at: '2026-11-20T10:00:00.000Z', note: '', doc: doc() }], { ...doc(), x: Number.NaN }))).message).toContain('project.import: draft.x is a number');
    expect((await refused(imp([{ version: 1, at: '2026-11-20T10:00:00.000Z', note: '', doc: { ...doc(), x: Number.NaN } }], doc()))).message).toContain('project.import: versions[0].doc.x is a number');
  });
});

describe('state', () => {
  it('a missing project is not_found; a taken id is refused, even after a delete (REG24, G8)', async () => {
    const r = rig();
    for (const [type, body] of [
      ['draft.save', { project: 'nope', expectedRevision: 1, doc: doc() }],
      ['version.publish', { project: 'nope', expectedRevision: 1, note: '' }],
      ['project.get', { project: 'nope' }],
    ] as const) {
      const e = await refused(r.send(type, body));
      expect(e).toMatchObject({ code: 'not_found', message: 'There is no project nope in the Registry.' });
    }
    await create(r, 'x');
    await r.must('project.delete', { project: 'x', expectedRevision: 1 });
    const e = await refused(r.send('project.create', { project: 'x', name: 'X', doc: doc(), note: '' }));
    expect(e.code).toBe('refused');
    expect(e.message).toContain('ids are never reused');
  });

  it('a stale revision is a conflict for every command that changes a project (REG25, G12)', async () => {
    const r = rig();
    await create(r);
    await r.must('draft.save', { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'x') });
    for (const [type, body] of [
      ['draft.save', { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'y') }],
      ['version.publish', { project: 'mini', expectedRevision: 1, note: '' }],
      ['draft.reset', { project: 'mini', expectedRevision: 1, version: 1 }],
      ['project.rename', { project: 'mini', expectedRevision: 1, name: 'N' }],
      ['project.delete', { project: 'mini', expectedRevision: 1 }],
    ] as const) {
      const e = await refused(r.send(type, body));
      expect(e.code, type).toBe('conflict');
    }
  });

  it('a project at its most versions refuses another (REG26, G3)', async () => {
    const r = rig();
    const max = REGISTRY_LIMITS.versions;
    await r.must('project.import', { project: 'full', name: 'Full', versions: [{ version: max, at: '2026-11-20T10:00:00.000Z', note: '', doc: doc() }], draft: changed(doc(), 'more') });
    const e = await refused(r.send('version.publish', { project: 'full', expectedRevision: 1, note: '' }));
    expect(e).toMatchObject({ code: 'refused' });
    expect(e.message).toContain(`holds ${String(max)} versions`);
  });
});

describe('idempotency (G7)', () => {
  it('the same key and request answers what it answered the first time, and does it once (REG27)', async () => {
    const r = rig();
    await create(r);
    const body = { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'once') };
    const first = await r.must('draft.save', body, { key: 'save-1' });
    const again = await r.must('draft.save', body, { key: 'save-1' });
    expect(again).toEqual(first);
    expect((await r.must('project.get', { project: 'mini' })).revision).toBe(2);
    expect((await r.must('events.read', { after: 0 })).items).toHaveLength(2);
    const pub = { project: 'mini', expectedRevision: 2, note: 'v2' };
    const v2 = await r.must('version.publish', pub, { key: 'pub' });
    expect(await r.must('version.publish', pub, { key: 'pub' })).toEqual(v2);
    expect(r.definitions.calls).toBe(2);
  });

  it('the same key with another request is refused (REG28)', async () => {
    const r = rig();
    await create(r);
    await r.must('draft.save', { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'a') }, { key: 'k' });
    const e = await refused(r.send('draft.save', { project: 'mini', expectedRevision: 2, doc: changed(doc(), 'b') }, { key: 'k' }));
    expect(e).toMatchObject({ code: 'refused', message: 'The idempotency key "k" was used for a different request. Use a new key for a new request.' });
  });

  it('a request that lands while another works is settled inside the write: replayed, taken, stale or refused (REG29)', async () => {
    let race: (() => Promise<unknown>) | undefined;
    const golden = goldenDefinitions();
    const definitions = {
      compiler: golden.compiler,
      calls: 0,
      async compile(d: Parameters<typeof golden.compile>[0]): Promise<unknown> {
        const go = race;
        race = undefined;
        if (go) await go();
        return golden.compile(d);
      },
    };
    const r = rig({ definitions });
    const body = { project: 'mini', name: 'Mini', doc: doc(), note: '' };
    // the same request with the same key, done while the first was compiling: one project, the same answer
    race = () => r.registry.handle(envelope('project.create', body, { key: 'same' }));
    expect((await r.must('project.create', body, { key: 'same' })).revision).toBe(1);
    expect((await r.must('events.read', { after: 0 })).items).toHaveLength(1);
    // another key made the project meanwhile: taken
    race = () => r.registry.handle(envelope('project.create', { ...body, project: 'two', name: 'Two' }));
    expect((await refused(r.send('project.create', { ...body, project: 'two', name: 'Two' }))).message).toContain('is taken');
    // the project moved on meanwhile: stale
    await r.must('draft.save', { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'a') });
    race = () => r.registry.handle(envelope('project.rename', { project: 'mini', expectedRevision: 2, name: 'Raced' }));
    const stale = await refused(r.send('version.publish', { project: 'mini', expectedRevision: 2, note: '' }));
    expect(stale.code).toBe('conflict');
    expect(stale.message).toContain('it is now at 3');
    // the same key for another request meanwhile: refused
    race = () => r.registry.handle(envelope('project.rename', { project: 'mini', expectedRevision: 3, name: 'First' }, { key: 'twin' }));
    const twin = await refused(r.send('version.publish', { project: 'mini', expectedRevision: 3, note: '' }, { key: 'twin' }));
    expect(twin.message).toContain('was used for a different request');
    expect((await r.must('project.get', { project: 'mini' })).name).toBe('First');
  });

  it('a key is kept 7 days, then forgotten, as the engine keeps its own (REG58, G7, P11)', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    let t = Date.UTC(2026, 11, 2, 9, 0, 0);
    const r = rig({ now: () => new Date(t).toISOString() });
    await create(r);
    const save = { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'a') };
    const first = await r.must('draft.save', save, { key: 'k' });
    const rename = { project: 'mini', expectedRevision: 2, name: 'Late' };
    // exactly KEY_DAYS later the key still holds: the same request replays, another is refused
    t += KEY_DAYS * DAY;
    expect(await r.must('draft.save', save, { key: 'k' })).toEqual(first);
    expect((await refused(r.send('project.rename', rename, { key: 'k' }))).code).toBe('refused');
    // a moment later it is forgotten: the key names a new request, done once
    t += 1;
    expect((await r.must('project.rename', rename, { key: 'k' })).name).toBe('Late');
    expect((await r.must('project.get', { project: 'mini' })).revision).toBe(3);
    const kept = await r.store.recall('k', '1970-01-01T00:00:00.000Z');
    expect(kept?.answer).toMatchObject({ name: 'Late' });
  });

  it('the age is worked out from the clock it is given, and a clock that is not ISO 8601 is a fault (REG59, G7)', () => {
    expect(KEY_DAYS).toBe(7);
    expect(keptSince('2026-12-09T09:00:00.000Z')).toBe('2026-12-02T09:00:00.000Z');
    expect(() => keptSince('yesterday')).toThrow('now() gave "yesterday", which is not an ISO 8601 time.');
  });
});

describe('failures that are not the caller\'s', () => {
  it('a compiler that breaks its contract fails the command loudly and changes nothing (REG30)', async () => {
    const harness = `sha256:${'0'.repeat(64)}`;
    const answers: unknown[] = [{ runnable: 'yes' }, { runnable: false, problems: [] }, { runnable: true, plan: { format: 'flowbench.runplan/v1', workflows: {}, entries: [] }, harness }, { runnable: true, plan: {}, harness: 'md5:abc' }, { runnable: true, plan: {} }];
    for (const answer of answers) {
      const r = rig({ definitions: { compiler: 'bad 1.0', calls: 0, compile: () => Promise.resolve(answer) } });
      const e = await refused(r.send('project.create', { project: 'x', name: 'X', doc: doc(), note: '' }));
      expect(e.code).toBe('unavailable');
      expect(e.message).toContain('The compiler could not judge this workflow: The compiler bad 1.0');
      expect(e.message).toContain('Nothing was changed.');
      expect(r.errors).toHaveLength(1);
      expect(r.errors[0]?.name).toBe('DefinitionsFault');
      expect((await r.must('project.list', {})).items).toEqual([]);
    }
    const throws = rig({ definitions: { compiler: 'down', calls: 0, compile: () => Promise.reject(new Error('compiler crashed')) } });
    const e = await refused(throws.send('project.create', { project: 'x', name: 'X', doc: doc(), note: '' }));
    expect(e.code).toBe('unavailable');
    // the compiler's own failure, named as the compiler's: never "the Registry could not reach its database"
    expect(e.message).toBe('The compiler could not judge this workflow: The compiler down failed on this workflow: compiler crashed Nothing was changed.');
    expect(throws.errors.map((x) => x.message)).toEqual(['The compiler down failed on this workflow: compiler crashed']);
  });

  it('keeps at most its bound of problems, saying how many were left out (G6)', async () => {
    const many = Array.from({ length: REGISTRY_LIMITS.problems + 5 }, (_, i) => ({ message: `Problem ${String(i)}.` }));
    const r = rig({ definitions: { compiler: 'strict', calls: 0, compile: () => Promise.resolve({ runnable: false, problems: many }) } });
    await r.must('project.create', { project: 'x', name: 'X', doc: doc(), note: '' });
    const v = await r.must('version.get', { project: 'x', version: 1 });
    expect(v.problems).toHaveLength(REGISTRY_LIMITS.problems);
    expect(v.problems.at(-1)).toEqual({ message: 'And 6 more problems.' });
  });

  it('a store that fails answers unavailable, reports it, and is not ready (REG31)', async () => {
    const store = new SqliteRegistryStore(':memory:');
    const errors: Error[] = [];
    const registry = new Registry({ store, definitions: goldenDefinitions(), now: clock(), newId: ids(), onError: (e) => errors.push(e), version: '0.1.0', upgrade: () => undefined });
    expect(await registry.ready()).toEqual({ ok: true, value: { service: 'registry', version: '0.1.0', ready: true, checks: [{ name: 'database', ok: true }], contracts: [REGISTRY_CONTRACT] } });
    store.close();
    const r = await registry.handle(envelope('project.list', {}));
    expect(r.ok ? '' : r.error.code).toBe('unavailable');
    expect(errors).toHaveLength(1);
    const ready = await registry.ready();
    expect(ready.ok && ready.value.ready).toBe(false);
    const broken: RegistryStore = Object.assign(Object.create(store) as SqliteRegistryStore, { check: () => Promise.reject(new Error('gone')) });
    const r2 = new Registry({ store: broken, definitions: goldenDefinitions(), now: clock(), newId: ids(), onError: () => undefined, version: '0.1.0', upgrade: () => undefined });
    expect(await r2.ready()).toMatchObject({ ok: true, value: { ready: false, checks: [{ name: 'database', ok: false, reason: 'The Registry database does not answer: gone' }] } });
  });

  it('a compiler answer that is not an object is named as the answer (REG30)', async () => {
    const r = rig({ definitions: { compiler: 'odd', calls: 0, compile: () => Promise.resolve(null) } });
    const e = await refused(r.send('project.create', { project: 'x', name: 'X', doc: doc(), note: '' }));
    expect(e.message).toContain('answered in a shape the Registry does not read: the answer:');
  });

  it('what the store gives back that does not hold is a fault, never passed on (REG32)', async () => {
    const base = new SqliteRegistryStore(':memory:');
    const seed = rig({ store: base });
    await seed.must('project.create', { project: 'mini', name: 'Mini', doc: doc(), note: '' });
    await seed.must('draft.save', { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'x') });
    const over = (o: Partial<RegistryStore>) => rig({ store: Object.assign(Object.create(base) as SqliteRegistryStore, o) });

    const noDraft = over({ draft: () => Promise.resolve(undefined) });
    expect((await refused(noDraft.send('version.publish', { project: 'mini', expectedRevision: 2, note: '' }))).message).toBe('The draft of mini is not in the Registry.');
    expect((await refused(noDraft.send('draft.get', { project: 'mini' }))).code).toBe('not_found');

    const otherDraft = over({ draft: () => Promise.resolve(changed(doc(), 'not the saved one')) });
    expect((await refused(otherDraft.send('version.publish', { project: 'mini', expectedRevision: 2, note: '' }))).code).toBe('unavailable');
    expect(otherDraft.errors[0]?.message).toContain('but its project row says');

    const notJson = over({ draft: () => Promise.resolve({ ...doc(), x: Number.NaN }) });
    expect((await refused(notJson.send('version.publish', { project: 'mini', expectedRevision: 2, note: '' }))).code).toBe('unavailable');
    expect(notJson.errors[0]?.message).toContain('A document the Registry had proven does not hold: the document.x');

    const v1 = await base.version('mini', 1);
    if (v1 === undefined || !v1.compiled.runnable) throw new Error('v1 should be runnable');
    const unproven = { ...v1.compiled.plan, entries: [], workflows: {} };
    const badPlan = over({ version: () => Promise.resolve({ ...v1, compiled: { ...v1.compiled, plan: unproven } }) });
    expect((await refused(badPlan.send('version.plan', { project: 'mini', version: 1 }))).code).toBe('unavailable');
    expect(badPlan.errors[0]?.message).toContain('that no longer holds');

    // a driver that rejects with something that is not an Error (the lint rightly forbids writing one directly)
    const rejectText: (reason: string) => Promise<never> = Promise.reject.bind(Promise);
    const throwsText = over({ projects: () => rejectText('a string, not an Error') });
    expect((await refused(throwsText.send('project.list', {}))).code).toBe('unavailable');
    expect(throwsText.errors[0]?.message).toBe('A value that is not an Error was thrown: a string, not an Error');
  });

  it('a hello of the same major is welcomed; another is refused (ADR-0003)', () => {
    const { registry } = rig();
    expect(registry.hello({ service: 'registry', contract: 'registry/1.0', client: 'web', capabilities: [] }).ok).toBe(true);
    expect(registry.hello({ service: 'registry', contract: 'registry/1.1', client: 'web', capabilities: [] }).ok).toBe(true);
    expect(registry.hello({ service: 'registry', contract: 'registry/2.0', client: 'web', capabilities: [] }).ok).toBe(false);
  });
});

describe('project names (G17, ADR-0052)', () => {
  const make = (r: ReturnType<typeof rig>, name: string, project?: string) => r.send('project.create', { ...(project ? { project } : {}), name, doc: doc(), note: '' });

  it('a project made without an id gets one from the Registry; its name stays as typed', async () => {
    const r = rig();
    const p = await r.must('project.create', { name: 'Ship it: payments', doc: doc(), note: '' });
    expect(p.project).toMatch(/^[a-z0-9][a-z0-9-]{0,63}$/);
    expect(p.name).toBe('Ship it: payments');
  });

  it('a name a live project uses is refused on create, whatever its case and spacing, with a free one to use (REG61)', async () => {
    const r = rig();
    await r.must('project.create', { name: 'Ship', doc: doc(), note: '' });
    await r.must('project.create', { name: 'Ship 2', doc: doc(), note: '' });
    const again = await make(r, '  sHIP ');
    expect(again.ok).toBe(false);
    if (again.ok) return;
    expect(again.error.code).toBe('refused');
    expect(again.error.message).toBe('A project named "sHIP" already exists. Pick another name, such as "sHIP 3".');
    expect(again.error.details).toEqual({ suggestion: 'sHIP 3' });
  });

  it('a numbered name suggests the next free number of its base', async () => {
    const r = rig();
    await r.must('project.create', { name: 'ship 2', doc: doc(), note: '' });
    const again = await make(r, 'Ship 2');
    expect(again.ok ? undefined : again.error.details).toEqual({ suggestion: 'Ship 3' });
  });

  it('rename and import are refused the same way; renaming to its own name in another case is allowed', async () => {
    const r = rig();
    const a = await r.must('project.create', { name: 'Alpha', doc: doc(), note: '' });
    const b = await r.must('project.create', { name: 'Beta', doc: doc(), note: '' });
    expect((await refused(r.send('project.rename', { project: b.project, expectedRevision: 1, name: 'ALPHA' }))).message).toContain('"ALPHA" already exists');
    expect((await r.must('project.rename', { project: a.project, expectedRevision: 1, name: 'alpha' })).name).toBe('alpha');
    const imp = await r.send('project.import', { project: 'old', name: 'beta', versions: [{ version: 1, at: '2026-11-20T10:00:00.000Z', note: '', doc: doc() }], draft: doc() });
    expect(imp.ok ? '' : imp.error.message).toContain('"beta" already exists');
  });

  it('a deleted project frees its name, never its id', async () => {
    const r = rig();
    const a = await r.must('project.create', { project: 'one', name: 'One', doc: doc(), note: '' });
    await r.must('project.delete', { project: a.project, expectedRevision: 1 });
    expect((await r.must('project.create', { name: 'One', doc: doc(), note: '' })).name).toBe('One');
    expect((await refused(make(r, 'Other', 'one'))).message).toContain('is taken');
  });
});

describe('the starter project (G18, ADR-0052)', () => {
  const starter = (r: ReturnType<typeof rig>, name = 'pad-like') => r.must('project.starter', { name, doc: doc(), note: 'Starting point' });

  it('is made once, as p1, and every later ask gets that same project (REG62)', async () => {
    const r = rig();
    const first = await starter(r);
    expect(first).toMatchObject({ made: true, project: { project: 'p1', name: 'pad-like', revision: 1, latest: 1 } });
    const again = await starter(r, 'Another name');
    expect(again).toEqual({ made: false, project: first.project });
    expect((await r.must('project.list', { limit: 10 })).items.map((p) => p.project)).toEqual(['p1']);
  });

  it('asked by many tabs at once, makes one project and gives each the same answer', async () => {
    const r = rig();
    const answers = await Promise.all([1, 2, 3, 4].map(() => starter(r)));
    expect(answers.filter((a) => a.made)).toHaveLength(1);
    expect(new Set(answers.map((a) => a.project.project))).toEqual(new Set(['p1']));
    expect((await r.must('project.list', { limit: 10 })).items).toHaveLength(1);
  });

  it('a starter that read no project but lost the write to another gets the other one', async () => {
    // The store says "no project" once after one exists: the read-then-write race, made certain.
    class Blind extends SqliteRegistryStore {
      blind = 1;
      override projects(after: string | undefined, limit: number) {
        return this.blind-- > 0 ? Promise.resolve([]) : super.projects(after, limit);
      }
    }
    const r = rig({ store: new Blind(':memory:') });
    const other = await r.must('project.create', { project: 'theirs', name: 'Theirs', doc: doc(), note: '' });
    expect(await starter(r)).toEqual({ made: false, project: other });
    expect((await r.must('project.list', { limit: 10 })).items.map((p) => p.project)).toEqual(['theirs']);
  });

  it('is not made when any live project exists, and takes a new id when p1 was used and deleted', async () => {
    const r = rig();
    const mine = await r.must('project.create', { name: 'Mine', doc: doc(), note: '' });
    expect(await starter(r)).toEqual({ made: false, project: mine });
    const r2 = rig();
    await r2.must('project.create', { project: 'p1', name: 'Old', doc: doc(), note: '' });
    await r2.must('project.delete', { project: 'p1', expectedRevision: 1 });
    const made = await starter(r2);
    expect(made.made).toBe(true);
    expect(made.project.project).not.toBe('p1');
  });
});
