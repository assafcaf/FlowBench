/** The app's own engine (engine.ts, docs/engine.md): put in the main checkout, never committed, and given to old run worktrees. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ENGINE, ENGINE_PATH, ENTRY, adoptLegacyCopy, delegates, installEngine, mainCheckout, realPath } from '../src/index.js';

const TMP = realPath(mkdtempSync(join(tmpdir(), 'fb-engine-')));
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.invalid', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...a: string[]): string => {
  const out = execFileSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd, env: ENV, encoding: 'utf8' });
  // a new repo starts on main (git 2.23 has no init.defaultBranch or init -b)
  if (a[0] === 'init') execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd, env: ENV });
  return out;
};
const OLD = '#!/usr/bin/env bash\n# fb.sh from kit 0.5\necho old\n';

function repo(name: string): string {
  const d = join(TMP, name);
  mkdirSync(join(d, '.flowbench/bin'), { recursive: true });
  writeFileSync(join(d, '.gitignore'), '.work/\n');
  writeFileSync(join(d, '.flowbench/bin/fb.sh'), OLD);
  git(d, 'init', '-q');
  git(d, 'add', '-A');
  git(d, 'commit', '-q', '-m', 'dressed with kit 0.5');
  return d;
}

describe('engine', { timeout: 60_000 }, () => {
  it('is the kit engine; the dressed entry point delegates while a 0.5 copy does not', () => {
    expect(ENGINE.content).toMatch(/^FB_KIT_VERSION="\d+\.\d+\.\d+"/m);
    expect(ENTRY).not.toMatch(/^FB_KIT_VERSION=/m);
    expect(delegates(ENTRY)).toBe(true);
    expect(delegates(OLD)).toBe(false);
  });

  it('installs once per main checkout, also when asked from a worktree, and git never sees it', () => {
    const d = repo('install');
    git(d, 'worktree', 'add', '-q', '-b', 'run-1', join(d, '.work/run-wt/r1'));
    const wt = join(d, '.work/run-wt/r1');
    expect(realPath(mainCheckout(wt))).toBe(realPath(d));
    const f = installEngine(wt);
    expect(realPath(f)).toBe(realPath(join(d, ENGINE_PATH)));
    expect(readFileSync(f, 'utf8')).toBe(ENGINE.content);
    expect(git(d, 'status', '--porcelain')).toBe('');
  });

  it("gives a run worktree dressed by an older kit the entry point to the app's engine, without a change git would commit", () => {
    const d = repo('legacy');
    const wt = join(d, '.work/run-wt/r2');
    git(d, 'worktree', 'add', '-q', '-b', 'run-2', wt);
    expect(adoptLegacyCopy(wt)).toBe(true);
    expect(readFileSync(join(wt, '.flowbench/bin/fb.sh'), 'utf8')).toBe(ENTRY);
    expect(git(wt, 'status', '--porcelain')).toBe('');
    git(wt, 'add', '-A');
    expect(git(wt, 'diff', '--cached', '--name-only')).toBe('');
    // the person's own checkout is left as it was
    expect(readFileSync(join(d, '.flowbench/bin/fb.sh'), 'utf8')).toBe(OLD);
    expect(adoptLegacyCopy(wt)).toBe(false);
    expect(adoptLegacyCopy(join(TMP, 'nowhere'))).toBe(false);
    expect(existsSync(join(TMP, 'nowhere'))).toBe(false);
  });
});
