import { join } from 'node:path';
import Database from 'better-sqlite3';
import { fail } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { BODY_DEPTH, CommandStore, Idempotent, KEY_DAYS, fingerprint, type CommandResult } from '../src/index.js';
import { command, engine, settled, startBody, tmp } from './support.js';

const okAnswer: CommandResult = { ok: true, value: { runId: 'r1', seq: 3 } };

describe('idempotency keys (ES7)', () => {
  it('a fingerprint is what a request asks, whatever the order of its keys or who sent it when', () => {
    const a = command('answer', 'r1', { item: 'i', answer: 'yes' }, 'k');
    const b = { ...command('answer', 'r1', { answer: 'yes', item: 'i' }, 'other'), at: '2027-01-01T00:00:00.000Z', by: { client: 'cli' } };
    expect(fingerprint(a)).toBe(fingerprint(b));
    expect(fingerprint(a)).not.toBe(fingerprint(command('answer', 'r1', { item: 'i', answer: 'no' })));
    expect(fingerprint(a)).not.toBe(fingerprint(command('answer', 'r2', { item: 'i', answer: 'yes' })));
    expect(fingerprint(command('stop', 'r1', [1, null, 'x']))).toMatch(/^sha256:[0-9a-f]{64}$/);
    let deep: unknown = 1;
    for (let i = 0; i <= BODY_DEPTH; i++) deep = [deep];
    expect(() => fingerprint(command('stop', 'r1', deep))).toThrow(/nests deeper/);
  });

  it('answers the same key and request with the first answer, refusals too, without doing it again', async () => {
    const store = new CommandStore(':memory:');
    const idem = new Idempotent(store, () => 1);
    let done = 0;
    const exec = (a: CommandResult) => () => {
      done += 1;
      return Promise.resolve(a);
    };
    const req = command('stop', 'r1', {}, 'k1');
    expect(await idem.run(req, exec(okAnswer))).toEqual(okAnswer);
    expect(await idem.run({ ...req, id: 'again' }, exec(fail('conflict', 'other')))).toEqual(okAnswer);
    const refused = fail('conflict', 'The run is not stopped.');
    const r2 = command('resume', 'r1', {}, 'k2');
    expect(await idem.run(r2, exec(refused))).toEqual(refused);
    expect(await idem.run(r2, exec(okAnswer))).toEqual(refused);
    expect(done).toBe(2);
    store.close();
  });

  it('refuses a key used for another request, and shares one execution between two at once', async () => {
    const store = new CommandStore(':memory:');
    const idem = new Idempotent(store, () => 1);
    let release: (a: CommandResult) => void = () => undefined;
    let n = 0;
    const slow = () => {
      n += 1;
      return new Promise<CommandResult>((r) => (release = r));
    };
    const req = command('stop', 'r1', {}, 'k1');
    const a = idem.run(req, slow);
    const b = idem.run(req, slow);
    expect(await idem.run(command('resume', 'r1', {}, 'k1'), slow)).toMatchObject({ ok: false, error: { code: 'conflict', message: expect.stringContaining('"k1" was used for another request') as string } });
    release(okAnswer);
    expect(await a).toEqual(okAnswer);
    expect(await b).toEqual(okAnswer);
    expect(n).toBe(1);
    expect(await idem.run(command('resume', 'r1', {}, 'k1'), slow)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    store.close();
  });

  it('keeps no answer that only says the engine could not do it now, nor a throw: the same key may try again', async () => {
    const store = new CommandStore(':memory:');
    const idem = new Idempotent(store, () => 1);
    const req = command('stop', 'r1', {}, 'k1');
    expect(await idem.run(req, () => Promise.resolve(fail('unavailable', 'later')))).toMatchObject({ ok: false });
    await expect(idem.run(req, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await idem.run(req, () => Promise.resolve(okAnswer))).toEqual(okAnswer);
    expect(await idem.run(command('stop', 'r1', ((): unknown => { let d: unknown = 1; for (let i = 0; i <= BODY_DEPTH; i++) d = [d]; return d; })(), 'k9'), () => Promise.resolve(okAnswer))).toMatchObject({ ok: false, error: { code: 'invalid' } });
    store.close();
  });

  it('keeps keys across a restart, forgets them after the retention, and refuses a database of another schema', () => {
    const path = join(tmp(), 'commands.db');
    const a = new CommandStore(path);
    a.remember('k1', 'f', { runId: 'r1', type: 'stop' }, okAnswer, 1000);
    a.remember('k1', 'g', { runId: 'r1', type: 'stop' }, fail('invalid', 'x'), 2000);
    const details = { ...fail('conflict', 'c', { holder: 'B' }) };
    a.remember('k2', 'f', { runId: 'r1', type: 'stop' }, details, 5000);
    a.close();
    const b = new CommandStore(path);
    expect(b.recall('k1')).toEqual({ fingerprint: 'f', answer: okAnswer });
    expect(b.recall('k2')).toEqual({ fingerprint: 'f', answer: details });
    expect(b.recall('k3')).toBeUndefined();
    expect(b.forget(2000)).toBe(1);
    expect(b.recall('k1')).toBeUndefined();
    b.close();
    const raw = new Database(path);
    raw.exec(`UPDATE meta SET v = '9' WHERE k = 'schema'`);
    raw.close();
    expect(() => new CommandStore(path)).toThrow(/has schema 9/);
    expect(KEY_DAYS).toBe(7);
  });

  it('over HTTP: a retried start answers the first answer and starts one run', async () => {
    const e = await engine();
    try {
      const c = command('start', 'run1', startBody(e.clone.base), 'start-1');
      const [a, b] = await Promise.all([e.send(c), e.send(c)]);
      expect(a).toEqual(b);
      await settled(e, 'run1');
      expect(await e.send(c)).toEqual(a);
      const evs = (await e.get('/v1/runs/run1/events')).body as { events: Array<{ type: string }> };
      expect(evs.events.filter((x) => x.type === 'RunStarted')).toHaveLength(1);
      expect(await e.send({ ...c, body: { ...startBody(e.clone.base), workflow: 'other' } })).toMatchObject({ status: 409 });
    } finally {
      await e.close();
    }
  });

  it('after a crash between the log and the keys database, the retried key is found in the run\'s log and answers ok, writing nothing', async () => {
    const dataDir = tmp('fb-data-');
    const a = await engine({ dataDir });
    const clone = a.clone;
    const c = command('start', 'run1', startBody(clone.base), 'start-1');
    const stop = command('stop', 'run1', {}, 'stop-1');
    try {
      expect((await a.send(c)).status).toBe(200);
      await settled(a, 'run1');
    } finally {
      await a.close();
    }
    // the answers were never kept: the process died after the append, before it remembered them
    const db = new Database(join(dataDir, 'commands.db'));
    db.prepare('DELETE FROM commands').run();
    db.close();
    const b = await engine({ dataDir, clone });
    try {
      const again = await b.send(c);
      expect(again).toEqual({ status: 200, body: { runId: 'run1', seq: expect.any(Number) as number, store: expect.any(String) as string } });
      const evs = (await b.get('/v1/runs/run1/events')).body as { events: Array<{ type: string; key?: string }> };
      expect(evs.events.filter((x) => x.type === 'RunStarted')).toEqual([expect.objectContaining({ key: 'start-1' })]);
      // the key the run recorded is the envelope's: another command with it is refused
      expect(await b.send({ ...stop, idempotencyKey: 'start-1' })).toMatchObject({ status: 409, body: { code: 'conflict' } });
    } finally {
      await b.close();
    }
  });

  it('carries the key once, in the envelope: a body that names another is refused', async () => {
    const e = await engine();
    try {
      expect(await e.send(command('stop', 'run1', { key: 'other' }, 'mine'))).toMatchObject({ status: 400, body: { code: 'invalid', message: 'A command carries its key in idempotencyKey; the body names another.' } });
    } finally {
      await e.close();
    }
  });
});
