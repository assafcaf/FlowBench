import { describe, expect, it } from 'vitest';
import type { DressPlan, TargetSnapshot } from '@flowbench/schema';
import { BASE_DIR, LEGACY_BASE_DIR, baseKeyOf, basePath, blockBegin, blockEnd, diffTrees, planDress, planIsNoop, planUndress, sha256Hex } from '../../src/index.js';
import { actions, apply, repo, tree } from './helpers.js';
import { must } from '../../src/fault.js';

const A = '.claude/agents/planner.md';
const mergeOf = (p: DressPlan, path: string) => p.lock.merges?.find((m) => m.path === path);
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
    expect(p.lock.files).toEqual([{ path: A, sha256: sha256Hex(v1), policy: 'managed', owner: 'claude' }]);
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
    expect(must(p.steps[0], 'p.steps[0]').content).toBe(v2.replace('line 1', 'line 1 (mine)'));
    expect(must(p.lock.files[0], 'p.lock.files[0]').sha256).toBe(sha256Hex(v2));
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
    expect(must(p.steps.find((s) => s.path.endsWith('.flowbench-new')), 'p.steps.find((s) => s.path.endsWith(\'.flowbench-new\'))').content).toBe(v2);
    expect(must(p.lock.files[0], 'p.lock.files[0]').sha256).toBe(sha256Hex(v1)); // old entry kept: merge again next time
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
    expect(must(must(after.lock, 'after.lock').files[0], 'after.lock.files[0]').sha256).toBe(sha256Hex(v2));
  });
  it('exists, not in lock (foreign) → conflict; --force → backup', () => {
    const h = tree({ managed: { [A]: v1 } });
    const t = repo({ [A]: 'my own planner\n' });
    const p = planDress(h, t);
    // the harness version goes beside it, as for a conflict on an edited file; the lock does not take it over
    expect(actions(p)).toEqual({ [A]: 'conflict', [A + '.flowbench-new']: 'create' });
    expect(must(p.steps.find((s) => s.path === A), 'p.steps.find((s) => s.path === A)').reason).toContain(`its version goes beside it as ${A}.flowbench-new`);
    expect(p.lock.files).toEqual([]);
    const after = apply(t, p, h);
    expect(after.files[A]).toBe('my own planner\n');
    expect(after.files[A + '.flowbench-new']).toBe(v1);
    // dressing again rewrites nothing while it is unresolved
    expect(actions(planDress(h, after))).toEqual({ [A]: 'conflict', [A + '.flowbench-new']: 'skip' });
    const f = planDress(h, t, { force: true });
    expect(actions(f)).toEqual({ [A]: 'backup' });
    expect(apply(t, f, h).files[A + '.bak']).toBe('my own planner\n');
  });
  it('conflict with replace → the harness version is written over yours, no companion, no backup; other paths untouched', () => {
    const B = '.claude/agents/other.md';
    const h = tree({ managed: { [A]: v1, [B]: 'theirs\n' } });
    const t = repo({ [A]: 'my own planner\n', [B]: 'my own other\n' });
    const p = planDress(h, t, { replace: [A, '.claude/agents/not-in-harness.md'] });
    expect(actions(p)).toEqual({ [A]: 'update', [B]: 'conflict', [B + '.flowbench-new']: 'create' });
    expect(must(p.steps.find((s) => s.path === A), 'step A').reason).toContain('stays in git history');
    expect(p.lock.files.map((f) => f.path)).toEqual([A]);
    const after = apply(t, p, h);
    expect(after.files[A]).toBe(v1);
    expect(after.files[A + '.bak']).toBeUndefined();
    // once replaced, the harness owns it: the next dress has nothing to settle
    expect(actions(planDress(h, after))[A]).toBe('skip');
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
    const S = '.flowbench/bin/fb.sh';
    const p = planDress(tree({ managed: { [S]: '#!/bin/bash\n' }, exec: [S] }), repo());
    expect(p.steps[0]).toMatchObject({ executable: true });
  });
});

describe('once policy', () => {
  const C = '.flowbench/config.env';
  it('absent → create, with --set applied', () => {
    const p = planDress(tree({ configEnv: 'base_branch=main\ntracker=local\n' }), repo(), { set: { tracker: 'jira', extra: 'x' } });
    expect(p.steps[0]).toMatchObject({ path: C, action: 'create', policy: 'once', content: 'base_branch=main\ntracker=jira\nextra=x\n' });
    expect(p.lock.files).toEqual([{ path: C, sha256: sha256Hex('base_branch=main\ntracker=jira\nextra=x\n'), policy: 'once', owner: 'shared' }]);
  });
  it('present → keep (--set ignored; later edits are yours)', () => {
    const h = tree({ configEnv: 'tracker=local\n' });
    const t = dressed(h);
    t.files[C] = 'tracker=github\n';
    const p = planDress(h, t, { set: { tracker: 'jira' } });
    expect(actions(p)).toEqual({ [C]: 'keep' });
    expect(p.lock.files).toEqual(must(t.lock, 't.lock').files);
  });
  it('present, and the harness has keys it lacks → merge: those keys appended with their notes, every line of yours kept', () => {
    const h = tree({ configEnv: '# Values for ship.\n\n# The tests\ntest_command=npm test\n\n# Starts the game\ngame_command=\n\n# Lints\nlint=npm run lint\n' });
    const t = dressed(h);
    t.files[C] = '# Values for ship.\n\n# The tests\ntest_command=pnpm test\n';
    const p = planDress(h, t, { set: { lint: 'eslint .' } });
    expect(p.steps[0]).toMatchObject({ path: C, action: 'merge', policy: 'once', reason: expect.stringContaining('game_command, lint') as unknown });
    expect(must(p.steps[0], 'p.steps[0]').content).toBe('# Values for ship.\n\n# The tests\ntest_command=pnpm test\n\n# Starts the game\ngame_command=\n\n# Lints\nlint=eslint .\n');
    expect(p.lock.files[0]).toMatchObject({ path: C, sha256: sha256Hex(must(must(p.steps[0], 'p.steps[0]').content, 'p.steps[0].content')) });
  });
});

describe('json-merge policy (settings.json)', () => {
  const S = '.claude/settings.json';
  const ours = { permissions: { allow: ['Bash(fb.sh *)', 'Read'], deny: ['Bash(rm -rf *)'] }, model: 'opus', env: { FB: '1' } };
  it('unions permissions (yours first), adds missing keys, never changes scalars, records additions', () => {
    const user = { model: 'sonnet', permissions: { allow: ['Read', 'Bash(npm test)'] } };
    const p = planDress(tree({ settings: ours }), repo({ [S]: JSON.stringify(user, null, 2) + '\n' }));
    const step = must(p.steps.find((s) => s.path === S), 'p.steps.find((s) => s.path === S)');
    expect(step.action).toBe('update');
    expect(JSON.parse(must(step.content, 'step.content'))).toEqual({
      model: 'sonnet',
      permissions: { allow: ['Read', 'Bash(npm test)', 'Bash(fb.sh *)'], deny: ['Bash(rm -rf *)'] },
      env: { FB: '1' },
    });
    expect(mergeOf(p, S)).toEqual({
      path: S,
      policy: 'json-merge',
      owner: 'claude',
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
    expect(JSON.parse(must(must(p.steps[0], 'p.steps[0]').content, 'p.steps[0].content'))).toEqual(ours);
    expect(mergeOf(p, S)).toMatchObject({ created: true });
  });
  it('not JSON → blocker', () => {
    const p = planDress(tree({ settings: ours }), repo({ [S]: '{ nope' }));
    expect(p.blockers.join(' ')).toMatch(/settings\.json is not valid JSON/);
    expect(actions(p)[S]).toBe('conflict');
  });
  it('a tool server of yours by the harness’s name is never merged into: a different one stops the dress, the same one is left as yours', () => {
    const M = '.mcp.json';
    const jira = { type: 'http', url: 'https://mcp.atlassian.com/v1/mcp' };
    const h = tree({ extra: [['payload/mcp.json', M, 'json-merge', JSON.stringify({ mcpServers: { atlassian: jira } }) + '\n']] });
    // theirs runs another program under the same name: our type must not be added into it
    const clash = { mcpServers: { atlassian: { command: 'their-atlassian', args: ['--prod'] }, sentry: { type: 'http', url: 'https://mcp.sentry.dev/mcp' } } };
    const p = planDress(h, repo({ [M]: JSON.stringify(clash, null, 2) + '\n' }));
    expect(actions(p)[M]).toBe('conflict');
    expect(p.blockers).toEqual([expect.stringMatching(/^\.mcp\.json already has a tool server named "atlassian" of yours, .*Rename or remove yours, or make it the same, then dress again\.$/)]);
    expect(p.steps.find((s) => s.path === M)?.content).toBeUndefined();
    // the same definition (keys in another order): nothing to add, nothing recorded, so undress keeps it
    const same = { mcpServers: { atlassian: { url: jira.url, type: 'http' } } };
    const q = planDress(h, repo({ [M]: JSON.stringify(same) + '\n' }));
    expect(q.blockers).toEqual([]);
    expect(actions(q)[M]).toBe('skip');
    expect(mergeOf(q, M)).toBeUndefined();
    // a server of theirs by another name stays beside ours
    const r = planDress(h, repo({ [M]: JSON.stringify({ mcpServers: { sentry: clash.mcpServers.sentry } }) + '\n' }));
    expect(r.blockers).toEqual([]);
    expect(JSON.parse(must(r.steps.find((s) => s.path === M)?.content, 'content'))).toEqual({ mcpServers: { sentry: clash.mcpServers.sentry, atlassian: jira } });
    // an upgrade that changes our own server is ours to change, not a clash
    const d = dressed(h);
    const h2 = tree({ version: '2.0.0', extra: [['payload/mcp.json', M, 'json-merge', JSON.stringify({ mcpServers: { atlassian: { ...jira, url: 'https://mcp.atlassian.com/v2/mcp' } } }) + '\n']] });
    const up = planDress(h2, d);
    expect(up.blockers).toEqual([]);
    expect((JSON.parse(must(up.steps.find((s) => s.path === M)?.content, 'content')) as { mcpServers: { atlassian: { url: string } } }).mcpServers.atlassian.url).toBe('https://mcp.atlassian.com/v2/mcp');
  });
  it('upgrade drops our entries the new harness no longer has, never the user’s', () => {
    const user = { permissions: { allow: ['Read'] } };
    const t = dressed(tree({ settings: ours }), { [S]: JSON.stringify(user, null, 2) + '\n' });
    const ours2 = { permissions: { allow: ['Read'], deny: ['Bash(rm -rf *)'] }, model: 'opus', env: { FB: '1' } };
    const p = planDress(tree({ version: '2.0.0', settings: ours2 }), t);
    expect((JSON.parse(must(must(p.steps[0], 'p.steps[0]').content, 'p.steps[0].content')) as { permissions: { allow: unknown } }).permissions.allow).toEqual(['Read']);
    expect((mergeOf(p, S) as { added: Array<{ pointer: string }> }).added.map((a) => a.pointer)).not.toContain('/permissions/allow/-');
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
    const v = JSON.parse(must(d.files[S], 'd.files[S]')) as { permissions: { allow: string[] } };
    v.permissions.allow.push('Bash(git:*)');
    d.files[S] = JSON.stringify(v, null, 2) + '\n';
    const back = apply(d, planUndress(d), undefined, true);
    expect(JSON.parse(must(back.files[S], 'back.files[S]'))).toEqual({ permissions: { allow: ['Bash(ls:*)', 'Bash(git:*)'] } });
  });
});

describe('md-block policy (CLAUDE.md)', () => {
  const block = (body: string) => `${blockBegin('pad')}\n${body}${blockEnd('pad')}\n`;
  it('absent → create the file with the block', () => {
    const p = planDress(tree({ claudeMd: '## PAD\nUse /pad-run.\n' }), repo());
    expect(p.steps[0]).toMatchObject({ path: 'CLAUDE.md', action: 'create', content: block('## PAD\nUse /pad-run.\n') });
    expect(mergeOf(p, 'CLAUDE.md')).toMatchObject({ policy: 'md-block', owner: 'claude', block: 'pad', created: true });
  });
  it('no markers → append after the user text', () => {
    const p = planDress(tree({ claudeMd: 'ours\n' }), repo({ 'CLAUDE.md': '# My repo\n' }));
    expect(must(p.steps[0], 'p.steps[0]').content).toBe('# My repo\n\n' + block('ours\n'));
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

describe('lines policy (.gitattributes)', () => {
  const GA = '.flowbench/** text eol=lf\n.claude/agents/** text eol=lf\n.claude/skills/** text eol=lf\n';
  const h = tree({ managed: { [A]: v1 }, gitignore: '.work/\n', gitattributes: GA });
  const ga = (p: DressPlan) => p.steps.find((s) => s.path === '.gitattributes');

  it('a repo without one gets .gitattributes with the LF lines; the lock says created', () => {
    const p = planDress(h, repo());
    expect(ga(p)).toMatchObject({ action: 'create', policy: 'lines', content: GA });
    expect(p.lock.gitattributes).toEqual({ added: ['.flowbench/** text eol=lf', '.claude/agents/** text eol=lf', '.claude/skills/** text eol=lf'], created: true });
  });

  it('an existing one keeps the user’s lines and gets only the missing ones', () => {
    const mine = '* text=auto\n*.png binary\n.flowbench/** text eol=lf\n';
    const p = planDress(h, repo({ '.gitattributes': mine }));
    expect(ga(p)).toMatchObject({ action: 'update', content: mine + '.claude/agents/** text eol=lf\n.claude/skills/** text eol=lf\n' });
    expect(p.lock.gitattributes).toEqual({ added: ['.claude/agents/** text eol=lf', '.claude/skills/** text eol=lf'], created: false });
  });

  it('a re-dress is a skip and rewrites nothing', () => {
    const once = dressed(h, { '.gitattributes': '* text=auto\n' });
    const again = planDress(h, once);
    expect(ga(again)).toMatchObject({ action: 'skip' });
    expect(planIsNoop(again, once, h)).toBe(true);
    expect(again.lock.gitattributes).toEqual(must(once.lock, 'once.lock').gitattributes);
  });

  it('undress removes our lines, and the file when we created it', () => {
    const mine = '* text=auto\n';
    const d = dressed(h, { '.gitattributes': mine });
    expect(apply(d, planUndress(d), undefined, true).files['.gitattributes']).toBe(mine);
    const fresh = dressed(h);
    const u = planUndress(fresh);
    expect(ga(u)).toMatchObject({ action: 'delete' });
    expect(apply(fresh, u, undefined, true).files['.gitattributes']).toBeUndefined();
  });

  it('a lock without gitattributes (older dress) reads fine and the harness adds them', () => {
    const old = dressed(tree({ managed: { [A]: v1 }, gitignore: '.work/\n' }));
    expect(must(old.lock, 'old.lock').gitattributes).toBeUndefined();
    expect(planUndress(old).steps.some((s) => s.path === '.gitattributes')).toBe(false);
    const p = planDress(h, old);
    expect(ga(p)).toMatchObject({ action: 'create' });
    expect(p.lock.gitattributes?.created).toBe(true);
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
    expect(planDress(h, t).blockers.join(' ')).toMatch(/dressed with the harness "other".*Undress it first: `flowbench undress <repo>` shows what it would remove, then run it again with --apply\./);
  });
});

describe('whole dress', () => {
  const full = (version = '1.0.0', planner = v1) =>
    tree({
      version,
      managed: { [A]: planner, '.flowbench/bin/fb.sh': '#!/bin/bash\necho hi\n' },
      exec: ['.flowbench/bin/fb.sh'],
      settings: { permissions: { allow: ['Bash(.flowbench/bin/fb.sh *)'] } },
      claudeMd: '## PAD\nRun /ship.\n',
      gitignore: '.work/\n.claude/worktrees/\n*.flowbench-new\n',
      gitattributes: '.flowbench/** text eol=lf\n.claude/agents/** text eol=lf\n',
      configEnv: 'tracker=local\n',
    });
  const userRepo = {
    'README.md': '# app\n',
    '.claude/settings.json': JSON.stringify({ permissions: { allow: ['Read'], deny: ['WebFetch'] }, model: 'sonnet' }, null, 4) + '\n',
    'CLAUDE.md': '# App\n\nBe nice.\n',
    '.gitignore': 'node_modules\n.work/\n',
    '.gitattributes': '* text=auto\n',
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
    expect(p.summary).toMatchObject({ update: 1, skip: 5, keep: 1, create: 0 });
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
  it('live under .flowbench/base/ with a .base suffix, so Claude Code never loads them', () => {
    expect(BASE_DIR).toBe('.flowbench/base/');
    expect(basePath('.claude/skills/ship/SKILL.md')).toBe('.flowbench/base/.claude/skills/ship/SKILL.md.base');
    expect(basePath('.claude/settings.json')).toBe('.flowbench/base/.claude/settings.json.base');
    for (const p of ['.claude/agents/planner.md', '.claude/skills/ship/SKILL.md', '.claude/commands/ship.md', '.claude/settings.json'])
      expect(basePath(p)).not.toMatch(/\.(md|json)$/);
    expect(baseKeyOf('.claude/agents/planner.md.base')).toBe('.claude/agents/planner.md');
    expect(baseKeyOf('.claude/agents/planner.md')).toBeUndefined();
    expect(baseKeyOf('.base')).toBeUndefined();
    expect(LEGACY_BASE_DIR).toBe('.claude/flowbench.base/');
  });
});

describe('several targets', () => {
  const S2 = '.claude/settings.json';
  const both = (version = '1.0.0') =>
    tree({
      version,
      targets: ['claude', 'codex'],
      managed: { [A]: v1 },
      settings: { permissions: { allow: ['Bash(fb.sh *)'] } },
      claudeMd: '## PAD\nRun /ship.\n',
      extra: [
        ['payload/agents-md-block.md', 'AGENTS.md', 'md-block', '## PAD\nRun $ship.\n'],
        ['payload/codex-hooks.json', '.codex/hooks.json', 'json-merge', JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x' }] }] } }) + '\n'],
        ['payload/codex/rules/flowbench.rules', '.codex/rules/flowbench.rules', 'managed', 'prefix_rule(pattern=["git", "push"], decision="forbidden")\n'],
        ['payload/flowbench/agents/planner.md', '.flowbench/agents/planner.md', 'managed', 'role\n'],
      ],
    });
  const claudeOnly = tree({ version: '1.1.0', managed: { [A]: v1 }, settings: { permissions: { allow: ['Bash(fb.sh *)'] } }, claudeMd: '## PAD\nRun /ship.\n' });
  const user = { 'AGENTS.md': '# Agents\n\nMine.\n', 'CLAUDE.md': '# Mine\n', [S2]: '{\n  "model": "opus"\n}\n', '.codex/hooks.json': '{"hooks":{}}\n' };

  it('records targets, an owner per file and one merge per merged file', () => {
    const p = planDress(both(), repo(user));
    expect(p.blockers).toEqual([]);
    expect(p.lock.format).toBe('flowbench.lock/v2');
    expect(p.lock.targets).toEqual(['claude', 'codex']);
    expect(Object.fromEntries(p.lock.files.map((f) => [f.path, f.owner]))).toEqual({ [A]: 'claude', '.codex/rules/flowbench.rules': 'codex', '.flowbench/agents/planner.md': 'shared' });
    expect(must(p.lock.merges, 'p.lock.merges').map((m) => [m.path, m.policy, m.owner])).toEqual([
      ['.claude/settings.json', 'json-merge', 'claude'],
      ['.codex/hooks.json', 'json-merge', 'codex'],
      ['AGENTS.md', 'md-block', 'shared'],
      ['CLAUDE.md', 'md-block', 'claude'],
    ]);
    expect(actions(p)).toMatchObject({ 'AGENTS.md': 'update', 'CLAUDE.md': 'update', '.codex/hooks.json': 'update' });
  });

  it('dropping a target removes its files and takes back its merges; undress gives the repo back', () => {
    const d = apply(repo(user), planDress(both(), repo(user)), both());
    expect(planIsNoop(planDress(both(), d), d, both())).toBe(true);
    const p = planDress(claudeOnly, d);
    expect(actions(p)).toMatchObject({ '.codex/rules/flowbench.rules': 'delete', '.flowbench/agents/planner.md': 'delete', 'AGENTS.md': 'update', '.codex/hooks.json': 'update' });
    const one = apply(d, p, claudeOnly);
    expect(one.files['AGENTS.md']).toBe(user['AGENTS.md']);
    expect(one.files['.codex/hooks.json']).toBe(user['.codex/hooks.json']);
    expect(must(one.lock, 'one.lock').targets).toEqual(['claude']);
    expect(must(must(one.lock, 'one.lock').merges, 'one.lock.merges').map((m) => m.path)).toEqual(['.claude/settings.json', 'CLAUDE.md']);
    const back = apply(d, planUndress(d), undefined, true);
    expect(back.files).toEqual(user);
    expect(back.base).toEqual({});
  });

  it('a file a dropped target created is deleted when nothing else is left in it', () => {
    const d = apply(repo(), planDress(both(), repo()), both());
    expect(d.files['.codex/hooks.json']).toBeDefined();
    const one = apply(d, planDress(claudeOnly, d), claudeOnly);
    expect(one.files['.codex/hooks.json']).toBeUndefined();
    expect(one.files['AGENTS.md']).toBeUndefined();
  });

  it('reads a v1 lock (settings + claudeMd) as merges owned by Claude', () => {
    const h = tree({ settings: { permissions: { allow: ['Bash(fb.sh *)'] } }, claudeMd: 'ours\n' });
    const d = apply(repo(), planDress(h, repo()), h);
    const m = must(must(d.lock, 'd.lock').merges, 'd.lock.merges');
    const v1lock = { ...must(d.lock, 'd.lock'), format: 'flowbench.lock/v1' as const, settings: { path: S2, added: (m[0] as unknown as { added: [] }).added, created: true }, claudeMd: { path: 'CLAUDE.md', block: 'pad', sha256: (m[1] as unknown as { sha256: string }).sha256, created: true } };
    delete (v1lock as { merges?: unknown }).merges;
    delete (v1lock as { targets?: unknown }).targets;
    const old = { ...d, lock: v1lock };
    const back = apply(old, planUndress(old), undefined, true);
    expect(back.files).toEqual({});
    const re = planDress(h, old);
    expect(re.lock.merges).toEqual(m);
    expect(re.steps.every((s) => s.action === 'skip')).toBe(true);
  });
});
