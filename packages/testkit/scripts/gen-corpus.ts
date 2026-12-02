/**
 * Writes fixtures/generated/<profile>-<seed>.json: workflows from the seeded generator, three per
 * stress profile, that the compiler's corpus test (packages/core/test/corpus.test.ts) compiles,
 * plans and dresses. They are data, kept in the tree, so the compiler's tests never import the
 * test kit (which depends on the compiler). Briefs are kept short: the size of a brief is the
 * wild profile's point, not the compiler's.
 *
 * Run: npx tsx packages/testkit/scripts/gen-corpus.ts
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PROFILES, genWorkflow, rng } from '../src/index.js';

const SEEDS = [1, 2, 3];
const dir = fileURLToPath(new URL('../../../fixtures/generated/', import.meta.url));
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
let n = 0;
for (const p of PROFILES)
  for (const seed of SEEDS) {
    const file = genWorkflow(rng(seed), { ...p.gen, ...(p.gen.taskBytes === undefined ? {} : { taskBytes: 200 }) });
    writeFileSync(`${dir}${p.name}-${String(seed)}.json`, JSON.stringify(file, null, 2) + '\n');
    n += 1;
  }
console.log(`wrote ${String(n)} workflows to ${dir}`);
