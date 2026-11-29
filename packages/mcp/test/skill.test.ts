/** The authoring skill: the repo copy under .claude/skills/ equals skills/, and it is well formed. */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { validate } from '@flowbench/core';
import { TOOLS } from '../src/index.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SRC = join(ROOT, 'skills/flowbench-author');
const INSTALLED = join(ROOT, '.claude/skills/flowbench-author');

function walk(dir: string): string[] {
  return readdirSync(dir)
    .flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]))
    .map((p) => relative(dir, p))
    .sort();
}

describe('flowbench-author skill', () => {
  it('is installed for this repo byte for byte', () => {
    expect(walk(INSTALLED)).toEqual(walk(SRC));
    for (const f of walk(SRC)) expect(readFileSync(join(INSTALLED, f), 'utf8'), f).toBe(readFileSync(join(SRC, f), 'utf8'));
  });

  it('has name and description frontmatter, and links only files it ships', () => {
    const md = readFileSync(join(SRC, 'SKILL.md'), 'utf8');
    const fm = /^---\n([\s\S]*?)\n---\n/.exec(md)?.[1] ?? '';
    expect(fm).toMatch(/^name: flowbench-author$/m);
    const desc = /^description: (.+)$/m.exec(fm)?.[1] ?? '';
    expect(desc.length).toBeGreaterThan(50);
    expect(desc.length).toBeLessThan(1024);
    expect(md.split('\n').length).toBeLessThan(500);
    for (const [, link] of md.matchAll(/\]\(([^)#:]+)\)/g)) expect(walk(SRC), link).toContain(link);
  });

  it('names only tools the server has', () => {
    const text = walk(SRC).filter((f) => f.endsWith('.md')).map((f) => readFileSync(join(SRC, f), 'utf8')).join('\n');
    const named = new Set([...text.matchAll(/`(get_schema|list_examples|get_example|new_workflow|describe|list_library|[a-z]+_library_entry|set_harness|add_workflow|[a-z]+_step|connect|disconnect|set_loop|validate|compile_preview|diff)`/g)].map((m) => m[1]!));
    const have = new Set(TOOLS.map((t) => t.name));
    for (const n of named) expect(have, n).toContain(n);
  });

  it('ships a minimal example that validates clean', () => {
    expect(validate(JSON.parse(readFileSync(join(SRC, 'example.workflow.json'), 'utf8')))).toEqual([]);
  });
});
