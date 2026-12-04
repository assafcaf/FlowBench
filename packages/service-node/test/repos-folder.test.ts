import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { foldersIn, repoFolder, repoFolderName, reposWith } from '../src/index.js';

/** A repositories folder: `app` and `lib` are git repositories (lib as a worktree's .git file), `notes` is not, `.hidden` and `a b` are skipped, `file` is a file. */
function folder(): string {
  const root = mkdtempSync(join(tmpdir(), 'fb-repos-'));
  mkdirSync(join(root, 'app', '.git'), { recursive: true });
  mkdirSync(join(root, 'lib'));
  writeFileSync(join(root, 'lib', '.git'), 'gitdir: /elsewhere\n');
  mkdirSync(join(root, 'notes'));
  mkdirSync(join(root, '.hidden', '.git'), { recursive: true });
  mkdirSync(join(root, 'a b', '.git'), { recursive: true });
  writeFileSync(join(root, 'file'), '');
  return root;
}

describe('the repositories folder (ADR-0044)', () => {
  it('names a repository only by a plain folder name', () => {
    for (const ok of ['app', 'my-app.v2', '_x', 'A1']) expect(repoFolderName(ok)).toBe(true);
    for (const bad of ['', '.', '..', '.git', 'a/b', 'a\\b', 'a b', 'con', 'NUL.txt', 'app.', 'x'.repeat(101), '-x']) expect(repoFolderName(bad)).toBe(false);
  });

  it('lists the sub-folders with a usable name, or only the git repositories', () => {
    const root = folder();
    expect(foldersIn(root, { repos: false }).map((f) => f.name)).toEqual(['app', 'lib', 'notes']);
    expect(foldersIn(root, { repos: true })).toEqual([
      { name: 'app', path: join(root, 'app') },
      { name: 'lib', path: join(root, 'lib') },
    ]);
    expect(foldersIn(join(root, 'missing'), { repos: true })).toEqual([]);
  });

  it('adds the folder\'s repositories to the explicit map, which wins on a name', () => {
    const root = folder();
    expect(reposWith({ app: '/elsewhere/app' }, root)).toEqual({ app: '/elsewhere/app', lib: join(root, 'lib') });
    expect(reposWith({ x: '/x' }, undefined)).toEqual({ x: '/x' });
  });

  it('finds one repository by name: the map first, then a git repository in the folder, nothing else', () => {
    const root = folder();
    expect(repoFolder({ 'org/app': '/o/app' }, root, 'org/app')).toBe('/o/app');
    expect(repoFolder({}, root, 'app')).toBe(join(root, 'app'));
    expect(repoFolder({}, root, 'notes')).toBeUndefined();
    expect(repoFolder({}, root, 'missing')).toBeUndefined();
    expect(repoFolder({}, root, '..')).toBeUndefined();
    expect(repoFolder({}, root, 'file')).toBeUndefined();
    expect(repoFolder({}, undefined, 'app')).toBeUndefined();
  });
});
