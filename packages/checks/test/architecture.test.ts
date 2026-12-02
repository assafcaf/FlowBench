import { describe, expect, it } from 'vitest';
import { checkCycles, checkPackage, classify, findCycles, workspaceGraph, type Manifest } from '../src/architecture.js';
import type { Policy, StandardPackage } from '../src/policy.js';

const manifest = (name: string, deps: Record<string, string> = {}, more: Partial<Manifest> = {}): Manifest => ({
  name,
  dependencies: deps,
  devDependencies: {},
  peerDependencies: {},
  optionalDependencies: {},
  ...more,
});

const engine: StandardPackage = {
  name: '@x/engine',
  role: 'core',
  src: { packages: ['@x/contracts'], builtins: [] },
  tooling: { packages: ['vitest'], builtins: ['node:fs'] },
};

const rules = (list: { rule: string; message: string }[]): string[] => list.map((f) => `${f.rule} ${f.message}`);

describe('classify', () => {
  it('tells relative files, built-ins and packages apart', () => {
    expect(classify('./a.js')).toEqual({ kind: 'relative', path: './a.js' });
    expect(classify('..')).toEqual({ kind: 'relative', path: '..' });
    expect(classify('node:fs')).toEqual({ kind: 'builtin', name: 'node:fs', prefixed: true });
    expect(classify('fs/promises')).toEqual({ kind: 'builtin', name: 'node:fs/promises', prefixed: false });
    expect(classify('@x/kit/node')).toEqual({ kind: 'package', name: '@x/kit' });
    expect(classify('vitest/config')).toEqual({ kind: 'package', name: 'vitest' });
  });
});

describe('a standard package', () => {
  it('passes when it declares and imports exactly what its policy allows', () => {
    const files = [
      { path: 'src/index.ts', imports: ['@x/contracts', './state.js'] },
      { path: 'src/state.ts', imports: [] },
      { path: 'test/a.test.ts', imports: ['vitest', 'node:fs', '../src/index.js', '@x/contracts'] },
    ];
    expect(checkPackage('packages/engine', engine, manifest('@x/engine', { '@x/contracts': '0.1.0' }), files, ['vitest'])).toEqual([]);
  });

  it('refuses a dependency the policy does not allow, and a missing one', () => {
    const out = checkPackage('packages/engine', engine, manifest('@x/engine', { '@x/core': '0.1.0' }), [{ path: 'src/a.ts', imports: ['@x/core'] }], ['vitest']);
    expect(rules(out).join('\n')).toMatch(/A2 depends on @x\/core/);
    expect(rules(out).join('\n')).toMatch(/A2 does not declare @x\/contracts/);
    expect(rules(out).join('\n')).toMatch(/A3 imports @x\/core, which architecture.json does not allow in shipped code/);
  });

  it('refuses dev, peer and optional dependencies, and a wrong name', () => {
    const out = checkPackage('packages/engine', engine, manifest('@x/other', { '@x/contracts': '0.1.0' }, { devDependencies: { a: '1.0.0' }, peerDependencies: { b: '1.0.0' }, optionalDependencies: { c: '1.0.0' } }), [{ path: 'src/a.ts', imports: ['@x/contracts'] }], ['vitest']);
    const text = rules(out).join('\n');
    expect(text).toMatch(/is named "@x\/other"/);
    expect(text).toMatch(/a in devDependencies/);
    expect(text).toMatch(/b in peerDependencies/);
    expect(text).toMatch(/c in optionalDependencies/);
  });

  it('refuses a declared dependency no shipped code imports', () => {
    const out = checkPackage('packages/engine', engine, manifest('@x/engine', { '@x/contracts': '0.1.0' }), [{ path: 'test/a.test.ts', imports: ['@x/contracts'] }], ['vitest']);
    expect(rules(out)).toEqual([expect.stringMatching(/^A2 declares @x\/contracts, but no shipped code imports it/)]);
  });

  it('keeps relative imports inside the package, and tests out of shipped code', () => {
    const out = checkPackage('packages/engine', engine, manifest('@x/engine', { '@x/contracts': '0.1.0' }), [
      { path: 'src/a.ts', imports: ['@x/contracts', '../../core/src/x.js', '../test/support.js'] },
      { path: 'test/a.test.ts', imports: ['../src/a.js', '../../other/x.js'] },
    ], ['vitest']);
    const text = rules(out).join('\n');
    expect(text).toMatch(/"\.\.\/\.\.\/core\/src\/x\.js", which is outside its package/);
    expect(text).toMatch(/"\.\.\/test\/support\.js"\. Shipped code never imports tests/);
    expect(text).toMatch(/"\.\.\/\.\.\/other\/x\.js", which is outside its package/);
  });

  it('wants built-ins named with node:, and only the allowed ones', () => {
    const out = checkPackage('packages/engine', engine, manifest('@x/engine', { '@x/contracts': '0.1.0' }), [
      { path: 'src/a.ts', imports: ['@x/contracts', 'fs', 'node:fs'] },
      { path: 'test/a.test.ts', imports: ['node:fs', 'node:child_process'] },
    ], ['vitest']);
    const text = rules(out).join('\n');
    expect(text).toMatch(/imports "fs"\. Name a Node built-in with its prefix: "node:fs"/);
    expect(text).toMatch(/imports node:fs, which architecture.json does not allow in shipped code/);
    expect(text).toMatch(/imports node:child_process, which architecture.json does not allow here/);
    expect(text).not.toMatch(/test\/a\.test\.ts.*node:fs/);
  });

  it('refuses a tooling package outside the policy, and one no root devDependency provides', () => {
    const out = checkPackage('packages/engine', engine, manifest('@x/engine', { '@x/contracts': '0.1.0' }), [
      { path: 'src/a.ts', imports: ['@x/contracts'] },
      { path: 'test/a.test.ts', imports: ['vitest', 'jest'] },
    ], []);
    const text = rules(out).join('\n');
    expect(text).toMatch(/imports jest, which architecture.json does not allow here/);
    expect(text).toMatch(/imports vitest, which no root devDependency provides/);
  });
});

describe('cycles', () => {
  it('finds a cycle, a self-loop, and nothing in a tree', () => {
    const g = new Map<string, string[]>([
      ['a', ['b']],
      ['b', ['c', 'outside']],
      ['c', ['a']],
      ['d', ['d']],
      ['e', ['a']],
    ]);
    expect(findCycles(g)).toEqual([['a', 'b', 'c'], ['d']]);
    expect(findCycles(new Map([['a', ['b']], ['b', []]]))).toEqual([]);
  });

  it('handles a long chain without recursion', () => {
    const g = new Map<string, string[]>();
    for (let i = 0; i < 20_000; i += 1) g.set(`n${String(i)}`, i < 19_999 ? [`n${String(i + 1)}`] : ['n0']);
    expect(findCycles(g)[0]).toHaveLength(20_000);
  });

  const policy = (legacy: string[][]): Policy => ({ standard: { 'packages/engine': engine }, rootTooling: ['vitest'], legacyCycles: legacy });

  it('allows a recorded legacy cycle, and asks to remove one that is gone', () => {
    const g = new Map([['a', ['b']], ['b', ['a']]]);
    expect(checkCycles(g, policy([['b', 'a']]))).toEqual([]);
    expect(rules(checkCycles(new Map([['a', []]]), policy([['a', 'b']])))).toEqual([expect.stringMatching(/legacy cycle a, b is gone/)]);
  });

  it('refuses a new cycle, and any cycle through a standard package even if recorded', () => {
    expect(rules(checkCycles(new Map([['a', ['b']], ['b', ['a']]]), policy([])))).toEqual([expect.stringMatching(/new cycle/)]);
    const g = new Map([['@x/engine', ['b']], ['b', ['@x/engine']]]);
    expect(rules(checkCycles(g, policy([['@x/engine', 'b']])))).toEqual([expect.stringMatching(/a standard package is in it/)]);
  });

  it('builds the graph from every dependency field, workspace packages only', () => {
    const g = workspaceGraph([
      manifest('a', { b: '1.0.0', zod: '4.0.0' }, { devDependencies: { c: '1.0.0' } }),
      manifest('b', {}, { peerDependencies: { a: '1.0.0' }, optionalDependencies: { a: '1.0.0' } }),
      manifest('c'),
    ]);
    expect(g).toEqual(new Map([['a', ['b', 'c']], ['b', ['a']], ['c', []]]));
  });
});
