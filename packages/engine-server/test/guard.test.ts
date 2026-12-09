import { EffectResult, STDERR_MAX, type EffectInput, type Progress, type RunPlace } from '@flowbench/contracts';
import { CheckoutOffBranch, RunFilesOnBranch, type WorkerCtx, type Workers } from '@flowbench/engine';
import { describe, expect, it } from 'vitest';
import { CallSecrets, DeadlineError, guarded, type SecretSource } from '../src/index.js';

const pinned: { harness: string; place: RunPlace } = { harness: `sha256:${'0'.repeat(64)}`, place: { repo: 'demo', base: 'a'.repeat(40), branch: 'b' } };

function ctx(id = 'e1'): WorkerCtx & { reports: Progress[]; asked: unknown[] } {
  const reports: Progress[] = [];
  const asked: unknown[] = [];
  return {
    runId: 'r1',
    id,
    pinned,
    signal: new AbortController().signal,
    progress: (p) => reports.push(p),
    permission: (p) => {
      asked.push(p);
      return Promise.resolve('allow');
    },
    onMessage: () => undefined,
    reports,
    asked,
  };
}

const turn = (secrets?: Array<{ param: string; secret: string }>): EffectInput => ({ kind: 'turn', inst: 'main:a', agent: 'a', step: 'a', fresh: true, prompt: 'Use {param:token}.', outputs: [], ...(secrets !== undefined ? { secrets } : {}) });
const source = (values: Record<string, string>): SecretSource => ({ read: (n) => (n in values ? Promise.resolve(values[n] ?? '') : Promise.reject(new Error(`no secret ${n}`))) });

/** What a careless worker may reject with: not an Error. */
const justWords: unknown = 'just words';

describe('what the engine puts around every worker (ES17, ES18)', () => {
  it('gives a turn its secrets by param for its call only, and no value reaches a report, a question or the answer', async () => {
    const calls = new CallSecrets();
    let seen: ReadonlyMap<string, string> | undefined;
    const inner: Workers = {
      async perform(_e, c) {
        seen = calls.of(c.id);
        c.progress({ kind: 'text', text: 'the token is s3cr3t-value' });
        await c.permission({ title: 'Run curl -H s3cr3t-value', options: [{ id: 'ok', label: 'Allow' }] });
        return { kind: 'turn', stopReason: 'end_turn', last: 'used s3cr3t-value', hashes: {}, stderr: 'auth failed for s3cr3t-value' };
      },
    };
    const g = guarded(inner, { turnDeadlineMs: 10_000, effectDeadlineMs: 10_000, secrets: source({ TRACKER: 's3cr3t-value' }), calls });
    const c = ctx();
    const r = await g.perform(turn([{ param: 'token', secret: 'TRACKER' }]), c);
    expect(seen).toEqual(new Map([['token', 's3cr3t-value']]));
    expect(c.reports).toEqual([{ kind: 'text', text: 'the token is [secret TRACKER]' }]);
    expect(c.asked).toEqual([{ title: 'Run curl -H [secret TRACKER]', options: [{ id: 'ok', label: 'Allow' }] }]);
    // the agent's stderr is kept as the log keeps everything a worker reports: secrets redacted (ADR-0051)
    expect(r).toMatchObject({ last: 'used [secret TRACKER]', stderr: 'auth failed for [secret TRACKER]' });
    expect(calls.size).toBe(0);
    expect(calls.of('e1').size).toBe(0);
  });

  it('a short secret whose mark grows the stderr past its bound: the end is kept within the bound, in whole lines', async () => {
    const said = 'ab\n'.repeat(Math.floor(STDERR_MAX / 3));
    const inner: Workers = { perform: () => Promise.resolve({ kind: 'turn', stopReason: 'end_turn', last: '', hashes: {}, stderr: said }) };
    const g = guarded(inner, { turnDeadlineMs: 10_000, effectDeadlineMs: 10_000, secrets: source({ TRACKER: 'ab' }), calls: new CallSecrets() });
    const r = await g.perform(turn([{ param: 'token', secret: 'TRACKER' }]), ctx());
    const lines = r.kind === 'turn' ? (r.stderr ?? '').split('\n') : [];
    expect(EffectResult.safeParse(r).success).toBe(true);
    expect(lines.join('\n').length).toBeLessThanOrEqual(STDERR_MAX);
    expect(lines[0]).toBe('…');
    expect(new Set(lines.slice(1, -1))).toEqual(new Set(['[secret TRACKER]']));
  });

  it('a secret it cannot read fails the effect, naming the secret, before the worker starts', async () => {
    let started = false;
    const g = guarded({ perform: () => ((started = true), Promise.resolve({ kind: 'commit' })) }, { turnDeadlineMs: 10_000, effectDeadlineMs: 10_000, secrets: source({}), calls: new CallSecrets() });
    await expect(g.perform(turn([{ param: 'token', secret: 'GONE' }]), ctx())).rejects.toThrow('no secret GONE');
    expect(started).toBe(false);
  });

  it('a worker that fails with a secret in its words fails with the value hidden', async () => {
    const g = guarded({ perform: () => Promise.reject(new Error('auth failed for s3cr3t')) }, { turnDeadlineMs: 10_000, effectDeadlineMs: 10_000, secrets: source({ T: 's3cr3t' }), calls: new CallSecrets() });
    await expect(g.perform(turn([{ param: 'token', secret: 'T' }]), ctx())).rejects.toThrow('auth failed for [secret T]');
    const plain = guarded({ perform: () => Promise.resolve().then((): never => {
                  throw justWords;
                }) }, { turnDeadlineMs: 10_000, effectDeadlineMs: 10_000, secrets: source({}), calls: new CallSecrets() });
    await expect(plain.perform({ kind: 'commit', message: 'm' }, ctx())).rejects.toThrow('just words');
  });

  it('run files on a branch stop the effect as they are, so the step halts naming them (ADR-0049 amendment 2)', async () => {
    const tracked = { branch: 'flowbench/r1', commit: 'a'.repeat(40), paths: ['.work/engine/fb.sh'] };
    const g = guarded({ perform: () => Promise.reject(new RunFilesOnBranch(tracked)) }, { turnDeadlineMs: 10_000, effectDeadlineMs: 10_000, secrets: source({}), calls: new CallSecrets() });
    await expect(g.perform({ kind: 'integrate', inst: 'main:a', branches: ['b'] }, ctx())).rejects.toMatchObject({ tracked });
  });

  it('a checkout off its branch stops the effect as it is, so the step halts naming both branches (ADR-0049 amendment 3)', async () => {
    const offBranch = { expected: 'flowbench/r1', on: 'tests/x', commits: 2 };
    const g = guarded({ perform: () => Promise.reject(new CheckoutOffBranch(offBranch)) }, { turnDeadlineMs: 10_000, effectDeadlineMs: 10_000, secrets: source({}), calls: new CallSecrets() });
    await expect(g.perform({ kind: 'integrate', inst: 'main:a', branches: ['b'] }, ctx())).rejects.toMatchObject({ offBranch, message: 'The run checkout is on tests/x, not on the run branch flowbench/r1. tests/x holds 2 commits flowbench/r1 does not; it is left as it is.' });
  });

  it('stops a worker that does not answer by its deadline, and fails the effect naming it, whether or not the worker listens', async () => {
    let stoppedSeen = false;
    const deaf: Workers = { perform: () => new Promise<EffectResult>(() => undefined) };
    const listening: Workers = {
      perform: (_e, c) =>
        new Promise<EffectResult>((_r, reject) => {
          c.signal.addEventListener('abort', () => {
            stoppedSeen = true;
            reject(new Error('Stopped.'));
          });
        }),
    };
    const o = { turnDeadlineMs: 5, effectDeadlineMs: 60_000, secrets: source({}), calls: new CallSecrets() };
    await expect(guarded(deaf, o).perform(turn(), ctx())).rejects.toThrow(new DeadlineError('agent turn', 5).message);
    await expect(guarded(listening, o).perform(turn(), ctx())).rejects.toThrow(/did not answer within/);
    expect(stoppedSeen).toBe(true);
    const e = { ...o, turnDeadlineMs: 60_000, effectDeadlineMs: 2 };
    await expect(guarded(deaf, e).perform({ kind: 'commit', message: 'm' }, ctx())).rejects.toThrow('The commit step did not answer within 0.002 s, so it was stopped.');
    expect(new DeadlineError('x', 7_200_000).message).toContain('2 h');
    expect(new DeadlineError('x', 120_000).message).toContain('2 min');
  });
});
