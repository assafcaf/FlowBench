/** How the Compiler starts (rule A5, docs/compiler-spec.md §6). */
import { NODE_MINIMUM } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { openCompiler, type StartInput } from '../src/index.js';
import { kit, refused } from './support.js';

const theKit = await kit();
const input = (over: Partial<StartInput> = {}): StartInput => ({ nodeVersion: NODE_MINIMUM, env: {}, kit: theKit, onError: () => undefined, version: '0.1.0', ...over });

describe('openCompiler', () => {
  it('starts on the minimum Node with the real kit, naming the compiler and kit (CMP30)', () => {
    const r = openCompiler(input({ env: { PATH: '/usr/bin', FLOWBENCH_REGISTRY_DATA_DIR: '/x' } }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.name).toMatch(/^@flowbench\/core \d+\.\d+\.\d+ · kit \d+\.\d+\.\d+$/);
  });

  it('refuses an older Node, naming both versions (CMP31)', () => {
    expect(refused(openCompiler(input({ nodeVersion: '22.20.0' })), 'incompatible')).toMatch(/22\.20\.0 is older than 24\.11\.0/);
  });

  it('refuses any setting under its prefix (it has none), never echoing a value (CMP32, SE2)', () => {
    const message = refused(openCompiler(input({ env: { FLOWBENCH_COMPILER_DATA_DIR: 'secret-value-123' } })), 'invalid');
    expect(message).toMatch(/FLOWBENCH_COMPILER_DATA_DIR/);
    expect(message).not.toMatch(/secret-value-123/);
  });

  it('refuses a kit that is not a kit, naming what is wrong (CMP33)', () => {
    expect(refused(openCompiler(input({ kit: undefined })), 'invalid')).toMatch(/not a kit/);
    expect(refused(openCompiler(input({ kit: { version: '1', files: {} } })), 'invalid')).toMatch(/version/);
    expect(refused(openCompiler(input({ kit: { version: '1.0.0', files: { '../x': { content: '', executable: false } } } })), 'invalid')).toMatch(/files\.\.\.\/x/);
  });
});
