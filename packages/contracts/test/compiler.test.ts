/** The Compiler contract, compiler/1.0 (docs/compiler-spec.md §2): what it accepts and what it answers. */
import { describe, expect, it } from 'vitest';
import { COMPILER_LIMITS, CompilerAnswers, CompilerQueries, DressOptions, DressLock, Effect, RepoPath, RepoSnapshot, isCompilerQuery } from '../src/index.js';

describe('compiler/1.0', () => {
  it('every request type is a query with an answer schema', () => {
    expect(Object.keys(CompilerAnswers).sort()).toEqual(Object.keys(CompilerQueries).sort());
    for (const q of Object.keys(CompilerQueries)) expect(isCompilerQuery(q)).toBe(true);
    expect(isCompilerQuery('hasOwnProperty')).toBe(false);
  });

  it('a repository path is relative, uses "/", and never leaves its place (SE4)', () => {
    for (const ok of ['a', '.claude/settings.json', 'a b/c.d', 'x/.y', 'é/ü']) expect(RepoPath.safeParse(ok).success, ok).toBe(true);
    for (const bad of ['', '/a', 'a/', 'a//b', './a', 'a/./b', '../a', 'a/..', 'a\\b', 'C:/x', 'c:x', 'a\u0000b', 'a\u001fb', 'a\u007fb', 'x'.repeat(COMPILER_LIMITS.pathChars + 1)]) expect(RepoPath.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it('dress settings are named like params and held to their bounds (K5)', () => {
    expect(DressOptions.safeParse({ set: { use_tracker: 'jira' } }).success).toBe(true);
    expect(DressOptions.safeParse({ set: { 'Bad Name': 'x' } }).success).toBe(false);
    expect(DressOptions.safeParse({ set: { a: 'x'.repeat(COMPILER_LIMITS.setChars + 1) } }).success).toBe(false);
    const many = Object.fromEntries(Array.from({ length: COMPILER_LIMITS.setValues + 1 }, (_, i) => [`k${String(i)}`, 'v']));
    expect(DressOptions.safeParse({ set: many }).success).toBe(false);
    expect(DressOptions.safeParse({ force: undefined }).success).toBe(false);
  });

  it('a lock keeps every field it is written with, and proves the ones every reader relies on', () => {
    const lock = { format: 'flowbench.lock/v2', harness: { name: 'a', version: '1', hash: 'h', sourceHash: 's', compilerVersion: 'c', kitVersion: 'k' }, files: [], gitignore: { added: [], created: false }, later: { kept: true } };
    expect(DressLock.parse(lock)).toEqual(lock);
    expect(DressLock.safeParse({ ...lock, format: 'flowbench.lock/v3' }).success).toBe(false);
    expect(DressLock.safeParse({ ...lock, files: [{ path: '../x', sha256: 'h', policy: 'managed' }] }).success).toBe(false);
  });

  it('a snapshot names only state files and base folders it knows', () => {
    const repo = { locks: [], files: {}, base: [], git: { isRepo: true, dirtyPaths: [] } };
    expect(RepoSnapshot.safeParse(repo).success).toBe(true);
    expect(RepoSnapshot.safeParse({ ...repo, locks: [{ path: 'lock.json', text: '' }] }).success).toBe(false);
    expect(RepoSnapshot.safeParse({ ...repo, base: [{ dir: 'elsewhere/', path: 'x', text: '' }] }).success).toBe(false);
  });

  it('an effect is a write with a mode, a removal, or a folder removal', () => {
    expect(Effect.safeParse({ op: 'write', path: 'a', content: '', mode: 'keep' }).success).toBe(true);
    expect(Effect.safeParse({ op: 'write', path: 'a', content: '' }).success).toBe(false);
    expect(Effect.safeParse({ op: 'removeTree', path: '.claude/flowbench' }).success).toBe(true);
    expect(Effect.safeParse({ op: 'chmod', path: 'a' }).success).toBe(false);
  });
});
