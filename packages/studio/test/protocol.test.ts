/** A run's orchestration text comes from the app's compiler and the run's pinned definition (protocol.ts, docs/engine.md). */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { compile, targetOf } from '@flowbench/core';
import { KIT } from '@flowbench/kit';
import { afterAll, describe, expect, it } from 'vitest';
import { ENGINE_COMPILER_VERSION, isProtocol, pinDefinition, pinnedDefinition, realPath, renderProtocol } from '../src/index.js';

const TMP = realPath(mkdtempSync(join(tmpdir(), 'fb-protocol-')));
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.invalid', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...a: string[]): string => {
  const out = execFileSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd, env: ENV, encoding: 'utf8' });
  // a new repo starts on main (git 2.23 has no init.defaultBranch or init -b)
  if (a[0] === 'init') execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd, env: ENV });
  return out;
};
const DEF = JSON.parse(readFileSync(join(__dirname, '../../../fixtures/pad-like/workflow.json'), 'utf8')) as unknown;

/** A repo dressed with the protocol text as compiled into a repo (relative job paths), plus a run worktree. */
function dressed(name: string): { repo: string; wt: string } {
  const repo = join(TMP, name);
  mkdirSync(repo, { recursive: true });
  const res = compile(DEF, { kit: KIT, compilerVersion: ENGINE_COMPILER_VERSION });
  if (!res.ok || !res.tree) throw new Error('pad-like does not compile');
  for (const f of res.tree.files) {
    const rel = targetOf(f.path);
    if (!rel || !isProtocol(rel)) continue;
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), f.content);
  }
  // the person's CLAUDE.md, with the harness block the dress merged in
  writeFileSync(join(repo, 'CLAUDE.md'), `# My repo\n\nUse pnpm.\n\n${res.tree.files.find((f) => f.path === 'payload/claude-md-block.md')!.content}\nKeep it short.\n`);
  writeFileSync(join(repo, '.gitignore'), '.work/\n');
  git(repo, 'init', '-q');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'dressed');
  const wt = join(repo, '.work/run-wt/r1');
  git(repo, 'worktree', 'add', '-q', '-b', 'run-r1', wt);
  return { repo, wt };
}

describe('protocol', { timeout: 60_000 }, () => {
  it('a run with no pinned definition keeps its dressed text', () => {
    const { repo, wt } = dressed('legacy');
    expect(renderProtocol(repo, wt, 'r1')).toEqual({ state: 'legacy', written: [] });
  });

  it("renders the pinned definition's orchestration into the run worktree, job paths absolute, and git sees nothing", () => {
    const { repo, wt } = dressed('pinned');
    pinDefinition(repo, 'r1', DEF);
    expect(pinnedDefinition(repo, 'r1')).toEqual(DEF);
    const r = renderProtocol(repo, wt, 'r1');
    expect(r.state).toBe('rendered');
    expect(r.written.length).toBeGreaterThan(0);
    expect(r.written.every((p) => isProtocol(p) || p === 'CLAUDE.md')).toBe(true);
    // an agent reads the person's CLAUDE.md, with the harness block left empty: none of our commands
    const md = readFileSync(join(wt, 'CLAUDE.md'), 'utf8');
    expect(md).toMatch(/^# My repo\n\nUse pnpm\.\n\n<!-- flowbench:begin [^>]+ -->\n<!-- flowbench:end [^>]+ -->\n+Keep it short\.\n$/);
    expect(readFileSync(join(repo, 'CLAUDE.md'), 'utf8')).toContain('preflight');
    const skill = r.written.find((p) => /^\.claude\/skills\/.*-run\/SKILL\.md$/.test(p))!;
    expect(readFileSync(join(wt, skill), 'utf8')).toContain(`Job: ${wt.replace(/\\/g, '/')}/.flowbench/jobs/`);
    expect(git(wt, 'status', '--porcelain')).toBe('');
    // the person's checkout keeps its text
    expect(readFileSync(join(repo, skill), 'utf8')).not.toContain(wt.replace(/\\/g, '/'));
    // a second turn writes nothing new
    expect(renderProtocol(repo, wt, 'r1').written).toEqual([]);
  });

  it('a definition this app cannot compile leaves the dressed text', () => {
    const { repo, wt } = dressed('broken');
    pinDefinition(repo, 'r1', { format: 'not a workflow' });
    expect(renderProtocol(repo, wt, 'r1')).toEqual({ state: 'failed', written: [] });
  });
});
