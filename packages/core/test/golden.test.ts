/**
 * Golden: compile(fixtures/pad-like/workflow.json) equals fixtures/pad-like/golden/ byte for byte
 * for every generated file; kit files are compared to the kit passed in (a stub here), so kit
 * edits never churn the golden. `npm run golden:update` (UPDATE_GOLDEN=1) rewrites the folder.
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compile } from '../src/index.js';
import { COMPILER_VERSION, KIT_STUB } from './kit-stub.js';

const FIXTURE = fileURLToPath(new URL('../../../fixtures/pad-like/', import.meta.url));
const GOLDEN = join(FIXTURE, 'golden');
const UPDATE = process.env.UPDATE_GOLDEN === '1';

function walk(dir: string): string[] {
  let out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    out = statSync(p).isDirectory() ? out.concat(walk(p)) : out.concat(relative(GOLDEN, p).split('\\').join('/'));
  }
  return out;
}

describe('golden', () => {
  const r = compile(JSON.parse(readFileSync(join(FIXTURE, 'workflow.json'), 'utf8')), { kit: KIT_STUB, compilerVersion: COMPILER_VERSION });
  const files = r.tree!.files;
  const isKit = (f: (typeof files)[number]) => f.sources.every((s) => s.kind === 'kit');
  const generated = files.filter((f) => !isKit(f));

  if (UPDATE) {
    rmSync(GOLDEN, { recursive: true, force: true });
    for (const f of generated) {
      mkdirSync(dirname(join(GOLDEN, f.path)), { recursive: true });
      writeFileSync(join(GOLDEN, f.path), f.content);
    }
  }

  it('has the same generated files as the golden folder', () => {
    expect(walk(GOLDEN).sort()).toEqual(generated.map((f) => f.path).sort());
  });

  it.each(generated.map((f) => [f.path, f] as const))('%s matches the golden byte for byte', (path, f) => {
    expect(f.content).toBe(readFileSync(join(GOLDEN, path), 'utf8'));
  });

  it('kit files equal the kit passed in', () => {
    const kit = files.filter(isKit);
    expect(kit.map((f) => f.path).sort()).toEqual(Object.keys(KIT_STUB.files).sort());
    for (const f of kit) expect(f.content).toBe(KIT_STUB.files[f.path]!.content);
  });
});
