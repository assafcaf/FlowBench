/**
 * Golden harnesses (docs/compiler-spec.md §7): for every example, the harness hash and every file's
 * place, policy, mode and hash, as committed in test/golden/<name>.json. A change to the compiler or
 * the kit that changes a harness fails here until the golden is rewritten on purpose
 * (`npm run golden:update`) and the diff is reviewed. The run plans' goldens are the engine's
 * (examples/dogfood/*.runplan.json, fixtures/pad-like/runplan.json), checked in compile.test.ts.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ask, compiler, doc, NAMES } from './support.js';

const { compiler: c } = await compiler();
const UPDATE = process.env['UPDATE_GOLDEN'] === '1';

describe('golden harnesses', () => {
  it.each(NAMES)('%s compiles to its golden harness (GLD1)', (name) => {
    const h = ask(c, 'harness.compile', { doc: doc(name) });
    if (!h.runnable) throw new Error('did not compile');
    const index = {
      compiler: h.compiler,
      harness: h.harness,
      source: h.source,
      targets: h.targets,
      files: h.files.map((f) => ({ path: f.path, ...(f.target === undefined ? {} : { target: f.target }), policy: f.policy, mode: f.executable ? '755' : '644', sha256: f.sha256 })),
    };
    const file = fileURLToPath(new URL(`./golden/${name}.json`, import.meta.url));
    const text = `${JSON.stringify(index, null, 2)}\n`;
    if (UPDATE) writeFileSync(file, text);
    expect(existsSync(file), `${file} is missing: run npm run golden:update and review it`).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(text);
  });
});
