/** A turn's grant (GW13): the person's, for the project's draft only, while it lasts. */
import { RUN_TALK_PROFILE, RegistryCommands, fail, ok, type RequestEnvelope } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { GRANT_CALLS, GRANT_MS, GRANT_NARROWS, asGrantCall } from '../src/index.js';
import { TableRegistry, newKey, startOf, world } from './support.js';

const SUMMARY = { project: 'p1', name: 'P one', revision: 2, latest: 1, basedOn: 1, draftChanged: true, createdAt: '2026-12-02T10:00:00.000Z', updatedAt: '2026-12-02T10:00:00.000Z' };
const DOC = { format: 'flowbench.workflow/v1', harness: { name: 'h' }, library: {}, workflows: [], root: 'main' };

describe("a turn's grant (GW13)", () => {
  it('acts for its person on the draft, read and saved, with their own key', async () => {
    const registry = new TableRegistry();
    registry.answer = (r) => (r.type === 'draft.get' ? fail('not_found', 'Project p1 has no draft.') : ok(SUMMARY));
    const w = await world({ registry });
    try {
      const grant = w.gw.gateway.mintGrant('assaf');
      const key = newKey();
      const save = { type: 'draft.save', v: 1, body: { project: 'p1', expectedRevision: 1, doc: DOC } };
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, key, body: save, headers: { 'flowbench-client': 'assistant-tools' } })).toEqual({ status: 200, body: SUMMARY });
      // ADR-0066: a grant's save must keep the project's protected parts, whatever it asked
      expect(registry.requests.at(-1)).toMatchObject({ type: 'draft.save', by: { person: 'assaf', client: 'assistant-tools' }, idempotencyKey: `assaf:${key}`, body: { ...save.body, keep: 'protected' } } satisfies Partial<RequestEnvelope>);
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, body: { type: 'draft.get', v: 1, body: { project: 'p1' } } })).toMatchObject({ status: 404, body: { message: 'Project p1 has no draft.' } });
      expect(registry.requests.at(-1)).toMatchObject({ type: 'draft.get', by: { person: 'assaf' } });
      // a save needs a key, as for a person
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, body: save })).toMatchObject({ status: 400 });
      // kept only as a digest
      expect(JSON.stringify(w.gw.store)).not.toContain(grant);
    } finally {
      await w.close();
    }
  });

  it('reaches nothing else, and ends when its time is up', async () => {
    const w = await world();
    try {
      const grant = w.gw.gateway.mintGrant('assaf');
      const only = { status: 403, body: { code: 'refused', message: "A grant reaches only the project's draft and proposals: POST /v1/registry with draft.get, draft.save, proposal.open, proposal.get or proposal.save." } };
      expect(await w.call('/v1/runs', { session: grant })).toMatchObject(only);
      expect(await w.call('/v1/me', { session: grant })).toMatchObject(only);
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, key: newKey(), body: { type: 'version.publish', v: 1, body: {} } })).toMatchObject(only);
      // ADR-0067: an agent proposes; only a person publishes or closes a proposal
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, key: newKey(), body: { type: 'proposal.publish', v: 1, body: {} } })).toMatchObject(only);
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, key: newKey(), body: { type: 'proposal.close', v: 1, body: {} } })).toMatchObject(only);
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, body: { nonsense: true } })).toMatchObject({ status: 400 });
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, key: 'bad key with spaces', body: {} })).toMatchObject({ status: 400 });
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, headers: { 'flowbench-client': '!' }, body: {} })).toMatchObject({ status: 400 });
      w.clock.t += GRANT_MS;
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, body: { type: 'draft.get', v: 1, body: { project: 'p1' } } })).toMatchObject({ status: 401 });
      expect(w.gw.gateway.sweep()).toBeGreaterThanOrEqual(1);
      // a grant whose person's tokens are revoked ends with them
      const g2 = w.gw.gateway.mintGrant('dana');
      w.gw.store.revoke('dana', w.clock.t);
      expect(await w.call('/v1/registry', { method: 'POST', session: g2, body: { type: 'draft.get', v: 1, body: { project: 'p1' } } })).toMatchObject({ status: 401 });
    } finally {
      await w.close();
    }
  });
});

describe("a run talk's grant (GW21, ADR-0060)", () => {
  /** A held run of assaf's, its talk opened by assaf's session, and a turn's grant for it. */
  async function talk() {
    const w = await world({ hold: true });
    const assaf = await w.signIn('assaf');
    const r = await w.call('/v1/runs', { method: 'POST', session: assaf, key: newKey(), body: startOf(w.base) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const runId = (r.body as { runId: string }).runId;
    const at = '2026-12-07T10:00:00.000Z';
    w.gw.gateway.openedConversation('assaf', { id: 'c-talk', profile: RUN_TALK_PROFILE, ref: `${runId}:halt3`, title: 'Pace', state: 'idle', last: 0, turns: 0, createdAt: at, updatedAt: at });
    return { w, assaf, runId, grant: w.gw.gateway.mintGrant('assaf', 'c-talk') };
  }

  it('sets a control on its run as the person, through the orchestrator, and reads that run', async () => {
    const { w, runId, grant } = await talk();
    try {
      const sent = await w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session: grant, key: newKey(), body: { type: 'control', body: { change: { what: 'pause', paused: true } } }, headers: { 'flowbench-client': 'assistant-tools' } });
      expect(sent.status, JSON.stringify(sent.body)).toBe(200);
      const page = (await w.call(`/v1/runs/${runId}/events`, { session: grant })).body as { events: Array<Record<string, unknown>> };
      // recorded as the person who wrote the words, never as the Assistant (ADR-0060 condition 2)
      expect(page.events.find((e) => e['type'] === 'RunControlled')).toMatchObject({ change: { what: 'pause', paused: true }, by: 'assaf', via: 'orchestrator' });
      expect(await w.call(`/v1/runs/${runId}`, { session: grant })).toMatchObject({ status: 200, body: { runId } });
      // a refusal of the engine travels back with its reason
      expect(await w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session: grant, key: newKey(), body: { type: 'control', body: { change: { what: 'pause', paused: true } } } })).toMatchObject({ status: 409, body: { message: expect.stringContaining('Nothing to change') as unknown } });
    } finally {
      await w.close();
    }
  });

  it('sends no other command, reaches no draft, no other run and no other route', async () => {
    const { w, assaf, runId, grant } = await talk();
    try {
      const only = { status: 403, body: { code: 'refused', message: `The run talk's grant reaches only run ${runId}: POST /v1/runs/${runId}/commands with type control, GET /v1/runs/${runId} and GET /v1/runs/${runId}/events.` } };
      const command = (type: string, body: unknown) => w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session: grant, key: newKey(), body: { type, body } });
      // each command but control is refused, before it reaches the engine (condition 3)
      expect(await command('stop', {})).toMatchObject(only);
      expect(await command('resume', {})).toMatchObject(only);
      expect(await command('resumeHalt', { halt: 'halt3', action: 'retry' })).toMatchObject(only);
      expect(await command('retry', { inst: 'main:write' })).toMatchObject(only);
      expect(await command('answer', { item: 'ask1', answer: 'yes' })).toMatchObject(only);
      expect(await command('message', { inst: 'main:write', text: 'Go faster.' })).toMatchObject(only);
      expect(await command('abandon', { why: 'no' })).toMatchObject(only);
      expect(await command('commitWork', { message: 'x' })).toMatchObject(only);
      expect((await w.call(`/v1/runs/${runId}/events`, { session: assaf })).body).not.toMatchObject({ events: expect.arrayContaining([expect.objectContaining({ type: 'Stopped' })]) as unknown });
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, body: { type: 'draft.get', v: 1, body: { project: 'p1' } } })).toMatchObject(only);
      expect(await w.call('/v1/runs', { session: grant })).toMatchObject(only);
      expect(await w.call(`/v1/runs/${runId}/stream`, { session: grant })).toMatchObject(only);
      expect(await w.call(`/v1/runs/${runId}/files`, { session: grant })).toMatchObject(only);
      expect(await w.call('/v1/runs/run-other/commands', { method: 'POST', session: grant, key: newKey(), body: { type: 'control', body: { change: { what: 'pause', paused: true } } } })).toMatchObject(only);
      expect(await w.call(`/v1/runs/${runId}/commands`, { session: grant })).toMatchObject({ status: 405 });
      // it lasts as a turn's grant does
      w.clock.t += GRANT_MS;
      expect(await command('control', { change: { what: 'pause', paused: true } })).toMatchObject({ status: 401 });
    } finally {
      await w.close();
    }
  });

  it('a person names no "via" of their own; a talk about another\'s run, or not a run talk, gets a draft grant', async () => {
    const { w, assaf, runId } = await talk();
    try {
      expect(await w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session: assaf, key: newKey(), body: { type: 'control', body: { change: { what: 'pause', paused: true }, via: 'orchestrator' } } })).toMatchObject({ status: 400, body: { message: expect.stringContaining('only when the run\'s orchestrator sends it') as unknown } });
      expect(await w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session: assaf, key: newKey(), body: { type: 'control', body: { change: { what: 'pause', paused: true } } } })).toMatchObject({ status: 200 });
      const page = (await w.call(`/v1/runs/${runId}/events`, { session: assaf })).body as { events: Array<Record<string, unknown>> };
      expect(page.events.find((e) => e['type'] === 'RunControlled')).toEqual(expect.not.objectContaining({ via: expect.anything() as unknown }));
      const at = '2026-12-07T10:00:00.000Z';
      const conv = { title: 'x', state: 'idle' as const, last: 0, turns: 0, createdAt: at, updatedAt: at };
      w.gw.gateway.openedConversation('dana', { ...conv, id: 'c-dana', profile: RUN_TALK_PROFILE, ref: runId });
      w.gw.gateway.openedConversation('assaf', { ...conv, id: 'c-edit', profile: 'editor', ref: runId });
      w.gw.gateway.openedConversation('assaf', { ...conv, id: 'c-bad', profile: RUN_TALK_PROFILE, ref: 'not a run!' });
      const draftOnly = { status: 403, body: { message: "A grant reaches only the project's draft and proposals: POST /v1/registry with draft.get, draft.save, proposal.open, proposal.get or proposal.save." } };
      for (const [person, c] of [['dana', 'c-dana'], ['assaf', 'c-edit'], ['assaf', 'c-bad'], ['dana', 'c-talk']] as const) {
        const g = w.gw.gateway.mintGrant(person, c);
        expect(await w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session: g, key: newKey(), body: { type: 'control', body: { change: { what: 'pause', paused: false } } } })).toMatchObject(draftOnly);
      }
    } finally {
      await w.close();
    }
  });

  it('makes every save a grant may send keep the protected parts, and reaches no command it does not narrow (ADR-0066)', () => {
    // a later grant call must be narrowed in asGrantCall first: this fails when GRANT_CALLS gains a command
    expect([...GRANT_CALLS].filter((t) => t in RegistryCommands)).toEqual(Object.keys(GRANT_NARROWS));
    // ADR-0067: an agent's proposal is marked as one; publishing and closing stay a person's
    expect(asGrantCall({ type: 'proposal.open', v: 1, body: { project: 'p1', proposal: 'a', version: 1 } }).body).toEqual({ project: 'p1', proposal: 'a', version: 1, via: 'grant' });
    expect(asGrantCall({ type: 'proposal.save', v: 1, body: { project: 'p1' } }).body).toEqual({ project: 'p1', keep: 'protected', via: 'grant' });
    expect(GRANT_CALLS.has('proposal.publish') || GRANT_CALLS.has('proposal.close')).toBe(false);
    const save = { type: 'draft.save', v: 1, body: { project: 'p1', expectedRevision: 1, doc: DOC, keep: 'nothing' } };
    expect(asGrantCall(save).body).toEqual({ project: 'p1', expectedRevision: 1, doc: DOC, keep: 'protected' });
    const read = { type: 'draft.get', v: 1, body: { project: 'p1' } };
    expect(asGrantCall(read)).toBe(read);
    // a body that is not an object is left for the Registry to refuse
    expect(asGrantCall({ type: 'draft.save', v: 1, body: [] }).body).toEqual([]);
  });
});
