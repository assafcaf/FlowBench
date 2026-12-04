import { describe, expect, it } from 'vitest';
import { dropTo, type Identity } from '../src/drop.js';

/** A process identity that records the calls; `uid` changes when setuid succeeds. */
function identity(o: { platform?: NodeJS.Platform; uid: number; name: string; fail?: string }): Identity & { calls: string[] } {
  let uid = o.uid;
  const calls: string[] = [];
  return {
    calls,
    platform: o.platform ?? 'linux',
    getuid: () => uid,
    username: () => (uid === 0 ? 'root' : o.name),
    initgroups: (u, g) => calls.push(`initgroups ${u} ${g}`),
    setgid: (g) => calls.push(`setgid ${g}`),
    setuid: (u) => {
      if (o.fail !== undefined) throw new Error(o.fail);
      calls.push(`setuid ${u}`);
      uid = 1000;
    },
  };
}

describe('the engine gives up root (drop.ts)', () => {
  it('as root with a user: groups, then group, then user, in that order', () => {
    const id = identity({ uid: 0, name: 'node' });
    expect(dropTo('node', id)).toEqual({ ok: true, did: 'dropped' });
    expect(id.calls).toEqual(['initgroups node node', 'setgid node', 'setuid node']);
  });

  it('already that user: nothing to do, and the log says what that leaves readable', () => {
    const id = identity({ uid: 1000, name: 'node' });
    expect(dropTo('node', id)).toMatchObject({ ok: true, did: 'already', note: expect.stringContaining('readable by its agents') as string });
    expect(id.calls).toEqual([]);
  });

  it('refuses a user it cannot become, a failed change, and Windows', () => {
    expect(dropTo('node', identity({ uid: 1001, name: 'ana' }))).toMatchObject({ ok: false, error: expect.stringContaining('cannot become node') as string });
    expect(dropTo('node', identity({ uid: 0, name: 'node', fail: 'EPERM' }))).toMatchObject({ ok: false, error: expect.stringContaining('EPERM') as string });
    expect(dropTo('node', identity({ platform: 'win32', uid: -1, name: 'ana' }))).toMatchObject({ ok: false });
  });

  it('no user named: nothing changes; as root the log says agents run as root', () => {
    expect(dropTo(undefined, identity({ uid: 1000, name: 'node' }))).toEqual({ ok: true, did: 'none' });
    expect(dropTo(undefined, identity({ uid: 0, name: 'root' }))).toMatchObject({ ok: true, did: 'none', note: expect.stringContaining('FLOWBENCH_ENGINE_USER') as string });
  });
});
