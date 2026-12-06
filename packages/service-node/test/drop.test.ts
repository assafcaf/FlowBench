import { spawnSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { dropFirst, dropFromEnv, dropTo, parseRunAs, processIdentity, type Identity } from '../src/drop.js';

/** A process identity that records the calls; `uid` changes when setuid succeeds. */
function identity(o: { platform?: NodeJS.Platform; uid: number; name: string; fail?: string }): Identity & { calls: string[] } {
  let uid = o.uid;
  const calls: string[] = [];
  return {
    calls,
    platform: o.platform ?? 'linux',
    getuid: () => uid,
    username: () => (uid === 0 ? 'root' : o.name),
    setgroups: (g) => calls.push(`setgroups ${g.join(',')}`),
    initgroups: (u, g) => calls.push(`initgroups ${u} ${g}`),
    setgid: (g) => calls.push(`setgid ${String(g)}`),
    setuid: (u) => {
      if (o.fail !== undefined) throw new Error(o.fail);
      calls.push(`setuid ${String(u)}`);
      uid = typeof u === 'number' ? u : 1000;
    },
  };
}

describe('every service gives up root itself (drop.ts, ADR-0054)', () => {
  it('reads FLOWBENCH_RUN_AS as uid:gid or a name, never root', () => {
    expect(parseRunAs(undefined)).toEqual({ ok: true, value: undefined });
    expect(parseRunAs('1001:1002')).toEqual({ ok: true, value: { uid: 1001, gid: 1002 } });
    expect(parseRunAs('node')).toEqual({ ok: true, value: { name: 'node' } });
    for (const bad of ['0:0', 'root', '1000', 'a b', '-1:3']) expect(parseRunAs(bad).ok).toBe(false);
  });

  it('as root with uid:gid: groups, then group, then user, in that order', () => {
    const id = identity({ uid: 0, name: 'node' });
    expect(dropTo('engine', { uid: 1001, gid: 1002 }, id)).toEqual({ ok: true, did: 'dropped' });
    expect(id.calls).toEqual(['setgroups 1002', 'setgid 1002', 'setuid 1001']);
  });

  it('as root with a name: its groups, then group, then user', () => {
    const id = identity({ uid: 0, name: 'node' });
    expect(dropTo('engine', { name: 'node' }, id)).toEqual({ ok: true, did: 'dropped' });
    expect(id.calls).toEqual(['initgroups node node', 'setgid node', 'setuid node']);
  });

  it('already that user: nothing to do, and the log says what that leaves readable', () => {
    const id = identity({ uid: 1000, name: 'node' });
    expect(dropTo('engine', { name: 'node' }, id)).toMatchObject({ ok: true, did: 'already', note: expect.stringContaining('readable by what it starts') as string });
    expect(dropTo('engine', { uid: 1000, gid: 1000 }, id)).toMatchObject({ ok: true, did: 'already' });
    expect(id.calls).toEqual([]);
  });

  it('refuses a user it cannot become, a failed change, and Windows', () => {
    expect(dropTo('engine', { name: 'node' }, identity({ uid: 1001, name: 'ana' }))).toMatchObject({ ok: false, error: expect.stringContaining('cannot become node') as string });
    expect(dropTo('web app', { uid: 1000, gid: 1000 }, identity({ uid: 0, name: 'node', fail: 'EPERM' }))).toMatchObject({ ok: false, error: expect.stringContaining('The web app could not become 1000:1000') as string });
    expect(dropTo('engine', { name: 'node' }, identity({ platform: 'win32', uid: -1, name: 'ana' }))).toMatchObject({ ok: false });
  });

  it('no user named: nothing changes; as root the log says so', () => {
    expect(dropTo('engine', undefined, identity({ uid: 1000, name: 'node' }))).toEqual({ ok: true, did: 'none' });
    expect(dropTo('Gateway', undefined, identity({ uid: 0, name: 'root' }))).toMatchObject({ ok: true, did: 'none', note: expect.stringContaining('FLOWBENCH_RUN_AS') as string });
  });

  it('the start log names the identity and why', () => {
    const r = dropFromEnv('engine', { FLOWBENCH_RUN_AS: '1001:1001', FLOWBENCH_RUN_AS_WHY: 'the owner of the repositories folder' }, identity({ uid: 0, name: 'node' }));
    expect(r).toEqual({ ok: true, lines: ['Runs as 1001:1001: the owner of the repositories folder.'] });
    expect(dropFromEnv('engine', { FLOWBENCH_RUN_AS: '0:0' }, identity({ uid: 0, name: 'root' })).ok).toBe(false);
  });

  it('a main drops first: says who and why, or stops with exit 78', () => {
    const said: string[] = [];
    const write = vi.spyOn(process.stderr, 'write').mockImplementation((t) => (said.push(String(t)), true));
    const was = process.exitCode;
    try {
      expect(dropFirst('engine', { FLOWBENCH_RUN_AS: 'not a user' })).toBe(false);
      expect(process.exitCode).toBe(78);
      expect(said.join('')).toContain('give uid:gid');
      process.exitCode = was;
      expect(dropFirst('engine', {})).toBe(true);
      expect(process.exitCode).toBe(was);
    } finally {
      write.mockRestore();
      process.exitCode = was;
    }
  });

  it('the identity calls are the process\'s own (a stand-in process here, so nothing changes user)', () => {
    const id = processIdentity();
    expect(id.platform).toBe(process.platform);
    expect(id.getuid()).toBe(process.getuid?.() ?? -1);
    expect(typeof id.username()).toBe('string');
    const calls: string[] = [];
    const fake = processIdentity({
      platform: 'linux',
      getuid: () => 7,
      setgroups: (g: readonly (string | number)[]) => void calls.push(`groups ${g.join()}`),
      initgroups: (u: string | number) => void calls.push(`init ${String(u)}`),
      setgid: (g: string | number) => void calls.push(`gid ${String(g)}`),
      setuid: (u: string | number) => void calls.push(`uid ${String(u)}`),
    } as never);
    fake.setgroups([5]);
    fake.initgroups('a', 'a');
    fake.setgid(5);
    fake.setuid(6);
    expect([fake.getuid(), calls]).toEqual([7, ['groups 5', 'init a', 'gid 5', 'uid 6']]);
    // Windows has none of them: the calls do nothing
    const none = processIdentity({ platform: 'win32' } as never);
    expect(none.getuid()).toBe(-1);
    none.setgroups([1]);
    none.initgroups('a', 'a');
    none.setgid(1);
    none.setuid(1);
  });

  // The reason the drop is in the service's own process: a process that changed user itself is
  // not dumpable, so what it starts (as that same user) cannot read its environment. Needs root.
  const root = process.platform === 'linux' && process.getuid?.() === 0;
  it.runIf(root)('a process the dropped service starts cannot read the service\'s environment', () => {
    const service = `
      import('${new URL('../src/drop.ts', import.meta.url).pathname}').then(({ dropFromEnv }) => {
        const d = dropFromEnv('test', process.env);
        if (!d.ok) { console.error(d.error); process.exit(2); }
        const { spawnSync } = require('node:child_process');
        // the "agent": a child of the service, as the same user, reading its parent's environment
        const r = spawnSync('cat', ['/proc/' + process.pid + '/environ'], { encoding: 'utf8' });
        process.stdout.write(JSON.stringify({ uid: process.getuid(), code: r.status, leaked: r.stdout.includes('SECRET_TOKEN=s3cr3t') }));
      });`;
    const r = spawnSync(process.execPath, ['--experimental-strip-types', '-e', service], { encoding: 'utf8', env: { ...process.env, FLOWBENCH_RUN_AS: '4242:4242', SECRET_TOKEN: 's3cr3t' } });
    expect(r.stderr).toBe('');
    const out = JSON.parse(r.stdout) as { uid: number; code: number; leaked: boolean };
    expect(out).toEqual({ uid: 4242, code: 1, leaked: false });
    // the control: started as that user already (what a wrapper's drop then exec gives), it leaks
    const wrapped = spawnSync(process.execPath, ['--experimental-strip-types', '-e', service], { encoding: 'utf8', uid: 4242, gid: 4242, env: { ...process.env, FLOWBENCH_RUN_AS: '', SECRET_TOKEN: 's3cr3t' } });
    expect(JSON.parse(wrapped.stdout)).toEqual({ uid: 4242, code: 0, leaked: true });
  });
});
