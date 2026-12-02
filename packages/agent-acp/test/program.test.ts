import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findProgram } from '../src/index.js';

describe('finding the agent program', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fb-prog-'));
  const tool = join(dir, 'tool');
  writeFileSync(tool, '#!/bin/sh\n');
  chmodSync(tool, 0o755);
  const plain = join(dir, 'plain');
  writeFileSync(plain, 'x');
  chmodSync(plain, 0o644);
  writeFileSync(join(dir, 'win.CMD'), 'x');
  mkdirSync(join(dir, 'folder'));

  // POSIX rules on a POSIX host: Windows has no execute bit to test, and its paths are not POSIX paths
  it.skipIf(process.platform === 'win32')('finds an absolute path or a name on PATH, and only an executable file', async () => {
    expect(await findProgram(tool, {}, 'linux')).toBe(tool);
    expect(await findProgram('tool', { PATH: `/nowhere:${dir}` }, 'linux')).toBe(tool);
    expect(await findProgram(plain, {}, 'linux')).toBeUndefined();
    expect(await findProgram(join(dir, 'folder'), {}, 'linux')).toBeUndefined();
    expect(await findProgram('missing', { PATH: dir }, 'linux')).toBeUndefined();
    expect(await findProgram('tool', {}, 'linux')).toBeUndefined();
    expect(await findProgram('./tool', { PATH: dir }, 'linux')).toBeUndefined();
  });

  it('on Windows, tries PATHEXT and needs no execute bit', async () => {
    expect(await findProgram('win', { Path: dir, PATHEXT: '.EXE;.CMD' }, 'win32')).toBe(join(dir, 'win.CMD'));
    expect(await findProgram(join(dir, 'win'), {}, 'win32')).toBe(join(dir, 'win.CMD'));
    expect(await findProgram(plain, {}, 'win32')).toBe(plain);
    expect(await findProgram(join(dir, 'none'), {}, 'win32')).toBeUndefined();
  });
});
