/** ADR-0058 item 2: every file the compiler emits is classed as intent or plumbing, and a compiler or
 *  kit release (plumbing) never changes the intent hash (the pin).
 *
 *  The rule for classing a new file: by author, not by file. What the workflow declares (its agents,
 *  hooks, permission rules, tools) is intent; the mechanism that enforces it (guard code, launch
 *  wrappers, anything the platform adds for itself) is plumbing. A file holding both gets an intent
 *  view in compile/build.ts. */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { FileTree, KitFiles } from '@flowbench/schema';
import { compile, splitBuild, buildKind, intentHash } from '../../src/index.js';
import { COMPILER_VERSION, KIT_STUB } from '../kit-stub.js';
import { must } from '../../src/fault.js';
import { hookCommand, SESSION_RECORDER } from '../../src/compile/perms.js';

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
});
