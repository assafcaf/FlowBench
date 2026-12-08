/**
 * The checks end to end, on small repositories written to a temporary folder: what `main` prints
 * and the exit code it gives, for a clean tree, a tree with findings, and a tree the checks can't read.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NODE_MINIMUM } from '@flowbench/contracts';
import { CheckFault, formatFindings, type Finding } from '../src/findings.js';
import { HANG_ONLY_LINE, checkJoined } from '../src/joined.js';
import { main } from '../src/main.js';
import { WALK_LIMITS, decisionFiles, fileOnMain, sourceFiles, tsFiles, workspaceDirs } from '../src/tree.js';
import { contracts } from '../src/run.js';

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'fb-checks-'));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const json = (v: unknown): string => JSON.stringify(v, null, 2);
const engines = { node: `>=${NODE_MINIMUM}` };
const THRESHOLDS = `${HANG_ONLY_LINE}\nexport default { test: { ...HANG_ONLY, coverage: { thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 } } } };\n`;
const ADR = `# ADR-0001: Record decisions\n\n- **Status:** Accepted\n- **Date:** 2026-12-02\n- **Decided by:** assaf\n\n## Context\n\nx\n\n## Decision\n\nx\n\n## Consequences\n\nx\n\n## Alternatives considered\n\nx\n`;

function cleanRepo(over: Record<string, string> = {}): string {
  return repo({
    'package.json': json({ name: 'root', version: '0.0.0', engines, workspaces: ['packages/*'], devDependencies: { vitest: '5.1.2' } }),
    'architecture.json': json({
      standard: { 'packages/a': { name: '@x/a', role: 'a', src: { packages: ['zod'], builtins: [] }, tooling: { packages: ['vitest'], builtins: [] } } },
      rootTooling: ['vitest'],
      legacyCycles: [],
    }),
    'packages/a/package.json': json({ name: '@x/a', version: '0.1.0', engines, dependencies: { zod: '4.6.7' } }),
    'packages/a/tsconfig.json': json({ extends: '../../tsconfig.strict.json' }),
    'packages/a/vitest.config.ts': THRESHOLDS,
    'packages/a/src/index.ts': "import { z } from 'zod';\nexport const s = z.string();\n",
    'packages/a/test/a.test.ts': "import { it } from 'vitest';\nimport { s } from '../src/index.js';\nit('x', () => s);\n",
    'packages/legacy/package.json': json({ name: '@x/legacy', version: '1.0.0', dependencies: { lodash: '^4' } }),
    'eslint.config.js': "const STANDARD_FILES = ['packages/a/**/*.ts'];\n",
    'docs/stack.md': `| Package | Version |\n|---|---|\n| \`node\` | \`${NODE_MINIMUM}\` |\n| \`vitest\` | \`5.1.2\` |\n| \`zod\` | \`4.6.7\` |\n`,
    '.nvmrc': `${NODE_MINIMUM}\n`,
    '.npmrc': '# no install scripts\nignore-scripts=true\n',
    '.github/workflows/ci.yml': `jobs:\n  gate:\n    strategy:\n      matrix:\n        node: ['${NODE_MINIMUM}', '99.0.0']\n`,
    'docs/decisions/README.md': '| [0001-record-decisions.md](0001-record-decisions.md) | x | Accepted |\n',
    'docs/decisions/0001-record-decisions.md': ADR,
    ...over,
  });
}

function run(args: string[], root: string): { code: number; out: string; err: string } {
  let out = '';
  let err = '';
  const code = main(args, root, {
    out: (t) => {
      out += t;
    },
    err: (t) => {
      err += t;
    },
  });
  return { code, out, err };
}

describe('the checks on a whole tree', () => {
  it('pass a clean tree and say so', () => {
    const r = run([], cleanRepo());
    expect(r).toEqual({ code: 0, out: 'architecture: clean\ncontracts: clean\ndecisions: clean\ndeployment: clean\nstack: clean\noverlays: clean\nreasons: clean\nwaiting for assaf: 0 decisions and 0 assumptions.\n', err: '' });
  });

  it('report findings and exit 1', () => {
    const root = cleanRepo({
      'packages/a/package.json': json({ name: '@x/a', version: '0.1.0', engines, dependencies: { zod: '^4.6.7' } }),
      'packages/a/src/index.ts': "import { readFileSync } from 'node:fs';\nimport { z } from 'zod';\nexport const s = [z, readFileSync];\n",
    });
    const r = run(['architecture', 'stack'], root);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/architecture: 1 finding\nA3 {2}packages\/a\/src\/index\.ts: imports node:fs/);
    expect(r.out).toMatch(/stack: 2 findings/);
    expect(r.out).toMatch(/a range/);
  });

  it('contracts --write hands the shapes file to the caller, and needs a place to write it', () => {
    let written = '';
    const code = main(['contracts', '--write'], cleanRepo(), { out: () => undefined, err: () => undefined, writeShapes: (t) => (written = t) });
    expect(code).toBe(0);
    expect(written).toMatch(/^\{\n {2}"assistant-api\.ts": \{\n {4}"version": "assistant-api\/1",/);
    expect(run(['contracts', '--write'], cleanRepo())).toMatchObject({ code: 2, err: expect.stringMatching(/needs a place to write/) as unknown });
  });

  it('the contracts check reads the real tree: its kept shapes against main, through git', () => {
    const real = join(import.meta.dirname, '..', '..', '..');
    expect(tsFiles(real, 'packages/contracts/src')).toContain('readers.ts');
    expect(tsFiles(real, 'packages/nothing-here')).toEqual([]);
    expect(fileOnMain(real, 'packages/contracts/package.json', 'HEAD')).toMatchObject({ text: expect.stringMatching(/@flowbench\/contracts/) as unknown });
    expect(fileOnMain(real, 'no/such/file', 'HEAD')).toEqual({ absent: true });
    expect(fileOnMain(real, 'packages/contracts/package.json', 'no-such-ref-anywhere')).toMatchObject({ unreadable: expect.stringMatching(/cannot find no-such-ref-anywhere/) as unknown });
    expect(contracts(real, 'HEAD').filter((f) => f.rule !== 'A8' || !/differs|is missing/.test(f.message))).toEqual([]);
  });

  it('refuses an unknown check with exit 2', () => {
    expect(run(['styles'], cleanRepo())).toMatchObject({ code: 2, err: expect.stringMatching(/Unknown check: styles/) as unknown });
  });

  it('notes a policy package that is not in the tree yet', () => {
    const root = cleanRepo({
      'architecture.json': json({
        standard: {
          'packages/a': { name: '@x/a', role: 'a', src: { packages: ['zod'], builtins: [] }, tooling: { packages: ['vitest'], builtins: [] } },
          'packages/later': { name: '@x/later', role: 'later', src: { packages: [], builtins: [] }, tooling: { packages: [], builtins: [] } },
        },
        rootTooling: ['vitest', 'jest'],
        legacyCycles: [],
      }),
    });
    const r = run(['architecture'], root);
    expect(r.out).toMatch(/note: packages\/later is in architecture\.json but not in this tree yet/);
    expect(r.out).toMatch(/lists jest as root tooling, but the root package\.json has no such devDependency/);
  });

  it('wants one version of each dependency across standard packages, and a register', () => {
    const root = cleanRepo({
      'architecture.json': json({
        standard: {
          'packages/a': { name: '@x/a', role: 'a', src: { packages: ['zod'], builtins: [] }, tooling: { packages: ['vitest'], builtins: [] } },
          'packages/b': { name: '@x/b', role: 'b', src: { packages: ['@x/a', 'zod'], builtins: [] }, tooling: { packages: [], builtins: [] } },
        },
        rootTooling: ['vitest'],
        legacyCycles: [],
      }),
      'packages/b/package.json': json({ name: '@x/b', version: '0.1.0', engines, dependencies: { '@x/a': '0.1.0', zod: '4.7.0' } }),
      'packages/b/src/index.ts': "import '@x/a';\nimport 'zod';\n",
      'docs/stack.md': '',
      '.github/workflows/ci.yml': 'jobs: {}\n',
    });
    const out = run(['stack'], root).out;
    expect(out).toMatch(/pins zod at 4\.7\.0, but another package pins it at 4\.6\.7/);
    expect(out).toMatch(/no "node: \[\.\.\.\]" matrix line/);
    const noRegister = cleanRepo({ 'docs/stack.md': '' });
    rmSync(join(noRegister, 'docs/stack.md'));
    rmSync(join(noRegister, '.github/workflows/ci.yml'));
    expect(run(['stack'], noRegister).out).toMatch(/docs\/stack\.md: is missing/);
  });

  it('fault, never pass, when a file the checks need is missing or malformed', () => {
    const noPolicy = cleanRepo();
    rmSync(join(noPolicy, 'architecture.json'));
    expect(() => run(['architecture'], noPolicy)).toThrow(CheckFault);
    expect(() => run(['architecture'], cleanRepo({ 'architecture.json': '{ not json' }))).toThrow(/not valid JSON/);
    expect(() => run(['architecture'], cleanRepo({ 'architecture.json': json({ standard: {}, rootTooling: [], legacyCycles: [], extra: 1 }) }))).toThrow(/not what the checks expect/);
    expect(() => run(['stack'], cleanRepo({ 'package.json': json({ name: 'root', version: '0.0.0', workspaces: ['packages/**'] }) }))).toThrow(/is not of the form <dir>\/\*/);
  });
});

describe('install scripts and approvals', () => {
  it('wants .npmrc to turn install scripts off', () => {
    expect(run(['stack'], cleanRepo({ '.npmrc': 'ignore-scripts=false\n' })).out).toMatch(/TS4 {2}\.npmrc: does not say "ignore-scripts=true"/);
    const none = cleanRepo();
    rmSync(join(none, '.npmrc'));
    expect(run(['stack'], none).out).toMatch(/TS4 {2}\.npmrc: is missing/);
  });

  it('lists what waits for assaf: Proposed decisions and assumptions', () => {
    const root = cleanRepo({
      'docs/decisions/0002-next.md': ADR.replace('ADR-0001: Record decisions', 'ADR-0002: Next').replace('**Status:** Accepted', '**Status:** Proposed').replace('**Decided by:** assaf', '**Decided by:** waiting for assaf'),
      'docs/decisions/README.md': '| [0001-record-decisions.md](0001-record-decisions.md) | x | Accepted |\n| [0002-next.md](0002-next.md) | x | Proposed |\n',
      'docs/assumptions.md': '| # | What | Why | Status |\n|---|---|---|---|\n| E1 | a | b | Proposed |\n| E2 | a | b | Approved |\n| W3 | a | b | Proposed. The most important. |\n',
    });
    expect(run(['decisions'], root).out).toBe('decisions: clean\nwaiting for assaf: 1 decision (ADR-0002) and 2 assumptions (E1, W3).\n');
  });
});

describe('reading the tree', () => {
  it('lists workspaces, skipping folders without a package.json and parents that are missing', () => {
    const root = cleanRepo({ 'packages/empty/README.md': 'x' });
    expect(workspaceDirs(root, ['packages/*', 'apps/*'])).toEqual(['packages/a', 'packages/legacy']);
  });

  it('reads imports, skipping node_modules, dist and dot folders', () => {
    const root = cleanRepo({
      'packages/a/node_modules/x/index.js': "import 'y';",
      'packages/a/dist/index.js': "import 'y';",
      'packages/a/.cache/x.ts': "import 'y';",
      'packages/a/README.md': "import 'y';",
      'packages/a/src/dyn.ts': "export const m = await import('node:fs');\nexport * from './index.js';\n",
    });
    expect(sourceFiles(root, 'packages/a')).toEqual([
      { path: 'src/dyn.ts', imports: ['node:fs', './index.js'] },
      { path: 'src/index.ts', imports: ['zod'] },
      { path: 'test/a.test.ts', imports: ['vitest', '../src/index.js'] },
      { path: 'vitest.config.ts', imports: [] },
    ]);
  });

  it('faults at its bounds, and on a package that is a file', () => {
    // small bounds, so the test writes a handful of files on every platform; the real bounds are WALK_LIMITS
    const small = { depth: 2, files: 5 };
    expect(WALK_LIMITS).toEqual({ depth: 16, files: 5000 });
    const deep = cleanRepo({ 'packages/a/src/d0/d1/d2/x.ts': '' });
    expect(() => sourceFiles(deep, 'packages/a', small)).toThrow(/nested deeper than 2 folders/);
    expect(sourceFiles(cleanRepo({ 'packages/a/src/d0/x.ts': '' }), 'packages/a', small).length).toBe(4);
    const many = cleanRepo({ 'packages/a/src/f0.ts': '', 'packages/a/src/f1.ts': '', 'packages/a/src/f2.ts': '' });
    expect(() => sourceFiles(many, 'packages/a', small)).toThrow(/more than 5 code files/);
    expect(() => sourceFiles(cleanRepo({ 'packages/file': 'x' }), 'packages/file')).toThrow(/is not a folder/);
  });

  it('lists decisions, and none when the folder is missing', () => {
    expect(decisionFiles(cleanRepo()).map((d) => d.file)).toEqual(['0001-record-decisions.md']);
    const none = cleanRepo();
    rmSync(join(none, 'docs/decisions'), { recursive: true });
    expect(decisionFiles(none)).toEqual([]);
    expect(run(['decisions'], none).out).toMatch(/README\.md: is missing/);
  });
});

describe('joining the standard', () => {
  const COVERAGE = "coverage: { provider: 'v8', thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 } }";
  const joined = { tsconfig: '{ "extends": "../../tsconfig.strict.json" }', eslintConfig: "'packages/a/**/*.ts'" };
  const config = (body: string): string => `import { defineConfig } from 'vitest/config';\n\n${HANG_ONLY_LINE}\n\nexport default defineConfig({\n  test: {\n${body}\n  },\n});\n`;
  const r8 = (vitestConfig: string | undefined): Finding[] => checkJoined('packages/a', { ...joined, vitestConfig }).filter((f) => f.rule === 'R8');

  it('wants the strict tsconfig, the strict lint globs, the coverage thresholds and the hang-only limit', () => {
    const out = checkJoined('packages/a', { tsconfig: '{}', vitestConfig: undefined, eslintConfig: '' });
    expect(out.map((f) => f.rule)).toEqual(['R1', 'R2', 'R9', 'R8']);
    expect(checkJoined('packages/a', { tsconfig: undefined, vitestConfig: 'thresholds: { lines: 80 }', eslintConfig: "'packages/a/**/*.ts'" }).map((f) => f.rule)).toEqual(['R1', 'R9', 'R8']);
  });

  it('takes a config that defines the one hang-only line and spreads it', () => {
    expect(checkJoined('packages/a', { ...joined, vitestConfig: config(`    ...HANG_ONLY,\n    ${COVERAGE},`) })).toEqual([]);
  });

  it('refuses a missing config', () => {
    const out = r8(undefined);
    expect(out.map((f) => f.where)).toEqual(['packages/a/vitest.config.ts']);
    expect(out[0]?.message).toContain(HANG_ONLY_LINE);
  });

  it('refuses a config that sets its own testTimeout instead of spreading the line', () => {
    const own = `import { defineConfig } from 'vitest/config';\nconst slow = process.platform === 'win32';\nexport default defineConfig({ test: { testTimeout: slow ? 120_000 : 30_000, hookTimeout: slow ? 120_000 : 30_000, ${COVERAGE} } });\n`;
    expect(r8(own)).toHaveLength(1);
    expect(r8(config(`    ...HANG_ONLY,\n    testTimeout: 60_000,`))).toHaveLength(1);
    expect(r8(config(`    ...HANG_ONLY,\n    hookTimeout: 60_000,`))).toHaveLength(1);
  });

  it('refuses a config that defines the line but never spreads it, or changes its numbers', () => {
    expect(r8(config(`    ${COVERAGE},`))).toHaveLength(1);
    expect(r8(config('    ...HANG_ONLY,').replace('120_000', '60_000'))).toHaveLength(1);
  });

  it('prints findings in a stable order', () => {
    expect(formatFindings([
      { rule: 'TS1', where: 'b', message: 'y' },
      { rule: 'A1', where: 'z', message: 'x' },
      { rule: 'TS1', where: 'a', message: 'y' },
      { rule: 'TS1', where: 'a', message: 'x' },
    ])).toBe('A1  z: x\nTS1  a: x\nTS1  a: y\nTS1  b: y');
  });
});
