/**
 * The Assistant's files (src/files.ts), on a real disk in a temporary folder: conversation folders,
 * the message as prompt blocks with attached files saved, safe names, instructions, and grants.
 */
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { INSTRUCTIONS_MAX_BYTES, diskFiles, realOf, safeName } from '../src/files.js';

const made: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'fb-assistant-files-'));
  made.push(d);
  return d;
}
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');

describe('safeName', () => {
  it('keeps a plain name', () => {
    expect(safeName('report.pdf')).toBe('report.pdf');
    expect(safeName('a b-c_d (1).txt')).toBe('a b-c_d (1).txt');
  });

  it('keeps only the last part of a path, either slash', () => {
    expect(safeName('../../etc/passwd')).toBe('passwd');
    expect(safeName('C:\\Users\\x\\notes.txt')).toBe('notes.txt');
    expect(safeName('/abs/path/file')).toBe('file');
  });

  it('replaces control and reserved characters', () => {
    expect(safeName('a\u0001b\tc\nd')).toBe('a_b_c_d');
    expect(safeName('a<b>c:d"e|f?g*h')).toBe('a_b_c_d_e_f_g_h');
  });

  it('never answers an empty name or a folder name', () => {
    expect(safeName('')).toBe('file');
    expect(safeName('.')).toBe('file');
    expect(safeName('..')).toBe('file');
    expect(safeName('a/..')).toBe('file');
    expect(safeName('dir/')).toBe('dir');
  });
});

describe('diskFiles', () => {
  it('makes a conversation\'s folder, and removes it', async () => {
    const data = tmp();
    const f = diskFiles(data);
    const d = await f.folder('c1');
    expect(d).toBe(join(data, 'conversations', 'c1'));
    expect(statSync(d).isDirectory()).toBe(true);
    // made again: no error
    expect(await f.folder('c1')).toBe(d);
    await f.remove('c1');
    expect(existsSync(d)).toBe(false);
    // nothing there: no error
    await f.remove('c1');
  });

  it('turns the message into prompt blocks: text inline and escaped, images as images, files saved, the message last', async () => {
    const data = tmp();
    const f = diskFiles(data);
    const blocks = await f.prompt('c1', 't1', {
      text: 'Please look.',
      attachments: [
        { kind: 'text', name: 'a"<b>&c.md', text: '# Notes\n<keep> & this' },
        { kind: 'image', name: 'shot.png', mediaType: 'image/png', data: 'aGk=' },
        { kind: 'file', name: 'report.pdf', data: b64('first') },
        { kind: 'file', name: 'report.pdf', data: b64('second') },
        { kind: 'file', name: 'evil?.bin', data: b64('third') },
      ],
      mode: 'ask',
    });
    const dir = join(data, 'conversations', 'c1', 'attachments', 't1');
    expect(blocks).toEqual([
      { type: 'text', text: '<attachment name="a&quot;&lt;b&gt;&amp;c.md">\n# Notes\n<keep> & this\n</attachment>' },
      { type: 'image', mimeType: 'image/png', data: 'aGk=', name: 'shot.png' },
      { type: 'text', text: `Attached file report.pdf is saved at ${join(dir, 'report.pdf')}. Read it there.` },
      { type: 'text', text: `Attached file report.pdf is saved at ${join(dir, '2-report.pdf')}. Read it there.` },
      { type: 'text', text: `Attached file evil?.bin is saved at ${join(dir, 'evil_.bin')}. Read it there.` },
      { type: 'text', text: 'Please look.' },
    ]);
    expect(readdirSync(dir).sort()).toEqual(['2-report.pdf', 'evil_.bin', 'report.pdf']);
    expect(readFileSync(join(dir, 'report.pdf'), 'utf8')).toBe('first');
    expect(readFileSync(join(dir, '2-report.pdf'), 'utf8')).toBe('second');
  });

  it('a message with no attachments is its text alone, and saves nothing', async () => {
    const data = tmp();
    const f = diskFiles(data);
    expect(await f.prompt('c1', 't1', { text: 'Hi.', attachments: [], mode: 'ask' })).toEqual([{ type: 'text', text: 'Hi.' }]);
    expect(existsSync(join(data, 'conversations', 'c1', 'attachments'))).toBe(false);
  });

  it('reads instructions, and refuses a file too large and a folder', async () => {
    const data = tmp();
    const f = diskFiles(data);
    const ok = join(data, 'ok.md');
    writeFileSync(ok, 'You help.');
    expect(await f.instructions(ok)).toBe('You help.');
    const edge = join(data, 'edge.md');
    writeFileSync(edge, 'x'.repeat(INSTRUCTIONS_MAX_BYTES));
    expect((await f.instructions(edge)).length).toBe(INSTRUCTIONS_MAX_BYTES);
    const big = join(data, 'big.md');
    writeFileSync(big, 'x'.repeat(INSTRUCTIONS_MAX_BYTES + 1));
    await expect(f.instructions(big)).rejects.toThrow(`The instructions file ${big} is not a file of at most ${String(INSTRUCTIONS_MAX_BYTES)} bytes.`);
    const folder = join(data, 'folder.md');
    mkdirSync(folder);
    await expect(f.instructions(folder)).rejects.toThrow('is not a file of at most');
    await expect(f.instructions(join(data, 'missing.md'))).rejects.toThrow();
  });

  it('writes a turn\'s mode, changes it, and drops it', async () => {
    const data = tmp();
    const f = diskFiles(data);
    const path = await f.mode('t1', 'ask');
    expect(readFileSync(path, 'utf8')).toBe('ask');
    await f.mode('t1', 'edit');
    expect(readFileSync(path, 'utf8')).toBe('edit');
    await f.dropMode('t1');
    expect(existsSync(path)).toBe(false);
  });

  it('resolves a path through its links, as far as it exists', async () => {
    // the native realpath, as the code uses: Windows' long names, not 8.3 short ones
    const data = realpathSync.native(tmp());
    mkdirSync(join(data, 'real'));
    symlinkSync(join(data, 'real'), join(data, 'link'), 'junction');
    expect(await realOf(join(data, 'link', 'not', 'yet.md'))).toBe(join(data, 'real', 'not', 'yet.md'));
    expect(await realOf(join(data, 'link'))).toBe(join(data, 'real'));
    expect(await realOf(join(data, 'none', 'x'))).toBe(join(data, 'none', 'x'));
  });

  it('writes a grant owner-only for one turn, and drops it', async () => {
    const data = tmp();
    const f = diskFiles(data);
    const path = await f.grant('t1', 'grant-token-value');
    expect(path).toBe(join(data, 'grants', 't1'));
    expect(readFileSync(path, 'utf8')).toBe('grant-token-value');
    if (process.platform !== 'win32') {
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(join(data, 'grants')).mode & 0o777).toBe(0o700);
    }
    // a turn's grant is written once, never over another
    await expect(f.grant('t1', 'other')).rejects.toThrow();
    await f.dropGrant('t1');
    expect(existsSync(path)).toBe(false);
    // dropped again: no error
    await f.dropGrant('t1');
  });
});
