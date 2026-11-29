import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, parse } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { WorkflowFile } from '@flowbench/schema';
import example from '../../../skills/flowbench-author/example.workflow.json' with { type: 'json' };
import { inside, readDirsFrom, readGuard, realPath, sessionOptions, userContent, validRequest } from '../src/index.js';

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

describe('session options with read folders', () => {
  const store = { exists: () => true, read: () => ({ doc: example as unknown as WorkflowFile, created: false }), write: () => {} };
  it('no folders: no built-in tools at all', () => {
    const o = sessionOptions(store, () => {}, { abortController: new AbortController() });
    expect(o.tools).toEqual([]);
    expect(o.systemPrompt).toMatch(/cannot read files on disk/);
  });
  it('folders: only Read, Glob, Grep, guarded by a hook and the permission callback', async () => {
    const o = sessionOptions(store, () => {}, { abortController: new AbortController(), readDirs: [ALLOWED] });
    expect(o.tools).toEqual(['Read', 'Glob', 'Grep']);
    expect(o.cwd).toBe(ALLOWED);
    expect(o.disallowedTools).toEqual(expect.arrayContaining(['Bash', 'Write', 'Edit']));
    expect(o.systemPrompt).toContain(ALLOWED);
    const hook = o.hooks!.PreToolUse![0]!.hooks[0]!;
    const base = { session_id: 's', transcript_path: '', cwd: ALLOWED, hook_event_name: 'PreToolUse' as const, tool_use_id: 'u' };
    const out = await hook({ ...base, tool_name: 'Read', tool_input: { file_path: join(SECRET, 'key.txt') } }, 'u', { signal: new AbortController().signal });
    expect(out).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
    const ok = await hook({ ...base, tool_name: 'Read', tool_input: { file_path: join(ALLOWED, '.work', 'flow.html') } }, 'u', { signal: new AbortController().signal });
    expect(ok).toMatchObject({ hookSpecificOutput: { permissionDecision: 'allow' } });
    expect(await hook({ ...base, tool_name: 'mcp__flowbench__describe', tool_input: {} }, 'u', { signal: new AbortController().signal })).toEqual({});
    const cb = await o.canUseTool!('Bash', { command: 'ls' }, { signal: new AbortController().signal, toolUseID: 'u' } as never);
    expect(cb?.behavior).toBe('deny');
  });
});

describe('attachments', () => {
  const doc = example as unknown as WorkflowFile;
  it('go to Claude as text blocks and images before the message', () => {
    const content = userContent({
      message: 'Build this',
      doc,
      attachments: [
        { kind: 'text', name: 'flow "v2".html', text: 'Stations: plan, build' },
        { kind: 'image', name: 'sketch.png', mediaType: 'image/png', data: 'iVBORw0KGgo=' },
      ],
    }) as unknown as Array<Record<string, unknown>>;
    expect(content.map((b) => b.type)).toEqual(['text', 'text', 'image', 'text']);
    expect(content[0]!.text).toBe('<attachment name="flow &quot;v2&quot;.html">\nStations: plan, build\n</attachment>');
    expect(content[2]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } });
    expect(content[3]!.text).toBe('Build this');
  });
  it('are checked by the server', () => {
    const ok = { message: 'x', doc };
    expect(validRequest({ ...ok, attachments: [{ kind: 'text', name: 'a.md', text: 'hi' }] })).toBe(true);
    expect(validRequest({ ...ok, attachments: [{ kind: 'text', name: 'a.md', text: 'x'.repeat(300 * 1024) }] })).toBe(false);
    expect(validRequest({ ...ok, attachments: [{ kind: 'image', name: 'a.bmp', mediaType: 'image/bmp', data: 'AA==' }] })).toBe(false);
    expect(validRequest({ ...ok, attachments: [{ kind: 'image', name: 'a.png', mediaType: 'image/png', data: 'not base64!' }] })).toBe(false);
    expect(validRequest({ ...ok, attachments: [{ kind: 'pdf', name: 'a.pdf' }] })).toBe(false);
    expect(validRequest({ ...ok, attachments: 'a.md' })).toBe(false);
  });
});
