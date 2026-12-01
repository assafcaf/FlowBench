/** A run's agent text comes from the app's compiler and the run's pinned definition (protocol.ts, docs/engine.md). */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

const OLD_BLOCK = '<!-- flowbench:begin ship -->\n## FlowBench\nRun /ship. Report with fb.sh preflight.\n<!-- flowbench:end ship -->\n';

/**
 * A repo dressed by an older FlowBench: agent files with its report protocol, an orchestrator skill,
 * job files, a block in CLAUDE.md, all named in the lock; plus the person's own skill, which the
 * lock does not name. And a run worktree.
 */
function dressed(name: string): { repo: string; wt: string } {
  const repo = join(TMP, name);
  mkdirSync(repo, { recursive: true });
  const res = compile(DEF, { kit: KIT, compilerVersion: ENGINE_COMPILER_VERSION });
  if (!res.ok || !res.tree) throw new Error('pad-like does not compile');
  const files: Record<string, string> = {
    '.claude/skills/main-run/SKILL.md': '---\nname: main-run\n---\nOrchestrate: fb.sh dispatch …\n',
    '.flowbench/jobs/main/code.md': 'Write the code. End with REPORT code DONE.\n',
  };
  for (const f of res.tree.files) {
    const rel = targetOf(f.path);
    if (rel && isProtocol(rel)) files[rel] = rel.startsWith('.claude/agents/') ? `${f.content}\nEnd with your REPORT line (fb.sh).\n` : f.content;
  }
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), text);
  }
  mkdirSync(join(repo, '.flowbench'), { recursive: true });
  writeFileSync(join(repo, '.flowbench/lock.json'), JSON.stringify({ format: 'flowbench.lock/v2', files: Object.keys(files).map((path) => ({ path, policy: 'managed' })) }));
  mkdirSync(join(repo, '.claude/skills/mine'), { recursive: true });
  writeFileSync(join(repo, '.claude/skills/mine/SKILL.md'), '---\nname: mine\n---\nMy own skill.\n');
  // the person's CLAUDE.md, with the harness block an older dress merged in
  writeFileSync(join(repo, 'CLAUDE.md'), `# My repo\n\nUse pnpm.\n\n${OLD_BLOCK}\nKeep it short.\n`);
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

  it("gives the run worktree the pinned definition's agent files, takes out an older dress's protocol, and git sees nothing", () => {
    const { repo, wt } = dressed('pinned');
    pinDefinition(repo, 'r1', DEF);
    expect(pinnedDefinition(repo, 'r1')).toEqual(DEF);
    const r = renderProtocol(repo, wt, 'r1');
    expect(r.state).toBe('rendered');
    expect(r.written).toEqual(expect.arrayContaining(['.claude/skills/main-run/SKILL.md', '.flowbench/jobs/main/code.md', 'CLAUDE.md']));
    expect(r.written.every((p) => isProtocol(p) || p === 'CLAUDE.md')).toBe(true);
    // the agents read the workflow's words only
    const agent = r.written.find((p) => p.startsWith('.claude/agents/'))!;
    expect(readFileSync(join(wt, agent), 'utf8')).not.toMatch(/REPORT|fb\.sh/);
    expect(existsSync(join(wt, '.claude/skills/main-run/SKILL.md'))).toBe(false);
    expect(existsSync(join(wt, '.flowbench/jobs/main/code.md'))).toBe(false);
    expect(existsSync(join(wt, '.claude/skills/main-run'))).toBe(false);
    expect(existsSync(join(wt, '.flowbench/jobs'))).toBe(false);
    // the person's own skill and CLAUDE.md stay; the harness block goes
    expect(readFileSync(join(wt, '.claude/skills/mine/SKILL.md'), 'utf8')).toContain('My own skill.');
    expect(readFileSync(join(wt, 'CLAUDE.md'), 'utf8')).toBe('# My repo\n\nUse pnpm.\n\nKeep it short.\n');
    expect(git(wt, 'status', '--porcelain')).toBe('');
    // the person's checkout keeps its text
    expect(readFileSync(join(repo, 'CLAUDE.md'), 'utf8')).toContain('flowbench:begin');
    expect(existsSync(join(repo, '.claude/skills/main-run/SKILL.md'))).toBe(true);
    // a second turn writes nothing new
    expect(renderProtocol(repo, wt, 'r1').written).toEqual([]);
  });

  it('a definition this app cannot compile leaves the dressed text', () => {
    const { repo, wt } = dressed('broken');
    pinDefinition(repo, 'r1', { format: 'not a workflow' });
    expect(renderProtocol(repo, wt, 'r1')).toEqual({ state: 'failed', written: [] });
  });
});
