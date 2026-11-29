import { describe, expect, it } from 'vitest';
import type { TargetSnapshot } from '@flowbench/schema';
import { BASE_DIR, LEGACY_BASE_DIR, baseKeyOf, basePath, blockBegin, blockEnd, diffTrees, planDress, planIsNoop, planUndress, sha256Hex } from '../../src/index.js';
import { actions, apply, repo, tree } from './helpers.js';

const A = '.claude/agents/planner.md';
const v1 = '---\nname: planner\n---\nline 1\nline 2\nline 3\nline 4\nline 5\n';
const v2 = '---\nname: planner\n---\nline 1\nline 2\nline 3\nline 4\nline 5 (v2)\n';

/** A repo dressed with `h` (applied in memory). */
function dressed(h = tree({ managed: { [A]: v1 } }), files: Record<string, string> = {}): TargetSnapshot {
  const t = repo(files);
  return apply(t, planDress(h, t), h);
}

describe('managed policy (one test per row)', () => {
  it('absent → create', () => {
    const p = planDress(tree({ managed: { [A]: v1 } }), repo());
    expect(p.steps).toEqual([expect.objectContaining({ path: A, action: 'create', content: v1, executable: false })]);
    expect(p.lock.files).toEqual([{ path: A, sha256: sha256Hex(v1), policy: 'managed' }]);
    expect(p.summary.create).toBe(1);
  });
  it('equals new → skip', () => {
    expect(actions(planDress(tree({ managed: { [A]: v1 } }), repo({ [A]: v1 })))).toEqual({ [A]: 'skip' });
  });
  it('in lock, unedited, new differs → update', () => {
    const p = planDress(tree({ version: '2.0.0', managed: { [A]: v2 } }), dressed());
    expect(p.steps[0]).toMatchObject({ action: 'update', content: v2 });
    expect(p.previous).toMatchObject({ name: 'pad', version: '1.0.0' });
  });
  it('in lock, user edited, new = base → keep', () => {
    const t = dressed();
    t.files[A] = v1 + 'mine\n';
    expect(actions(planDress(tree({ managed: { [A]: v1 } }), t))).toEqual({ [A]: 'keep' });
  });
  it('in lock, user edited, new ≠ base, clean → merge (lock sha = harness version, base = new)', () => {
    const t = dressed();
    t.files[A] = v1.replace('line 1', 'line 1 (mine)');
    const h2 = tree({ version: '2.0.0', managed: { [A]: v2 } });
    const p = planDress(h2, t);
    expect(p.steps[0]).toMatchObject({ action: 'merge' });
    expect(p.steps[0]!.content).toBe(v2.replace('line 1', 'line 1 (mine)'));
    expect(p.lock.files[0]!.sha256).toBe(sha256Hex(v2));
    const after = apply(t, p, h2);
    expect(after.base[A]).toBe(v2);
    // the merged file still counts as edited: a re-dress keeps it
    expect(actions(planDress(h2, after))).toEqual({ [A]: 'keep' });
  });
  it('in lock, user edited, same lines changed → conflict, new beside it as .flowbench-new', () => {
    const t = dressed();
    t.files[A] = v1.replace('line 5', 'line 5 (mine)');
    const h2 = tree({ version: '2.0.0', managed: { [A]: v2 } });
    const p = planDress(h2, t);
    expect(actions(p)).toEqual({ [A]: 'conflict', [A + '.flowbench-new']: 'create' });
    expect(p.steps.find((s) => s.path.endsWith('.flowbench-new'))!.content).toBe(v2);
    expect(p.lock.files[0]!.sha256).toBe(sha256Hex(v1)); // old entry kept: merge again next time
    const after = apply(t, p, h2);
    expect(after.files[A]).toBe(t.files[A]);
    expect(after.base[A]).toBe(v1);
  });
  it('conflict with --force → backup then overwrite', () => {
    const t = dressed();
    t.files[A] = v1.replace('line 5', 'line 5 (mine)');
    const h2 = tree({ version: '2.0.0', managed: { [A]: v2 } });
    const p = planDress(h2, t, { force: true });
    expect(actions(p)).toEqual({ [A]: 'backup' });
    const after = apply(t, p, h2);
    expect(after.files[A]).toBe(v2);
    expect(after.files[A + '.bak']).toBe(t.files[A]);
    expect(after.lock!.files[0]!.sha256).toBe(sha256Hex(v2));
  });
  it('exists, not in lock (foreign) → conflict; --force → backup', () => {
    const h = tree({ managed: { [A]: v1 } });
    const t = repo({ [A]: 'my own planner\n' });
    const p = planDress(h, t);
    expect(actions(p)).toEqual({ [A]: 'conflict' });
    expect(p.lock.files).toEqual([]);
    const f = planDress(h, t, { force: true });
    expect(actions(f)).toEqual({ [A]: 'backup' });
    expect(apply(t, f, h).files[A + '.bak']).toBe('my own planner\n');
  });
  it('in lock, gone from the new harness → delete if unedited, orphan if edited', () => {
    const B = '.claude/agents/old.md';
    const t = dressed(tree({ managed: { [A]: v1, [B]: 'old\n' } }));
    const h2 = tree({ version: '2.0.0', managed: { [A]: v1 } });
    expect(actions(planDress(h2, t))).toEqual({ [A]: 'skip', [B]: 'delete' });
    t.files[B] = 'old, edited\n';
    const p = planDress(h2, t);
    expect(actions(p)).toEqual({ [A]: 'skip', [B]: 'orphan' });
    expect(p.lock.files.map((f) => f.path)).toEqual([A]);
    expect(apply(t, p, h2).base[B]).toBeUndefined();
  });
  it('carries the executable bit', () => {
    const S = '.claude/flowbench/bin/fb.sh';
    const p = planDress(tree({ managed: { [S]: '#!/bin/bash\n' }, exec: [S] }), repo());
    expect(p.steps[0]).toMatchObject({ executable: true });
  });
});

describe('once policy', () => {
  const C = '.claude/flowbench/config.env';
  it('absent → create, with --set applied', () => {
    const p = planDress(tree({ configEnv: 'base_branch=main\ntracker=local\n' }), repo(), { set: { tracker: 'jira', extra: 'x' } });
    expect(p.steps[0]).toMatchObject({ path: C, action: 'create', policy: 'once', content: 'base_branch=main\ntracker=jira\nextra=x\n' });
    expect(p.lock.files).toEqual([{ path: C, sha256: sha256Hex('base_branch=main\ntracker=jira\nextra=x\n'), policy: 'once' }]);
  });
  it('present → keep (--set ignored; later edits are yours)', () => {
    const h = tree({ configEnv: 'tracker=local\n' });
    const t = dressed(h);
    t.files[C] = 'tracker=github\n';
    const p = planDress(h, t, { set: { tracker: 'jira' } });
    expect(actions(p)).toEqual({ [C]: 'keep' });
    expect(p.lock.files).toEqual(t.lock!.files);
  });
});

describe('json-merge policy (settings.json)', () => {
  const S = '.claude/settings.json';
  const ours = { permissions: { allow: ['Bash(fb.sh *)', 'Read'], deny: ['Bash(rm -rf *)'] }, model: 'opus', env: { FB: '1' } };
  it('unions permissions (yours first), adds missing keys, never changes scalars, records additions', () => {
    const user = { model: 'sonnet', permissions: { allow: ['Read', 'Bash(npm test)'] } };
    const p = planDress(tree({ settings: ours }), repo({ [S]: JSON.stringify(user, null, 2) + '\n' }));
    const step = p.steps.find((s) => s.path === S)!;
    expect(step.action).toBe('update');
    expect(JSON.parse(step.content!)).toEqual({
      model: 'sonnet',
      permissions: { allow: ['Read', 'Bash(npm test)', 'Bash(fb.sh *)'], deny: ['Bash(rm -rf *)'] },
      env: { FB: '1' },
    });
    expect(p.lock.settings).toEqual({
      path: S,
      created: false,
      added: [
        { pointer: '/permissions/allow/-', value: 'Bash(fb.sh *)' },
        { pointer: '/permissions/deny', value: ['Bash(rm -rf *)'] },
        { pointer: '/env', value: { FB: '1' } },
      ],
    });
  });
  it('absent = {} → create, lock says created', () => {
    const p = planDress(tree({ settings: ours }), repo());
    expect(p.steps[0]).toMatchObject({ path: S, action: 'create' });
    expect(JSON.parse(p.steps[0]!.content!)).toEqual(ours);
    expect(p.lock.settings.created).toBe(true);
  });
  it('not JSON → blocker', () => {
    const p = planDress(tree({ settings: ours }), repo({ [S]: '{ nope' }));
    expect(p.blockers.join(' ')).toMatch(/settings\.json is not valid JSON/);
    expect(actions(p)[S]).toBe('conflict');
  });
  it('upgrade drops our entries the new harness no longer has, never the user’s', () => {
    const user = { permissions: { allow: ['Read'] } };
    const t = dressed(tree({ settings: ours }), { [S]: JSON.stringify(user, null, 2) + '\n' });
    const ours2 = { permissions: { allow: ['Read'], deny: ['Bash(rm -rf *)'] }, model: 'opus', env: { FB: '1' } };
    const p = planDress(tree({ version: '2.0.0', settings: ours2 }), t);
    expect(JSON.parse(p.steps[0]!.content!).permissions.allow).toEqual(['Read']);
    expect(p.lock.settings.added.map((a) => a.pointer)).not.toContain('/permissions/allow/-');
  });
  it('undress restores the original bytes (format too) when nothing else changed', () => {
    const orig = '{\n  "permissions": {\n    "allow": ["Bash(ls:*)"]\n  }\n}\n';
    const h = tree({ settings: ours });
    const d = dressed(h, { [S]: orig });
    expect(d.base[S]).toBe(orig);
    // a re-dress and an upgrade keep the original, unchanged
    const again = planDress(h, d);
    expect(planIsNoop(again, d, h)).toBe(true);
    const h2 = tree({ version: '2.0.0', settings: { ...ours, model: 'sonnet', env: { FB: '2', X: '1' } } });
    const up = apply(d, planDress(h2, d), h2);
    expect(up.base[S]).toBe(orig);
    const back = apply(up, planUndress(up), undefined, true);
    expect(back.files[S]).toBe(orig);
    expect(back.base).toEqual({});
  });
  it('undress keeps the user’s later edits and then only reformats', () => {
    const orig = '{\n  "permissions": {\n    "allow": ["Bash(ls:*)"]\n  }\n}\n';
    const d = dressed(tree({ settings: ours }), { [S]: orig });
    const v = JSON.parse(d.files[S]!);
    v.permissions.allow.push('Bash(git:*)');
    d.files[S] = JSON.stringify(v, null, 2) + '\n';
    const back = apply(d, planUndress(d), undefined, true);
    expect(JSON.parse(back.files[S]!)).toEqual({ permissions: { allow: ['Bash(ls:*)', 'Bash(git:*)'] } });
  });
});

describe('md-block policy (CLAUDE.md)', () => {
  const block = (body: string) => `${blockBegin('pad')}\n${body}${blockEnd('pad')}\n`;
  it('absent → create the file with the block', () => {
    const p = planDress(tree({ claudeMd: '## PAD\nUse /pad-run.\n' }), repo());
    expect(p.steps[0]).toMatchObject({ path: 'CLAUDE.md', action: 'create', content: block('## PAD\nUse /pad-run.\n') });
    expect(p.lock.claudeMd).toMatchObject({ block: 'pad', created: true });
  });
  it('no markers → append after the user text', () => {
    const p = planDress(tree({ claudeMd: 'ours\n' }), repo({ 'CLAUDE.md': '# My repo\n' }));
    expect(p.steps[0]!.content).toBe('# My repo\n\n' + block('ours\n'));
  });
  it('markers present → replace only between them', () => {
    const cur = '# Mine\n\n' + block('old\n') + '\n## After\nkeep me\n';
    const p = planDress(tree({ claudeMd: 'new\n' }), repo({ 'CLAUDE.md': cur }));
    expect(p.steps[0]).toMatchObject({ action: 'update', content: '# Mine\n\n' + block('new\n') + '\n## After\nkeep me\n' });
  });
  it('undress removes the block, and the file when we created it', () => {
    const h = tree({ claudeMd: 'ours\n' });
    const kept = dressed(h, { 'CLAUDE.md': '# My repo\n' });
    expect(apply(kept, planUndress(kept), undefined, true).files['CLAUDE.md']).toBe('# My repo\n');
    const made = dressed(h);
    expect(actions(planUndress(made))).toEqual({ 'CLAUDE.md': 'delete' });
  });
});

describe('lines policy (.gitignore)', () => {
  it('appends only missing lines (exact match) and records them', () => {
    const p = planDress(tree({ gitignore: '.work/\n.claude/worktrees/\n*.flowbench-new\n' }), repo({ '.gitignore': 'node_modules\n.work/' }));
    expect(p.steps[0]).toMatchObject({ action: 'update', content: 'node_modules\n.work/\n.claude/worktrees/\n*.flowbench-new\n' });
    expect(p.lock.gitignore).toEqual({ added: ['.claude/worktrees/', '*.flowbench-new'], created: false });
  });
  it('absent → create', () => {
    const p = planDress(tree({ gitignore: '.work/\n' }), repo());
    expect(p.steps[0]).toMatchObject({ action: 'create', content: '.work/\n' });
    expect(p.lock.gitignore.created).toBe(true);
  });
});

describe('blockers', () => {
  const h = tree({ managed: { [A]: v1 } });
  it('not a git repo, unless --no-git', () => {
    const t = repo({}, { isRepo: false });
    expect(planDress(h, t).blockers.join(' ')).toMatch(/not a git repository/);
    expect(planDress(h, t, { noGit: true }).blockers).toEqual([]);
  });
  it('a touched path is dirty, unless --allow-dirty', () => {
    const t = dressed();
    t.git.dirtyPaths = [A, 'src/x.ts'];
    const h2 = tree({ version: '2.0.0', managed: { [A]: v2 } });
    expect(planDress(h2, t).blockers).toEqual([`${A} has uncommitted changes. Commit or stash them, or pass --allow-dirty.`]);
    expect(planDress(h2, t, { allowDirty: true }).blockers).toEqual([]);
    expect(planDress(h, t).blockers).toEqual([]); // skip does not touch it
  });
  it('the lock names a different harness', () => {
    const t = dressed(tree({ name: 'other', managed: { [A]: v1 } }));
    expect(planDress(h, t).blockers.join(' ')).toMatch(/dressed with the harness "other".*Undress it first/);
  });
});

describe('whole dress', () => {
  const full = (version = '1.0.0', planner = v1) =>
    tree({
      version,
      managed: { [A]: planner, '.claude/flowbench/bin/fb.sh': '#!/bin/bash\necho hi\n' },
      exec: ['.claude/flowbench/bin/fb.sh'],
      settings: { permissions: { allow: ['Bash(.claude/flowbench/bin/fb.sh *)'] } },
      claudeMd: '## PAD\nRun /ship.\n',
      gitignore: '.work/\n.claude/worktrees/\n*.flowbench-new\n',
      configEnv: 'tracker=local\n',
    });
  const userRepo = {
    'README.md': '# app\n',
    '.claude/settings.json': JSON.stringify({ permissions: { allow: ['Read'], deny: ['WebFetch'] }, model: 'sonnet' }, null, 4) + '\n',
    'CLAUDE.md': '# App\n\nBe nice.\n',
    '.gitignore': 'node_modules\n.work/\n',
  };

  it('is idempotent: a second plan is all skip/keep and rewrites nothing, not even the lock', () => {
    for (const files of [{}, userRepo]) {
      const h = full();
      const once = dressed(h, files);
      const again = planDress(h, once);
      expect(again.steps.every((s) => s.action === 'skip' || s.action === 'keep')).toBe(true);
      expect(again.summary.skip + again.summary.keep).toBe(again.steps.length);
      expect(planIsNoop(again, once, h)).toBe(true);
      expect(again.lock).toEqual(once.lock);
    }
  });

  it('undress(dress(x)) == x', () => {
    for (const files of [{}, userRepo]) {
      const x = repo(files);
      const d = dressed(full(), files);
      expect(Object.keys(d.files).length).toBeGreaterThan(Object.keys(files).length);
      const u = planUndress(d);
      expect(u.blockers).toEqual([]);
      const back = apply(d, u, undefined, true);
      expect(back.files).toEqual(x.files);
      expect(back.base).toEqual({});
    }
  });

  it('undress keeps edited files (and --force backs them up)', () => {
    const d = dressed(full());
    d.files[A] = 'edited\n';
    expect(actions(planUndress(d))[A]).toBe('keep');
    const f = planUndress(d, { force: true });
    expect(actions(f)[A]).toBe('backup');
    const back = apply(d, f, undefined, true);
    expect(back.files[A]).toBeUndefined();
    expect(back.files[A + '.bak']).toBe('edited\n');
  });

  it('undress on a repo with no lock is blocked', () => {
    expect(planUndress(repo()).blockers.join(' ')).toMatch(/not dressed/);
  });

  it('upgrade v1 → v2 updates only what changed', () => {
    const d = dressed(full());
    const p = planDress(full('2.0.0', v2), d);
    expect(actions(p)[A]).toBe('update');
    expect(p.summary).toMatchObject({ update: 1, skip: 4, keep: 1, create: 0 });
    expect(p.lock.harness.version).toBe('2.0.0');
  });
});

describe('diffTrees', () => {
  it('marks added, changed and removed files', () => {
    const a = tree({ managed: { [A]: v1, '.claude/agents/gone.md': 'x\n' } });
    const b = tree({ managed: { [A]: v2, '.claude/agents/new.md': 'y\n' } });
    const d = diffTrees(a, b);
    expect(d.entries.map((e) => `${e.mark} ${e.path}`)).toEqual([
      '- payload/claude/agents/gone.md',
      '+ payload/claude/agents/new.md',
      '~ payload/claude/agents/planner.md',
    ]);
    expect(d.summary).toEqual({ added: 1, changed: 1, removed: 1, unchanged: 2 });
    expect(d.same).toBe(false);
    expect(diffTrees(a, a).same).toBe(true);
    expect(diffTrees(undefined, a).summary.added).toBe(a.files.length);
  });
});

describe('base copy paths', () => {
  it('live under .claude/flowbench/base/ with a .base suffix, so Claude Code never loads them', () => {
    expect(BASE_DIR).toBe('.claude/flowbench/base/');
    expect(basePath('.claude/skills/ship/SKILL.md')).toBe('.claude/flowbench/base/.claude/skills/ship/SKILL.md.base');
    expect(basePath('.claude/settings.json')).toBe('.claude/flowbench/base/.claude/settings.json.base');
    for (const p of ['.claude/agents/planner.md', '.claude/skills/ship/SKILL.md', '.claude/commands/ship.md', '.claude/settings.json'])
      expect(basePath(p)).not.toMatch(/\.(md|json)$/);
    expect(baseKeyOf('.claude/agents/planner.md.base')).toBe('.claude/agents/planner.md');
    expect(baseKeyOf('.claude/agents/planner.md')).toBeUndefined();
    expect(baseKeyOf('.base')).toBeUndefined();
    expect(LEGACY_BASE_DIR).toBe('.claude/flowbench.base/');
  });
});
