/** ADR-0055 item 7: a contract's version is worked out from its change files, never typed. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: plain JavaScript tooling, with no types of its own
import { changesIn, render, versionsOf } from '../versions.mjs';
import { ENGINE_CONTRACT, ENGINE_CONTRACTS, GATEWAY_CONTRACT } from '../src/index.js';

type Versions = Record<string, { major: number; minor: number; version: string; minors: string[] }>;
const versionsOfT = versionsOf as (c: Record<string, Record<number, string[]>>) => Versions;

describe('contract versions from change files (ADR-0055 item 7)', () => {
  it('a version is the highest major and that major\'s change files but major.md', () => {
    const v = versionsOfT({ gateway: { 1: ['a.md', 'b.md', 'major.md'] }, engine: { 1: ['a.md'], 2: ['major.md'] }, empty: {} });
    expect(v['gateway']).toEqual({ major: 1, minor: 2, version: 'gateway/1.2', minors: ['gateway/1.0', 'gateway/1.1', 'gateway/1.2'] });
    expect(v['engine']?.version).toBe('engine/2.0');
    expect(v['empty']).toBeUndefined();
  });

  it('two PRs that each add a change file give two minors, with no line in common', () => {
    const main = ['major.md', 'v1.01.md'];
    expect(versionsOfT({ gateway: { 1: [...main, 'one.md', 'two.md'] } })['gateway']?.version).toBe('gateway/1.3');
  });

  it('the generated file is what the change files in this tree say, and the contracts speak it', () => {
    const dir = fileURLToPath(new URL('../changes', import.meta.url));
    const text = (render as (v: Versions) => string)(versionsOfT((changesIn as (d: string) => Record<string, Record<number, string[]>>)(dir)));
    expect(readFileSync(fileURLToPath(new URL('../src/versions.gen.ts', import.meta.url)), 'utf8')).toBe(text);
    expect(text).toContain(`gateway: '${GATEWAY_CONTRACT}'`);
    expect(ENGINE_CONTRACTS.at(-1)).toBe(ENGINE_CONTRACT);
    expect(ENGINE_CONTRACTS[0]).toBe('engine/1.0');
  });

  it('until it is generated, a stand-in declares the same names and says which command writes it, with no version in it', () => {
    const stand = readFileSync(fileURLToPath(new URL('../src/versions.gen.d.ts', import.meta.url)), 'utf8');
    const gen = readFileSync(fileURLToPath(new URL('../src/versions.gen.ts', import.meta.url)), 'utf8');
    const names = (t: string): string[] => [...t.matchAll(/export (?:declare )?const (\w+)/g)].map((m) => m[1] ?? '').sort();
    expect(names(stand)).toEqual(names(gen));
    expect(stand).toContain('npm run contracts:versions');
    expect(stand).not.toMatch(/\/\d+\.\d+/);
  });
});
