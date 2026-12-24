/**
 * The harness of a run, laid down on its own branch (ADR-0048, ADR-0056): the Gateway reads the
 * base through a real engine, asks a real Compiler (as the composition root passes it in-process)
 * and hands the engine the changes. The person's repository keeps its branches, index and tree.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openCompiler } from '@flowbench/compiler';
import { fail, ok, type RequestEnvelope, type Result, type RunPlanContract, type WorkflowDocument } from '@flowbench/contracts';
import { KIT } from '@flowbench/kit';
import { describe, expect, it } from 'vitest';
import { installBranch, overlay, type CompilerPort, type RunnableVersion } from '../src/index.js';
import { TableRegistry, V1, clone, folderOf, newKey, world, type World } from './support.js';

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

const opened = openCompiler({ nodeVersion: process.versions.node, env: {}, kit: KIT, onError: () => undefined, version: '0.1.0' });
if (!opened.ok) throw new Error(opened.error.message);
const real = opened.value;
const AT = '2026-12-02T10:00:00.000Z';
/** The Compiler as the composition root hands it to the Gateway. */
const compiler: CompilerPort = { handle: (r) => real.handle(r) };

const mini = JSON.parse(readFileSync(fileURLToPath(new URL('../../../examples/dogfood/mini.workflow.json', import.meta.url)), 'utf8')) as WorkflowDocument & { harness: { name: string } };
const other = { ...mini, harness: { ...mini.harness, name: 'other-mini' } } as WorkflowDocument;

/** Each published version's build, by its pin, as the Registry keeps it (ADR-0058). */
const builds = new Map<string, unknown>();

/** A version as the Registry publishes it: compiled by the same Compiler, its build kept. */
function published(project: string, doc: WorkflowDocument): RunnableVersion {
  const r = real.handle({ id: `c-${project}`, type: 'plan.compile', v: 1, at: AT, by: { client: 'test' }, body: { doc } });
  if (!r.ok) throw new Error(r.error.message);
  const c = r.value as { runnable: true; source: string; harness: string; root: string; plan: RunPlanContract; build: unknown };
  builds.set(c.harness, c.build);
  return { project, version: 1, hash: c.source, harness: c.harness, root: c.root, plan: c.plan };
}

/** A Registry stand-in that also answers `version.get` with each version's document. */
function registryOf(docs: Record<string, WorkflowDocument>, extra: RunnableVersion[] = []): TableRegistry {
  const reg = new TableRegistry([...Object.entries(docs).filter(([p]) => !extra.some((x) => x.project === p)).map(([p, d]) => published(p, d)), ...extra]);
  reg.answer = (r: RequestEnvelope): Result<unknown> => {
    const b = r.body as { project: string; version: number };
    const doc = docs[b.project];
    const v = reg.table.find((x) => x.project === b.project);
    if (r.type === 'version.build' && v !== undefined) {
      const build = builds.get(v.harness);
      return build === undefined ? fail('not_found', `No build of ${b.project}.`) : ok({ project: b.project, version: b.version, harness: v.harness, build });
    }
    if (r.type !== 'version.get' || doc === undefined) return fail('not_found', `No version ${String(b.version)} of ${b.project}.`);
    return ok({ project: b.project, version: b.version, hash: v?.hash ?? `sha256:${'2'.repeat(64)}`, note: '', publishedAt: AT, by: 'assaf', runnable: true, compiler: 'test', doc, problems: [] });
  };
  return reg;
}

/** The person's repository as they see it: every ref but the run mirrors, the index and the tree. */
const look = (dir: string): { refs: string; status: string; head: string } => ({
  refs: git(dir, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter((l) => !l.startsWith('refs/heads/flowbench/')).join('\n'),
  status: git(dir, 'status', '--porcelain=v1', '--untracked-files=all'),
  head: git(dir, 'symbolic-ref', 'HEAD'),
});

interface Preflight {
  ok: boolean;
  commit?: string;
  problems: string[];
  dress?: { harness: { name: string }; replaced?: { name: string }; files: Array<{ path: string; action: string }>; conflicts: Array<{ path: string; reason: string }>; blockers: string[] };
}

function started(w: World, runId: string): { place: { base: string }; dress?: { hash: string; effects: number } } {
  const run = w.engine.host.get(runId);
  if (run === undefined) throw new Error(`run ${runId} is not open`);
  const ev = run.events.find((e) => e.type === 'RunStarted');
  return ev as unknown as { place: { base: string }; dress?: { hash: string; effects: number } };
}

describe('the dress of a run (ADR-0056, GW19)', () => {
  it('preflight plans it from the base through the engine and writes nothing; the start lays it over the run checkout, out of every history, and mirrors the branch', async () => {
    const repo = clone();
    writeFileSync(join(repo.dir, 'mine.txt'), 'not committed\n');
    const w = await world({ hold: true, repo, compiler, registry: registryOf({ p1: mini }) });
    try {
      const s = await w.signIn('assaf');
      const before = look(repo.dir);
      const pre = await w.call('/v1/runs/preflight', { method: 'POST', session: s, body: { project: 'p1', version: 1, repo: 'demo', at: 'main' } });
      expect(pre.status, JSON.stringify(pre.body)).toBe(200);
      const p = pre.body as Preflight;
      expect(p).toMatchObject({ ok: true, commit: repo.base, problems: [] });
      expect(p.dress?.harness.name).toBe('mini');
      expect(p.dress?.files.length).toBeGreaterThan(0);
      expect(look(repo.dir)).toEqual(before);

      const branch = `flowbench/${newKey()}`;
      const r = await w.call('/v1/runs', { method: 'POST', session: s, key: newKey(), body: { project: 'p1', version: 1, place: { repo: 'demo', base: repo.base, branch }, inputs: { request: 'tea' } } });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const ran = started(w, (r.body as { runId: string }).runId);
      expect(ran.dress?.hash).toMatch(/^sha256:[0-9a-f]{64}$/);
      // the run branch is the base: the harness is in the run's checkout only, where git does not see it
      expect(git(repo.dir, 'rev-parse', branch)).toBe(repo.base);
      const checkout = join(await folderOf(w, s, (r.body as { runId: string }).runId), 'checkout');
      expect(readFileSync(join(checkout, '.flowbench', 'lock.json'), 'utf8')).toContain('"mini"');
      expect(git(checkout, 'status', '--porcelain', '--untracked-files=all').split('\n').filter((l) => l !== '' && !l.includes('.work/'))).toEqual([]);
      expect(look(repo.dir)).toEqual(before);
      expect(readFileSync(join(repo.dir, 'mine.txt'), 'utf8')).toBe('not committed\n');

    } finally {
      await w.close();
    }
  });

  it('a version published with a tool server an agent uses passes the Check with its bindings and settings: one pinned hash (QA P13-5)', async () => {
    const tracked = structuredClone(mini) as WorkflowDocument & { library: { agents: Array<{ plugins?: string[] }>; plugins?: unknown[] } };
    tracked.library.plugins = [{ name: 'mock-tracker', description: 'A tracker for tests', provides: ['tracker'], servers: [{ name: 'tracker', transport: 'stdio', command: 'node', args: ['tracker.mjs'] }] }];
    (tracked.library.agents[0] ?? { plugins: [] }).plugins = ['mock-tracker'];
    const repo = clone();
    const w = await world({ repo, compiler, registry: registryOf({ p1: tracked }) });
    try {
      const s = await w.signIn('assaf');
      const body = { project: 'p1', version: 1, repo: 'demo', at: 'main', bindings: [{ capability: 'tracker', servers: ['tracker'] }], dress: { set: { test_command: 'npm run gate' } } };
      const pre = await w.call('/v1/runs/preflight', { method: 'POST', session: s, body });
      expect(pre.status, JSON.stringify(pre.body)).toBe(200);
      const p = pre.body as Preflight;
      expect(p.problems.filter((x) => x.includes('pinned'))).toEqual([]);
      expect(p.dress?.harness.name).toBe('mini');
      expect(p.dress?.files.map((f) => f.path).filter((x) => x.endsWith('.mcp.json'))).toEqual([]);
    } finally {
      await w.close();
    }
  });

  it('a file of the person’s in the harness’s place refuses the start naming it, unless they run on the harness’s version; theirs stays on their branch', async () => {
    const repo = clone();
    const w = await world({ hold: true, repo, compiler, registry: registryOf({ p1: mini }) });
    try {
      const s = await w.signIn('assaf');
      const first = (await w.call('/v1/runs/preflight', { method: 'POST', session: s, body: { project: 'p1', version: 1, repo: 'demo', at: 'main' } })).body as Preflight;
      const owned = first.dress?.files.find((f) => f.action === 'create' && !f.path.startsWith('.flowbench/'))?.path ?? '';
      expect(owned).not.toBe('');
      mkdirSync(dirname(join(repo.dir, owned)), { recursive: true });
      writeFileSync(join(repo.dir, owned), 'theirs\n');
      git(repo.dir, 'add', owned);
      git(repo.dir, 'commit', '-qm', 'theirs');
      const base = git(repo.dir, 'rev-parse', 'main');

      const p = (await w.call('/v1/runs/preflight', { method: 'POST', session: s, body: { project: 'p1', version: 1, repo: 'demo', at: base } })).body as Preflight;
      expect(p.ok).toBe(false);
      expect(p.dress?.conflicts.map((c) => c.path)).toEqual([owned]);
      const refused = await w.call('/v1/runs', { method: 'POST', session: s, key: newKey(), body: { project: 'p1', version: 1, place: { repo: 'demo', base, branch: 'flowbench/no' } } });
      expect(refused.status).toBe(422);
      expect(refused.body).toMatchObject({ code: 'refused', message: expect.stringContaining(`1 file of yours is where the workflow puts its own: ${owned}`) as string });
      expect(git(repo.dir, 'branch', '--list', 'flowbench/no')).toBe('');

      // a file the harness merges into that is not what it says it is stops the dress, whatever the person chose
      writeFileSync(join(repo.dir, '.claude/settings.json'), 'not json\n');
      git(repo.dir, 'add', '-A');
      git(repo.dir, 'commit', '-qm', 'broken settings');
      const blocked = await w.call('/v1/runs', { method: 'POST', session: s, key: newKey(), body: { project: 'p1', version: 1, place: { repo: 'demo', base: git(repo.dir, 'rev-parse', 'main'), branch: 'flowbench/no' }, dress: { replace: true } } });
      expect(blocked.body).toMatchObject({ code: 'refused', message: expect.stringContaining('The harness cannot be laid down on this base: .claude/settings.json is not valid JSON') as string });

      const r = await w.call('/v1/runs', { method: 'POST', session: s, key: newKey(), body: { project: 'p1', version: 1, place: { repo: 'demo', base, branch: 'flowbench/yes' }, dress: { replace: true, set: { note: 'x' } } } });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      // the run works on the harness's version; theirs stays in every history, the run branch's too
      expect(readFileSync(join(await folderOf(w, s, (r.body as { runId: string }).runId), 'checkout', owned), 'utf8')).not.toBe('theirs\n');
      expect(git(repo.dir, 'show', `flowbench/yes:${owned}`)).toBe('theirs');
      expect(git(repo.dir, 'show', `main:${owned}`)).toBe('theirs');
    } finally {
      await w.close();
    }
  });

  it('another harness on the base is taken off in the same overlay, and named', async () => {
    const repo = clone();
    // the base holds mini's harness, committed by hand (an install of it)
    const empty = { locks: [], files: {}, base: [], git: { isRepo: true, dirtyPaths: [] } };
    const v = published('p1', mini);
    const installed = real.handle({ id: 'i', type: 'dress.plan', v: 1, at: AT, by: { client: 'test' }, body: { doc: mini, harness: v.harness, repo: empty, options: {} } });
    if (!installed.ok) throw new Error(installed.error.message);
    for (const e of (installed.value as { effects: Array<{ op: string; path: string; content?: string }> }).effects) {
      const at = join(repo.dir, e.path);
      if (e.op === 'write') {
        mkdirSync(dirname(at), { recursive: true });
        writeFileSync(at, e.content ?? '');
      } else rmSync(at, { recursive: true, force: true });
    }
    git(repo.dir, 'add', '-A');
    git(repo.dir, 'commit', '-qm', 'install mini');
    let port: CompilerPort = compiler;
    const w = await world({ hold: true, repo, compiler: { handle: (r) => port.handle(r) }, registry: registryOf({ p1: mini, p2: other }) });
    try {
      const s = await w.signIn('assaf');
      const p = (await w.call('/v1/runs/preflight', { method: 'POST', session: s, body: { project: 'p2', version: 1, repo: 'demo', at: 'main' } })).body as Preflight;
      expect(p, JSON.stringify(p)).toMatchObject({ ok: true, dress: { harness: { name: 'other-mini' }, replaced: { name: 'mini' } } });
      expect(p.dress?.files.some((f) => f.action === 'delete')).toBe(true);
      const base = git(repo.dir, 'rev-parse', 'main');
      const r2 = await w.call('/v1/runs', { method: 'POST', session: s, key: newKey(), body: { project: 'p2', version: 1, place: { repo: 'demo', base, branch: 'flowbench/two' } } });
      expect(r2.status, JSON.stringify(r2.body)).toBe(200);
      const lock = readFileSync(join(await folderOf(w, s, (r2.body as { runId: string }).runId), 'checkout', '.flowbench', 'lock.json'), 'utf8');
      expect(lock).toContain('"other-mini"');
      expect(lock).not.toContain('"name": "mini"');
      expect(git(repo.dir, 'rev-parse', 'flowbench/two')).toBe(base);

      // each answer the Gateway relies on, when the Compiler gives another one
      const pre = async (): Promise<{ status: number; body: unknown }> => w.call('/v1/runs/preflight', { method: 'POST', session: s, body: { project: 'p2', version: 1, repo: 'demo', at: 'main' } });
      const NOT = { runnable: false, compiler: 'test', problems: [{ rule: 'X1', level: 'error', message: 'Broken here.' }] };
      const when = (type: string, n: number, answer: (real: Result<unknown>) => Result<unknown>): void => {
        let seen = 0;
        port = { handle: (r) => {
          const got = compiler.handle(r) as Result<unknown>;
          return r.type === type && (seen += 1) === n ? answer(got) : got;
        } };
      };
      when('undress.plan', 1, () => fail('unavailable', 'No undress today.'));
      expect(await pre()).toMatchObject({ status: 503, body: { message: 'No undress today.' } });
      when('undress.plan', 1, (r) => (r.ok ? ok({ ...(r.value as object), blockers: ['The lock is not ours.'] }) : r));
      expect((await pre()).body).toMatchObject({ ok: false, dress: { blockers: [expect.stringContaining('') as string] } });
      when('dress.plan', 2, () => fail('unavailable', 'Second plan failed.'));
      expect(await pre()).toMatchObject({ status: 503, body: { message: 'Second plan failed.' } });
      when('dress.plan', 2, () => ok(NOT));
      expect(((await pre()).body as Preflight).problems.join(' ')).toContain('Broken here.');
      when('dress.plan', 1, () => ok(NOT));
      expect(((await pre()).body as Preflight).problems.join(' ')).toContain('Broken here.');
      when('dress.reads', 2, () => fail('unavailable', 'No reads.'));
      expect(await pre()).toMatchObject({ status: 503, body: { message: 'No reads.' } });
      // many conflicts: three are named, and how many more
      when('dress.plan', 2, (r) => {
        if (!r.ok) return r;
        const v = r.value as { steps: unknown[] };
        const steps = ['a.md', 'b.md', 'c.md', 'd.md', 'e.md'].map((path) => ({ path, action: 'conflict', policy: 'managed', reason: 'Yours.' }));
        return ok({ ...v, steps: [...v.steps, ...steps] });
      });
      const many = await w.call('/v1/runs', { method: 'POST', session: s, key: newKey(), body: { project: 'p2', version: 1, place: { repo: 'demo', base, branch: 'flowbench/three' } } });
      expect(many.body).toMatchObject({ code: 'refused', message: expect.stringContaining('5 files of yours are where the workflow puts its own: a.md, b.md, c.md and 2 more.') as string });
    } finally {
      await w.close();
    }
  });

  it('says what stops a start: a workflow that cannot start alone, a branch the repository lacks, a version with no build kept, a Compiler that fails, will not build it or breaks its contract', async () => {
    const broken = { ...mini, workflows: [] } as unknown as WorkflowDocument;
    let port: CompilerPort = compiler;
    const w = await world({ compiler: { handle: (r) => port.handle(r) }, registry: registryOf({ p1: mini, p3: broken }, [{ ...V1, project: 'p3' }]) });
    try {
      const s = await w.signIn('assaf');
      const pre = (body: Record<string, unknown>): Promise<{ status: number; body: unknown }> => w.call('/v1/runs/preflight', { method: 'POST', session: s, body: { project: 'p1', version: 1, repo: 'demo', at: 'main', ...body } });
      expect((await pre({ workflow: 'nope' })).status).toBe(400);
      const lacking = (await pre({ at: 'no-such-branch' })).body as Preflight;
      expect(lacking.ok).toBe(false);
      expect(lacking.problems.join(' ')).toContain('no-such-branch');
      // ADR-0058: a run dresses the version's build, never its document compiled again; with no build kept, it does not start
      const noBuild = (await pre({ project: 'p3' })).body as Preflight;
      expect(noBuild.ok).toBe(false);
      expect(noBuild.problems.join(' ')).toContain('No build of p3');
      const started = await w.call('/v1/runs', { method: 'POST', session: s, key: newKey(), body: { project: 'p3', version: 1, place: { repo: 'demo', base: w.base, branch: 'flowbench/p3' } } });
      expect(started.status).toBe(404);
      port = { handle: () => ok({ runnable: false, compiler: 'test', problems: [{ rule: 'F1', level: 'error', message: 'Block Plan has no agent.' }] }) };
      const notCompiled = (await pre({})).body as Preflight;
      expect(notCompiled.ok).toBe(false);
      expect(notCompiled.problems.join(' ')).toContain('does not compile with this Compiler');
      port = { handle: () => fail('unavailable', 'The Compiler is down.') };
      expect(await pre({})).toMatchObject({ status: 503, body: { message: 'The Compiler is down.' } });
      port = { handle: () => ok({ nonsense: true }) };
      expect(await pre({})).toMatchObject({ status: 503, body: { message: expect.stringContaining('"dress.reads" with something compiler/1.0 does not allow') as string } });
      // a Registry that has no document for the version
      expect((await pre({ project: 'p1', version: 2 })).status).toBe(404);
    } finally {
      await w.close();
    }
  });

  it('without a Compiler, preflight gives the engine’s admission alone and a start lays nothing down', async () => {
    const w = await world({ hold: true });
    try {
      const s = await w.signIn('assaf');
      const p = await w.call('/v1/runs/preflight', { method: 'POST', session: s, body: { project: 'p1', version: 1, repo: 'demo', at: 'main', bindings: [{ capability: 'tracker', servers: ['nowhere'] }] } });
      expect(p.status).toBe(200);
      expect(p.body).toMatchObject({ ok: false, problems: [expect.stringContaining('nowhere') as string] });
      expect((p.body as Preflight).dress).toBeUndefined();
      expect((await w.call('/v1/runs/preflight', { method: 'GET', session: s })).status).toBe(405);
      expect((await w.call('/v1/runs/preflight', { method: 'POST', session: s, body: { project: 'p1' } })).status).toBe(400);
    } finally {
      await w.close();
    }
  });
});

describe('Install harness (GW20)', () => {
  const ME = { name: 'Dana', email: 'dana@example.invalid' };

  it('installs the installable harness as one commit on its own branch; again is nothing; the person’s repository moves no other ref', async () => {
    const repo = clone();
    writeFileSync(join(repo.dir, 'mine.txt'), 'not committed\n');
    const w = await world({ hold: true, repo, compiler, registry: registryOf({ p1: mini }) });
    try {
      const s = await w.signIn('assaf');
      const before = look(repo.dir);
      const branch = installBranch('p1', mini.root, 1);
      const a = await w.call('/v1/installs', { method: 'POST', session: s, body: { project: 'p1', version: 1, repo: 'demo', at: 'main', author: ME } });
      expect(a.status, JSON.stringify(a.body)).toBe(200);
      expect(a.body).toMatchObject({ ok: true, branch, made: true, conflicts: [], blockers: [] });
      const commit = (a.body as { commit: string }).commit;
      expect(git(repo.dir, 'rev-parse', branch)).toBe(commit);
      expect(git(repo.dir, 'log', '-1', '--format=%an|%cn|%P', branch)).toBe(`Dana|FlowBench|${repo.base}`);
      // the installable form, not the pin's
      const pin = published('p1', mini).harness;
      expect(`sha256:${(a.body as { harness: { hash: string } }).harness.hash}`).not.toBe(pin);
      expect(look(repo.dir)).toEqual(before);

      const again = await w.call('/v1/installs', { method: 'POST', session: s, body: { project: 'p1', version: 1, repo: 'demo', at: 'main', author: ME } });
      expect(again.body).toMatchObject({ ok: true, branch, commit, made: false });
      expect((await w.call('/v1/installs', { method: 'GET', session: s })).status).toBe(405);
      expect((await w.call('/v1/installs', { method: 'POST', session: s, body: { project: 'p1' } })).status).toBe(400);
    } finally {
      await w.close();
    }
  });

  it('with the suggested way of working asked for, carries its skill, a forward commit on the same branch (ADR-0068)', async () => {
    const repo = clone();
    const w = await world({ hold: true, repo, compiler, registry: registryOf({ p1: mini }) });
    try {
      const s = await w.signIn('assaf');
      const branch = installBranch('p1', mini.root, 1);
      const plain = await w.call('/v1/installs', { method: 'POST', session: s, body: { project: 'p1', version: 1, repo: 'demo', at: 'main', author: ME } });
      expect((plain.body as { files: Array<{ path: string }> }).files.map((f) => f.path)).not.toContain('.claude/skills/way-of-working/SKILL.md');
      const way = await w.call('/v1/installs', { method: 'POST', session: s, body: { project: 'p1', version: 1, repo: 'demo', at: 'main', author: ME, wayOfWorking: 'skill' } });
      expect(way.body).toMatchObject({ ok: true, branch, made: true });
      expect((way.body as { files: Array<{ path: string }> }).files.map((f) => f.path)).toContain('.claude/skills/way-of-working/SKILL.md');
      expect((await w.call('/v1/installs', { method: 'POST', session: s, body: { project: 'p1', version: 1, repo: 'demo', at: 'main', wayOfWorking: 'always' } })).status).toBe(400);
    } finally {
      await w.close();
    }
  });

  it('a file of the person’s in the harness’s place stops it, naming it, and nothing is written', async () => {
    const repo = clone();
    const w = await world({ hold: true, repo, compiler, registry: registryOf({ p1: mini }) });
    try {
      const s = await w.signIn('assaf');
      const first = (await w.call('/v1/runs/preflight', { method: 'POST', session: s, body: { project: 'p1', version: 1, repo: 'demo', at: 'main' } })).body as Preflight;
      const owned = first.dress?.files.find((f) => f.action === 'create' && !f.path.startsWith('.flowbench/'))?.path ?? '';
      mkdirSync(dirname(join(repo.dir, owned)), { recursive: true });
      writeFileSync(join(repo.dir, owned), 'theirs\n');
      git(repo.dir, 'add', owned);
      git(repo.dir, 'commit', '-qm', 'theirs');
      const a = await w.call('/v1/installs', { method: 'POST', session: s, body: { project: 'p1', version: 1, repo: 'demo', at: 'main', author: ME } });
      expect(a.body).toMatchObject({ ok: false, conflicts: [{ path: owned }] });
      expect((a.body as { commit?: string }).commit).toBeUndefined();
      expect(git(repo.dir, 'branch', '--list', 'flowbench/*')).toBe('');
    } finally {
      await w.close();
    }
  });

  it('says what stops it: no Compiler, a version that is not published, a repository the engine does not have', async () => {
    const none = await world({ hold: true });
    try {
      const s = await none.signIn('assaf');
      expect((await none.call('/v1/installs', { method: 'POST', session: s, body: { project: 'p1', version: 1, repo: 'demo', at: 'main' } })).body).toMatchObject({ code: 'unavailable', message: expect.stringContaining('no Compiler') as string });
    } finally {
      await none.close();
    }
    const repo = clone();
    const w = await world({ hold: true, repo, compiler, registry: registryOf({ p1: mini }) });
    try {
      const s = await w.signIn('assaf');
      expect((await w.call('/v1/installs', { method: 'POST', session: s, body: { project: 'p9', version: 1, repo: 'demo', at: 'main' } })).status).toBeGreaterThanOrEqual(400);
      expect((await w.call('/v1/installs', { method: 'POST', session: s, body: { project: 'p1', version: 1, repo: 'elsewhere', at: 'main' } })).status).toBeGreaterThanOrEqual(400);
    } finally {
      await w.close();
    }
  });

  it('names the branch by ids, one git-safe segment each', () => {
    expect(installBranch('p1', 'mini', 3)).toBe('flowbench/install-p1-mini-v3');
    expect(installBranch('my proj', 'a/b', 2)).toBe('flowbench/install-my-proj-a-b-v2');
  });
});

describe('overlay: the repository as an undress leaves it, in memory', () => {
  it('writes, removes files and folders from files, locks and base copies', () => {
    const snap = {
      locks: [{ path: '.flowbench/lock.json' as const, text: 'old' }],
      files: { 'a.md': 'a', 'd/x.md': 'x', 'd/y/z.md': 'z', 'keep.md': 'k' },
      base: [{ dir: '.flowbench/base/' as const, path: 'a.md', text: 'a' }, { dir: '.flowbench/base/' as const, path: 'd/q.md', text: 'q' }],
      git: { isRepo: true, dirtyPaths: [] },
    };
    const after = overlay(snap, [
      { op: 'write', path: '.flowbench/lock.json', content: 'new', mode: 'plain' },
      { op: 'write', path: 'b.md', content: 'b', mode: 'keep' },
      { op: 'remove', path: 'a.md' },
      { op: 'removeTree', path: 'd' },
      { op: 'remove', path: '.flowbench/base/a.md' },
    ]);
    expect(after.files).toEqual({ 'keep.md': 'k', 'b.md': 'b' });
    expect(after.locks).toEqual([{ path: '.flowbench/lock.json', text: 'new' }]);
    expect(after.base).toEqual([{ dir: '.flowbench/base/', path: 'd/q.md', text: 'q' }]);
    expect(overlay(snap as never, [{ op: 'remove', path: '.flowbench/lock.json' }, { op: 'removeTree', path: '.flowbench/base' }])).toMatchObject({ locks: [], base: [] });
  });
});

describe("what a run's agents act as, before it starts (ADR-0047 amendment 1)", () => {
  /** The version with its agent steps given a server limited to the run's repository. */
  function scoped(): RunnableVersion {
    const v = published('p4', mini);
    const github = { transport: 'stdio' as const, command: 'github-mcp-server', args: ['stdio', '--repository', '${FLOWBENCH_REPOSITORY}'], env: { GITHUB_PERSONAL_ACCESS_TOKEN: '${GITHUB_TOKEN}' } };
    const give = (x: unknown): unknown => {
      if (Array.isArray(x)) return x.map(give);
      if (typeof x !== 'object' || x === null) return x;
      const o = Object.fromEntries(Object.entries(x).map(([k, val]) => [k, give(val)]));
      return o['kind'] === 'agent' ? { ...o, servers: ['github'] } : o;
    };
    const plan = { ...(give(v.plan) as RunPlanContract), servers: { github } };
    return { ...v, plan };
  }

  it("preflight passes on every credential the engine read and the run's repository", async () => {
    const repo = clone();
    git(repo.dir, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git');
    const w = await world({ hold: true, repo, compiler, registry: registryOf({ p4: mini }, [scoped()]) });
    try {
      const s = await w.signIn('assaf');
      const pre = await w.call('/v1/runs/preflight', { method: 'POST', session: s, body: { project: 'p4', version: 1, repo: 'demo', at: 'main' } });
      expect(pre.status, JSON.stringify(pre.body)).toBe(200);
      expect(pre.body).toMatchObject({ repository: 'acme/shop', credentials: [{ server: 'github', secrets: [{ name: 'GITHUB_TOKEN' }], limitedTo: 'acme/shop' }] });
      // ADR-0048 amendment 5: where the run can push, as the engine read it
      expect(pre.body).toMatchObject({ push: { origin: 'https://github.com/acme/shop.git', host: 'https://github.com' } });
    } finally {
      await w.close();
    }
  });

  it('a start carries the push grant by name to the engine, which judges it (ADR-0048 amendment 5)', async () => {
    const repo = clone();
    git(repo.dir, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git');
    const w = await world({ hold: true, repo, compiler, registry: registryOf({ p1: mini }) });
    try {
      const s = await w.signIn('assaf');
      const r = await w.call('/v1/runs', { method: 'POST', session: s, key: newKey(), body: { project: 'p1', version: 1, place: { repo: 'demo', base: repo.base, branch: 'flowbench/push' }, inputs: { request: 'tea' }, push: { secret: 'NO_SUCH_TOKEN' } } });
      expect(r.body).toMatchObject({ code: 'refused', message: expect.stringContaining('This machine has no value for NO_SUCH_TOKEN') as string });
      const bad = await w.call('/v1/runs', { method: 'POST', session: s, key: newKey(), body: { project: 'p1', version: 1, place: { repo: 'demo', base: repo.base, branch: 'flowbench/push' }, push: { secret: 'not a name' } } });
      expect(bad.status).toBe(400);
    } finally {
      await w.close();
    }
  });

  it('preflight gives back the plugin picked for each need and each setting given at the project\'s last start on that repository (P17-1)', async () => {
    const repo = clone();
    const w = await world({ hold: true, repo, compiler, registry: registryOf({ p4: mini }, [published('p4', mini)]), picks: [{ project: 'p4', repo: 'demo', picks: [{ capability: 'tracker', plugin: 'atlassian' }], values: [{ name: 'test_command', value: 'npm run gate' }] }, { project: 'p9', repo: 'demo', picks: [{ capability: 'tracker', plugin: 'linear' }] }] });
    try {
      const s = await w.signIn('assaf');
      const pre = await w.call('/v1/runs/preflight', { method: 'POST', session: s, body: { project: 'p4', version: 1, repo: 'demo', at: 'main' } });
      expect(pre.status, JSON.stringify(pre.body)).toBe(200);
      expect((pre.body as { picks?: unknown }).picks).toEqual([{ capability: 'tracker', plugin: 'atlassian' }]);
      expect((pre.body as { values?: unknown }).values).toEqual([{ name: 'test_command', value: 'npm run gate' }]);
    } finally {
      await w.close();
    }
  });
});
