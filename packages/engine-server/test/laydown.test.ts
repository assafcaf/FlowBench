/**
 * ADR-0048 and ADR-0056 at the engine's door: a start lays the run's harness down on its own branch,
 * from the engine's own clone, before the run's log exists; the person's repository is only read
 * (and shown the run's branch). The repository read and the start check answer what a dress plan
 * and the Run dialog need. The person commits what a run left uncommitted, never the engine.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { ENGINE_API_CONTRACT, checkEvent, type Effect, type EngineEvent, type PlanGate } from '@flowbench/contracts';
import { fingerprint } from '@flowbench/service-node';
import { TOKEN, agent, clone, command, engine, infos, placeOf, settled, sh, startBody, tmp, writingRunner } from './support.js';

const EFFECTS: Effect[] = [
  { op: 'write', path: '.flowbench/lock.json', content: '{"format":"flowbench.lock/v2"}\n', mode: 'plain' },
  { op: 'write', path: '.claude/agents/a-write.md', content: '# write\n', mode: 'plain' },
];
const dress = (effects: Effect[] = EFFECTS) => ({ effects, hash: fingerprint(effects) });
/** Paths of the harness: none of them may ever be in a run's history. */
const HARNESS = EFFECTS.map((e) => e.path);

/** The person's repository as a run must leave it: every ref but the run's own, HEAD, and the working tree. */
const stateOf = (dir: string) => ({
  refs: sh(dir, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter((l) => l !== '' && !l.startsWith('refs/heads/flowbench/')),
  head: sh(dir, 'symbolic-ref', 'HEAD'),
  status: sh(dir, 'status', '--porcelain=v1', '--untracked-files=all'),
});

async function events(e: Awaited<ReturnType<typeof engine>>, runId: string): Promise<EngineEvent[]> {
  const page = await e.get(`/v1/runs/${runId}/events?limit=1000`);
  return (page.body as { events: unknown[] }).events.map((x) => {
    const r = checkEvent(x);
    if (!r.ok) throw new Error(r.error.message);
    return r.value;
  });
}

describe('a start lays the harness over the run checkout, never into history (ADR-0048, as amended)', () => {
  it('a step that commits everything it sees commits its work and never the harness; the run is recorded with its dress, and the person\'s repository is as it was but for the run branch', async () => {
    const c = clone();
    // the person is mid-edit: none of it reaches the run, and none of it is touched
    writeFileSync(join(c.dir, 'README.md'), 'being edited\n');
    writeFileSync(join(c.dir, 'draft.md'), 'not committed\n');
    const before = stateOf(c.dir);
    // the agent sees the harness where it works, writes its work and commits all of it, as a workflow may
    const seen: string[] = [];
    const runner = writingRunner([], (call) => {
      seen.push(readFileSync(join(call.cwd, '.claude/agents/a-write.md'), 'utf8'));
      writeFileSync(join(call.cwd, 'feature.md'), 'work\n');
      sh(call.cwd, 'add', '-A');
      sh(call.cwd, 'commit', '-qm', 'the step\'s own commit');
      return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: 's1' });
    });
    const e = await engine({ clone: c, runner });
    try {
      const r = await e.send(command('start', 'r1', startBody(c.base, [agent('write')], { place: { repo: 'demo', base: c.base, baseRef: 'main', branch: 'flowbench/run-1' }, dress: dress() })));
      expect(r.status).toBe(200);
      await settled(e, 'r1');
      const log = await events(e, 'r1');
      const started = log[0];
      if (started?.type !== 'RunStarted') throw new Error('no RunStarted');
      expect(started.dress).toEqual({ hash: fingerprint(EFFECTS), effects: 2 });
      expect(seen).toEqual(['# write\n']);
      // the run branch, shown in the person's repository: the run's work on the base, no harness anywhere in it
      const changed = sh(c.dir, 'diff', '--name-only', `${c.base}..flowbench/run-1`).trim().split('\n');
      expect(changed).toContain('feature.md');
      for (const h of HARNESS) expect(changed).not.toContain(h);
      expect(stateOf(c.dir)).toEqual(before);
      expect(readFileSync(join(c.dir, 'README.md'), 'utf8')).toBe('being edited\n');
      // the run worked in the engine's own clone, not in a worktree of the person's repository
      expect(sh(c.dir, 'worktree', 'list').trim().split('\n')).toHaveLength(1);
      expect(existsSync(join(e.cfg.dataDir, 'clones', 'demo.git', 'HEAD'))).toBe(true);
      // the work is counted from the base, and the harness is never uncommitted work
      const work = log.flatMap((x) => (x.type === 'EffectDone' && x.result.kind === 'work' ? [x.result] : []));
      expect(work.at(-1)).toMatchObject({ branch: 'flowbench/run-1', commits: 1, dirty: 0 });
    } finally {
      await e.close();
    }
  });

  it('a step in its own worktree sees the harness, and its commits merged into the run hold none of it', async () => {
    const c = clone();
    const runner = writingRunner([], (call) => {
      if (!existsSync(join(call.cwd, '.claude/agents/a-write.md'))) throw new Error(`no harness in ${call.cwd}`);
      writeFileSync(join(call.cwd, `${call.step}-code.md`), 'code\n');
      sh(call.cwd, 'add', '-A');
      sh(call.cwd, 'commit', '-qm', 'code');
      return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: 's1' });
    });
    const e = await engine({ clone: c, runner });
    try {
      expect((await e.send(command('start', 'r1', startBody(c.base, [{ ...agent('write'), worktree: true }], { dress: dress() })))).status).toBe(200);
      await settled(e, 'r1');
      const log = await events(e, 'r1');
      expect(log.find((x) => x.type === 'RunEnded'), JSON.stringify(log.filter((x) => x.type === 'Halted' || x.type === 'EffectFailed'))).toMatchObject({ result: 'success' });
      const changed = sh(c.dir, 'diff', '--name-only', `${c.base}..flowbench/run`).trim().split('\n');
      expect(changed).toContain('write-code.md');
      for (const h of HARNESS) expect(changed).not.toContain(h);
    } finally {
      await e.close();
    }
  });

  it('refuses a dress whose hash is not its effects\', a branch outside flowbench/ and a base the repository does not have, leaving nothing behind', async () => {
    const c = clone();
    const e = await engine({ clone: c });
    try {
      const bad = await e.send(command('start', 'r1', startBody(c.base, [agent('write')], { dress: { ...dress(), hash: fingerprint([]) } })));
      expect(bad.body).toMatchObject({ code: 'invalid', message: expect.stringContaining('Plan the dress again') as string });
      const outside = await e.send(command('start', 'r2', startBody(c.base, [agent('write')], { place: { repo: 'demo', base: c.base, branch: 'main' } })));
      expect(outside.body).toMatchObject({ code: 'invalid', message: 'A run branch is under flowbench/; main is not.' });
      const gone = await e.send(command('start', 'r3', startBody('f'.repeat(40), [agent('write')], { dress: dress() })));
      expect(gone.body).toMatchObject({ code: 'refused', message: expect.stringContaining('has no commit') as string });
      const caller = await e.send(command('start', 'r4', startBody(c.base, [agent('write')], { continues: { run: 'r0', commit: 'a'.repeat(40), carry: ['main:write'] } })));
      expect(caller.body).toMatchObject({ code: 'invalid', message: expect.stringContaining('place.base must be') as string });
      for (const id of ['r1', 'r2', 'r3', 'r4']) expect(existsSync(join(placeOf(e.cfg.dataDir, id), 'checkout'))).toBe(false);
      expect(sh(c.dir, 'branch', '--list', 'flowbench/*').trim()).toBe('');
      expect((await e.get('/v1/runs')).body).toMatchObject({ runs: [] });
    } finally {
      await e.close();
    }
  });

  it('a start asked again after its answer was lost lays nothing down twice', async () => {
    const c = clone();
    const e = await engine({ clone: c, runner: writingRunner() });
    try {
      const cmd = command('start', 'r1', startBody(c.base, [agent('write')], { dress: dress() }));
      expect((await e.send(cmd)).status).toBe(200);
      await settled(e, 'r1');
      expect((await e.send(cmd)).status).toBe(200);
      expect(sh(c.dir, 'diff', '--name-only', `${c.base}..flowbench/run`).trim().split('\n').filter((f) => HARNESS.includes(f))).toEqual([]);
    } finally {
      await e.close();
    }
  });
});

describe('what the Run dialog asks the engine (engine-api/1.11)', () => {
  it('reads a branch or a commit as the person\'s repository holds it now, never their working tree', async () => {
    const c = clone();
    const e = await engine({ clone: c });
    try {
      writeFileSync(join(c.dir, 'README.md'), 'uncommitted\n');
      const r = await e.post('/v1/repos/read', { repo: 'demo', at: 'main', paths: ['README.md', 'nope.md'] });
      expect(r).toEqual({ status: 200, body: { repo: 'demo', commit: c.base, snapshot: { locks: [], files: { 'README.md': 'hello\n' }, base: [], git: { isRepo: true, dirtyPaths: [] } } } });
      // a commit made since is fetched at the next read
      sh(c.dir, 'commit', '-qam', 'more');
      const head = sh(c.dir, 'rev-parse', 'HEAD').trim();
      expect((await e.post('/v1/repos/read', { repo: 'demo', at: 'main' })).body).toMatchObject({ commit: head });
      expect((await e.post('/v1/repos/read', { repo: 'demo', at: c.base, paths: ['README.md'] })).body).toMatchObject({ commit: c.base, snapshot: { files: { 'README.md': 'hello\n' } } });
      // a dressed commit: its lock and its base copies come with every read
      mkdirSync(join(c.dir, '.flowbench', 'base', '.claude'), { recursive: true });
      writeFileSync(join(c.dir, '.flowbench', 'lock.json'), '{"lock":1}\n');
      writeFileSync(join(c.dir, '.flowbench', 'base', '.claude', 'settings.json'), '{}\n');
      sh(c.dir, 'add', '-A');
      sh(c.dir, 'commit', '-qm', 'dressed');
      expect((await e.post('/v1/repos/read', { repo: 'demo', at: 'main', paths: ['.flowbench/lock.json'] })).body).toMatchObject({
        snapshot: { locks: [{ path: '.flowbench/lock.json', text: '{"lock":1}\n' }], files: { '.flowbench/lock.json': '{"lock":1}\n' }, base: [{ dir: '.flowbench/base/', path: '.claude/settings.json', text: '{}\n' }] },
      });
      expect((await e.post('/v1/repos/read', { repo: 'demo', at: 'nope' })).body).toMatchObject({ code: 'not_found' });
      expect((await e.post('/v1/repos/read', { repo: 'other', at: 'main' })).body).toMatchObject({ code: 'refused' });
      expect((await e.post('/v1/repos/read', { repo: 'demo', at: '--upload-pack=x' })).status).toBe(400);
      expect((await e.post('/v1/repos/read', { repo: 'demo', at: 'main', paths: ['../x'] })).status).toBe(400);
    } finally {
      await e.close();
    }
  });

  it('installs a harness as one commit on its flowbench/install- branch, from the clone, mirrored; the person\'s repository is as it was but for that branch (part 2b)', async () => {
    const c = clone();
    writeFileSync(join(c.dir, 'README.md'), 'being edited\n');
    const before = stateOf(c.dir);
    const e = await engine({ clone: c });
    try {
      const author = { name: 'Dana', email: 'dana@example.invalid' };
      const body = { repo: 'demo', branch: 'flowbench/install-p1-mini-v3', at: c.base, dress: dress(), message: 'Install mini v3', author };
      const r = await e.post('/v1/repos/install', body);
      expect(r).toMatchObject({ status: 200, body: { repo: 'demo', branch: 'flowbench/install-p1-mini-v3', made: true } });
      const made = (r.body as { commit: string }).commit;
      expect(sh(c.dir, 'rev-parse', 'flowbench/install-p1-mini-v3').trim()).toBe(made);
      expect(sh(c.dir, 'log', '-1', '--format=%an|%cn|%P', made).trim()).toBe(`Dana|FlowBench|${c.base}`);
      expect(stateOf(c.dir)).toEqual(before);
      // planned against the old head: the branch moved, plan again
      expect(await e.post('/v1/repos/install', body)).toMatchObject({ status: 409, body: { code: 'conflict' } });
      // the same harness on the branch's head: nothing to commit
      expect((await e.post('/v1/repos/install', { ...body, at: made })).body).toMatchObject({ commit: made, made: false });
      // a hash that is not the effects', a branch outside flowbench/install-
      expect((await e.post('/v1/repos/install', { ...body, dress: { ...dress(), hash: `sha256:${'0'.repeat(64)}` } })).body).toMatchObject({ code: 'invalid' });
      expect((await e.post('/v1/repos/install', { ...body, branch: 'main' })).status).toBe(400);
      expect(sh(c.dir, 'rev-parse', 'main').trim()).toBe(c.base);
    } finally {
      await e.close();
    }
  });

  it('refuses what is not a read or a check, before anything is fetched', async () => {
    const e = await engine();
    try {
      const raw = (path: string, body: string) => fetch(`${e.url}${path}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'flowbench-contract': ENGINE_API_CONTRACT }, body });
      for (const path of ['/v1/repos/read', '/v1/check']) {
        expect((await e.get(path)).status).toBe(405);
        expect(await (await raw(path, '{nope')).json()).toMatchObject({ code: 'invalid', message: 'The body is not JSON.' });
        expect(await e.post(path, { repo: 'demo' })).toMatchObject({ status: 400, body: { code: 'invalid' } });
      }
    } finally {
      await e.close();
    }
  });
  it('the start check gives admission\'s own reasons, all of them', async () => {
    const c = clone();
    const e = await engine({ clone: c });
    try {
      const ok = await e.post('/v1/check', { repo: 'demo', plan: startBody(c.base).plan, bindings: [] });
      expect(ok).toEqual({ status: 200, body: { problems: [] } });
      // a repository the engine does not have is the one reason: nothing else can be checked there
      const none = await e.post('/v1/check', { repo: 'other', plan: startBody(c.base).plan, bindings: [] });
      expect((none.body as { problems: string[] }).problems).toEqual([expect.stringContaining('no clone of the repository "other"')]);
      // on one it has, the machine's own readiness answers (ADR-0046): every error, the harness and the server
      const bad = await e.post('/v1/check', { repo: 'demo', plan: startBody(c.base, [{ ...agent('write'), harness: 'pi' }]).plan, bindings: [{ capability: 'tracker', servers: ['jira'] }] });
      const problems = (bad.body as { problems: string[] }).problems;
      expect(problems.length).toBeGreaterThanOrEqual(2);
      expect(problems.join(' ')).toContain('Pi');
      expect(problems.join(' ')).toContain('jira');
      // the start refuses for the same reasons, in the same words
      const start = await e.send(command('start', 'r1', startBody(c.base, [{ ...agent('write'), harness: 'pi' }], { place: { repo: 'demo', base: c.base, branch: 'flowbench/r' }, bindings: [{ capability: 'tracker', servers: ['jira'] }] })));
      expect(start.body).toMatchObject({ code: 'refused', message: `${problems.join(' ')} Then start the run again.` });
    } finally {
      await e.close();
    }
  });
});

describe('a stored build’s hooks never silently go unrun (ADR-0058, ADR-0046)', () => {
  it('refuses a step whose agent’s hooks the build declares on a harness that runs no hooks in an engine run, at the check and at the start alike', async () => {
    const c = clone();
    const e = await engine({ clone: c });
    try {
      const steps = [{ ...agent('write'), harness: 'codex' }];
      const plan = startBody(c.base, steps).plan;
      const who = Object.values(plan.workflows).flatMap((w) => Object.values(w.steps)).flatMap((st) => (st.kind === 'agent' ? [st.agent] : []));
      const reasons = async (hooked?: string[]) => ((await e.post('/v1/check', { repo: 'demo', plan, bindings: [], ...(hooked ? { hooked } : {}) })).body as { problems: string[] }).problems;
      const without = await reasons();
      expect(without.join(' ')).not.toContain('does not run hooks');
      const hooks = await reasons(who);
      const said = hooks.filter((x) => !without.includes(x));
      expect(said).toEqual([expect.stringContaining('on codex, which does not run hooks in an engine run')]);
      expect(said[0]).toContain('Publish the version again');
      // a hooked agent on a harness that runs hooks is no reason
      expect(await reasons(['someone-else'])).toEqual(without);
      const start = await e.send(command('start', 'r1', startBody(c.base, steps, { place: { repo: 'demo', base: c.base, branch: 'flowbench/r' }, dress: { ...dress(), hooked: who } })));
      expect(start.body).toMatchObject({ code: 'refused', message: `${hooks.join(' ')} Then start the run again.` });
    } finally {
      await e.close();
    }
  });
});

describe('what a run leaves uncommitted is the person\'s to commit (ADR-0048 item 6)', () => {
  it('commitWork after the end commits it on the run branch with their words, shows it in their repository, and reads the checkout again', async () => {
    const c = clone();
    // the agent writes its output and one file it never commits
    const runner = writingRunner([], (call) => {
      writeFileSync(join(call.cwd, 'left.txt'), 'left\n');
      return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: 's1' });
    });
    // the harness adds new files and changes one the repository tracks: neither may ever be staged
    const effects: Effect[] = [...EFFECTS, { op: 'write', path: 'README.md', content: 'hello\n\n## Harness\n', mode: 'plain' }];
    const e = await engine({ clone: c, runner });
    try {
      expect((await e.send(command('commitWork', 'r1', { message: 'too early' }))).status).not.toBe(200);
      await e.send(command('start', 'r1', startBody(c.base, [agent('write')], { dress: dress(effects) })));
      await settled(e, 'r1');
      const ended = await events(e, 'r1');
      const left = ended.flatMap((x) => (x.type === 'EffectDone' && x.result.kind === 'work' ? [x.result] : []));
      // the run page is told which files: the run's own, never the harness laid over the checkout
      expect(left.at(-1)?.dirty).toBe(2);
      expect([...(left.at(-1)?.files ?? [])].sort()).toEqual(['left.txt', 'write.md']);
      for (const h of [...HARNESS, 'README.md']) expect(left.at(-1)?.files).not.toContain(h);
      // the repository names its author in its own git settings: a commit takes it
      expect(left.at(-1)?.author).toEqual({ name: 't', email: 't@t' });
      const keep = command('commitWork', 'r1', { message: 'Keep what the run left' });
      const r = await e.send(keep);
      expect(r.status).toBe(200);
      const log = await events(e, 'r1');
      // one fact after the end, never an effect of the run: the person is its actor, and the run stays ended (QA P11-1)
      const fact = log.at(-1);
      expect(fact).toMatchObject({ type: 'WorkCommitted', message: 'Keep what the run left', by: 'assaf', work: { dirty: 0, branch: 'flowbench/run' } });
      if (fact?.type !== 'WorkCommitted') throw new Error('no WorkCommitted');
      expect(fact.work.files).toBeUndefined();
      expect(log.filter((x) => x.type === 'EffectRequested' && x.seq > (log.find((y) => y.type === 'RunEnded')?.seq ?? 0))).toEqual([]);
      expect((await e.get('/v1/runs')).body).toMatchObject({ runs: [{ runId: 'r1', status: 'ended' }] });
      // GitHub's web-commit pattern: the author is the person, the committer FlowBench, with no address made up
      expect(sh(c.dir, 'log', '-1', '--format=%H|%an <%ae>|%cn <%ce>|%s', 'flowbench/run').trim()).toBe(`${fact.work.commit ?? ''}|t <t@t>|FlowBench <noreply@flowbench.invalid>|Keep what the run left`);
      expect(sh(c.dir, 'show', 'flowbench/run:left.txt')).toBe('left\n');
      // the commit holds the run's files and none of the harness: excluded files are never staged
      const committed = sh(c.dir, 'show', '--name-only', '--format=', 'flowbench/run').trim().split('\n');
      expect(committed).toContain('left.txt');
      for (const h of [...HARNESS, 'README.md']) expect(committed).not.toContain(h);
      expect(sh(c.dir, 'show', 'flowbench/run:README.md')).toBe('hello\n');
      // nothing left: a second ask is refused, and the same key answers the same
      expect((await e.send(command('commitWork', 'r1', { message: 'again' }))).body).toMatchObject({ code: 'conflict' });
      expect((await e.send(keep)).status).toBe(200);
      expect((await events(e, 'r1')).length).toBe(log.length);
    } finally {
      await e.close();
    }
  });

  it('a repository whose git settings name no author: the commit needs the person\'s own name and address, never one made up', async () => {
    const c = clone();
    sh(c.dir, 'config', '--unset', 'user.name');
    sh(c.dir, 'config', '--unset', 'user.email');
    const runner = writingRunner([], (call) => {
      writeFileSync(join(call.cwd, 'left.txt'), 'left\n');
      return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: 's1' });
    });
    const e = await engine({ clone: c, runner });
    try {
      await e.send(command('start', 'r1', startBody(c.base, [agent('write')], { dress: dress() })));
      await settled(e, 'r1');
      const read = (await events(e, 'r1')).flatMap((x) => (x.type === 'EffectDone' && x.result.kind === 'work' ? [x.result] : [])).at(-1);
      expect(read?.author).toBeUndefined();
      expect((await e.send(command('commitWork', 'r1', { message: 'Keep it' }))).body).toMatchObject({ code: 'invalid', message: expect.stringContaining('name no author') as string });
      expect((await e.send(command('commitWork', 'r1', { message: 'Keep it', author: { name: 'Dana', email: 'no-address' } }))).status).toBe(400);
      expect((await e.send(command('commitWork', 'r1', { message: 'Keep it', author: { name: 'Dana Q', email: 'dana@example.com' } }))).status).toBe(200);
      expect(sh(c.dir, 'log', '-1', '--format=%an <%ae>|%cn <%ce>', 'flowbench/run').trim()).toBe('Dana Q <dana@example.com>|FlowBench <noreply@flowbench.invalid>');
      expect((await events(e, 'r1')).at(-1)).toMatchObject({ type: 'WorkCommitted', author: { name: 'Dana Q', email: 'dana@example.com' } });
    } finally {
      await e.close();
    }
  });
});

describe('the run branch and its mirror over a run\'s life (ADR-0056)', () => {
  it('a continue starts from the old run\'s work with the new harness over it, across versions with no conflict; deleting a run with its branches takes the mirror and the clone\'s branch', async () => {
    const c = clone();
    const data = tmp('fb-data-');
    const runner = writingRunner([], (call) => {
      writeFileSync(join(call.cwd, 'work.txt'), 'the old run\'s work\n');
      return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: 's1' });
    });
    const e = await engine({ clone: c, dataDir: data, runner });
    try {
      await e.send(command('start', 'r1', startBody(c.base, [agent('write'), { ...agent('check'), commit: true }], { dress: dress() })));
      await settled(e, 'r1');
      const done = sh(c.dir, 'rev-parse', 'flowbench/run').trim();
      expect(sh(c.dir, 'show', 'flowbench/run:work.txt')).toBe('the old run\'s work\n');
      // the new version changes the very files the old one laid down
      const next = dress([{ op: 'write', path: '.claude/agents/a-write.md', content: '# write v2\n', mode: 'plain' }, { op: 'write', path: '.flowbench/lock.json', content: '{"v":2}\n', mode: 'plain' }]);
      const r = await e.send(command('start', 'r2', startBody(done, [agent('write')], { place: { repo: 'demo', base: done, branch: 'flowbench/run-2' }, dress: next, continues: { run: 'r1', commit: done, carry: ['main:write'] } })));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      await settled(e, 'r2');
      const changed = sh(c.dir, 'diff', '--name-only', `${c.base}..flowbench/run-2`).trim().split('\n');
      expect(changed).toContain('work.txt');
      for (const h of HARNESS) expect(changed).not.toContain(h);
      expect(sh(c.dir, 'merge-base', '--is-ancestor', done, 'flowbench/run-2')).toBe('');

      expect((await e.del('/v1/runs/r1?branches=true')).body).toMatchObject({ removed: { files: true, branches: ['flowbench/run'] } });
      expect(sh(c.dir, 'branch', '--list', 'flowbench/run').trim()).toBe('');
      expect(sh(c.dir, 'branch', '--list', 'flowbench/run-2').trim()).toBe('flowbench/run-2');
      expect(sh(join(data, 'clones', 'demo.git'), 'branch', '--list', 'flowbench/run').trim()).toBe('');
    } finally {
      await e.close();
    }
  });

  it('a source that is not a repository any more is named, at a read and at a start', async () => {
    const c = clone();
    const data = tmp('fb-data-');
    const e = await engine({ clone: c, dataDir: data });
    try {
      // the folder is still there, its repository is not
      rmSync(join(c.dir, '.git'), { recursive: true, force: true });
      const read = await e.post('/v1/repos/read', { repo: 'demo', at: 'main' });
      expect(read.body).toMatchObject({ code: 'refused', message: expect.stringContaining("Could not bring demo up to date in the engine's clone") as string });
      const start = await e.send(command('start', 'r1', startBody(c.base, [agent('write')], { dress: dress() })));
      expect(start.body).toMatchObject({ code: 'refused' });
      expect(existsSync(placeOf(data, 'r1'))).toBe(false);
    } finally {
      await e.close();
    }
  });
});

describe('the harness a run keeps is the one it started with (ADR-0056)', () => {
  it('a kept harness that was changed is named when the run comes back, and nothing is laid from it', async () => {
    const data = tmp('fb-data-');
    const c = clone();
    let go: () => void = () => undefined;
    const gate = new Promise<void>((r) => (go = r));
    let began: () => void = () => undefined;
    const started = new Promise<void>((r) => (began = r));
    const inner = writingRunner();
    const a = await engine({ dataDir: data, clone: c, runner: async (call) => {
      began();
      await gate;
      return inner(call);
    } });
    await a.send(command('start', 'run1', startBody(c.base, [agent('write')], { place: { repo: 'demo', base: c.base, branch: 'flowbench/kept' }, dress: dress() })));
    await started;
    // A shuts down once its turn, told to stop, has ended (FLOW-135)
    const closing = a.close();
    go();
    await closing;
    // someone edits the harness the engine keeps, and the run's folder is gone (a new machine)
    const kept = join(data, 'overlays', `${fingerprint(EFFECTS).replace(/^sha256:/, '')}.json`);
    writeFileSync(kept, JSON.stringify([{ op: 'write', path: '.claude/agents/a-write.md', content: '# not the harness\n', mode: 'plain' }]));
    rmSync(placeOf(data, 'run1'), { recursive: true, force: true });

    const b = await engine({ dataDir: data, clone: c, cfg: { instance: 'engine-B' } });
    try {
      await settled(b, 'run1');
      expect((await b.send(command('retry', 'run1', { inst: 'main:write' }))).status).toBe(200);
      await settled(b, 'run1');
      const said = JSON.stringify(await events(b, 'run1'));
      expect(said).toContain(`The harness kept for run run1 is not the one it started with (${fingerprint(EFFECTS)}).`);
      expect(existsSync(join(placeOf(data, 'run1'), 'checkout', '.claude', 'agents', 'a-write.md'))).toBe(false);
    } finally {
      await b.close();
    }
  });
});

describe("a damaged clone halts the step that meets it, and Retry checks it again (ADR-0062)", () => {
  it('an empty head object of the run branch after a hard reboot halts the next step naming the branch, with Retry; put back, Retry goes on; the check runs once per run per process', async () => {
    const data = tmp('fb-data-');
    const c = clone();
    let go: () => void = () => undefined;
    const gate = new Promise<void>((r) => (go = r));
    let began: () => void = () => undefined;
    const started = new Promise<void>((r) => (began = r));
    const inner = writingRunner();
    const a = await engine({ dataDir: data, clone: c, runner: async (call) => {
      if (call.step === 'one') {
        writeFileSync(join(call.cwd, 'one.md'), 'one\n');
        sh(call.cwd, 'add', '-A');
        sh(call.cwd, 'commit', '-qm', 'one');
        return { stopReason: 'end_turn', last: 'Done.', session: 's1' };
      }
      began();
      await gate;
      return inner(call);
    } });
    await a.send(command('start', 'run1', startBody(c.base, [agent('one'), agent('two')], { place: { repo: 'demo', base: c.base, branch: 'flowbench/run-1' }, dress: dress() })));
    await started;
    // many effects of one run, one check
    const holds = () => infos.filter((l) => l === "Run run1: the engine's copy of demo holds what the run stands on.").length;
    expect(holds()).toBe(1);
    // A shuts down once its turn, told to stop, has ended (FLOW-135)
    const closing = a.close();
    go();
    await closing;
    // the power cut: the run branch's head object is left empty
    const clonePath = join(data, 'clones', 'demo.git');
    const head = sh(clonePath, 'rev-parse', 'flowbench/run-1').trim();
    const file = join(clonePath, 'objects', head.slice(0, 2), head.slice(2));
    const bytes = readFileSync(file);
    chmodSync(file, 0o644);
    writeFileSync(file, '');

    const b = await engine({ dataDir: data, clone: c, cfg: { instance: 'engine-B' } });
    try {
      await settled(b, 'run1');
      expect((await b.send(command('retry', 'run1', { inst: 'main:two' }))).status).toBe(200);
      await settled(b, 'run1');
      const log = await events(b, 'run1');
      const halt = log.filter((x) => x.type === 'Halted').at(-1);
      expect(halt).toMatchObject({ inst: 'main:two', kind: 'worker' });
      const why = halt?.type === 'Halted' ? halt.why : '';
      expect(why).toContain(`The engine's copy of demo is damaged: the branch flowbench/run-1 points at ${head.slice(0, 7)}, which cannot be read`);
      expect(why).toContain('FlowBench does not repair it. Retry checks it again.');
      expect(why).not.toContain(data);
      expect(holds()).toBe(1);
      // the operator puts the object back; Retry checks again, and the run goes on
      writeFileSync(file, bytes);
      expect((await b.send(command('retry', 'run1', { inst: 'main:two' }))).status).toBe(200);
      await settled(b, 'run1');
      expect((await events(b, 'run1')).find((x) => x.type === 'RunEnded')).toMatchObject({ result: 'success' });
      expect(holds()).toBe(2);
      expect(sh(clonePath, 'config', '--local', 'core.fsync').trim()).toBe('committed,index');
    } finally {
      await b.close();
    }
  });
});

describe("a damaged clone met by the run's end reading halts the run itself (FLOW-130, ADR-0051 amendment 2)", () => {
  it("every step through, the end's reading of the checkout fails on the damaged clone: the run halts, never \"finished\"; put back, Retry reads it and the run ends with its branch line", async () => {
    const data = tmp('fb-data-');
    const c = clone();
    const gate: PlanGate = { id: 'ok', key: 'main.ok', name: 'Review', kind: 'gate', question: 'Ship it?', answers: ['approve'], commentOn: [], show: [], routes: { approve: { go: { skip: [] } } } };
    const a = await engine({ dataDir: data, clone: c, runner: (call) => {
      writeFileSync(join(call.cwd, 'one.md'), 'one\n');
      sh(call.cwd, 'add', '-A');
      sh(call.cwd, 'commit', '-qm', 'one');
      return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: 's1' });
    } });
    await a.send(command('start', 'run1', startBody(c.base, [agent('one'), gate], { place: { repo: 'demo', base: c.base, branch: 'flowbench/run-1' }, dress: dress() })));
    await settled(a, 'run1');
    const asked = (await events(a, 'run1')).find((x) => x.type === 'AskedPerson');
    const item = asked?.type === 'AskedPerson' ? asked.item : '';
    await a.close();
    // the power cut while the run waits on the person: the run branch's head object is left empty
    const clonePath = join(data, 'clones', 'demo.git');
    const head = sh(clonePath, 'rev-parse', 'flowbench/run-1').trim();
    const file = join(clonePath, 'objects', head.slice(0, 2), head.slice(2));
    const bytes = readFileSync(file);
    chmodSync(file, 0o644);
    writeFileSync(file, '');

    const b = await engine({ dataDir: data, clone: c, cfg: { instance: 'engine-B' } });
    try {
      // the person's answer is the last step: the end's reading is the first thing this engine asks of the clone
      expect((await b.send(command('answer', 'run1', { item, answer: 'approve' }))).status).toBe(200);
      await settled(b, 'run1');
      const log = await events(b, 'run1');
      expect(log.some((x) => x.type === 'RunEnded')).toBe(false);
      const halts = log.filter((x) => x.type === 'RunHalted');
      expect(halts).toHaveLength(1);
      const halt = halts[0];
      const why = halt?.type === 'RunHalted' ? halt.why : '';
      expect(why).toContain('the engine could not read what the run left in its checkout');
      expect(why).toContain(`The engine's copy of demo is damaged: the branch flowbench/run-1 points at ${head.slice(0, 7)}, which cannot be read`);
      expect(why).not.toContain(data);
      expect((await b.get('/v1/runs')).body).toMatchObject({ runs: [{ runId: 'run1', status: 'halted' }] });
      // the operator puts the object back; Retry reads the checkout again, and the run ends
      writeFileSync(file, bytes);
      expect((await b.send(command('resumeHalt', 'run1', { halt: `halt${String(halt?.seq)}`, action: 'retry' }))).status).toBe(200);
      await settled(b, 'run1');
      const ended = (await events(b, 'run1')).filter((x) => x.type === 'RunEnded');
      expect(ended).toHaveLength(1);
      expect(ended[0]).toMatchObject({ result: 'success', notice: expect.stringContaining('Its work is on the branch flowbench/run-1 (1 commit)') as string });
    } finally {
      await b.close();
    }
  });
});

describe('a run started before ADR-0048 (no dress) keeps working where it was', () => {
  it('works in a worktree of the person\'s repository and is not mirrored', async () => {
    const data = tmp('fb-data-');
    const c = clone();
    let go: () => void = () => undefined;
    const gate = new Promise<void>((r) => (go = r));
    let began: () => void = () => undefined;
    const started = new Promise<void>((r) => (began = r));
    const inner = writingRunner();
    const a = await engine({ dataDir: data, clone: c, runner: async (call) => {
      began();
      await gate;
      return inner(call);
    } });
    await a.send(command('start', 'run1', startBody(c.base, [agent('write')], { place: { repo: 'demo', base: c.base, branch: 'flowbench/old' } })));
    await started;
    // A shuts down once its turn, told to stop, has ended (FLOW-135)
    const closing = a.close();
    go();
    await closing;
    // the log as an engine before 1.7 wrote it: no dress, layout 2 (its folder named by the run, runs/<run>), the run's branch and checkout in the person's repository
    const db = new Database(join(data, 'engine.db'));
    const row = db.prepare(`SELECT body FROM events WHERE run = 'run1' AND seq = 1`).get() as { body: string };
    const ev = JSON.parse(row.body) as Record<string, unknown>;
    delete ev['dress'];
    ev['layout'] = 2;
    db.prepare(`UPDATE events SET body = ? WHERE run = 'run1' AND seq = 1`).run(JSON.stringify(ev));
    db.close();
    rmSync(placeOf(data, 'run1'), { recursive: true, force: true });
    sh(c.dir, 'branch', '-D', 'flowbench/old');

    const b = await engine({ dataDir: data, clone: c, cfg: { instance: 'engine-B' } });
    try {
      await settled(b, 'run1');
      expect((await b.send(command('retry', 'run1', { inst: 'main:write' }))).status).toBe(200);
      await settled(b, 'run1');
      expect((await b.get('/v1/runs')).body).toMatchObject({ runs: [{ runId: 'run1', status: 'ended' }] });
      // its checkout was a worktree of the person's repository, on its branch there
      // git names it with forward slashes and the long folder names, so the run's own part is compared
      expect(sh(c.dir, 'worktree', 'list', '--porcelain')).toMatch(/^worktree .*\/runs\/run1\/checkout$/m);
      expect(sh(c.dir, 'branch', '--list', 'flowbench/old').trim()).toMatch(/flowbench\/old$/);
    } finally {
      await b.close();
    }
  });
});
