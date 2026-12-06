import { describe, expect, it } from 'vitest';
import { REPO_NAME_RULE, repoFolderName, repoNameProblem } from '../src/repo-name.js';

describe('repository name: one rule for the web app and the server', () => {
  it('takes plain folder names', () => {
    for (const n of ['demo', 'my-app', 'a.b_c', '_x', '9lives']) expect(repoNameProblem(n)).toBeUndefined();
    expect(repoFolderName('demo')).toBe(true);
  });
  it('refuses with words that say how to fix it', () => {
    expect(repoNameProblem('  ')).toBe('Give it a name.');
    for (const n of ['.hidden', 'a/b', 'a b', 'trail.', '..', 'x'.repeat(101)]) expect(repoNameProblem(n)).toBe(REPO_NAME_RULE);
    expect(repoNameProblem('con')).toMatch(/Windows keeps/);
    expect(repoNameProblem('LPT1.txt')).toMatch(/Windows keeps/);
    expect(repoNameProblem('Demo', ['demo'])).toBe('There is already a repository named Demo.');
    expect(repoFolderName(' demo')).toBe(false);
  });
});
