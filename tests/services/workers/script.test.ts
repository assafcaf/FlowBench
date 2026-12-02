/**
 * The script worker (services doc, engine service: "runs a script or check with its own time limit;
 * Stop kills it"; reports `ScriptExited {code, report}`). It does the `script` and `check` effects
 * of contracts/engine.ts.
 *
 * Where the behaviour comes from, line by line, so nothing here is a guess:
 *   - a script is named, never a free command, and the name is a file under `.flowbench/scripts/`
 *     in the run checkout (docs/fb-sh-contract.md, 2-2: "script-name must be a script listed in
 *     manifest.json (file under .flowbench/scripts/); anything else → usage error");
 *   - the script runs in its own process group, and a time limit kills the whole group
 *     (fb-sh-contract.md: "in their own process group; timeout kills the whole group");
 *   - a check runs "where it worked" (EffectInput.check `cwd`; engine spec §4 step 5);
 *   - a failed check keeps "the report the script wrote, or else the last lines of its output"
 *     (engine spec §4); a script effect names that report file in `report`;
 *   - pass and fail are the exit code (fb-sh-contract.md: SCRIPT OK / SCRIPT FAILED exit=<n>).
 * Open with the engine thread, so not tested yet: the unit of `timeout`, and the lock check
 * (fb-sh-contract.md line 43), whose file format belongs to the dress.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { missing, scriptWorker } from '../sut.js';
import { makeRepo, until, type Repo } from '../support/repo.js';
import { recorder } from './ctx.js';

const repos: Repo[] = [];
afterEach(() => {
  for (const r of repos.splice(0)) r.dispose();
});

/** A run checkout holding these scripts under .flowbench/scripts/. */
function checkout(scripts: Record<string, string>): Repo {
  const r = makeRepo();
  for (const [name, body] of Object.entries(scripts)) r.write(`.flowbench/scripts/${name}`, `#!/usr/bin/env bash\n${body}\n`, 0o755);
  r.commit('scripts');
  repos.push(r);
  return r;
}

const script = (name: string, args: string[] = [], extra: Record<string, unknown> = {}) => ({ kind: 'script' as const, inst: 'main:s', script: name, args, check: false, try: 1, ...extra });

describe.skipIf(!scriptWorker)(`script worker${scriptWorker ? '' : ` (${missing('@flowbench/engine/workers scriptWorker')})`}`, () => {
  const W = scriptWorker!;

  it('exit 0 passes and returns what it printed', async () => {
    const r = checkout({ ok: 'echo "all good"' });
    const res = await (await W({ root: r.root })).perform(script('ok'), recorder().ctx);
    expect(res).toMatchObject({ kind: 'script', passed: true });
    expect((res as unknown as { output: string }).output).toContain('all good');
  });

  it('a non-zero exit fails, with its output (stderr too) for the person', async () => {
    const r = checkout({ bad: 'echo "step one"; echo "it broke" >&2; exit 3' });
    const res = (await (await W({ root: r.root })).perform(script('bad'), recorder().ctx)) as unknown as { passed: boolean; output: string };
    expect(res.passed).toBe(false);
    expect(res.output).toContain('it broke');
  });

  it('passes the arguments through exactly: spaces, quotes and braces reach the script unchanged', async () => {
    const r = checkout({ args: 'for a in "$@"; do printf "<%s>\\n" "$a"; done' });
    const args = ['two words', `it's "quoted"`, '{run}', '$HOME', ''];
    const res = (await (await W({ root: r.root })).perform(script('args', args), recorder().ctx)) as unknown as { output: string };
    for (const a of args) expect(res.output).toContain(`<${a}>`);
  });

  it('runs a named script only: a path outside .flowbench/scripts/ is never run', async () => {
    const r = checkout({});
    r.write('evil.sh', `#!/usr/bin/env bash\ntouch "${join(r.root, 'RAN')}"\n`, 0o755);
    r.commit('evil');
    const w = await W({ root: r.root });
    for (const name of ['../../evil.sh', join(r.root, 'evil.sh'), '/bin/sh', 'missing-script']) {
      const res = await w.perform(script(name), recorder().ctx).then(
        (x) => x as { passed?: boolean },
        () => undefined,
      );
      expect(res?.passed, name).not.toBe(true);
    }
    expect(existsSync(join(r.root, 'RAN')), 'a script outside .flowbench/scripts/ ran').toBe(false);
  });

  it('a script past its time limit is killed with everything it started, and does not pass', async () => {
    const r = checkout({ slow: `(sleep 3; touch "$PWD/LATE") & sleep 30` });
    const t0 = Date.now();
    const res = await (await W({ root: r.root })).perform(script('slow', [], { timeout: 1 }), recorder().ctx).then(
      (x) => x as { passed?: boolean },
      () => undefined,
    );
    expect(Date.now() - t0, 'it was not stopped at its limit').toBeLessThan(20_000);
    expect(res?.passed).not.toBe(true);
    // what it started in the background dies with it (its own process group)
    expect(await until(() => existsSync(join(r.root, 'LATE')), 4500)).toBe(false);
  });

  it('Stop kills a running script and everything it started; the effect settles', async () => {
    const r = checkout({ long: `(sleep 3; touch "$PWD/LATE") & sleep 60` });
    const rec = recorder();
    const p = (await W({ root: r.root })).perform(script('long'), rec.ctx).then(
      () => 'settled',
      () => 'settled',
    );
    await new Promise((x) => setTimeout(x, 300));
    rec.abort();
    const t0 = Date.now();
    expect(await p).toBe('settled');
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(await until(() => existsSync(join(r.root, 'LATE')), 4500)).toBe(false);
  });

  it('keeps the report the script wrote', async () => {
    const r = checkout({ rep: 'mkdir -p .work && printf "3 tests failed:\\n- cart total\\n" > .work/report.md; exit 1' });
    const res = (await (await W({ root: r.root })).perform(script('rep', [], { check: true, report: '.work/report.md' }), recorder().ctx)) as unknown as { passed: boolean; report?: string };
    expect(res.passed).toBe(false);
    expect(res.report).toBe('3 tests failed:\n- cart total\n');
  });

  it('saves what it printed to `stdout` when asked', async () => {
    const r = checkout({ out: 'echo "line A"; echo "line B"' });
    await (await W({ root: r.root })).perform(script('out', [], { stdout: '.work/out.txt' }), recorder().ctx);
    expect(r.read('.work/out.txt')).toContain('line A\nline B');
  });

  it('a check runs where the agent worked (its cwd), and passes or fails by exit code', async () => {
    const r = checkout({ where: 'pwd; test -f proof.txt' });
    const wt = join(r.root, '.work', 'wt-1');
    r.git('worktree', 'add', '-q', '-b', 'fb/wt-1', wt);
    const w = await W({ root: r.root });
    const fail = (await w.perform({ kind: 'check', inst: 'main:a', name: 'proof', script: 'where', args: [], cwd: wt }, recorder().ctx)) as unknown as { passed: boolean; output: string };
    expect(fail).toMatchObject({ kind: 'check', passed: false });
    expect(fail.output).toContain(wt);
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(wt, 'proof.txt'), 'x');
    expect(await w.perform({ kind: 'check', inst: 'main:a', name: 'proof', script: 'where', args: [], cwd: wt }, recorder().ctx)).toMatchObject({ kind: 'check', passed: true });
  });

  it('does one kind of work: an effect that is not a script or a check is refused', async () => {
    const r = checkout({});
    const w = await W({ root: r.root });
    await expect(w.perform({ kind: 'integrate', inst: 'main:x', branches: [] } as never, recorder().ctx)).rejects.toThrow();
  });
});
