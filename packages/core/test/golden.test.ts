/**
 * Golden: compile(fixtures/pad-like/workflow.json) equals fixtures/pad-like/<golden>/ byte for
 * byte for every generated file, for each target set: `golden/` (Claude, the default),
 * `golden-codex/`, `golden-pi/` and `golden-multi/` (all three). Kit files are compared to the
 * kit passed in (a stub here), so kit edits never churn a golden. `npm run golden:update`
 * (UPDATE_GOLDEN=1) rewrites the folders.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { FileEntry } from '@flowbench/schema';
import { compile, ownerOf, targetOf } from '../src/index.js';
import { COMPILER_VERSION, KIT_STUB } from './kit-stub.js';

const FIXTURE = fileURLToPath(new URL('../../../fixtures/pad-like/', import.meta.url));
const UPDATE = process.env.UPDATE_GOLDEN === '1';
const SRC = JSON.parse(readFileSync(join(FIXTURE, 'workflow.json'), 'utf8')) as unknown;

const SETS: Array<{ dir: string; targets?: string[] }> = [
  { dir: 'golden' },
  { dir: 'golden-codex', targets: ['codex'] },
  { dir: 'golden-pi', targets: ['pi'] },
  { dir: 'golden-multi', targets: ['claude', 'codex', 'pi'] },
];

function walk(root: string, dir = root): string[] {
  let out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    out = statSync(p).isDirectory() ? out.concat(walk(root, p)) : out.concat(relative(root, p).split('\\').join('/'));
  }
  return out;
}

const isKit = (f: FileEntry) => f.sources.every((s) => s.kind === 'kit');
function generatedFor(targets?: string[]): FileEntry[] {
  const r = compile(SRC, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION, ...(targets ? { targets } : {}) });
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r.tree!.files.filter((f) => !isKit(f));
}

for (const set of SETS) {
  describe(set.dir, () => {
    const GOLDEN = join(FIXTURE, set.dir);
    const r = compile(SRC, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION, ...(set.targets ? { targets: set.targets } : {}) });
    const files = r.tree!.files;
    const generated = files.filter((f) => !isKit(f));

    if (UPDATE) {
      rmSync(GOLDEN, { recursive: true, force: true });
      for (const f of generated) {
        mkdirSync(dirname(join(GOLDEN, f.path)), { recursive: true });
        writeFileSync(join(GOLDEN, f.path), f.content);
      }
    }

    it('has the same generated files as the golden folder', () => {
      expect(existsSync(GOLDEN) ? walk(GOLDEN).sort() : []).toEqual(generated.map((f) => f.path).sort());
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
}

/** Files that describe the target set itself (or every file), so they differ per set by design. */
const PER_SET = new Set(['README.md', 'harness.lock.json', 'origins.json']);

describe('emitted once', () => {
  const single = new Map(SETS.filter((s) => s.targets?.length !== 3).map((s) => [s.dir, new Map(generatedFor(s.targets).map((f) => [f.path, f.content]))]));
  const multi = generatedFor(['claude', 'codex', 'pi']);

  it('every file of the three-target harness is byte-identical to the same file of a one-target harness', () => {
    const odd: string[] = [];
    for (const f of multi) {
      if (PER_SET.has(f.path)) continue;
      const same = [...single.values()].filter((m) => m.has(f.path));
      if (!same.length || same.some((m) => m.get(f.path) !== f.content)) odd.push(f.path);
    }
    expect(odd).toEqual([]);
  });

  it('a target-owned file comes only from its own target; shared files are shared', () => {
    for (const f of multi) {
      const owner = ownerOf(targetOf(f.path) ?? f.path);
      if (owner === 'shared') continue;
      const own = owner === 'claude' ? 'golden' : `golden-${owner}`;
      expect(single.get(own)!.has(f.path), `${f.path} (owner ${owner})`).toBe(true);
    }
  });
});
