/** Exec bits come from the harness, not the file system: a Windows checkout or a zip keeps none,
 *  so readHarness on Windows uses executablesOf. It must give back exactly the compiler's modes. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { KIT } from '../src/index.js';
import { executablesOf } from '../src/node.js';
import { REPO_ROOT } from './helpers.js';

const load = (rel: string): WorkflowFile => JSON.parse(readFileSync(join(REPO_ROOT, rel), 'utf8')) as WorkflowFile;

function check(file: WorkflowFile): void {
  const r = compile(file, { kit: KIT, compilerVersion: 'test' });
  expect(r.ok, JSON.stringify(r.diagnostics)).toBe(true);
  const exe = executablesOf(r.tree!.files);
  for (const f of r.tree!.files) expect(exe.has(f.path), f.path).toBe(f.executable);
}

describe('executablesOf', () => {
  it('matches the compiler on the PAD-like fixture and the skill example', () => {
    check(load('fixtures/pad-like/workflow.json'));
    check(load('skills/flowbench-author/example.workflow.json'));
  });

  it('follows harness.json for bundled agent and skill files, namespace included', () => {
    const f = load('skills/flowbench-author/example.workflow.json');
    f.harness.namespace = 'fb-';
    f.library.agents[0]!.files = [
      { path: 'run.sh', content: 'echo no\n', executable: false },
      { path: 'tool', content: 'echo yes\n', executable: true },
      { path: 'note.md', content: '#!not a script\n' },
    ];
    f.library.skills.push({ name: 'helper', description: 'Helps', instructions: 'Help.', files: [{ path: 'go.py', content: 'print(1)\n', executable: true }] });
    f.library.agents[0]!.skills = ['helper'];
    check(f);
  });
});
