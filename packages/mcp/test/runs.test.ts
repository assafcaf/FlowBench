/**
 * The run tools on the Gateway (docs/cutover-spec.md §1): runs are read and steered through a
 * runs source over a fake Gateway holding hand-written engine logs, as the engine writes them.
 */
import { describe, expect, it } from 'vitest';
import { ok, fail, type EngineEvent, type EngineEventBody, type MyRun, type PlanGate, type PlanStep, type Result, type RunPlanContract } from '@flowbench/contracts';
import { callRunTool, createClient, type Door, type RunsCtx } from '../src/runs.js';

const AT = '2026-12-02T10:00:00.000Z';
const design: PlanStep = { id: 'design', key: 'main.design', name: 'Design', kind: 'agent', agent: 'a-design', me: 'design', canAsk: false, worktree: false, commit: false, brief: { text: 'Do design.', outputs: [], checks: [], params: [] }, talksTo: [] };
const gate: PlanGate = { id: 'ok', key: 'main.ok', name: 'Review', kind: 'gate', question: 'Ship it?', answers: ['approve', 'stop'], commentOn: ['stop'], show: [], routes: { approve: { go: { skip: [] } }, stop: { halt: true } } };
const plan: RunPlanContract = {
  format: 'flowbench.runplan/v1',
  workflows: { main: { id: 'main', name: 'Feature', stages: [['start'], ['design'], ['ok'], ['end']], steps: { start: { id: 'start', key: 'main.start', name: 'Start', kind: 'trigger' }, design, ok: gate, end: { id: 'end', key: 'main.end', name: 'End', kind: 'end', result: 'success' } }, isRoot: true } },
  entries: [{ command: 'feature', workflow: 'main', trigger: 'start' }],
};
const startedOf = (runId: string): EngineEventBody => ({ type: 'RunStarted', contract: 'engine/1.0', runId, plan, project: 'p1', versionHash: 'h1', harness: `sha256:${'0'.repeat(64)}`, place: { repo: 'shop', base: 'a'.repeat(40), branch: `flowbench/${runId}` }, bindings: [], workflow: 'main', inputs: { request: 'Add CSV export' }, params: {}, secrets: {} });
const logOf = (bodies: EngineEventBody[]): EngineEvent[] => bodies.map((b, i) => ({ ...b, seq: i + 1, at: new Date(Date.parse(AT) + i * 60_000).toISOString() }));

const asking = (runId: string) => logOf([startedOf(runId), { type: 'InstanceReady', inst: 'main:ok', attempt: 1 }, { type: 'AskedPerson', item: 'ask3', inst: 'main:ok', kind: 'gate', question: 'Ship it?', answers: ['approve', 'stop'], commentOn: ['stop'], show: [] }]);
const working = (runId: string) =>
  logOf([startedOf(runId), { type: 'InstanceReady', inst: 'main:design', attempt: 1 }, { type: 'EffectRequested', id: 'e1', inst: 'main:design', input: { kind: 'turn', inst: 'main:design', agent: 'a-design', step: 'main.design', fresh: true, prompt: 'Do design.', outputs: [] } }]);

/** A Gateway holding these logs; `later` is appended to a run's log once its stream is opened. */
const feature = { format: 'flowbench.workflow/v1', harness: { name: 'Feature' }, library: { agents: [], skills: [], rules: [], artifacts: [], scripts: [] }, root: 'main', workflows: [{ id: 'main', name: 'Ship a feature', description: 'Plan, build and ship a small feature.', steps: [{ id: 'start', kind: 'trigger', name: 'Start', command: 'feature' }, { id: 'end', kind: 'end', name: 'End' }], connections: [] }] };
type Catalog = Array<{ project: string; name: string; version: number; doc: unknown }>;

/** A Gateway holding these logs; `later` is appended to a run's log once its stream is opened. */
function fakeGateway(logs: Record<string, EngineEvent[]>, later: Record<string, EngineEventBody[]> = {}, projects: Catalog = [{ project: 'p1', name: 'Feature', version: 4, doc: feature }]) {
  const commands: Array<{ runId: string; type: string; body: unknown }> = [];
  const starts: unknown[] = [];
  const mine = (id: string): MyRun => ({ runId: id, project: 'p1', version: 3, createdAt: AT, engine: { runId: id, status: 'running', seq: 1, workflow: 'main', project: 'p1', startedAt: AT } });
  const asked: unknown[] = [];
  const recorded: Array<{ key: string; body: unknown }> = [];
  const pin = `sha256:${'2'.repeat(64)}`;
  const gw: Door = {
    resultRecord: (key, body) => {
      recorded.push({ key, body });
      if (body.ran?.form === 'build' && body.ran.hash !== pin) return Promise.resolve(fail('refused', 'v3 of p1 is another harness.', { harness: pin }) as never);
      return Promise.resolve(ok({ id: recorded.length, ...body, harness: pin, at: AT, by: 'ana' }) as never);
    },
    resultWithdraw: (key, body) => {
      recorded.push({ key, body });
      return Promise.resolve(body.result === 1 ? (ok({ id: 1, project: body.project, version: 3, harness: pin, task: 't', trials: 4, successes: 3, at: AT, by: 'ana', withdrawn: { at: AT, by: 'ana', reason: body.reason } }) as never) : fail('not_found', 'There is no result 9.'));
    },
    resultSummary: (project, version, by) =>
      Promise.resolve(
        project === 'p1'
          ? ok({ project, version, harness: pin, ...(by === undefined ? {} : { by }), tasks: [{ task: 't', installed: 0, records: 1, trials: 4, successes: 3, rate: 0.75, low: 0.3, high: 0.95 }], all: { records: 1, trials: 4, successes: 3, rate: 0.75, low: 0.3, high: 0.95 } })
          : fail('not_found', `There is no project ${project}.`),
      ),
    resultList: (body) => Promise.resolve(ok({ items: recorded.slice(0, body.limit).map((r, i) => ({ id: i + 1, ...(r.body as object), harness: pin, at: AT, by: 'ana' })), ...(recorded.length > (body.limit ?? 50) ? { next: 1 } : {}) }) as never),
    catalogList: (body) => {
      const at = projects.findIndex((p) => p.project === body?.after) + 1;
      const page = projects.slice(at, at + 1).map((p) => ({ ...p, hash: `sha256:${'1'.repeat(64)}`, runnable: true }));
      return Promise.resolve(ok({ items: page, ...(at + 1 < projects.length ? { next: page[0]!.project } : {}) }) as never);
    },
    findWorkflows: (body) => {
      asked.push(body);
      const hits = projects.filter((p) => body.project === undefined || p.project === body.project).map((p) => ({ project: p.project, projectName: p.name, version: p.version, workflow: 'main', name: 'Ship a feature', score: 2, coverage: 1, reasons: [{ label: 'Name', marks: ['ship'] }] }));
      return Promise.resolve(ok({ items: hits, searched: projects.length, complete: true }));
    },
    me: () => Promise.resolve(ok({ person: 'ana', expiresAt: AT })),
    runs: () => Promise.resolve(ok({ runs: Object.keys(logs).map(mine) })),
    events: (id, after) => {
      const all = logs[id] ?? [];
      return Promise.resolve(ok({ events: all.filter((e) => e.seq > (after ?? 0)), last: all.length }));
    },
    command: (runId, _key, type, body) => {
      commands.push({ runId, type, body });
      return Promise.resolve(ok({ runId, seq: 9 }));
    },
    start: (_key, body) => {
      starts.push(body);
      return Promise.resolve(ok({ runId: 'run-new', seq: 1 }));
    },
    async *stream(id, after, signal): AsyncGenerator<EngineEvent, Result<null>> {
      const log = logs[id] ?? [];
      for (const b of later[id] ?? []) log.push({ ...b, seq: log.length + 1, at: AT });
      for (const e of log) if (e.seq > after) yield e;
      // then it stays open until the reader stops
      await new Promise<void>((r) => (signal.aborted ? r() : signal.addEventListener('abort', () => r(), { once: true })));
      return ok(null);
    },
    importedEvents: () => Promise.resolve(ok({ events: [], last: 0 })),
    files: (_id, path) => {
      if (path === '') return Promise.resolve(ok({ kind: 'folder' as const, path: '', entries: [{ path: 'out', kind: 'folder' as const, size: 0, mtime: AT }, { path: 'spec.md', kind: 'file' as const, size: 5, mtime: AT }], next: 'spec.md' }));
      if (path === 'missing') return Promise.resolve(fail('not_found', 'No such file in the run.'));
      return Promise.resolve(ok({ kind: 'file' as const, path: path ?? '', size: 30_000, mtime: AT, text: 'x'.repeat(30_000) }));
    },
    deleteRun: (runId, branches) =>
      Promise.resolve(runId === 'run-b' ? fail('conflict', 'The run is still going. Abandon it first, then delete it.') : ok({ runId, removed: { lines: 4, files: true, branches: branches ? ['flowbench/run-x'] : [] } })),
  };
  return { gw, commands, starts, asked, recorded };
}

const ctx = (gateway: Door): RunsCtx => ({ cwd: '/', url: 'http://app.test', gateway });
const tool = (gateway: Door, name: string, args: Record<string, unknown> = {}) => {
  const c = ctx(gateway);
  return callRunTool(createClient(c), c, name, args);
};

describe('run tools on the Gateway', () => {
  it('list_runs and get_run read the fold of each run; search and state filter the list', async () => {
    const f = fakeGateway({ 'run-a': asking('run-a'), 'run-b': working('run-b') });
    const c = ctx(f.gw);
    const client = createClient(c);
    let r = await callRunTool(client, c, 'list_runs');
    expect(r).toMatchObject({ ok: true, total: 2 });
    r = await callRunTool(client, c, 'list_runs', { state: 'needs-you' });
    expect(r.runs).toEqual([expect.objectContaining({ rid: 'run-a', needsYou: 1 })]);
    r = await callRunTool(client, c, 'list_runs', { q: 'csv is:running' });
    expect((r.runs as Array<{ rid: string }>).map((x) => x.rid)).toEqual(['run-b']);
    r = await callRunTool(client, c, 'get_run', { run: 'run-a' });
    expect(r).toMatchObject({ ok: true, rid: 'run-a', workflow: 'Feature', needsYou: [{ item: 'run-a:ask3', kind: 'gate' }] });
    r = await callRunTool(client, c, 'get_run', { run: '#7' });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('no run "#7"') });
  });

  it('list_needs and answer_need: the answer goes to the engine as its command', async () => {
    const f = fakeGateway({ 'run-a': asking('run-a'), 'run-b': working('run-b') });
    let r = await tool(f.gw, 'list_needs');
    expect(r).toMatchObject({ open: 1, items: [{ item: 'run-a:ask3', rid: 'run-a', answers: [{ id: 'approve' }, { id: 'stop', needsComment: true }] }] });
    r = await tool(f.gw, 'answer_need', { item: 'run-a:ask3', answer: 'stop' });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('needs a comment') });
    r = await tool(f.gw, 'answer_need', { item: 'run-a:ask9', answer: 'approve' });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('no such item') });
    r = await tool(f.gw, 'answer_need', { item: 'ask3', answer: 'approve' });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('item id') });
    r = await tool(f.gw, 'answer_need', { item: 'run-a:ask3', answer: 'Approve' });
    expect(r).toMatchObject({ ok: true, rid: 'run-a' });
    expect(f.commands).toEqual([{ runId: 'run-a', type: 'answer', body: { item: 'ask3', answer: 'approve' } }]);
  });

  it('stop, resume, abandon, restart and message are engine commands', async () => {
    const f = fakeGateway({ 'run-a': asking('run-a'), 'run-b': working('run-b') });
    expect(await tool(f.gw, 'stop_run', { run: 'run-b' })).toMatchObject({ ok: true });
    expect(await tool(f.gw, 'resume_run', { run: 'run-b' })).toMatchObject({ ok: true });
    expect(await tool(f.gw, 'abandon_run', { run: 'run-b', reason: ' ' })).toMatchObject({ ok: false, error: expect.stringContaining('why') });
    expect(await tool(f.gw, 'abandon_run', { run: 'run-b', reason: 'Only a test.' })).toMatchObject({ ok: true, did: 'Abandoned.' });
    expect(await tool(f.gw, 'message_run', { run: 'run-b', text: 'Keep it short.' })).toMatchObject({ ok: true, delivery: 'sent' });
    expect(await tool(f.gw, 'message_run', { run: 'run-a', text: 'Hello' })).toMatchObject({ ok: false, error: expect.stringContaining('No agent is working') });
    expect(f.commands.map((x) => [x.runId, x.type, x.body])).toEqual([
      ['run-b', 'stop', {}],
      ['run-b', 'resume', {}],
      ['run-b', 'abandon', { why: 'Only a test.' }],
      ['run-b', 'message', { inst: 'main:design', text: 'Keep it short.' }],
    ]);
    expect(await tool(f.gw, 'restart_run', { run: 'run-a' })).toMatchObject({ ok: true, rid: 'run-new', restartOf: 'run-a' });
    expect(f.starts).toEqual([expect.objectContaining({ project: 'p1', version: 3, restartOf: 'run-a', inputs: { request: 'Add CSV export' } })]);
  });

  it('read_run_file reads a file in parts or a folder; delete_run deletes an ended run, refused while it goes', async () => {
    const f = fakeGateway({ 'run-a': asking('run-a'), 'run-b': working('run-b') });
    expect(await tool(f.gw, 'read_run_file', { run: 'run-a' })).toMatchObject({ ok: true, folder: ['out/', 'spec.md'], more: true });
    const one = await tool(f.gw, 'read_run_file', { run: 'run-a', path: '.work/runs/run-a/spec.md' });
    expect(one).toMatchObject({ ok: true, path: 'spec.md', size: 30_000, more: 10_000 });
    expect(await tool(f.gw, 'read_run_file', { run: 'run-a', path: 'spec.md', offset: 20_000 })).not.toHaveProperty('more');
    expect(await tool(f.gw, 'read_run_file', { run: 'run-a', path: 'missing' })).toMatchObject({ ok: false, error: 'No such file in the run.' });
    expect(await tool(f.gw, 'delete_run', { run: 'run-a', branches: true })).toMatchObject({ ok: true, removed: { events: 4, files: true, branches: ['flowbench/run-x'] } });
    expect(await tool(f.gw, 'delete_run', { run: 'run-b' })).toMatchObject({ ok: false, error: expect.stringContaining('Abandon it first') });
  });

  it('continue_run plans through the launch (dry run first), then launches it; rerun goes as rerun', async () => {
    const f = fakeGateway({ 'run-a': asking('run-a') });
    const c = ctx(f.gw);
    const base = createClient(c);
    const posts: Array<{ path: string; body: unknown }> = [];
    const st: { blocked?: string } = {};
    const update = () => ({ from: { rid: 'run-a', runId: 'run-a' }, rows: [{ key: 'main.spec', name: 'Spec', depth: 0, fate: 'keep', was: 'done' }, { key: 'main.design', name: 'Design', depth: 0, fate: 'again', was: 'done', why: 'its instructions', own: true }, { key: 'main.ok', name: 'Review', depth: 0, fate: 'todo' }], carried: 1, startsAt: 'Design', dirty: 0, ...(st.blocked !== undefined ? { blocked: st.blocked } : {}) });
    const client = {
      ...base,
      post: <T,>(path: string, body?: unknown): Promise<T> => {
        posts.push({ path, body });
        if (path === '/runs/launch/plan') return Promise.resolve({ plan: { token: 't1', ok: st.blocked === undefined, steps: [{ stage: 'start', state: st.blocked === undefined ? 'todo' : 'failed', text: st.blocked ?? 'Continues run-a' }], update: update() } } as T);
        return Promise.resolve({ ok: true, rid: 'run-c' } as T);
      },
    };
    const dry = await callRunTool(client, c, 'continue_run', { run: 'run-a', dryRun: true, rerun: ['main.spec'] });
    expect(dry).toMatchObject({ ok: true, to: 'v4', picksUpAt: 'Design', carried: 1, steps: ['keep main.spec (Spec) · can run again', 'again main.design (Design) · its instructions'] });
    expect(posts[0]).toEqual({ path: '/runs/launch/plan', body: { project: 'p1', version: 4, workflow: 'main', doc: feature, folder: 'shop', continues: 'run-a', rerun: ['main.spec'] } });
    expect(await callRunTool(client, c, 'continue_run', { run: 'run-a' })).toMatchObject({ ok: true, rid: 'run-c', continues: 'run-a', carried: 1, picksUpAt: 'Design' });
    expect(posts.at(-1)).toEqual({ path: '/runs/launch', body: { token: 't1', inputs: {} } });
    st.blocked = 'The run is still working. Stop it first, then continue it.';
    expect(await callRunTool(client, c, 'continue_run', { run: 'run-a' })).toMatchObject({ ok: false, error: st.blocked });
  });

  it("a launch that asks for repo settings (a need's pick among them) lists them on the dry run and takes them as settings, as the Run dialog does", async () => {
    const f = fakeGateway({ 'run-a': asking('run-a') });
    const c = ctx(f.gw);
    const base = createClient(c);
    const posts: Array<{ path: string; body: unknown }> = [];
    const settings = [
      { name: 'use_tracker', need: 'tracker', choices: [{ name: 'jira', description: 'Jira' }, { name: 'github-issues', description: 'GitHub' }], hint: 'github-issues' },
      { name: 'test_command', description: 'How the tests run' },
    ];
    const client = {
      ...base,
      post: <T,>(path: string, body?: unknown): Promise<T> => {
        posts.push({ path, body });
        if (path === '/runs/launch/plan') return Promise.resolve({ plan: { token: 't1', ok: true, steps: [{ stage: 'start', state: 'todo', text: 'Continues run-a' }], settings, update: { from: { rid: 'run-a', runId: 'run-a' }, rows: [], carried: 0, dirty: 0 } } } as T);
        return Promise.resolve({ ok: true, rid: 'run-c' } as T);
      },
    };
    expect(await callRunTool(client, c, 'continue_run', { run: 'run-a', dryRun: true })).toMatchObject({ ok: true, settings: [{ name: 'use_tracker', need: 'tracker', choices: ['jira', 'github-issues'], hint: 'github-issues' }, { name: 'test_command', description: 'How the tests run' }] });
    // nothing given, or a pick that is not a choice: one error naming every setting still to give, and nothing launched
    const none = await callRunTool(client, c, 'continue_run', { run: 'run-a' });
    expect(none).toMatchObject({ ok: false, error: 'The repo leaves settings empty that the run needs. Pass settings with use_tracker (the tracker this repo uses: jira or github-issues; it points at github-issues), test_command (How the tests run); they travel with the run, and the repository is not written.' });
    expect(await callRunTool(client, c, 'continue_run', { run: 'run-a', settings: { use_tracker: 'linear', test_command: 'npm test' } })).toMatchObject({ ok: false, error: expect.stringContaining('Pass settings with use_tracker (') as unknown });
    expect(await callRunTool(client, c, 'continue_run', { run: 'run-a', settings: { use_tracker: 'jira', test_command: 'npm\ntest' } })).toMatchObject({ ok: false, error: expect.stringContaining('Pass settings with test_command (') as unknown });
    expect(posts.filter((p) => p.path === '/runs/launch')).toEqual([]);
    expect(await callRunTool(client, c, 'continue_run', { run: 'run-a', settings: { use_tracker: 'jira', test_command: ' npm test ', other: 'x' } })).toMatchObject({ ok: true, rid: 'run-c' });
    expect(posts.at(-1)).toEqual({ path: '/runs/launch', body: { token: 't1', inputs: {}, settings: { use_tracker: 'jira', test_command: 'npm test' } } });
  });

  it("find_workflow ranks by the Library's Find and describes each match from the Registry's catalog", async () => {
    const f = fakeGateway({}, {}, [
      { project: 'p1', name: 'Feature', version: 4, doc: feature },
      { project: 'p2', name: 'Other', version: 1, doc: feature },
    ]);
    const r = await tool(f.gw, 'find_workflow', { query: 'ship a feature', limit: 3 });
    expect(r).toMatchObject({ ok: true, matches: [{ key: 'p1/main', project: 'p1', version: 4, workflow: 'main', command: '/feature', wordsMatched: '100%', why: ['Name'] }, { key: 'p2/main', project: 'p2', version: 1 }] });
    expect(f.asked).toEqual([{ query: 'ship a feature', limit: 3 }]);
    expect(await tool(f.gw, 'find_workflow', { query: 'ship', project: 'p2' })).toMatchObject({ ok: true, matches: [{ key: 'p2/main' }] });
    expect(f.asked.at(-1)).toEqual({ query: 'ship', limit: 5, project: 'p2' });
    expect(await tool(f.gw, 'find_workflow', { query: 'ship', project: 'nope' })).toMatchObject({ ok: false, error: 'The app has no project nope.' });
    // the Library refusing is said, not hidden
    f.gw.findWorkflows = () => Promise.resolve({ ok: false, error: { code: 'unavailable', message: 'Down.', retryable: true } });
    expect(await tool(f.gw, 'find_workflow', { query: 'ship' })).toMatchObject({ ok: false, error: 'The Library could not search: Down.' });
    // no saved workflows
    expect(await tool(fakeGateway({}, {}, []).gw, 'find_workflow', { query: 'ship' })).toMatchObject({ ok: true, matches: [], note: expect.stringContaining('no saved workflows') as string });
  });

  it('wait_for_run answers at once when the run already needs someone, else follows its stream', async () => {
    const f = fakeGateway({ 'run-a': asking('run-a'), 'run-b': working('run-b') }, { 'run-b': [{ type: 'Stopped' }] });
    let r = await tool(f.gw, 'wait_for_run', { run: 'run-a', timeoutSec: 5 });
    expect(r).toMatchObject({ ok: true, returned: 'already', rid: 'run-a', needsYou: [{ item: 'run-a:ask3' }] });
    r = await tool(f.gw, 'wait_for_run', { run: 'run-b', until: 'change', timeoutSec: 5 });
    expect(r).toMatchObject({ ok: true, returned: expect.any(String), rid: 'run-b' });
  });

  it('wait_for_run without a run answers the one that needs someone, or nothing running', async () => {
    const f = fakeGateway({ 'run-a': asking('run-a') });
    expect(await tool(f.gw, 'wait_for_run', { timeoutSec: 5 })).toMatchObject({ ok: true, returned: 'already', rid: 'run-a' });
    expect(await tool(fakeGateway({}).gw, 'wait_for_run', { timeoutSec: 5 })).toMatchObject({ ok: true, returned: 'nothing running' });
  });

  it('start_run from a dressed repo alone is refused: runs start from a saved project version', async () => {
    const c: RunsCtx = {
      cwd: '/',
      url: 'http://app.test',
      gateway: fakeGateway({}).gw,
      fetch: (() => Promise.resolve(new Response(JSON.stringify({ ok: true, folders: [{ name: 'shop', path: '/r/shop', dressed: true, git: { repo: true }, commands: [{ command: '/feature', workflowName: 'Feature', inputs: [] }] }] }), { headers: { 'content-type': 'application/json' } }))) as typeof fetch,
    };
    const r = await callRunTool(createClient(c), c, 'start_run', { repo: 'shop' });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('saved version of a project') });
  });

  it('record_result, withdraw_result and get_results go to the Registry with keys, and a version reads back its rates (ADR-0064)', async () => {
    const f = fakeGateway({});
    const pin = `sha256:${'2'.repeat(64)}`;
    let r = await tool(f.gw, 'record_result', { project: 'p1', version: 3, task: 't', trials: 4, successes: 3, tokens: 900, usd: 0.2, note: 'n', link: 'https://e.example/1', key: 'k1', ran_form: 'build', ran_hash: pin, ran_compiler: 'core 1', context: { model: 'm' } });
    expect(r).toMatchObject({ ok: true, recorded: { id: 1, task: 't', harness: pin } });
    expect(f.recorded[0]).toEqual({ key: 'k1', body: { project: 'p1', version: 3, task: 't', trials: 4, successes: 3, ran: { form: 'build', hash: pin, compiler: 'core 1' }, context: { model: 'm' }, cost: { tokens: 900, usd: 0.2 }, note: 'n', link: 'https://e.example/1' } });
    await tool(f.gw, 'record_result', { project: 'p1', version: 3, task: 't', trials: 1, successes: 1, key: 'k2' });
    expect(f.recorded[1]).toEqual({ key: 'k2', body: { project: 'p1', version: 3, task: 't', trials: 1, successes: 1 } });
    r = await tool(f.gw, 'record_result', { project: 'p1', version: 3, task: 't', trials: 1, successes: 1, key: 'k3', ran_form: 'build', ran_hash: `sha256:${'9'.repeat(64)}` });
    expect(r).toMatchObject({ ok: false, error: 'v3 of p1 is another harness.', details: { harness: pin } });
    r = await tool(f.gw, 'record_result', { project: 'p1', version: 3, task: 't', trials: 1, successes: 1, key: 'k4', ran_form: 'build' });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('together') });
    r = await tool(f.gw, 'record_result', { project: 'p1', version: 3, task: 't', trials: 1, successes: 1, key: 'k5', ran_form: 'kit', ran_hash: pin });
    expect(r).toMatchObject({ ok: false });
    r = await tool(f.gw, 'record_result', { project: 'p1', version: 3, task: 't', trials: 1, successes: 1 });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('key') });
    r = await tool(f.gw, 'withdraw_result', { project: 'p1', result: 1, reason: 'typo' });
    expect(r).toMatchObject({ ok: true, withdrawn: { withdrawn: { reason: 'typo' } } });
    expect(f.recorded.at(-1)).toMatchObject({ body: { project: 'p1', result: 1, reason: 'typo' } });
    expect(await tool(f.gw, 'withdraw_result', { project: 'p1', result: 9, reason: 'x' })).toMatchObject({ ok: false, error: 'There is no result 9.' });
    r = await tool(f.gw, 'get_results', { project: 'p1', version: 3, newest: 1, by: 'model' });
    expect(r).toMatchObject({ ok: true, by: 'model', tasks: [{ task: 't', rate: 0.75 }], newest: [{ id: 1 }], more: true });
    r = await tool(f.gw, 'get_results', { project: 'p1', version: 3, newest: 0 });
    expect(r).not.toHaveProperty('newest');
    r = await tool(f.gw, 'get_results', { project: 'nope', version: 1 });
    expect(r).toMatchObject({ ok: false, error: 'There is no project nope.' });
  });
});
