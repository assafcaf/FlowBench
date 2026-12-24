import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { GATEWAY_LIMITS, IMPORT_CONTRACT, StartAnswer } from '@flowbench/contracts';
import { DATABASE_FILE } from '../src/index.js';
import { TableRegistry, V1, newKey, plan, settled, folderOf, startOf, world, type EngineFront } from './support.js';

type Started = { runId: string; seq: number };


describe('a person\'s runs (GW4, GW5, GW6)', () => {
  it('start asks the Registry for the version\'s plan, then the engine, as the person; the run is theirs', async () => {
    const w = await world();
    try {
      const session = await w.signIn('assaf');
      const r = await w.call('/v1/runs', { method: 'POST', session, key: newKey(), body: startOf(w.base, { inputs: { ticket: 'T-1' } }) });
      expect(r).toEqual({ status: 200, body: { runId: expect.stringMatching(/^run-/) as string, seq: expect.any(Number) as number } });
      expect(w.registry.asked).toEqual([['p1', 1]]);
      const runId = (r.body as Started).runId;
      await settled(w, runId);
      const first = (await w.call(`/v1/runs/${runId}/events?limit=1`, { session })).body as { events: Array<Record<string, unknown>> };
      // the engine was given the Registry's plan, hash and harness, never anything the client sent in their place
      expect(first.events[0]).toMatchObject({ type: 'RunStarted', project: 'p1', version: 1, versionHash: V1.hash, harness: V1.harness, workflow: 'main', inputs: { ticket: 'T-1' } });
      const one = await w.call(`/v1/runs/${runId}`, { session });
      expect(one).toMatchObject({ status: 200, body: { runId, project: 'p1', version: 1, createdAt: '2026-12-02T10:00:00.000Z', engine: { runId, status: 'ended' } } });
      expect(await w.call('/v1/runs', { session })).toMatchObject({ status: 200, body: { runs: [{ runId, engine: { status: 'ended' } }] } });
    } finally {
      await w.close();
    }
  });

  it('another person\'s run is not there for you: no list entry, no events, no stream, no commands', async () => {
    const w = await world();
    try {
      const assaf = await w.signIn('assaf');
      const dana = await w.signIn('dana');
      const runId = ((await w.call('/v1/runs', { method: 'POST', session: assaf, key: newKey(), body: startOf(w.base) })).body as Started).runId;
      await settled(w, runId);
      expect(await w.call('/v1/runs', { session: dana })).toEqual({ status: 200, body: { runs: [] } });
      const none = { status: 404, body: { code: 'not_found', message: `You have no run ${runId}.`, retryable: false } };
      expect(await w.call(`/v1/runs/${runId}`, { session: dana })).toEqual(none);
      expect(await w.call(`/v1/runs/${runId}/events`, { session: dana })).toEqual(none);
      expect(await w.call(`/v1/runs/${runId}/stream`, { session: dana })).toEqual(none);
      expect(await w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session: dana, key: newKey(), body: { type: 'stop', body: {} } })).toEqual(none);
      // a run that does not exist answers the same: asking teaches nothing
      expect(await w.call('/v1/runs/run-nobody', { session: dana })).toMatchObject({ status: 404, body: { message: 'You have no run run-nobody.' } });
      // nor can a start build on it
      expect(await w.call('/v1/runs', { method: 'POST', session: dana, key: newKey(), body: startOf(w.base, { restartOf: runId }) })).toEqual(none);
      expect(await w.call('/v1/runs', { method: 'POST', session: dana, key: newKey(), body: startOf(w.base, { continues: { run: runId, commit: 'a'.repeat(40), carry: ['write'] } }) })).toEqual(none);
    } finally {
      await w.close();
    }
  });

  it('keys are scoped by person: the same key from two people starts two runs; a retry answers the same run; another request with the key is refused', async () => {
    const w = await world();
    try {
      const assaf = await w.signIn('assaf');
      const dana = await w.signIn('dana');
      const body = startOf(w.base);
      const a1 = await w.call('/v1/runs', { method: 'POST', session: assaf, key: 'same', body });
      const a2 = await w.call('/v1/runs', { method: 'POST', session: assaf, key: 'same', body });
      expect(a2).toEqual(a1);
      const d1 = await w.call('/v1/runs', { method: 'POST', session: dana, key: 'same', body: startOf(w.base) });
      expect(d1.status).toBe(200);
      expect((d1.body as Started).runId).not.toBe((a1.body as Started).runId);
      expect(await w.call('/v1/runs', { method: 'POST', session: assaf, key: 'same', body: startOf(w.base) })).toMatchObject({ status: 409, body: { code: 'conflict', message: expect.stringContaining('"same" was used for another request') as string } });
      // two at once with one key: one run
      const k = newKey();
      const twice = startOf(w.base);
      const [x, y] = await Promise.all([w.call('/v1/runs', { method: 'POST', session: assaf, key: k, body: twice }), w.call('/v1/runs', { method: 'POST', session: assaf, key: k, body: twice })]);
      expect(x).toEqual(y);
      for (const r of [a1, d1, x]) await settled(w, (r.body as Started).runId);
      expect(((await w.call('/v1/runs', { session: assaf })).body as { runs: unknown[] }).runs).toHaveLength(2);
    } finally {
      await w.close();
    }
  });

  it("serves a run's own files to its owner only, as the engine answers them (GW10)", async () => {
    const w = await world();
    try {
      const assaf = await w.signIn('assaf');
      const dana = await w.signIn('dana');
      const runId = ((await w.call('/v1/runs', { method: 'POST', session: assaf, key: newKey(), body: startOf(w.base) })).body as Started).runId;
      await settled(w, runId);
      // an operator finds the run's folder in what the engine says of the run (ADR-0049)
      writeFileSync(join(await folderOf(w, assaf, runId), 'checkout', '.work', 'runs', runId, 'note.md'), 'One. Two. Three.\n');
      expect(await w.call(`/v1/runs/${runId}/files?path=note.md`, { session: assaf })).toMatchObject({ status: 200, body: { kind: 'file', path: 'note.md', text: 'One. Two. Three.\n' } });
      expect(await w.call(`/v1/runs/${runId}/files`, { session: assaf })).toMatchObject({ status: 200, body: { kind: 'folder', entries: expect.arrayContaining([expect.objectContaining({ path: 'note.md' })]) as unknown } });
      expect(await w.call(`/v1/runs/${runId}/files?path=gone.md`, { session: assaf })).toMatchObject({ status: 404 });
      expect(await w.call(`/v1/runs/${runId}/files?path=../x`, { session: assaf })).toMatchObject({ status: 400, body: { code: 'invalid' } });
      expect(await w.call(`/v1/runs/${runId}/files?path=note.md`, { session: dana })).toMatchObject({ status: 404, body: { message: `You have no run ${runId}.` } });
    } finally {
      await w.close();
    }
  });

  it('deletes an ended run of its owner only: the engine removes it, its key never starts it again (GW11)', async () => {
    const w = await world();
    try {
      const assaf = await w.signIn('assaf');
      const dana = await w.signIn('dana');
      const key = newKey();
      const body = startOf(w.base);
      const runId = ((await w.call('/v1/runs', { method: 'POST', session: assaf, key, body })).body as Started).runId;
      await settled(w, runId);
      const folder = await folderOf(w, assaf, runId);
      expect(existsSync(folder)).toBe(true);
      expect(await w.call(`/v1/runs/${runId}`, { method: 'DELETE', session: dana })).toMatchObject({ status: 404, body: { message: `You have no run ${runId}.` } });
      expect(await w.call(`/v1/runs/${runId}?branches=yes`, { method: 'DELETE', session: assaf })).toMatchObject({ status: 400 });
      expect(await w.call(`/v1/runs/${runId}?branches=true`, { method: 'DELETE', session: assaf })).toMatchObject({ status: 200, body: { runId, removed: { files: true, branches: [expect.any(String)] } } });
      expect(existsSync(folder)).toBe(false);
      // gone for the person: not in the list, not found, and its key does not start it again
      expect(((await w.call('/v1/runs', { session: assaf })).body as { runs: unknown[] }).runs).toEqual([]);
      expect(await w.call(`/v1/runs/${runId}`, { session: assaf })).toMatchObject({ status: 404 });
      expect(await w.call(`/v1/runs/${runId}`, { method: 'DELETE', session: assaf })).toMatchObject({ status: 404 });
      expect(await w.call('/v1/runs', { method: 'POST', session: assaf, key, body })).toMatchObject({ status: 409, body: { message: expect.stringContaining('which you deleted') as string } });
      expect((await w.call(`/v1/runs/${runId}`, { method: 'PUT', session: assaf })).status).toBe(405);
    } finally {
      await w.close();
    }
  });

  it('imports an old run part by part as the person\'s, under its own id; a refused one leaves nothing (GW12)', async () => {
    const w = await world();
    try {
      const assaf = await w.signIn('assaf');
      const dana = await w.signIn('dana');
      const run = (runId: string, extra: Record<string, unknown> = {}) => ({
        type: 'RunImported',
        contract: IMPORT_CONTRACT,
        runId,
        from: { kind: 'studio', rid: 'a1', runId: 'r1', folder: '/r' },
        workflow: 'deliver',
        workflowId: 'deliver',
        command: '/deliver',
        plan: { compiled: false, why: 'no definition.json' },
        startedAt: '2026-01-05T10:00:00Z',
        end: 'done',
        steps: [],
        items: [],
        lines: 1,
        lost: [],
        ...extra,
      });
      const lines = { type: 'ImportedLines', from: 0, lines: [{ at: '2026-01-05T10:00:00Z', kind: 'milestone', text: 'run started' }] };
      const send = (session: string, body: unknown) => w.call('/v1/runs/import', { method: 'POST', session, key: newKey(), body });
      expect(await send(assaf, { runId: 'imported-1', from: 1, events: [run('imported-1', { project: 'p1', version: 2 })], last: false })).toEqual({ status: 200, body: { runId: 'imported-1', seq: 1 } });
      expect(await send(dana, { runId: 'imported-1', from: 2, events: [lines], last: true })).toMatchObject({ status: 404, body: { message: 'You have no imported run imported-1. Send its part from 1 first.' } });
      expect(await send(assaf, { runId: 'imported-1', from: 2, events: [lines], last: true })).toEqual({ status: 200, body: { runId: 'imported-1', seq: 2 } });
      expect(await w.call('/v1/runs/imported-1', { session: assaf })).toMatchObject({ status: 200, body: { runId: 'imported-1', project: 'p1', version: 2, imported: true, engine: { status: 'ended', imported: true } } });
      expect(await w.call('/v1/runs/imported-1/events', { session: assaf })).toMatchObject({ status: 200, body: { events: [expect.objectContaining({ type: 'RunImported' }), expect.objectContaining({ type: 'ImportedLines' })] } });
      expect(await w.call('/v1/runs/imported-1/commands', { method: 'POST', session: assaf, key: newKey(), body: { type: 'stop', body: {} } })).toMatchObject({ status: 409, body: { message: expect.stringContaining('was imported') as string } });
      // the same id by another person, and a first part that is not this run's start
      expect(await send(dana, { runId: 'imported-1', from: 1, events: [run('imported-1'), lines], last: true })).toMatchObject({ status: 409, body: { message: 'There is already a run imported-1. Import it under another id.' } });
      expect(await send(assaf, { runId: 'imported-9', from: 1, events: [lines], last: true })).toMatchObject({ status: 400, body: { message: 'The part from 1 starts with the RunImported of run imported-9.' } });
      // a run with no project lists as it is; a log the engine refuses whole leaves no record
      expect(await send(dana, { runId: 'imported-2', from: 1, events: [run('imported-2', { lines: 0 })], last: true })).toMatchObject({ status: 200 });
      expect(((await w.call('/v1/runs', { session: dana })).body as { runs: unknown[] }).runs).toEqual([expect.objectContaining({ runId: 'imported-2', imported: true })]);
      expect(((await w.call('/v1/runs', { session: dana })).body as { runs: Array<Record<string, unknown>> }).runs[0]).not.toHaveProperty('project');
      expect(await send(dana, { runId: 'imported-3', from: 1, events: [run('imported-3', { lines: 5 })], last: true })).toMatchObject({ status: 400, body: { message: expect.stringContaining('Nothing of it is kept') as string } });
      expect(await w.call('/v1/runs/imported-3', { session: dana })).toMatchObject({ status: 404 });
      expect(await send(assaf, { runId: 'imported-3', from: 1, events: [run('imported-3'), lines], last: true })).toMatchObject({ status: 200 });
      // deleted, its owner may import it again
      expect((await w.call('/v1/runs/imported-1', { method: 'DELETE', session: assaf })).status).toBe(200);
      expect(await w.call('/v1/runs/imported-1', { session: assaf })).toMatchObject({ status: 404 });
      expect(await send(assaf, { runId: 'imported-1', from: 1, events: [run('imported-1'), lines], last: true })).toEqual({ status: 200, body: { runId: 'imported-1', seq: 2 } });
      expect(await w.call('/v1/runs/imported-1', { session: assaf })).toMatchObject({ status: 200 });
      expect((await w.call('/v1/runs/import', { method: 'POST', session: assaf, body: { runId: 'x', from: 1, events: [run('x')], last: true } })).status).toBe(400);
      expect((await w.call('/v1/runs/import', { session: assaf })).status).toBe(405);
    } finally {
      await w.close();
    }
  });

  it('a version the Registry refuses is refused, and nothing reaches the engine or the person\'s runs', async () => {
    const w = await world({ registry: new TableRegistry([]) });
    try {
      const session = await w.signIn('assaf');
      expect(await w.call('/v1/runs', { method: 'POST', session, key: newKey(), body: startOf(w.base) })).toMatchObject({ status: 404, body: { message: 'Project p1 has no version 1.' } });
      expect(await w.call('/v1/runs', { session })).toEqual({ status: 200, body: { runs: [] } });
      expect((await w.engine.host.list('', 10)).runs).toEqual([]);
    } finally {
      await w.close();
    }
  });

  it('starts the workflow it names when the plan can start it on its own, and refuses a nested one', async () => {
    const two = plan();
    const main = two.workflows['main'];
    if (main === undefined) throw new Error('the test plan has no main');
    two.workflows['other'] = { ...main, id: 'other', name: 'Other' };
    two.workflows['inner'] = { ...main, id: 'inner', name: 'Inner', isRoot: false };
    const w = await world({ registry: new TableRegistry([{ ...V1, plan: two }]) });
    try {
      const session = await w.signIn('assaf');
      const r = await w.call('/v1/runs', { method: 'POST', session, key: newKey(), body: startOf(w.base, { workflow: 'other' }) });
      expect(r.status).toBe(200);
      const runId = (r.body as Started).runId;
      await settled(w, runId);
      const first = (await w.call(`/v1/runs/${runId}/events?limit=1`, { session })).body as { events: Array<Record<string, unknown>> };
      expect(first.events[0]).toMatchObject({ type: 'RunStarted', workflow: 'other' });
      for (const workflow of ['inner', 'nowhere']) {
        expect(await w.call('/v1/runs', { method: 'POST', session, key: newKey(), body: startOf(w.base, { workflow }) })).toEqual({ status: 400, body: { code: 'invalid', message: `p1 v1 cannot start "${workflow}" on its own. Start one of: main, other.`, retryable: false } });
      }
      expect((await w.call('/v1/runs', { session })).body).toMatchObject({ runs: [{ runId }] });
    } finally {
      await w.close();
    }
  });

  it('a start the engine refuses is the engine\'s answer and leaves no run anywhere (QA P6-4)', async () => {
    const w = await world();
    try {
      const session = await w.signIn('assaf');
      const key = newKey();
      const r = await w.call('/v1/runs', { method: 'POST', session, key, body: { ...startOf(w.base), place: { repo: 'other', base: w.base, branch: 'b' } } });
      expect(r).toMatchObject({ status: 422, body: { code: 'refused' } });
      // a refusal answers the start: no run in the person's list, none in the engine's
      expect(await w.call('/v1/runs', { session })).toMatchObject({ status: 200, body: { runs: [] } });
      // asked again, the key still answers the refusal, and still makes no run
      expect(await w.call('/v1/runs', { method: 'POST', session, key, body: { ...startOf(w.base), place: { repo: 'other', base: w.base, branch: 'b' } } })).toMatchObject({ status: 422 });
      expect(await w.call('/v1/runs', { session })).toMatchObject({ status: 200, body: { runs: [] } });
      // the corrected request, under its own key, is the person's only run
      const again = await w.call('/v1/runs', { method: 'POST', session, key: newKey(), body: startOf(w.base) });
      expect(again.status).toBe(200);
      const id = (again.body as Started).runId;
      await settled(w, id);
      expect((await w.call('/v1/runs', { session })).body).toMatchObject({ runs: [{ runId: id }] });
    } finally {
      await w.close();
    }
  });

  it('a start may ask for a set of trials: N runs of the version from one request, each on its own branch, named as its set; the same key answers the same set (ADR-0069)', async () => {
    const w = await world();
    try {
      const session = await w.signIn('assaf');
      const key = newKey();
      const body = startOf(w.base, { trials: 3 });
      const r = await w.call('/v1/runs', { method: 'POST', session, key, body });
      expect(r.status).toBe(200);
      const a = r.body as Started & { trials: { set: string; runs: string[] } };
      expect(a.trials.runs).toHaveLength(3);
      // the answer is the contract's, as the gateway client reads it
      expect(StartAnswer.safeParse(r.body).success).toBe(true);
      expect(a.runId).toBe(a.trials.runs[0]);
      expect(a.trials.set).toMatch(/^set-/);
      const branch = (body['place'] as { branch: string }).branch;
      for (const [i, id] of a.trials.runs.entries()) {
        await settled(w, id);
        const first = (await w.call(`/v1/runs/${id}/events?limit=1`, { session })).body as { events: Array<Record<string, unknown>> };
        expect(first.events[0]).toMatchObject({ type: 'RunStarted', trial: { set: a.trials.set, index: i + 1, of: 3 }, place: { branch: `${branch}-t${String(i + 1)}` } });
        expect(await w.call(`/v1/runs/${id}`, { session })).toMatchObject({ status: 200, body: { engine: { trial: { set: a.trials.set, index: i + 1, of: 3 } } } });
      }
      expect(await w.call('/v1/runs', { method: 'POST', session, key, body })).toEqual(r);
      expect(((await w.call('/v1/runs', { session })).body as { runs: unknown[] }).runs).toHaveLength(3);
      // out of range: one run is no set, and more than ten is refused before anything is asked
      expect(await w.call('/v1/runs', { method: 'POST', session, key: newKey(), body: startOf(w.base, { trials: 1 }) })).toMatchObject({ status: 400 });
      expect(await w.call('/v1/runs', { method: 'POST', session, key: newKey(), body: startOf(w.base, { trials: 11 }) })).toMatchObject({ status: 400 });
    } finally {
      await w.close();
    }
  });

  it('a set of trials the engine would refuse starts none of them (ADR-0069)', async () => {
    const w = await world();
    try {
      const session = await w.signIn('assaf');
      const key = newKey();
      const wrong = { ...startOf(w.base, { trials: 2 }), place: { repo: 'other', base: w.base, branch: 'b' } };
      const refused = await w.call('/v1/runs', { method: 'POST', session, key, body: wrong });
      expect(refused).toMatchObject({ status: 422, body: { code: 'refused', message: expect.stringMatching(/^None of the 2 trials started: /) as string } });
      expect(await w.call('/v1/runs', { session })).toMatchObject({ status: 200, body: { runs: [] } });
      // asked again, the same refusal, and still no run; every record of the set is marked refused
      expect(await w.call('/v1/runs', { method: 'POST', session, key, body: wrong })).toEqual(refused);
      const db = new Database(join(w.gwData, DATABASE_FILE));
      expect(db.prepare('SELECT refused_at FROM runs WHERE key LIKE ?').all(`assaf:${key} t%`).map((r) => (r as { refused_at: number | null }).refused_at !== null)).toEqual([true, true]);
      db.close();
      // the key used for another request is a conflict, naming the person's key
      expect(await w.call('/v1/runs', { method: 'POST', session, key, body: startOf(w.base, { trials: 2 }) })).toMatchObject({ status: 409, body: { message: expect.stringContaining(`"${key}" was used for another request`) as string } });
    } finally {
      await w.close();
    }
  });

  it('a trial the engine refuses after others began gives the set up: the runs that began are abandoned, and the key never answers half a set (ADR-0069)', async () => {
    let commands = 0;
    const w = await world({
      engineFront: (method, path) => {
        if (method !== 'POST' || path !== '/v1/commands') return undefined;
        commands++;
        // the second start is refused; the first started, and is abandoned after
        return commands === 2 ? { status: 422, body: { code: 'refused', message: 'The machine is full.', retryable: false } } : undefined;
      },
    });
    try {
      const session = await w.signIn('assaf');
      const key = newKey();
      const body = startOf(w.base, { trials: 2 });
      expect(await w.call('/v1/runs', { method: 'POST', session, key, body })).toMatchObject({ status: 422, body: { code: 'refused', message: 'Trial 2 of 2 could not start, so the set was given up: The machine is full.' } });
      const runs = ((await w.call('/v1/runs', { session })).body as { runs: Array<{ runId: string }> }).runs;
      expect(runs).toHaveLength(1);
      const id = runs[0]?.runId ?? '';
      await settled(w, id);
      const evs = ((await w.call(`/v1/runs/${id}/events`, { session })).body as { events: Array<{ type: string; why?: string }> }).events;
      expect(evs.find((e) => e.type === 'RunEnded')).toMatchObject({ result: 'abandoned', why: expect.stringContaining('Trial 2 of its set could not start') as string });
      expect(await w.call('/v1/runs', { method: 'POST', session, key, body })).toMatchObject({ status: 409, body: { message: expect.stringContaining('started 1 of a set of 2 trials, and the set was given up') as string } });
    } finally {
      await w.close();
    }
  });

  it('a start refused before schema 4 left a record naming a run the engine never had: the engine\'s answer marks it refused, once (QA P6-4)', async () => {
    const w = await world();
    try {
      const session = await w.signIn('assaf');
      const ran = ((await w.call('/v1/runs', { method: 'POST', session, key: newKey(), body: startOf(w.base) })).body as Started).runId;
      await settled(w, ran);
      // a start the engine refuses, as a Gateway before schema 3 left it: its record names a run the engine never had
      const key = newKey();
      const wrong = { ...startOf(w.base), place: { repo: 'other', base: w.base, branch: 'b' } };
      expect(await w.call('/v1/runs', { method: 'POST', session, key, body: wrong })).toMatchObject({ status: 422 });
      const db = new Database(join(w.gwData, DATABASE_FILE));
      const legacy = (db.prepare('SELECT run FROM runs WHERE key = ?').get(`assaf:${key}`) as { run: string }).run;
      db.prepare('UPDATE runs SET refused_at = NULL, unproven = 1 WHERE run = ?').run(legacy);
      db.prepare('UPDATE runs SET unproven = 1 WHERE run = ?').run(ran);
      db.close();
      expect(await w.call(`/v1/runs/${legacy}`, { session })).toMatchObject({ status: 404 });
      // the list asks the engine: the refused one is marked and left out, the one it has stays
      expect(((await w.call('/v1/runs', { session })).body as { runs: Array<{ runId: string }> }).runs.map((r) => r.runId)).toEqual([ran]);
      expect(await w.call(`/v1/runs/${ran}`, { session })).toMatchObject({ status: 200, body: { runId: ran } });
      // settled once: the key still answers the refusal, and still makes no run
      expect(await w.call('/v1/runs', { method: 'POST', session, key, body: wrong })).toMatchObject({ status: 422 });
      expect(((await w.call('/v1/runs', { session })).body as { runs: Array<{ runId: string }> }).runs.map((r) => r.runId)).toEqual([ran]);
    } finally {
      await w.close();
    }
  });

  it('an unproven record is marked refused only on the engine\'s own "no such run", from a store made no later than the record (QA P6-4)', async () => {
    let own: ReturnType<EngineFront> = undefined;
    let asked: string | undefined;
    const w = await world({
      engineFront: (method, path) => {
        if (method !== 'GET' || asked === undefined || path !== `/v1/runs/${asked}`) return undefined;
        return own;
      },
    });
    try {
      const session = await w.signIn('assaf');
      const key = newKey();
      const wrong = { ...startOf(w.base), place: { repo: 'other', base: w.base, branch: 'b' } };
      expect(await w.call('/v1/runs', { method: 'POST', session, key, body: wrong })).toMatchObject({ status: 422 });
      const db = new Database(join(w.gwData, DATABASE_FILE));
      const legacy = (db.prepare('SELECT run FROM runs WHERE key = ?').get(`assaf:${key}`) as { run: string }).run;
      db.prepare('UPDATE runs SET refused_at = NULL, unproven = 1 WHERE run = ?').run(legacy);
      const unproven = () => (db.prepare('SELECT unproven, refused_at FROM runs WHERE run = ?').get(legacy) as { unproven: number | null; refused_at: number | null });
      const listed = async () => ((await w.call('/v1/runs', { session })).body as { runs: Array<{ runId: string; engine: unknown }> }).runs;
      asked = legacy;
      const store = { id: 'store-1', createdAt: '2026-12-02T10:00:00.000Z' };
      // none of these says the engine's store has no such run: the record stays, unproven, shown with no engine state
      const notDefinite: Array<ReturnType<EngineFront>> = [
        'drop',
        { status: 503, body: { code: 'unavailable', message: 'The engine store is down.', retryable: true } },
        { status: 500, body: { what: 'no' } },
        { status: 404, body: { code: 'not_found', message: 'There is nothing at GET.', retryable: false } },
        { status: 404, body: { code: 'not_found', message: 'Wrong setup.', retryable: false, reason: 'deployment' } },
        { status: 404, body: { code: 'not_found', message: 'No run.', retryable: false, reason: 'no-such-run' } },
      ];
      for (const answer of notDefinite) {
        own = answer;
        expect(await listed()).toEqual([{ runId: legacy, project: 'p1', version: 1, createdAt: '2026-12-02T10:00:00.000Z', engine: null }]);
        expect(await w.call(`/v1/runs/${legacy}`, { session })).toMatchObject({ status: 200, body: { runId: legacy, engine: null } });
        expect(unproven()).toEqual({ unproven: 1, refused_at: null });
      }
      // a store made after the record says nothing about it: the run is kept elsewhere, and the list says so
      own = { status: 404, body: { code: 'not_found', message: 'No run.', retryable: false, reason: 'no-such-run', details: { store: { id: 'store-2', createdAt: '2026-12-02T10:00:00.001Z' } } } };
      expect(await listed()).toEqual([{ runId: legacy, project: 'p1', version: 1, createdAt: '2026-12-02T10:00:00.000Z', elsewhere: true, engine: null }]);
      expect(await w.call(`/v1/runs/${legacy}`, { session })).toMatchObject({ status: 200, body: { runId: legacy, elsewhere: true, engine: null } });
      expect(unproven()).toEqual({ unproven: 1, refused_at: null });
      // Settings › Runs asks for them all, with their count
      expect(await w.call('/v1/runs?only=elsewhere', { session })).toMatchObject({ status: 200, body: { runs: [{ runId: legacy, elsewhere: true, engine: null }], count: 1 } });
      expect(await w.call('/v1/runs?only=everything', { session })).toMatchObject({ status: 400 });
      // the engine's own answer, by its reason, from a store that existed when the record was made: it was a refused start
      own = { status: 404, body: { code: 'not_found', message: 'No run.', retryable: false, reason: 'no-such-run', details: { store } } };
      expect(await listed()).toEqual([]);
      expect(unproven()).toEqual({ unproven: null, refused_at: w.clock.t });
      expect(await w.call(`/v1/runs/${legacy}`, { session })).toMatchObject({ status: 404 });
      expect(await w.call('/v1/runs?only=elsewhere', { session })).toMatchObject({ status: 200, body: { runs: [], count: 0 } });
      db.close();
    } finally {
      await w.close();
    }
  });

  it('the real engine names its store: a record it has is proven in that store; one it never had is refused (QA P6-4)', async () => {
    const w = await world();
    try {
      const session = await w.signIn('assaf');
      const ran = ((await w.call('/v1/runs', { method: 'POST', session, key: newKey(), body: startOf(w.base) })).body as Started).runId;
      await settled(w, ran);
      const db = new Database(join(w.gwData, DATABASE_FILE));
      const engineStore = (db.prepare('SELECT engine_store FROM runs WHERE run = ?').get(ran) as { engine_store: string }).engine_store;
      expect(engineStore).toMatch(/^[0-9a-f-]{36}$/);
      // a record from before schema 4, written before the engine named its store, that the lookup leaves out
      db.prepare(`INSERT INTO runs (run, person, key, fingerprint, project, version, created_at, unproven) VALUES ('run-never', 'assaf', 'assaf:never', 'f', 'p1', 1, ?, 1)`).run(w.clock.t);
      db.prepare('UPDATE runs SET engine_store = NULL, unproven = 1 WHERE run = ?').run(ran);
      expect(((await w.call('/v1/runs', { session })).body as { runs: Array<{ runId: string }> }).runs.map((r) => r.runId)).toEqual([ran]);
      expect(db.prepare(`SELECT run, unproven, engine_store, refused_at FROM runs WHERE run IN ('run-never', ?) ORDER BY run`).all(ran)).toEqual([
        { run: ran, unproven: null, engine_store: null, refused_at: null },
        { run: 'run-never', unproven: null, engine_store: null, refused_at: w.clock.t },
      ]);
      db.close();
    } finally {
      await w.close();
    }
  });

  it('lists every run kept in another engine store, checked across all of the person\'s runs, with the count (QA P6-4, Settings › Runs)', async () => {
    const w = await world();
    try {
      const session = await w.signIn('assaf');
      const ran = ((await w.call('/v1/runs', { method: 'POST', session, key: newKey(), body: startOf(w.base) })).body as Started).runId;
      await settled(w, ran);
      // more records than one check takes, all made before this engine's store: it has none of them
      const db = new Database(join(w.gwData, DATABASE_FILE));
      const old = Array.from({ length: GATEWAY_LIMITS.page + 1 }, (_, i) => `run-old-${String(i).padStart(3, '0')}`);
      const add = db.prepare(`INSERT INTO runs (run, person, key, fingerprint, project, version, created_at) VALUES (?, 'assaf', ?, 'f', 'p1', 1, 0)`);
      for (const id of old) add.run(id, `assaf:${id}`);
      db.close();
      const first = await w.call(`/v1/runs?only=elsewhere&limit=${String(GATEWAY_LIMITS.page)}`, { session });
      const body = first.body as { runs: Array<{ runId: string; elsewhere?: true; engine: unknown }>; next: string; count: number };
      expect(body.count).toBe(old.length);
      expect(body.runs.map((r) => r.runId)).toEqual(old.slice(1).reverse());
      expect(body.runs.every((r) => r.elsewhere === true && r.engine === null)).toBe(true);
      expect(await w.call(`/v1/runs?only=elsewhere&before=${body.next}`, { session })).toMatchObject({ status: 200, body: { runs: [{ runId: old[0], elsewhere: true }], count: old.length } });
      // the run this engine has is not one of them, and the plain list says which are
      const plain = (await w.call('/v1/runs?limit=2', { session })).body as { runs: Array<{ runId: string; elsewhere?: true }> };
      expect(plain.runs).toMatchObject([{ runId: old.at(-1), elsewhere: true }, { runId: old.at(-2), elsewhere: true }]);
      expect((await w.call(`/v1/runs/${ran}`, { session })).body).not.toHaveProperty('elsewhere');
      const dana = await w.signIn('dana');
      expect(await w.call('/v1/runs?only=elsewhere', { session: dana })).toEqual({ status: 200, body: { runs: [], count: 0 } });
    } finally {
      await w.close();
    }
  });

  it('lists newest first, a page at a time; a cursor that is not yours gives an empty page', async () => {
    const w = await world();
    try {
      const session = await w.signIn('assaf');
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) {
        const id = ((await w.call('/v1/runs', { method: 'POST', session, key: newKey(), body: startOf(w.base) })).body as Started).runId;
        await settled(w, id);
        ids.push(id);
      }
      const first = (await w.call('/v1/runs?limit=2', { session })).body as { runs: Array<{ runId: string }>; next: string };
      expect(first.runs.map((r) => r.runId)).toEqual([ids[2], ids[1]]);
      expect(first.next).toBe(ids[1]);
      const second = (await w.call(`/v1/runs?limit=2&before=${first.next}`, { session })).body as { runs: Array<{ runId: string }>; next?: string };
      expect(second.runs.map((r) => r.runId)).toEqual([ids[0]]);
      expect(second.next).toBeUndefined();
      const dana = await w.signIn('dana');
      expect(await w.call(`/v1/runs?before=${ids[1] ?? ''}`, { session: dana })).toEqual({ status: 200, body: { runs: [] } });
      expect((await w.call(`/v1/runs?limit=${String(GATEWAY_LIMITS.page + 1)}`, { session })).status).toBe(400);
    } finally {
      await w.close();
    }
  });

  it('passes a command to the person\'s run and the engine\'s refusal back; every command needs its key, and start is not one', async () => {
    const w = await world({ hold: true });
    try {
      const session = await w.signIn('assaf');
      const runId = ((await w.call('/v1/runs', { method: 'POST', session, key: newKey(), body: startOf(w.base) })).body as Started).runId;
      expect(await w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session, body: { type: 'stop', body: {} } })).toMatchObject({ status: 400, body: { message: expect.stringContaining('idempotency-key') as string } });
      expect(await w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session, key: 'has space', body: { type: 'stop', body: {} } })).toMatchObject({ status: 400 });
      expect(await w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session, key: newKey(), body: { type: 'start', body: {} } })).toMatchObject({ status: 400, body: { message: expect.stringContaining('a command type is one of answer') as string } });
      expect(await w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session, key: newKey(), body: { type: 'retry', body: { inst: 'main:nope' } } })).toMatchObject({ status: 404, body: { message: 'No step main:nope in this run.' } });
      expect(await w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session, key: newKey(), body: { type: 'resumeHalt', body: { halt: 'halt99', action: 'retry' } } })).toMatchObject({ status: 404, body: { message: expect.stringContaining('Nothing in this run waits on halt99') as string } });
      // ADR-0055: a command is read strictly: a field the Gateway does not know (a misspelt one) is refused, never dropped
      expect(await w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session, key: newKey(), body: { type: 'stop', body: {}, bodyy: {} } })).toMatchObject({ status: 400, body: { code: 'invalid', message: expect.stringContaining('bodyy') as string } });
      expect((await w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session, key: newKey(), body: { type: 'stop', body: {} } })).status).toBe(200);
      expect((await w.call(`/v1/runs/${runId}/commands`, { session })).status).toBe(405);
      expect((await w.call(`/v1/runs/${runId}/events`, { method: 'POST', session })).status).toBe(405);
      expect((await w.call(`/v1/runs/${runId}/events?after=-1`, { session })).status).toBe(400);
      expect((await w.call('/v1/runs', { method: 'POST', session, body: startOf(w.base) })).status).toBe(400);
      expect((await w.call('/v1/runs', { method: 'POST', session, key: newKey(), body: { project: 'p1' } })).status).toBe(400);
      expect((await w.call('/v1/runs', { method: 'DELETE', session })).status).toBe(405);
      expect((await w.call('/v1/runs/bad%20id', { session })).status).toBe(400);
      expect((await w.call('/v1/nothing', { session })).status).toBe(404);
      await w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session, key: newKey(), body: { type: 'abandon', body: { why: 'done' } } });
      await settled(w, runId);
    } finally {
      await w.close();
    }
  });
});
