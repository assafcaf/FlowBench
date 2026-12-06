import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ENGINE_API_LIMITS, RunFilesQuery } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { runFiles } from '../src/files.js';
import { command, engine, placeOf, settled, startBody } from './support.js';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'fb-files-'));
const posix = process.platform !== 'win32';

/** A run's files folder with a note, a copy's folder and a report. */
function files(): string {
  const d = join(tmp(), 'files');
  mkdirSync(join(d, 'copies', '1', 'reports'), { recursive: true });
  writeFileSync(join(d, 'plan.md'), '# Plan\n');
  writeFileSync(join(d, 'copies', '1', 'note.md'), 'One. Two. Three.\n');
  writeFileSync(join(d, 'copies', '1', 'reports', 'check-1.md'), 'too short\n');
  return d;
}

describe("a run's own files (ES25)", () => {
  it("lists a folder in path order and serves a file's text whole", async () => {
    const d = files();
    const root = await runFiles(d, '', undefined);
    expect(root).toMatchObject({ ok: true, value: { kind: 'folder', path: '', entries: [{ path: 'copies', kind: 'folder', size: 0 }, { path: 'plan.md', kind: 'file', size: 7 }] } });
    expect(await runFiles(d, 'copies/1', undefined)).toMatchObject({ ok: true, value: { entries: [{ path: 'copies/1/note.md', kind: 'file' }, { path: 'copies/1/reports', kind: 'folder' }] } });
    const note = await runFiles(d, 'copies/1/note.md', undefined);
    expect(note).toMatchObject({ ok: true, value: { kind: 'file', path: 'copies/1/note.md', size: 17, text: 'One. Two. Three.\n' } });
    expect(note.ok && note.value.kind === 'file' && !Number.isNaN(Date.parse(note.value.mtime))).toBe(true);
  });

  it('a run whose folder is not made yet has an empty root and no files', async () => {
    const d = join(tmp(), 'files');
    expect(await runFiles(d, '', undefined)).toEqual({ ok: true, value: { kind: 'folder', path: '', entries: [] } });
    expect(await runFiles(d, 'plan.md', undefined)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('refuses a missing file, one under a file, a file too large, and one that is not text, with its size', async () => {
    const d = files();
    expect(await runFiles(d, 'nothing.md', undefined)).toMatchObject({ ok: false, error: { code: 'not_found', message: 'The run has no file nothing.md.' } });
    expect(await runFiles(d, 'plan.md/under', undefined)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    writeFileSync(join(d, 'big.log'), 'x'.repeat(ENGINE_API_LIMITS.fileBytes + 1));
    expect(await runFiles(d, 'big.log', undefined)).toMatchObject({ ok: false, error: { code: 'refused', details: { size: ENGINE_API_LIMITS.fileBytes + 1 } } });
    writeFileSync(join(d, 'image.png'), Buffer.from([0x89, 0x50, 0xff, 0xfe, 0x00]));
    expect(await runFiles(d, 'image.png', undefined)).toMatchObject({ ok: false, error: { code: 'refused', message: expect.stringContaining('not text') as string, details: { size: 5 } } });
  });

  it.runIf(posix)('never leads out of the folder through a link; a link that stays inside is what it leads to', async () => {
    const d = files();
    const outside = join(d, '..', 'secret.txt');
    writeFileSync(outside, 'not yours');
    symlinkSync(outside, join(d, 'out.txt'));
    symlinkSync(join(d, '..'), join(d, 'up'));
    symlinkSync(join(d, 'plan.md'), join(d, 'same.md'));
    symlinkSync(join(d, 'gone.md'), join(d, 'broken.md'));
    expect(await runFiles(d, 'out.txt', undefined)).toMatchObject({ ok: false, error: { code: 'invalid', message: "out.txt leads out of the run's files." } });
    expect(await runFiles(d, 'up/secret.txt', undefined)).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await runFiles(d, 'same.md', undefined)).toMatchObject({ ok: true, value: { kind: 'file', text: '# Plan\n' } });
    const root = await runFiles(d, '', undefined);
    expect(root.ok && root.value.kind === 'folder' && root.value.entries.map((e) => e.path)).toEqual(['copies', 'plan.md', 'same.md']);
  });

  it('never leads out through a folder link, on every system (a junction on Windows)', async () => {
    const d = files();
    writeFileSync(join(d, '..', 'secret.txt'), 'not yours');
    // 'junction' needs no privilege on Windows and is ignored elsewhere
    symlinkSync(join(d, '..'), join(d, 'up'), 'junction');
    expect(await runFiles(d, 'up', undefined)).toMatchObject({ ok: false, error: { code: 'invalid', message: "up leads out of the run's files." } });
    expect(await runFiles(d, 'up/secret.txt', undefined)).toMatchObject({ ok: false, error: { code: 'invalid' } });
  });

  it('pages a large folder, going on after the last path it gave', async () => {
    const d = join(tmp(), 'files');
    mkdirSync(d);
    for (let i = 0; i < ENGINE_API_LIMITS.page + 2; i += 1) writeFileSync(join(d, `f${String(i).padStart(5, '0')}.md`), 'x');
    const first = await runFiles(d, '', undefined);
    if (!first.ok || first.value.kind !== 'folder') throw new Error('expected a folder');
    expect(first.value.entries).toHaveLength(ENGINE_API_LIMITS.page);
    expect(first.value.next).toBe(`f${String(ENGINE_API_LIMITS.page - 1).padStart(5, '0')}.md`);
    expect(await runFiles(d, '', first.value.next)).toEqual({ ok: true, value: { kind: 'folder', path: '', entries: [expect.objectContaining({ path: 'f01000.md' }), expect.objectContaining({ path: 'f01001.md' })] } });
  });

  it('takes only paths inside, by the contract', () => {
    for (const bad of ['../x', '/etc/passwd', 'a//b', './a', 'a/./b', 'a\\b', 'C:x', 'a\0b']) expect(RunFilesQuery.safeParse({ path: bad }).success, bad).toBe(false);
    expect(RunFilesQuery.parse({})).toEqual({ path: '' });
  });

  it('serves a run of its own over HTTP, and no other', async () => {
    const e = await engine();
    try {
      await e.send(command('start', 'run1', startBody(e.clone.base)));
      await settled(e, 'run1');
      writeFileSync(join(placeOf(e.cfg.dataDir, 'run1'), 'checkout', '.work', 'runs', 'run1', 'hello.md'), 'hi\n');
      expect(await e.get('/v1/runs/run1/files?path=hello.md')).toMatchObject({ status: 200, body: { kind: 'file', text: 'hi\n' } });
      expect(await e.get('/v1/runs/run1/files')).toMatchObject({ status: 200, body: { kind: 'folder', path: '' } });
      expect(await e.get('/v1/runs/nobody/files')).toMatchObject({ status: 404, body: { message: 'There is no run nobody.' } });
      expect((await e.get('/v1/runs/run1/files?path=../x')).status).toBe(400);
      expect((await e.get('/v1/runs/run1/files?path=none.md')).status).toBe(404);
    } finally {
      await e.close();
    }
  });
});
