/**
 * The real Registry in process, as the web app's transport: the envelope the Gateway would build
 * (id, time, actor, key) is built here, and the Registry's refusals come back as RegistryErrors.
 * The compiler port is a fake: versions are kept, not runnable (the web app never runs them here).
 */
import { randomUUID } from 'node:crypto';
import { Registry, SqliteRegistryStore } from '@flowbench/registry';
import { RegistryError, registryClient, type DoorRequest, type Transport } from '../../src/registry/client';

export interface InProcess {
  registry: Registry;
  transport: Transport;
  /** What the app sent, in order (type and whether it carried a key). */
  sent: Array<DoorRequest & { key?: string }>;
  /** Turn the Registry off and on: off, every request fails as unreachable. */
  down: (off: boolean) => void;
  /** A client of the same Registry, as another tab or person would use. */
  other: () => ReturnType<typeof registryClient>;
}

export function inProcess(): InProcess {
  const registry = new Registry({
    store: new SqliteRegistryStore(':memory:'),
    definitions: { compiler: 'web tests (never compiles)', compile: () => Promise.resolve({ runnable: false, problems: [{ message: 'Not compiled in the web tests.' }] }) },
    now: () => new Date().toISOString(),
    newId: () => randomUUID(),
    onError: () => {},
    version: '0.0.0',
  });
  let off = false;
  const sent: InProcess['sent'] = [];
  const handle =
    (person: string): Transport =>
    async (req, key) => {
      if (off) throw new RegistryError({ code: 'unavailable', message: "The Registry can't be reached (test: it is off).", retryable: true }, true);
      if (person === 'test') sent.push({ ...req, ...(key ? { key } : {}) });
      const r = await registry.handle({ id: randomUUID(), type: req.type, v: req.v, at: new Date().toISOString(), by: { client: 'web', person }, ...(key ? { idempotencyKey: key } : {}), body: req.body });
      if (!r.ok) throw new RegistryError(r.error);
      return r.value;
    };
  return { registry, transport: handle('test'), sent, down: (x) => (off = x), other: () => registryClient(handle('someone-else')) };
}

/** A Map-backed stand-in for localStorage. */
export function memoryStorage(init: Record<string, unknown> = {}) {
  const mem = new Map<string, string>(Object.entries(init).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    mem,
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  };
}
