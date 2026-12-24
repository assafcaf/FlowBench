/**
 * What the Registry's tests share: real workflow documents from examples/dogfood, a compiler that
 * answers with each one's golden run plan (written by @flowbench/core's own tests, so the Registry
 * never imports the compiler), a clock and ids the test decides, and request envelopes.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RegistryAnswers, WorkflowDocument, type KeptBuild, type RegistryRequestType, type Result } from '@flowbench/contracts';
import { expect } from 'vitest';
import type { z } from 'zod';
import { Registry, SqliteRegistryStore, canonicalOf, hashText, type Definitions, type RegistryStore, type Upgrade } from '../src/index.js';

const example = (name: string, ext: string): unknown => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../examples/dogfood/${name}.${ext}.json`, import.meta.url)), 'utf8'));

export const EXAMPLES = ['mini', 'feature', 'copies', 'stress'] as const;
export type ExampleName = (typeof EXAMPLES)[number];

/** A real workflow document, freshly read (a test may change its copy). */
export function doc(name: ExampleName = 'mini'): WorkflowDocument {
  return WorkflowDocument.parse(example(name, 'workflow'));
}

/** The document with one visible change: its harness description. */
export function changed(d: WorkflowDocument, text: string): WorkflowDocument {
  return { ...d, harness: { ...d.harness, description: text } };
}

/**
 * A compiler for tests: a document whose harness description starts with "broken" does not
 * compile; every other one compiles to the golden plan of the example with its harness name.
 */
export function goldenDefinitions(o: { compiler?: string } = {}): Definitions & { calls: number } {
  const plans = new Map<string, unknown>(EXAMPLES.map((n) => [n, example(n, 'runplan')]));
  const compiler = o.compiler ?? '@flowbench/core 0.1.0 (golden plans)';
  const d = {
    compiler,
    calls: 0,
    compile(w: WorkflowDocument): Promise<unknown> {
      d.calls++;
      const description = w.harness['description'];
      if (typeof description === 'string' && description.startsWith('broken')) return Promise.resolve({ runnable: false, problems: [{ message: 'Block Plan has no agent.', where: 'main.plan' }] });
      const plan = plans.get(w.harness.name);
      if (plan === undefined) return Promise.resolve({ runnable: false, problems: [{ message: `No golden plan for ${w.harness.name}.` }] });
      return Promise.resolve({ runnable: true, plan, harness: hashText(`harness of ${w.harness.name} by ${compiler}`), build: buildOf(w.harness.name, compiler) });
    },
  };
  return d;
}

/** The build the test compiler gives: one file that names the harness and the compiler. */
export function buildOf(name: string, compiler: string): KeptBuild {
  const content = `{"harness":${JSON.stringify(name)},"compiler":${JSON.stringify(compiler)}}\n`;
  return { source: hashText(`source of ${name}`), files: [{ path: 'harness.json', policy: 'harness-only', executable: false, sha256: createHash('sha256').update(content, 'utf8').digest('hex'), content }] };
}

/** A clock that moves one second per reading, from 2026-12-02 09:00 UTC. */
export function clock(): () => string {
  let t = Date.UTC(2026, 11, 2, 9, 0, 0);
  return () => {
    const at = new Date(t).toISOString();
    t += 1000;
    return at;
  };
}

export function ids(prefix = 'e'): () => string {
  let n = 0;
  return () => `${prefix}${String(++n)}`;
}

export interface Rig {
  registry: Registry;
  store: RegistryStore;
  definitions: ReturnType<typeof goldenDefinitions>;
  errors: Error[];
  /** Send a request; its answer is proven against the contract when it succeeds. */
  send: <T extends RegistryRequestType>(type: T, body: unknown, more?: { key?: string; person?: string }) => Promise<Result<z.infer<(typeof RegistryAnswers)[T]>>>;
  /** Send and expect success: the proven answer. */
  must: <T extends RegistryRequestType>(type: T, body: unknown, more?: { key?: string; person?: string }) => Promise<z.infer<(typeof RegistryAnswers)[T]>>;
}

let keys = 0;

export function rig(o: { store?: RegistryStore; definitions?: Definitions & { calls: number }; ids?: string; now?: () => string; upgrade?: Upgrade } = {}): Rig {
  const store = o.store ?? new SqliteRegistryStore(':memory:');
  const definitions = o.definitions ?? goldenDefinitions();
  const errors: Error[] = [];
  const registry = new Registry({ store, definitions, now: o.now ?? clock(), newId: ids(o.ids), onError: (e) => errors.push(e), version: '0.1.0', upgrade: o.upgrade ?? (() => undefined) });
  const send: Rig['send'] = async (type, body, more = {}) => {
    const r = await registry.handle(envelope(type, body, more));
    if (!r.ok) return r;
    const answer = RegistryAnswers[type].safeParse(r.value);
    expect(answer.success, answer.success ? '' : `${type} answered outside its contract: ${answer.error.message}`).toBe(true);
    if (!answer.success) throw answer.error;
    return { ok: true, value: answer.data as z.infer<(typeof RegistryAnswers)[typeof type]> };
  };
  const must: Rig['must'] = async (type, body, more) => {
    const r = await send(type, body, more);
    if (!r.ok) throw new Error(`${type} was refused: ${r.error.code}: ${r.error.message}`);
    return r.value;
  };
  return { registry, store, definitions, errors, send, must };
}

/** A request envelope. Commands get a fresh idempotency key unless one is given. */
export function envelope(type: string, body: unknown, more: { key?: string; person?: string } = {}): Record<string, unknown> {
  const command = !['project.list', 'project.get', 'draft.get', 'version.list', 'version.get', 'version.plan', 'catalog.list', 'events.read', 'version.build', 'result.list', 'result.summary', 'proposal.list', 'proposal.get'].includes(type);
  return {
    id: `r${String(++keys)}`,
    type,
    v: 1,
    at: '2026-12-02T09:00:00.000Z',
    by: { client: 'test', ...(more.person === undefined ? {} : { person: more.person }) },
    ...(command ? { idempotencyKey: more.key ?? `k${String(keys)}` } : {}),
    body,
  };
}

/** The hash the Registry gives a document. */
export function hashOf(d: unknown): string {
  const c = canonicalOf(d);
  if (!c.ok) throw new Error(`${c.where} ${c.problem}`);
  return c.value.hash;
}
