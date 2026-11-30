import { describe, expect, it } from 'vitest';
import { findBash, NoGitBashError } from '../src/bash.js';

const base = { fromGit: () => undefined, exists: () => false };

describe('the bash that runs fb.sh', () => {
  it('is bash on PATH outside Windows, or FLOWBENCH_BASH', () => {
    expect(findBash({ ...base, platform: 'linux', env: {} })).toBe('bash');
    expect(findBash({ ...base, platform: 'linux', env: { FLOWBENCH_BASH: '/opt/bash' } })).toBe('/opt/bash');
  });
  it('on Windows is Git Bash next to git, then under Program Files, never WSL', () => {
    expect(findBash({ platform: 'win32', env: {}, fromGit: () => 'C:\\Git\\bin\\bash.exe', exists: () => false })).toBe('C:\\Git\\bin\\bash.exe');
    const pf = findBash({ platform: 'win32', env: { ProgramFiles: 'C:\\PF' }, fromGit: () => undefined, exists: (p) => p.endsWith('bash.exe') });
    expect(pf).toMatch(/Git[\\/]bin[\\/]bash\.exe$/);
    expect(() => findBash({ ...base, platform: 'win32', env: {} })).toThrow(NoGitBashError);
    expect(() => findBash({ ...base, platform: 'win32', env: { FLOWBENCH_BASH: 'C:\\Windows\\System32\\bash.exe' } })).toThrow(/WSL/);
  });
});
