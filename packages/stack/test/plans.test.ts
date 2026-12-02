import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WorkflowDocument, fail, ok, type Result } from '@flowbench/contracts';
import { Registry, SqliteRegistryStore } from '@flowbench/registry';
import { describe, expect, it } from 'vitest';
import { registryPlans } from '../src/plans.js';

const example = (ext: string): unknown => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../examples/dogfood/mini.${ext}.json`, import.meta.url)), 'utf8'));
const doc = WorkflowDocument.parse(example('workflow'));
const HARNESS = `sha256:${'1'.repeat(64)}`;
const now = (): string => new Date().toISOString();

async function registry(): Promise<Registry> {
  const r = new Registry({
    store: new SqliteRegistryStore(':memory:'),
    definitions: { compiler: 'test', compile: () => Promise.resolve({ runnable: true, plan: example('runplan'), harness: HARNESS }) },
    now,
    newId: randomUUID,
    onError: () => undefined,
    version: '0.0.0',
  });
  const send = (type: string, body: unknown) => r.handle({ id: randomUUID(), type, v: 1, at: now(), by: { client: 'test', person: 'ana' }, idempotencyKey: randomUUID(), body });
  // creating a project publishes its v1
  expect((await send('project.create', { project: 'mini', name: 'Mini', doc, note: '' })).ok).toBe(true);
  return r;
}

describe('a run plan from the Registry in this process (registryPlans)', () => {
  it('answers a published version’s plan, proven; a version that is not there in the Registry’s words', async () => {
    const plans = registryPlans({ registry: await registry(), newId: randomUUID, now });
    const p = await plans.plan('mini', 1);
    expect(p.ok && { project: p.value.project, version: p.value.version, harness: p.value.harness }).toEqual({ project: 'mini', version: 1, harness: HARNESS });
    const none = await plans.plan('mini', 9);
    expect(none.ok).toBe(false);
    expect(await plans.ready()).toEqual({ name: 'registry', ok: true });
  });

  it('an answer outside the contract, or a Registry that cannot answer, is unavailable', async () => {
    const broken = registryPlans({ registry: { handle: (): Promise<Result<unknown>> => Promise.resolve(ok({ plan: 1 })) }, newId: randomUUID, now });
    const p = await broken.plan('mini', 1);
    expect(!p.ok && p.error.code).toBe('unavailable');
    const down = registryPlans({ registry: { handle: (): Promise<Result<unknown>> => Promise.resolve(fail('unavailable', 'The database is gone.')) }, newId: randomUUID, now });
    expect(await down.ready()).toEqual({ name: 'registry', ok: false, reason: 'The database is gone.' });
  });
});
