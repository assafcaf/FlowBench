/** The shared Library from the web app (docs/library-spec.md §6): the client, a copy's standing, saving, and copying in. */
import { describe, expect, it } from 'vitest';
import type { PluginDef } from '@flowbench/schema';
import { RegistryError, fetchTransport } from '../../src/registry/client';
import { LIBRARY_DOOR, libraryClient, saveToLibrary, standingFor, standingOf, type LibraryTransport } from '../../src/library/service';
import { copyIntoDoc, replaceInDoc } from '../../src/library/Shared';
import { exampleDoc } from '../../src/store/persist';

const HASH = `sha256:${'a'.repeat(64)}`;
const AT = '2026-12-03T00:00:00.000Z';
const summary = (name: string, latest = 1) => ({ kind: 'skill' as const, name, description: '', revision: latest, latest, hash: HASH, createdAt: AT, updatedAt: AT });

describe('the Library client', () => {
  it('sends {type, v, body} to its door, a key on commands only, and reads every page', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: { type: string; body: { after?: string } } }> = [];
    const f = ((url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { type: string; body: { after?: string } };
      calls.push({ url, headers: init.headers as Record<string, string>, body });
      const answer = body.type === 'entity.create' ? summary('a') : body.body.after === undefined ? { items: [summary('a')], next: 'a' } : { items: [summary('b')] };
      return Promise.resolve(new Response(JSON.stringify(answer), { status: 200 }));
    }) as typeof fetch;
    const c = libraryClient(fetchTransport(LIBRARY_DOOR, f, 'Library'), () => 'key-1');
    expect((await c.list('skill')).map((s) => s.name)).toEqual(['a', 'b']);
    expect(calls[0]).toEqual({ url: LIBRARY_DOOR, headers: { 'content-type': 'application/json', 'flowbench-client': 'web' }, body: { type: 'entity.list', v: 1, body: { kind: 'skill', limit: 100 } } });
    expect(calls[1]!.body.body).toEqual({ kind: 'skill', limit: 100, after: 'a' });
    await c.create('skill', { name: 'a' }, '');
    expect(calls[2]!.headers['idempotency-key']).toBe('key-1');
  });

  it('ADR-0055: reads an answer with fields a newer Library added, without them', async () => {
    const newer: LibraryTransport = () => Promise.resolve({ items: [{ ...summary('a'), fromTheFuture: 1 }], newerPaging: 'x' });
    const listed = await libraryClient(newer).list('skill');
    expect(listed).toEqual([summary('a')]);
  });

  it('refuses an answer outside library/1.0, and names the Library when it does not answer', async () => {
    const bad: LibraryTransport = () => Promise.resolve({ nope: true });
    await expect(libraryClient(bad).get('skill', 'a')).rejects.toThrow(/The Library answered entity.get in a shape/);
    const down = (() => Promise.reject(new TypeError('Failed to fetch'))) as typeof fetch;
    const e = await libraryClient(fetchTransport(LIBRARY_DOOR, down, 'Library'))
      .get('skill', 'a')
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RegistryError);
    expect((e as RegistryError).message).toMatch(/^The Library can't be reached/);
    expect((e as RegistryError).message).not.toMatch(/not being saved/);
  });
});

describe("a copy's standing", () => {
  it('is not in the Library, up to date, behind, or changed here', () => {
    expect(standingOf({})).toEqual({ state: 'new', word: 'Not in the Library' });
    expect(standingOf({ latest: 3, version: 3 })).toEqual({ state: 'current', word: 'Up to date' });
    expect(standingOf({ latest: 3, version: 1 })).toEqual({ state: 'behind', word: 'v3 available', latest: 3 });
    expect(standingOf({ latest: 3 })).toEqual({ state: 'changed', word: 'Changed here', latest: 3 });
    expect(standingOf({ latest: 3 }, 1)).toEqual({ state: 'changed', word: 'Copy of Library v1 · changed here', latest: 3, base: 1 });
  });

  it('a changed copy names its base only when this Library holds the recorded content', async () => {
    const OTHER = `sha256:${'9'.repeat(64)}`;
    const versions = [3, 2, 1].map((v) => ({ kind: 'agent' as const, name: 'a', version: v, hash: v === 1 ? HASH : `sha256:${String(v).repeat(64)}`, note: '', publishedAt: AT, by: 'me', judge: 'j' }));
    const c = { match: () => Promise.resolve({ kind: 'agent' as const, name: 'a', hash: OTHER, latest: 3 }), versions: () => Promise.resolve(versions) };
    expect(await standingFor(c, 'agent', { name: 'a' }, { version: 1, hash: HASH })).toMatchObject({ state: 'changed', base: 1, word: 'Copy of Library v1 · changed here' });
    // recorded elsewhere as v1, but this Library never held that content: no base named
    expect(await standingFor(c, 'agent', { name: 'a' }, { version: 1, hash: OTHER })).toEqual({ state: 'changed', word: 'Changed here', latest: 3 });
    expect(await standingFor(c, 'agent', { name: 'a' }, undefined)).toEqual({ state: 'changed', word: 'Changed here', latest: 3 });
    // a stale entry for a name this Library does not have: not in the Library, nothing asked of versions
    const gone = { match: () => Promise.resolve({ kind: 'agent' as const, name: 'a', hash: OTHER }), versions: () => Promise.reject(new Error('not asked')) };
    expect(await standingFor(gone, 'agent', { name: 'a' }, { version: 7, hash: HASH })).toEqual({ state: 'new', word: 'Not in the Library' });
    // an unchanged copy does not ask for the versions
    const up = { match: () => Promise.resolve({ kind: 'agent' as const, name: 'a', hash: HASH, latest: 3, version: 3 }), versions: () => Promise.reject(new Error('not asked')) };
    expect(await standingFor(up, 'agent', { name: 'a' }, { version: 1, hash: HASH })).toEqual({ state: 'current', word: 'Up to date' });
  });
});

describe('saving a copy to the Library', () => {
  const fake = (m: { latest?: number; version?: number }) => {
    const did: string[] = [];
    return {
      did,
      c: {
        match: () => Promise.resolve({ kind: 'skill' as const, name: 'a', hash: HASH, ...m }),
        get: () => (did.push('get'), Promise.resolve({ ...summary('a', 4), revision: 7, definition: { name: 'a' } })),
        create: () => (did.push('create'), Promise.resolve(summary('a'))),
        publish: (_k: string, _n: string, rev: number) => (did.push(`publish@${String(rev)}`), Promise.resolve({ kind: 'skill' as const, name: 'a', version: 5, hash: HASH, note: '', publishedAt: AT, by: 'me', judge: 'j' })),
      },
    };
  };
  it('creates a new entity, publishes the next version naming the revision read, and sends nothing when up to date', async () => {
    const n = fake({});
    expect(await saveToLibrary(n.c, 'skill', { name: 'a' }, '')).toEqual({ version: 1, hash: HASH });
    expect(n.did).toEqual(['create']);
    const ch = fake({ latest: 4 });
    expect(await saveToLibrary(ch.c, 'skill', { name: 'a' }, '')).toEqual({ version: 5, hash: HASH });
    expect(ch.did).toEqual(['get', 'publish@7']);
    const same = fake({ latest: 4, version: 4 });
    expect(await saveToLibrary(same.c, 'skill', { name: 'a' }, '')).toEqual({ version: 4, hash: HASH });
    expect(same.did).toEqual([]);
  });
});

describe('copying from the Library into a project', () => {
  it('keeps its name, or takes the next free one; a plugin gets free server names too', () => {
    const d = exampleDoc();
    const taken = d.library.skills[0]!.name;
    expect(copyIntoDoc(d, 'skill', { name: 'fresh-skill', description: 'x', instructions: '' })).toBe('fresh-skill');
    const again = copyIntoDoc(d, 'skill', { name: taken, description: 'y', instructions: '' });
    expect(again).not.toBe(taken);
    expect(d.library.skills.find((s) => s.name === again)?.description).toBe('y');
    const plugin = { name: 'jira', description: '', servers: [{ name: 'jira', transport: 'http', url: 'https://x' }] };
    copyIntoDoc(d, 'plugin', plugin);
    const second = copyIntoDoc(d, 'plugin', plugin);
    const servers = (d.library.plugins ?? []).flatMap((p: PluginDef) => p.servers.map((s) => s.name));
    expect(new Set(servers).size).toBe(servers.length);
    expect(second).not.toBe('jira');
  });

  it('takes a newer version in place of the copy, under the copy\'s name', () => {
    const d = exampleDoc();
    copyIntoDoc(d, 'skill', { name: 'fresh-skill', description: 'old', instructions: '' });
    replaceInDoc(d, 'skill', 'fresh-skill', { name: 'other', description: 'new', instructions: '' });
    expect(d.library.skills.filter((s) => s.name === 'fresh-skill').map((s) => s.description)).toEqual(['new']);
    replaceInDoc(d, 'skill', 'not-there', { name: 'x' });
    expect(d.library.skills.some((s) => s.name === 'x')).toBe(false);
  });
});
