import { describe, expect, it } from 'vitest';
import { createEditor } from '../../src/store/editor';
import { createChat } from '../../src/claude/chat';
import { attachmentLabel, htmlToText, MAX_FILE_BYTES, MAX_IMAGE_BYTES, MAX_TEXT, pastedName, readAttachment } from '../../src/claude/attach';
import type { SendMessageInput } from '@flowbench/contracts';
import { FakeAssistant } from './fake';
import { exampleDoc } from '../../src/store/persist';

const file = (name: string, body: string | Uint8Array, type = '') => {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
  return { name, type, size: bytes.length, text: async () => new TextDecoder().decode(bytes), arrayBuffer: async () => bytes.slice().buffer };
};

describe('htmlToText', () => {
  it('keeps the words and the structure, drops styles, comments and tags', () => {
    const html = `<!doctype html><html><head><title>PAD &amp; co</title><style>body{color:red}</style></head>
      <body><!-- hidden --><h2>1 · Intake</h2><p>The operator   writes a <b>brief</b>.</p>
      <ul><li>Gate: approve</li><li>Loop &rarr; back&nbsp;x3</li></ul><table><tr><td>a</td><td>b</td></tr></table>
      <script>const data = {"stations": 7};</script></body></html>`;
    const t = htmlToText(html);
    expect(t).toContain('PAD & co');
    expect(t).toContain('## 1 · Intake');
    expect(t).toContain('The operator writes a brief.');
    expect(t).toContain('- Gate: approve');
    expect(t).toContain('- Loop → back x3');
    expect(t).toContain('| a | b');
    expect(t).toContain('{"stations": 7}'); // data in scripts survives
    expect(t).not.toMatch(/color:red|hidden|<\w/);
  });
});

describe('readAttachment', () => {
  it('reads text and HTML files, takes images, sends anything else (a zip, a PDF, long text) as a file', async () => {
    const md = await readAttachment(file('steps.md', '# Steps\n1. plan'));
    expect(md).toEqual({ ok: true, attachment: { kind: 'text', name: 'steps.md', text: '# Steps\n1. plan' } });
    const html = await readAttachment(file('flow.html', `<style>${'x'.repeat(5000)}</style><p>Plan</p>`));
    expect(html).toMatchObject({ ok: true, attachment: { kind: 'text', text: 'Plan' }, note: expect.stringMatching(/sent as 0 KB of text/) });
    const zip = await readAttachment(file('x.zip', new Uint8Array([80, 75, 3, 4]), 'application/zip'));
    expect(zip).toEqual({ ok: true, attachment: { kind: 'file', name: 'x.zip', size: 4, data: 'UEsDBA==' } });
    if (zip.ok) expect(attachmentLabel(zip.attachment)).toBe('x.zip · 0 KB');
    expect(await readAttachment(file('spec.pdf', new Uint8Array([37, 80, 68, 70]), 'application/pdf'))).toMatchObject({ ok: true, attachment: { kind: 'file', name: 'spec.pdf' } });
    expect(await readAttachment(file('big.txt', 'a'.repeat(MAX_TEXT + 1)))).toMatchObject({ ok: true, attachment: { kind: 'file', name: 'big.txt', size: MAX_TEXT + 1 } });
    expect(await readAttachment(file('huge.png', new Uint8Array(MAX_IMAGE_BYTES + 1)))).toMatchObject({ ok: true, attachment: { kind: 'file', name: 'huge.png' } });
    const tooBig = { name: 'video.mov', type: 'video/quicktime', size: MAX_FILE_BYTES + 1, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) };
    expect(await readAttachment(tooBig)).toMatchObject({ ok: false, error: expect.stringMatching(/up to 20 MB\. Give the assistant its path/) });
    const png = await readAttachment(file('s.png', new Uint8Array([137, 80, 78, 71])));
    expect(png).toEqual({ ok: true, attachment: { kind: 'image', name: 's.png', mediaType: 'image/png', data: 'iVBORw==' } });
    if (png.ok) expect(attachmentLabel(png.attachment)).toBe('s.png · image');
  });
});

describe('pastedName', () => {
  it('names each pasted screenshot on its own (the clipboard calls them all image.png)', () => {
    expect(pastedName({ name: 'image.png', type: 'image/png' }, 1)).toBe('Pasted image 1.png');
    expect(pastedName({ name: 'image.png', type: 'image/png' }, 2)).toBe('Pasted image 2.png');
    expect(pastedName({ name: '', type: 'image/jpeg' }, 3)).toBe('Pasted image 3.jpg');
    expect(pastedName({ name: 'notes.pdf', type: 'application/pdf' }, 4)).toBe('Pasted file 4.pdf');
  });
});

describe('chat with attachments', () => {
  it('sends the files with the message and lists them on it', async () => {
    const a = new FakeAssistant();
    const chat = createChat({ editorApi: () => createEditor(exampleDoc()), assistant: a.port, project: () => 'p1', flush: async () => undefined, showDraft: async () => false });
    await chat.getState().send('Build this', [{ kind: 'text', name: 'flow.html', text: 'Plan, then build' }]);
    const sent = () => a.calls.filter((c) => c.call === 'send').map((c) => (c.args[2] as SendMessageInput).attachments);
    expect(sent()[0]).toEqual([{ kind: 'text', name: 'flow.html', text: 'Plan, then build' }]);
    expect(chat.getState().messages[0]).toMatchObject({ role: 'you', text: 'Build this', files: ['flow.html'] });
    await chat.getState().send('No files');
    expect(sent()[1]).toEqual([]);
    expect(chat.getState().messages[2]?.files).toBeUndefined();
  });
});
