/** ADR-0058 item 2: every file the compiler emits is classed as intent or plumbing, and a compiler or
 *  kit release (plumbing) never changes the intent hash (the pin).
 *
 *  The rule for classing a new file: by author, not by file. What the workflow declares (its agents,
 *  hooks, permission rules, tools) is intent; the mechanism that enforces it (guard code, launch
 *  wrappers, anything the platform adds for itself) is plumbing. A file holding both gets an intent
 *  view in compile/build.ts. */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stringify } from 'yaml';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { FileTree, KitFiles } from '@flowbench/schema';
import { compile, splitBuild, buildKind, declaredHooks, freshPlumbing, intentHash, meaningHash } from '../../src/index.js';
import { SESSION_RECORDER, hookCommand, hookOf } from '../../src/compile/perms.js';
import { HOOK_RUNNER } from '../../src/compile/hookrunner.js';
import { COMPILER_VERSION, KIT_STUB } from '../kit-stub.js';
import { must } from '../../src/fault.js';

const at = (p: string) => fileURLToPath(new URL(`../../../../${p}`, import.meta.url));
const json = (p: string) => JSON.parse(readFileSync(at(p), 'utf8')) as unknown;
const DOCS: [string, unknown][] = [
  ...['pad-like/workflow.json', 'pad-like/workflow.targets.json'].map((p) => [p, json(`fixtures/${p}`)] as [string, unknown]),
  ...readdirSync(at('fixtures/generated')).filter((f) => f.endsWith('.json')).map((f) => [f, json(`fixtures/generated/${f}`)] as [string, unknown]),
  ...readdirSync(at('examples/dogfood')).filter((f) => f.endsWith('.workflow.json')).map((f) => [f, json(`examples/dogfood/${f}`)] as [string, unknown]),
];
/** Default (Claude) and all three at once: together they emit every target's files. */
const TARGETS = [['claude'], ['claude', 'codex', 'pi']];
const SLOW = 60_000;
const kitPaths = (k: KitFiles) => new Set(Object.keys(k.files));

function build(doc: unknown, o: { kit?: KitFiles; compilerVersion?: string; targets?: string[]; servers?: 'engine' | 'harness' } = {}): FileTree | undefined {
  const r = compile(doc, { kit: o.kit ?? KIT_STUB, compilerVersion: o.compilerVersion ?? COMPILER_VERSION, ...(o.targets ? { targets: o.targets } : {}), ...(o.servers ? { servers: o.servers } : {}) });
  return r.ok ? r.tree : undefined;
}

describe('build inventory (ADR-0058)', () => {
  it('classes every path the compiler emits, for every fixture, target and server form', () => {
    const unknown = new Set<string>();
    let built = 0;
    for (const [, doc] of DOCS)
      for (const targets of TARGETS)
        for (const servers of ['engine', 'harness'] as const) {
          const tree = build(doc, { targets, servers });
          if (!tree) continue;
          built++;
          for (const p of splitBuild(tree, kitPaths(KIT_STUB)).unknown) unknown.add(p.replace(/\/[^/]+$/, '/…'));
        }
    expect(built).toBeGreaterThan(DOCS.length);
    expect([...unknown].sort()).toEqual([]);
  }, SLOW);

  it('puts the kit, version stamps, lock and origins in plumbing, and the workflow\'s own files in intent', () => {
    const k = kitPaths(KIT_STUB);
    for (const p of ['payload/flowbench/bin/fb.sh', 'install.sh', 'bin/dress.mjs', 'VERSION', 'harness.lock.json', 'origins.json', 'payload/gitattributes.lines']) expect(buildKind(p, k)).toBe('plumbing');
    for (const p of ['payload/settings.json', 'payload/claude/agents/a.md', 'payload/flowbench/workflow.json', 'payload/flowbench/agents/a.md', 'manifest.json', 'payload/pi/extensions/flowbench-guard.ts']) expect(buildKind(p, k)).toBe('intent');
    expect(buildKind('payload/new-thing.json', k)).toBeUndefined();
  });

  it('keeps the intent hash when the compiler version, the kit version or the kit\'s files change, while the tree changes', () => {
    const kit2: KitFiles = {
      version: '9.9.9-other',
      files: { ...KIT_STUB.files, 'payload/flowbench/bin/fb.sh': { content: '#!/usr/bin/env bash\necho other "$*"\n', executable: true } },
    };
    let compared = 0;
    for (const [name, doc] of DOCS)
      for (const targets of TARGETS) {
        const a = build(doc, { targets });
        const b = build(doc, { targets, kit: kit2, compilerVersion: '99.0.0' });
        if (!a || !b) continue;
        compared++;
        const sa = splitBuild(a, kitPaths(KIT_STUB));
        const sb = splitBuild(b, kitPaths(kit2));
        expect(sb.intent.hash, `${name} ${targets.join('+')}`).toBe(sa.intent.hash);
        expect(sb.plumbing.files.map((f) => f.content)).not.toEqual(sa.plumbing.files.map((f) => f.content));
      }
    expect(compared).toBeGreaterThan(0);
  }, SLOW);

  it('changes the intent hash when the workflow changes', () => {
    const doc = structuredClone(DOCS[0]?.[1]) as { harness: { name: string } };
    const a = must(build(doc), 'a');
    doc.harness.name = `${doc.harness.name}-renamed`;
    const b = must(build(doc), 'b');
    expect(splitBuild(b).intent.hash).not.toBe(splitBuild(a).intent.hash);
  });

  it("reads Claude's settings hooks as agent, runtime and script, not the platform's runner or its session record", () => {
    const settings = (hooks: unknown) => [{ path: 'payload/settings.json', content: JSON.stringify({ permissions: { deny: ['Edit(.flowbench/**)'] }, hooks }), policy: 'json-merge' }] as FileTree['files'];
    const pre = (cmd: string) => ({ PreToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: cmd }] }] });
    const a = settings({ SessionStart: [{ hooks: [{ type: 'command', command: SESSION_RECORDER }] }], ...pre(hookCommand('owner', 'bash', '.flowbench/scripts/x.sh')) });
    // the platform's part (the runner's own call, its session record) is not intent
    expect(intentHash(a)).toBe(intentHash(settings(pre(hookCommand('owner', 'bash', '.flowbench/scripts/x.sh')))));
    // the agent, its script and its runtime are
    expect(intentHash(settings(pre(hookCommand('owner', 'bash', '.flowbench/scripts/y.sh'))))).not.toBe(intentHash(a));
    expect(intentHash(settings(pre(hookCommand('other', 'bash', '.flowbench/scripts/x.sh'))))).not.toBe(intentHash(a));
    expect(intentHash(settings(pre(hookCommand('owner', 'sh', '.flowbench/scripts/x.sh'))))).not.toBe(intentHash(a));
  });

  it('hashes file order away and reads a mixed file through its intent view', () => {
    const f = [{ path: 'manifest.json', content: JSON.stringify({ harness: { name: 'x', compilerVersion: '1' } }), policy: 'managed' }, { path: 'payload/AGENTS.md', content: 'a', policy: 'managed' }] as FileTree['files'];
    const g = [{ ...must(f[1], 'f1') }, { ...must(f[0], 'f0'), content: JSON.stringify({ harness: { name: 'x', compilerVersion: '2', kitVersion: '3' } }) }];
    expect(intentHash(g)).toBe(intentHash(f));
  });

  it('lays today’s plumbing over a build an older release made: today’s kit, line files, deny rules, guard code and launch wrappers, the same intent hash', () => {
    const old: KitFiles = { version: '0.0.1-old', files: { ...KIT_STUB.files, 'payload/flowbench/bin/fb.sh': { content: '#!/usr/bin/env bash\necho old "$*"\n', executable: true } } };
    /** What an older release wrote around the workflow's part of each mixed file. */
    const yesterday = (t: FileTree): FileTree => ({
      ...t,
      files: t.files.map((f) => {
        if (f.path === 'payload/pi/extensions/flowbench-guard.ts') return { ...f, content: f.content + '// the old guard code\n' };
        if (f.path === 'payload/flowbench/bin/claude-hook.mjs') return { ...f, content: f.content + '// the old hook runner\n' };
        if (f.path === 'payload/settings.json') {
          const o = JSON.parse(f.content) as { permissions: { deny: string[] } };
          o.permissions.deny = o.permissions.deny.filter((r) => !r.endsWith('(.flowbench/**)'));
          return { ...f, content: JSON.stringify(o, null, 2) + '\n' };
        }
        if (f.path === 'payload/gitignore.lines') return { ...f, content: '.work/\n' };
        return f;
      }),
    });
    const shape = (t: FileTree) => t.files.map((f) => [f.path, f.executable, f.content]);
    let laid = 0;
    let runners = 0;
    for (const [name, doc] of DOCS)
      for (const targets of TARGETS) {
        const then = build(doc, { targets, kit: old, compilerVersion: '0.0.1' });
        const now = build(doc, { targets });
        if (!then || !now) continue;
        laid++;
        if (then.files.some((f) => f.path === 'payload/flowbench/bin/claude-hook.mjs')) runners++;
        const before = yesterday(then);
        for (const p of ['payload/pi/extensions/flowbench-guard.ts', 'payload/flowbench/bin/claude-hook.mjs', 'payload/settings.json', 'payload/gitignore.lines', 'payload/flowbench/bin/fb.sh']) {
          const b = before.files.find((f) => f.path === p);
          if (b) expect(b.content, `${name} ${p} is older`).not.toBe(now.files.find((f) => f.path === p)?.content);
        }
        const fresh = freshPlumbing(before, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION });
        expect(splitBuild(fresh, kitPaths(KIT_STUB)).intent.hash, `${name} ${targets.join('+')}`).toBe(splitBuild(before, kitPaths(old)).intent.hash);
        expect(shape(fresh), `${name} ${targets.join('+')}`).toEqual(shape(now));
        expect(fresh.hash).toBe(now.hash);
        expect(meaningHash(splitBuild(fresh, kitPaths(KIT_STUB)).intent.files)).toBe(meaningHash(splitBuild(before, kitPaths(old)).intent.files));
      }
    expect(laid).toBeGreaterThan(DOCS.length);
    expect(runners, 'a fixture whose agents have hooks, so the hook runner is laid').toBeGreaterThan(0);
  }, SLOW);

  it('leaves a mixed file it cannot read as the build has it, and adds today’s kit files to a build that lacks them', () => {
    const f = (path: string, content: string) => ({ path, content, executable: false, policy: 'managed', lines: [], sources: [], sha256: '' }) as FileTree['files'][number];
    const odd = [
      f('manifest.json', 'not json'),
      f('payload/flowbench/manifest.json', '{"name":"no harness"}'),
      f('payload/claude/settings.json', 'not json'),
      f('payload/codex-hooks.json', '[1]'),
      f('payload/settings.json', '{"hooks":{"PreToolUse":[{"hooks":[{"type":"command","command":"./mine.sh"}]}],"Stop":3}}'),
      f('payload/pi/extensions/flowbench-guard.ts', '// no rules here\n'),
      f('harness.lock.json', '"a string"'),
      // agents' frontmatter this release cannot read as hooks it wires: left as it is
      f('payload/claude/agents/open.md', '---\nname: open\nhooks:\n  Stop: []\n'),
      f('payload/claude/agents/bad.md', '---\nname: bad\nhooks:\n  - : : [\n---\nbody\n'),
      f('payload/claude/agents/nameless.md', '---\nhooks:\n  Stop: []\n---\nbody\n'),
      f('payload/claude/agents/mine.md', '---\nname: mine\nhooks:\n  Stop:\n    - hooks:\n        - type: command\n          command: ./mine.sh\n---\nbody\n'),
      f('payload/claude/agents/none.md', '---\nname: none\n---\nbody\n'),
      f('payload/claude/agents/plain.md', 'no frontmatter\n'),
    ];
    const fresh = freshPlumbing({ files: odd, hash: '', sourceHash: '' }, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION });
    for (const o of odd) expect(fresh.files.find((x) => x.path === o.path)?.content, o.path).toBe(o.content);
    for (const p of Object.keys(KIT_STUB.files)) expect(fresh.files.some((x) => x.path === p), p).toBe(true);
    expect(fresh.files.some((x) => x.path === 'payload/gitignore.lines' || x.path === 'payload/gitattributes.lines')).toBe(false);
  });

  it('reads the Codex hooks file an older release emitted as agent, runtime and script, so a build stored with one keeps its pin', () => {
    const hook = (cmd: string) => [{ path: 'payload/codex-hooks.json', content: JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: cmd }] }] } }), policy: 'managed' }] as FileTree['files'];
    const a = `[ "\${FLOWBENCH_AGENT:-}" = 'owner' ] || exit 0; top="$(git rev-parse --show-toplevel)"; bash "$top/.flowbench/scripts/x.sh" >&2 || exit 2`;
    const b = `[ "\${FLOWBENCH_AGENT:-}" = 'owner' ] || exit 0; top="$(git rev-parse --show-toplevel)"; export FLOWBENCH_CWD="$PWD"; bash "$top/.flowbench/scripts/x.sh" >&2 || exit 2`;
    expect(buildKind('payload/codex-hooks.json')).toBe('intent');
    expect(intentHash(hook(b))).toBe(intentHash(hook(a)));
    expect(intentHash(hook(b.replace('x.sh', 'y.sh')))).not.toBe(intentHash(hook(a)));
    expect(intentHash(hook('./mine.sh'))).not.toBe(intentHash(hook(a)));
  });

  it('names the agents whose hooks a build declares, in every form a release wrote them: Claude’s settings, Pi’s guard, Codex’s old hooks file', () => {
    const doc = must(DOCS.find(([n]) => n === 'pad-like/workflow.targets.json'), 'fixture')[1] as { library: { agents: Array<{ name: string; hooks?: unknown[] }> } };
    const hooked = doc.library.agents.filter((a) => (a.hooks ?? []).length).map((a) => a.name);
    expect(hooked.length).toBeGreaterThan(0);
    const tree = must(build(doc, { targets: ['claude', 'pi'] }), 'tree');
    const named = declaredHooks(tree.files);
    for (const a of hooked) expect(named.some((n) => n === a || n.endsWith(a)), a).toBe(true);
    expect(declaredHooks(tree.files.filter((f) => f.path !== 'payload/settings.json'))).toEqual(named);
    const old = { path: 'payload/codex-hooks.json', content: JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: `[ "\${FLOWBENCH_AGENT:-}" = 'owner' ] || exit 0; top="$(git rev-parse --show-toplevel)"; bash "$top/x.sh" >&2 || exit 2` }] }] } }), policy: 'managed' } as FileTree['files'][number];
    expect(declaredHooks([old])).toEqual(['owner']);
    const junk = ['payload/settings.json', 'payload/codex-hooks.json', 'payload/pi/extensions/flowbench-guard.ts'].map((path) => ({ path, content: 'export const HOOKS: Hook[] = nope;', policy: 'managed' }) as FileTree['files'][number]);
    expect(declaredHooks(junk)).toEqual([]);
  });

  it('wires the hooks an older release put in agents’ frontmatter (never run headless) as today does, and the laid runner blocks the agent’s call at run time', () => {
    const doc = must(DOCS.find(([n]) => n === 'pad-like/workflow.json'), 'fixture')[1];
    const now = must(build(doc), 'today');
    const settingsOf = (t: FileTree) => JSON.parse(must(t.files.find((f) => f.path === 'payload/settings.json'), 'settings').content) as { hooks?: Record<string, Array<{ matcher?: string; hooks: Array<{ command: string }> }>> };
    // what the workflow declares, read from today's wiring
    const declared = Object.entries(settingsOf(now).hooks ?? {}).flatMap(([event, es]) => es.flatMap((e) => e.hooks.flatMap((h) => { const o = hookOf(h.command); return o ? [{ event, ...(e.matcher ? { matcher: e.matcher } : {}), ...o }] : []; })));
    expect(declared.length).toBeGreaterThan(0);
    // the same build as a release before QA P15-5 part 3 wrote it: hooks in each agent's frontmatter, none in settings, no runner
    const OLD = (runtime: string, script: string) => `cwd="$(tr -d '\\n' | grep -o '"cwd"[[:space:]]*:[[:space:]]*"[^"]*"' | head -n 1 | sed 's/^"cwd"[[:space:]]*:[[:space:]]*"//; s/"$//')"; [ -d "$cwd" ] || cwd="$PWD"; export FLOWBENCH_CWD="$cwd"; cd "$cwd"; ${runtime} "$CLAUDE_PROJECT_DIR/${script}" >&2 || exit 2`;
    const then: FileTree = {
      ...now,
      files: now.files.flatMap((f) => {
        if (f.path === 'payload/flowbench/bin/claude-hook.mjs') return [];
        if (f.path === 'payload/settings.json') {
          const { hooks: _h, ...rest } = JSON.parse(f.content) as Record<string, unknown>;
          return [{ ...f, content: JSON.stringify(rest, null, 2) + '\n' }];
        }
        const mine = declared.filter((d) => f.path === `payload/claude/agents/${d.agent}.md`);
        if (!mine.length) return [f];
        const hooks: Record<string, unknown[]> = {};
        for (const d of mine) (hooks[d.event] ??= []).push({ ...(d.matcher ? { matcher: d.matcher } : {}), hooks: [{ type: 'command', command: OLD(d.runtime, d.script) }] });
        const end = f.content.indexOf('\n---\n', 3);
        return [{ ...f, content: `${f.content.slice(0, end)}\n${stringify({ hooks }).replace(/\n$/, '')}${f.content.slice(end)}` }];
      }),
    };
    expect(declaredHooks(then.files)).toEqual([...new Set(declared.map((d) => d.agent))].sort());
    const fresh = freshPlumbing(then, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION });
    // the agents' files are as today writes them, and so is the wiring
    for (const d of declared) expect(fresh.files.find((f) => f.path === `payload/claude/agents/${d.agent}.md`)?.content).toBe(now.files.find((f) => f.path === `payload/claude/agents/${d.agent}.md`)?.content);
    expect(fresh.files.find((f) => f.path === 'payload/flowbench/bin/claude-hook.mjs')?.content.trim()).toBe(HOOK_RUNNER.trim());
    const wired = settingsOf(fresh).hooks ?? {};
    const calls = (h: typeof wired) => Object.entries(h).flatMap(([event, es]) => es.flatMap((e) => e.hooks.map((x) => `${event} ${e.matcher ?? ''} ${x.command}`))).sort();
    expect(calls(wired)).toEqual(calls(settingsOf(now).hooks ?? {}));
    // laying it kept what the build means: the same hooks, however wired; a hook changed after laying does not
    const meaning = (t: FileTree) => meaningHash(splitBuild(t, kitPaths(KIT_STUB)).intent.files);
    expect(meaning(fresh)).toBe(meaning(then));
    expect(meaning(fresh)).toBe(meaning(now));
    const first0 = must(declared[0], 'a hook');
    const tampered = { ...fresh, files: fresh.files.map((f) => (f.path === 'payload/settings.json' ? { ...f, content: f.content.replace(`'${first0.script}'`, `'${first0.script}.other'`) } : f)) };
    expect(tampered.files.find((f) => f.path === 'payload/settings.json')?.content).not.toBe(fresh.files.find((f) => f.path === 'payload/settings.json')?.content);
    expect(meaning(tampered)).not.toBe(meaning(then));

    // at run time: the laid runner blocks the hooked agent's call when its script says no, and lets another agent's through
    const dir = mkdtempSync(join(tmpdir(), 'fb-wired-'));
    const lay = (target: string, content: string) => {
      mkdirSync(dirname(join(dir, target)), { recursive: true });
      writeFileSync(join(dir, target), content);
    };
    lay('.flowbench/bin/claude-hook.mjs', must(fresh.files.find((f) => f.path === 'payload/flowbench/bin/claude-hook.mjs'), 'runner').content);
    const first = must(declared[0], 'a hook');
    lay(first.script, 'echo "FlowBench probe: not allowed" >&2\nexit 1\n');
    const command = must(wired[first.event]?.flatMap((e) => e.hooks).find((h) => hookOf(h.command)?.agent === first.agent), 'wired call').command;
    const probe = (agent_type: string) => spawnSync('sh', ['-c', command], { cwd: dir, input: JSON.stringify({ session_id: 's1', agent_type, cwd: dir, tool_name: 'Bash', tool_input: { command: 'echo probe' } }), env: { ...process.env, CLAUDE_PROJECT_DIR: dir, TMPDIR: dir }, encoding: 'utf8' });
    const blocked = probe(first.agent);
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toContain('FlowBench probe: not allowed');
    expect(probe('someone-else').status).toBe(0);
  });

  it('wires each frontmatter hook once, beside the settings’ own hooks, and keeps what it cannot read', () => {
    const f = (path: string, content: string) => ({ path, content, executable: false, policy: 'managed', lines: [], sources: [], sha256: '' }) as FileTree['files'][number];
    const tail = (script: string) => `cd "$cwd"; bash "$CLAUDE_PROJECT_DIR/${script}" >&2 || exit 2`;
    const settings = { hooks: { Stop: 3, SessionStart: [{ hooks: [{ type: 'command', command: SESSION_RECORDER }] }], PreToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: hookCommand('w', 'bash', '.flowbench/scripts/a.sh') }] }] } };
    const md = `---\nname: w\n${stringify({ hooks: { PreToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: tail('.flowbench/scripts/a.sh') }] }], Stop: [{ hooks: [{ type: 'command', command: tail('.flowbench/scripts/b.sh') }] }] } }).replace(/\n$/, '')}\nmodel: x\n---\nbody\n`;
    const fresh = freshPlumbing({ files: [f('payload/settings.json', JSON.stringify(settings)), f('payload/claude/agents/w.md', md)], hash: '', sourceHash: '' }, { kit: { version: '1.0.0', files: {} }, compilerVersion: COMPILER_VERSION });
    const got = JSON.parse(must(fresh.files.find((x) => x.path === 'payload/settings.json'), 's').content) as { hooks: Record<string, unknown> };
    expect(got.hooks['Stop']).toEqual([{ hooks: [{ type: 'command', command: hookCommand('w', 'bash', '.flowbench/scripts/b.sh') }] }]);
    expect(got.hooks['PreToolUse']).toEqual(settings.hooks.PreToolUse);
    expect(got.hooks['SessionStart']).toEqual(settings.hooks.SessionStart);
    expect(fresh.files.find((x) => x.path === 'payload/claude/agents/w.md')?.content).toBe('---\nname: w\nmodel: x\n---\nbody\n');
    expect(fresh.files.some((x) => x.path === 'payload/flowbench/bin/claude-hook.mjs')).toBe(true);
    // with no settings to wire them into, the agent file is still freed of them and nothing else is made
    const alone = freshPlumbing({ files: [f('payload/claude/agents/w.md', md)], hash: '', sourceHash: '' }, { kit: { version: '1.0.0', files: {} }, compilerVersion: COMPILER_VERSION });
    expect(alone.files.map((x) => x.path)).toEqual(['payload/claude/agents/w.md']);
  });
});
