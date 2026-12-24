/**
 * The web app's one way to the Registry (docs/registry-spec.md, contract registry/1.1), through
 * the Gateway's same-origin door. The transport is injected: the app sends over fetch, tests hand
 * it the real Registry in process. Every answer is proven with `RegistryAnswers[type]` before the
 * app reads it; a refusal or a door that does not answer is a RegistryError.
 */
import {
  readRegistryEvents,
  RegistryAnswers,
  ServiceErrorSchema,
  isRegistryCommand,
  readAnswer,
  type ImportProject,
  type ProtectedPart,
  type RegistryAnswer,
  type RegistryCommands,
  type RegistryQueries,
  type RegistryRequestType,
  type ServiceError,
  type WorkflowDocument,
} from '@flowbench/contracts';
import type { WorkflowFile } from '@flowbench/schema';
import type { z } from 'zod';

/** The Gateway's door for the Registry on the dev server (it adds the session and the contract). */
export const REGISTRY_DOOR = '/__flowbench/gateway/v1/registry';

/** What the browser sends: the Gateway fills the envelope's id, time, actor and key. */
export interface DoorRequest {
  type: RegistryRequestType;
  v: 1;
  body: unknown;
}

/**
 * Sends one request; resolves with the answer as it came (unproven), rejects with a RegistryError.
 * `idempotencyKey` is set for commands only (the same key on a retry).
 */
export type Transport = (request: DoorRequest, idempotencyKey?: string) => Promise<unknown>;

/** A refusal (the Registry's ServiceError), or `unreachable` when the Registry did not answer at all. */
export class RegistryError extends Error {
  constructor(
    readonly error: ServiceError,
    readonly unreachable = false,
  ) {
    super(error.message);
    this.name = 'RegistryError';
  }
  get code(): ServiceError['code'] {
    return this.error.code;
  }
}


const unreachable = (service: string, why: string) =>
  new RegistryError(
    { code: 'unavailable', message: `The ${service} can't be reached (${why}). ${service === 'Registry' ? 'Your work is not being saved. ' : ''}Check that the FlowBench server is running, then try again.`, retryable: true },
    true,
  );

/**
 * The app's transport: POST to the door, JSON both ways. `service` names who did not answer (the
 * Library's door speaks the same envelope, docs/library-spec.md §6).
 */
export function fetchTransport(url = REGISTRY_DOOR, f: typeof fetch = (...a) => fetch(...a), service = 'Registry'): (request: { type: string; v: 1; body: unknown }, idempotencyKey?: string) => Promise<unknown> {
  return async (request, idempotencyKey) => {
    let res: Response;
    try {
      res = await f(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'flowbench-client': 'web', ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}) },
        body: JSON.stringify(request),
      });
    } catch (e) {
      throw unreachable(service, e instanceof Error ? e.message : 'no answer');
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw unreachable(service, `it answered ${res.status} without JSON`);
    }
    if (res.ok) return json;
    const err = readAnswer(ServiceErrorSchema, json);
    if (!err.ok) throw unreachable(service, `it answered ${res.status}`);
    throw new RegistryError(err.value);
  };
}

type BodyOf<T extends RegistryRequestType> = T extends keyof typeof RegistryCommands
  ? z.input<(typeof RegistryCommands)[T]>
  : T extends keyof typeof RegistryQueries
    ? z.input<(typeof RegistryQueries)[T]>
    : never;

export type ImportBody = z.input<typeof ImportProject>;

const asDoc = (d: WorkflowFile): WorkflowDocument => d as unknown as WorkflowDocument;
export const fromDoc = (d: WorkflowDocument): WorkflowFile => d as unknown as WorkflowFile;

export type RegistryClient = ReturnType<typeof registryClient>;

/** A typed client. Commands get a fresh key from `newKey` unless one is given (an import's hash). */
export function registryClient(transport: Transport = fetchTransport(), newKey: () => string = () => crypto.randomUUID()) {
  async function ask<T extends RegistryRequestType>(type: T, body: BodyOf<T>, key?: string): Promise<RegistryAnswer<T>> {
    const raw = await transport({ type, v: 1, body }, isRegistryCommand(type) ? (key ?? newKey()) : undefined);
    // ADR-0055: a field a newer Registry added is dropped, never a reason to refuse its answer
    const proven = readAnswer(RegistryAnswers[type], raw);
    if (!proven.ok) throw new RegistryError({ code: 'unavailable', message: `The Registry answered ${type} in a shape this app does not read: ${proven.error.message} Nothing here was changed.`, retryable: false });
    return proven.value as RegistryAnswer<T>;
  }
  /** Every page of a list. */
  async function all<I, C>(page: (cursor: C | undefined) => Promise<{ items: I[]; next?: C | undefined }>): Promise<I[]> {
    const out: I[] = [];
    let cursor: C | undefined;
    for (;;) {
      const p = await page(cursor);
      out.push(...p.items);
      if (p.next === undefined) return out;
      cursor = p.next;
    }
  }
  return {
    ask,
    listProjects: () => all<RegistryAnswer<'project.list'>['items'][number], string>((after) => ask('project.list', { limit: 100, ...(after ? { after } : {}) })),
    getProject: (project: string) => ask('project.get', { project }),
    createProject: (project: string | undefined, name: string, doc: WorkflowFile, note: string) => ask('project.create', { ...(project ? { project } : {}), name, doc: asDoc(doc), note }),
    /** The first project (G18): made once by the Registry, the same answer for every tab. */
    starterProject: (name: string, doc: WorkflowFile, note: string) => ask('project.starter', { name, doc: asDoc(doc), note }),
    renameProject: (project: string, expectedRevision: number, name: string) => ask('project.rename', { project, expectedRevision, name }),
    deleteProject: (project: string, expectedRevision: number) => ask('project.delete', { project, expectedRevision }),
    /** ADR-0066: the whole list of parts an agent's save may not change. */
    protectProject: (project: string, expectedRevision: number, parts: ProtectedPart[]) => ask('project.protect', { project, expectedRevision, parts }),
    importProject: (body: ImportBody, key: string) => ask('project.import', body, key),
    getDraft: (project: string) => ask('draft.get', { project }),
    saveDraft: (project: string, expectedRevision: number, doc: WorkflowFile) => ask('draft.save', { project, expectedRevision, doc: asDoc(doc) }),
    /** ADR-0065: `branch` starts a new one there (or continues one whose newest version is `version`). */
    resetDraft: (project: string, expectedRevision: number, version: number, branch?: string) => ask('draft.reset', { project, expectedRevision, version, ...(branch === undefined ? {} : { branch }) }),
    publish: (project: string, expectedRevision: number, note: string) => ask('version.publish', { project, expectedRevision, note }),
    /** P7-2: a `plan-unreadable` version published again, unchanged, as the next version with today's build. */
    republish: (project: string, expectedRevision: number, version: number) => ask('version.republish', { project, expectedRevision, version }),
    listVersions: (project: string) => all<RegistryAnswer<'version.list'>['items'][number], number>((before) => ask('version.list', { project, limit: 100, ...(before ? { before } : {}) })),
    getVersion: (project: string, version: number) => ask('version.get', { project, version }),
    /** A runnable version's plan (its entries are the workflows a run may start at). */
    getPlan: (project: string, version: number) => ask('version.plan', { project, version }),
    /** The newest seq the Registry holds: where a tab that wants only what changes next follows its events from. */
    eventsHead: async () => {
      // read tolerantly (ADR-0055): the first event may be of a type a newer Registry added
      const r = readRegistryEvents(await transport({ type: 'events.read', v: 1, body: { after: 0, limit: 1 } }, undefined));
      if (!r.ok) throw new RegistryError({ code: 'unavailable', message: `The Registry answered events.read in a shape this app does not read: ${r.error.message} Nothing here was changed.`, retryable: false });
      return r.value.head ?? r.value.last;
    },
    /** ADR-0064: a version's results per task, with the rate and its 95% interval. */
    resultSummary: (project: string, version: number) => ask('result.summary', { project, version }),
    /** ADR-0064, ADR-0069: record one result against a version (a set of trials, recorded by the person). */
    recordResult: (body: BodyOf<'result.record'>, key: string) => ask('result.record', body, key),
    /** ADR-0067: the project's open proposals, and one with its document. */
    listProposals: async (project: string) => (await ask('proposal.list', { project })).items,
    getProposal: (project: string, proposal: string) => ask('proposal.get', { project, proposal }),
    openProposal: (project: string, proposal: string, version: number, branch?: string) => ask('proposal.open', { project, proposal, version, ...(branch === undefined ? {} : { branch }) }),
    saveProposal: (project: string, proposal: string, expectedRevision: number, doc: WorkflowFile) => ask('proposal.save', { project, proposal, expectedRevision, doc: asDoc(doc) }),
    /** Publishes it as the next version and closes it: `expectedRevision` is the proposal's, `projectRevision` the project's. */
    publishProposal: (project: string, proposal: string, expectedRevision: number, projectRevision: number, note: string) => ask('proposal.publish', { project, proposal, expectedRevision, projectRevision, note }),
    closeProposal: (project: string, proposal: string, expectedRevision: number) => ask('proposal.close', { project, proposal, expectedRevision }),
    catalog: () => all<RegistryAnswer<'catalog.list'>['items'][number], string>((after) => ask('catalog.list', { limit: 100, ...(after ? { after } : {}) })),
  };
}
