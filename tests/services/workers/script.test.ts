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
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { missing, scriptWorker } from '../sut.js';
import type { EffectInput } from '@flowbench/contracts';
import { dress, holders, makeRepo, type Repo } from '../support/repo.js';
import { perform, recorder, type Worker } from './ctx.js';

const repos: Repo[] = [];
afterEach(() => {
  for (const r of repos.splice(0)) r.dispose();
});

/** A run checkout holding these scripts under .flowbench/scripts/. */
function checkout(scripts: Record<string, string>): Repo {
  const r = makeRepo();
  dress(r, scripts);
  repos.push(r);
  return r;
}

type Script = Extract<EffectInput, { kind: 'script' }>;
const script = (name: string, args: string[] = [], extra: Partial<Script> = {}): Script => ({ kind: 'script', inst: 'main:s', script: name, args, check: false, try: 1, ...extra });

/** A script that holds the pipe named by its first argument, starts a child that holds it too, and runs on. */
const LINGERS = 'exec 3>"$1"; (sleep 60) & sleep 60';

describe.skipIf(!scriptWorker)(`script worker${scriptWorker ? '' : ` (${missing('@flowbench/engine/workers scriptWorker')})`}`, () => {
  const W = async (o: { root: string }): Promise<Worker> => {
    if (!scriptWorker) throw new Error('no script worker bound');
    return scriptWorker(o);
  };

  it('exit 0 passes and returns what it printed', async () => {
    const r = checkout({ ok: 'echo "all good"' });
    const res = await perform(await W({ root: r.root }), script('ok'), recorder().ctx);
    expect(res).toMatchObject({ kind: 'script', passed: true });
    expect(res.output).toContain('all good');
  });

  it('a non-zero exit fails, with its output (stderr too) for the person', async () => {
    const r = checkout({ bad: 'echo "step one"; echo "it broke" >&2; exit 3' });
    const res = await perform(await W({ root: r.root }), script('bad'), recorder().ctx);
    expect(res.passed).toBe(false);
    expect(res.output).toContain('it broke');
  });

  // Windows: Git Bash's runtime expands {braces} in the command line it is given, so `{run}` arrives
  // as `run` (sent to the engine workers; held open until engine-node turns that off for scripts)
  (process.platform === 'win32' ? it.fails : it)('passes the arguments through exactly: spaces, quotes and braces reach the script unchanged', async () => {
    const r = checkout({ args: 'for a in "$@"; do printf "<%s>\\n" "$a"; done' });
    const args = ['two words', `it's "quoted"`, '{run}', '$HOME', ''];
    const res = await perform(await W({ root: r.root }), script('args', args), recorder().ctx);
    for (const a of args) expect(res.output).toContain(`<${a}>`);
  });

  it('runs a named script only: a path outside .flowbench/scripts/ is never run', async () => {
    const r = checkout({});
    r.write('evil.sh', `#!/usr/bin/env bash\ntouch "${join(r.root, 'RAN')}"\n`, 0o755);
    r.commit('evil');
    const w = await W({ root: r.root });
    for (const name of ['../../evil.sh', join(r.root, 'evil.sh'), '/bin/sh', 'missing-script']) {
      const passed = await perform(w, script(name), recorder().ctx).then(
        (x) => x.passed,
        () => false,
      );
      expect(passed, name).toBe(false);
    }
    expect(existsSync(join(r.root, 'RAN')), 'a script outside .flowbench/scripts/ ran').toBe(false);
  });

  it('runs only the script as dressed: one edited after the lock, or one the manifest does not name, is never run (W10)', async () => {
    const r = checkout({ ok: 'touch "$PWD/RAN-OK"' });
    const w = await W({ root: r.root });
    r.write('.flowbench/scripts/ok.sh', `#!/usr/bin/env bash\ntouch "$PWD/RAN-EDITED"\n`, 0o755);
    r.write('.flowbench/scripts/extra.sh', `#!/usr/bin/env bash\ntouch "$PWD/RAN-EXTRA"\n`, 0o755);
    for (const name of ['ok', 'extra']) {
      const passed = await perform(w, script(name), recorder().ctx).then(
        (x) => x.passed,
        () => false,
      );
      expect(passed, name).toBe(false);
    }
    for (const f of ['RAN-OK', 'RAN-EDITED', 'RAN-EXTRA']) expect(r.has(f), f).toBe(false);
  });

  // No time limits in these two (R8): a process that outlives its kill holds the pipe open, and the
  // test fails by its own timeout on the `gone` line.
  it('a script past its time limit is killed with everything it started, and does not pass', async () => {
    const r = checkout({ slow: LINGERS });
    const alive = await holders(r.root);
    const passed = perform(await W({ root: r.root }), script('slow', [alive.path], { timeout: 1 }), recorder().ctx).then(
      (x) => x.passed,
      () => false,
    );
    await alive.opened;
    expect(await passed).toBe(false);
    await alive.gone; // the script and the child it started both exited: its own process group was killed
  });

  it('Stop kills a running script and everything it started; the effect settles', async () => {
    const r = checkout({ long: LINGERS });
    const alive = await holders(r.root);
    const rec = recorder();
    const settled = perform(await W({ root: r.root }), script('long', [alive.path]), rec.ctx).then(
      (x) => (x.passed ? 'passed' : 'failed'),
      () => 'failed',
    );
    await alive.opened; // it is running
    rec.abort();
    expect(await settled, 'a stopped script never reads as passed').toBe('failed');
    await alive.gone;
  });

  it('keeps the report the script wrote', async () => {
    const r = checkout({ rep: 'mkdir -p .work && printf "3 tests failed:\\n- cart total\\n" > .work/report.md; exit 1' });
    const res = await perform(await W({ root: r.root }), script('rep', [], { check: true, report: '.work/report.md' }), recorder().ctx);
    expect(res.passed).toBe(false);
    expect(res.report).toBe('3 tests failed:\n- cart total\n');
  });

  it('saves what it printed to `stdout` when asked', async () => {
    const r = checkout({ out: 'echo "line A"; echo "line B"' });
    await perform(await W({ root: r.root }), script('out', [], { stdout: '.work/out.txt' }), recorder().ctx);
    expect(r.read('.work/out.txt')).toContain('line A\nline B');
  });

  it('a check runs where the agent worked (its cwd), and passes or fails by exit code', async () => {
    // the script leaves a mark where it ran: the place is proven by the file, not by how a shell spells a path
    const r = checkout({ where: 'touch ran-here.txt; test -f proof.txt' });
    const wt = join(r.root, '.work', 'wt-1');
    r.git('worktree', 'add', '-q', '-b', 'fb/wt-1', wt);
    const w = await W({ root: r.root });
    const fail = await perform(w, { kind: 'check', inst: 'main:a', name: 'proof', script: 'where', args: [], cwd: wt }, recorder().ctx);
    expect(fail).toMatchObject({ kind: 'check', passed: false });
    expect(existsSync(join(wt, 'ran-here.txt')), 'the check ran in the worktree').toBe(true);
    expect(r.has('ran-here.txt'), 'the check ran in the run checkout').toBe(false);
    writeFileSync(join(wt, 'proof.txt'), 'x');
    expect(await perform(w, { kind: 'check', inst: 'main:a', name: 'proof', script: 'where', args: [], cwd: wt }, recorder().ctx)).toMatchObject({ kind: 'check', passed: true });
  });

  it('does one kind of work: an effect that is not a script or a check is refused', async () => {
    const r = checkout({});
    const w = await W({ root: r.root });
    await expect(w.perform({ kind: 'integrate', inst: 'main:x', branches: ['fb/x'] }, recorder().ctx)).rejects.toThrow();
  });
});
