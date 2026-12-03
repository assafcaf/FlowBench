import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, parse } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { agentOf, inside, readDirsFrom, readGuard, realPath } from '../src/index.js';
import { fileUrlPath, folderOf, pathsInMessage } from '../src/paths.js';

const TMP = realPath(mkdtempSync(join(tmpdir(), 'fb-paths-')));
const ALLOWED = join(TMP, 'pad');
const SECRET = join(TMP, 'secret');
mkdirSync(join(ALLOWED, '.work'), { recursive: true });
mkdirSync(SECRET, { recursive: true });
writeFileSync(join(ALLOWED, '.work', 'flow.html'), '<p>x</p>');
writeFileSync(join(SECRET, 'key.txt'), 'nope');
// A link inside the allowed folder that points out of it (a junction needs no admin on Windows).
let linked = true;
try {
  symlinkSync(SECRET, join(ALLOWED, 'escape'), 'junction');
} catch {
  linked = false;
}
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const g = readGuard([ALLOWED], ALLOWED);
const allow = (tool: string, input: Record<string, unknown>) => g.check(tool, input).behavior;

describe('readGuard', () => {
  it('allows reads inside the folders', () => {
    expect(allow('Read', { file_path: join(ALLOWED, '.work', 'flow.html') })).toBe('allow');
    expect(allow('Read', { file_path: '.work/flow.html' })).toBe('allow'); // relative to cwd
    expect(allow('Read', { file_path: join(ALLOWED, 'not-yet.md') })).toBe('allow');
    expect(allow('Glob', { pattern: '**/*.html' })).toBe('allow');
    expect(allow('Glob', { pattern: `${ALLOWED.replace(/\\/g, '/')}/**/*.html` })).toBe('allow');
    expect(allow('Grep', { pattern: 'station', path: ALLOWED, glob: '*.html' })).toBe('allow');
  });

  it('refuses reads outside, through .., and through a link that leaves the folder', () => {
    expect(g.check('Read', { file_path: join(SECRET, 'key.txt') })).toMatchObject({ behavior: 'deny', message: expect.stringMatching(/outside the folders you may read/) });
    expect(allow('Read', { file_path: join(ALLOWED, '..', 'secret', 'key.txt') })).toBe('deny');
    expect(allow('Read', { file_path: '../secret/key.txt' })).toBe('deny');
    expect(allow('Glob', { pattern: '../secret/*' })).toBe('deny');
    expect(allow('Glob', { pattern: `${SECRET.replace(/\\/g, '/')}/*` })).toBe('deny');
    expect(allow('Grep', { pattern: 'x', path: SECRET })).toBe('deny');
    expect(allow('Grep', { pattern: 'x', path: TMP })).toBe('deny'); // the parent is not inside
    if (linked) {
      expect(allow('Read', { file_path: join(ALLOWED, 'escape', 'key.txt') })).toBe('deny');
      expect(allow('Grep', { pattern: 'x', path: join(ALLOWED, 'escape') })).toBe('deny');
    }
  });

  it('refuses every other tool, and everything when no folder is open', () => {
    expect(g.check('Bash', { command: 'cat x' })).toMatchObject({ behavior: 'deny', message: expect.stringMatching(/Bash is not available/) });
    expect(allow('Write', { file_path: join(ALLOWED, 'x.md'), content: '' })).toBe('deny');
    expect(allow('Edit', { file_path: join(ALLOWED, 'x.md') })).toBe('deny');
    expect(allow('Read', {})).toBe('deny');
    expect(readGuard([], TMP).check('Read', { file_path: join(ALLOWED, '.work', 'flow.html') })).toMatchObject({ behavior: 'deny', message: expect.stringMatching(/attach the file/) });
  });

  it.runIf(process.platform === 'win32')('Windows: drive letters and case do not matter; another drive is outside', () => {
    const { root } = parse(ALLOWED);
    const flipped = ALLOWED.replace(root, root.toLowerCase() === root ? root.toUpperCase() : root.toLowerCase()).toUpperCase();
    expect(inside(ALLOWED, flipped)).toBe(true);
    const other = root.toUpperCase().startsWith('C') ? 'D:\\pad\\x.md' : 'C:\\pad\\x.md';
    expect(inside(ALLOWED, other)).toBe(false);
    expect(allow('Read', { file_path: other })).toBe('deny');
  });
});

describe('readDirsFrom', () => {
  it('keeps existing folders once, real paths, in order', () => {
    const dirs = readDirsFrom([ALLOWED, join(TMP, 'missing'), '', `${ALLOWED}${process.platform === 'win32' ? '' : '/'}`, SECRET].join(delimiter));
    expect(dirs).toEqual([ALLOWED, SECRET]);
    expect(readDirsFrom(undefined)).toEqual([]);
  });
});

describe('what each agent is told and allowed', () => {
  it('no folders: Claude Code gets no tools of its own', () => {
    expect(agentOf('claude')!.sessionMeta!({ readDirs: [] })).toEqual({ claudeCode: { options: { tools: [], settingSources: [] } } });
  });
  it('folders, or reading anywhere: Claude Code gets only read tools', () => {
    expect(agentOf('claude')!.sessionMeta!({ readDirs: [], read: true })).toEqual({ claudeCode: { options: { tools: ['Read', 'Glob', 'Grep'], settingSources: [] } } });
    expect(agentOf('claude')!.sessionMeta!({ readDirs: [ALLOWED] })).toEqual({ claudeCode: { options: { tools: ['Read', 'Glob', 'Grep'], settingSources: [] } } });
  });
});

describe('paths the person names', () => {
  it('file:// links (also glued to a word), drive paths and POSIX paths, without trailing punctuation', () => {
    const msg = 'please implement this workflow fromfile:///D:/programing/pad/.work/pad-workflow.html in a new workflow. Also see D:\\notes\\plan.md, and (/home/me/spec.pdf). Not 1/2 or /x.';
    expect(pathsInMessage(msg)).toEqual([process.platform === 'win32' ? 'D:\\programing\\pad\\.work\\pad-workflow.html' : 'D:/programing/pad/.work/pad-workflow.html', 'D:\\notes\\plan.md', '/home/me/spec.pdf']);
    expect(fileUrlPath('file:///D:/a%20b/c.html')).toBe(process.platform === 'win32' ? 'D:\\a b\\c.html' : 'D:/a b/c.html');
    expect(pathsInMessage('no paths here, just a/b and https://x.dev/a/b')).toEqual([]);
  });
  it('a named file opens without its folder; folderOf gives what "always allow" opens', () => {
    const named = join(SECRET, 'key.txt');
    const ng = readGuard([ALLOWED], ALLOWED, [named]);
    expect(ng.check('Read', { file_path: named }).behavior).toBe('allow');
    expect(ng.check('Read', { file_path: join(SECRET, 'other.txt') }).behavior).toBe('deny');
    expect(folderOf(named)).toBe(SECRET);
    expect(folderOf(SECRET)).toBe(SECRET);
  });
});
