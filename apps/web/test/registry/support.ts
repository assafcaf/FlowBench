/**
 * The real Registry in process, as the web app's transport: the envelope the Gateway would build
 * (id, time, actor, key) is built here, and the Registry's refusals come back as RegistryErrors.
 * The compiler port judges with core's run plan, as the Compiler does: a file with an error is not
 * runnable (its errors are the problems). The harness hash is a placeholder (no kit is built here).
 */
import { randomUUID } from 'node:crypto';
import { Registry, SqliteRegistryStore } from '@flowbench/registry';
import { runPlan } from '@flowbench/core';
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
    definitions: { compiler: 'web tests (core run plan, no kit)', compile: (doc) => Promise.resolve(judge(doc)) },
    now: () => new Date().toISOString(),
    newId: () => randomUUID(),
    onError: () => {},
    version: '0.0.0',
    upgrade: () => undefined,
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

/** Runnable when core makes a run plan; else its errors are the problems. */
function judge(doc: unknown): unknown {
  const p = runPlan(doc);
  // ADR-0058: the build a version is kept with; these tests never dress it, so one stand-in file
  if (p.ok) return { runnable: true, plan: p.plan, harness: `sha256:${'0'.repeat(64)}`, build: { source: `sha256:${'0'.repeat(64)}`, files: [{ path: 'harness.json', policy: 'harness-only', executable: false, sha256: '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a', content: '{}' }] } };
  return { runnable: false, problems: p.diagnostics.filter((d) => d.level === 'error').map((d) => ({ message: d.message })) };
}
