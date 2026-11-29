import { describe, expect, it } from 'vitest';
import { createEditor } from '../../src/store/editor';
import { createChat } from '../../src/claude/chat';
import { memoryBackend } from '../../src/claude/saved';
import { attachmentLabel, htmlToText, MAX_TEXT, readAttachment } from '../../src/claude/attach';
import type { TurnRequest } from '../../src/claude/client';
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
  it('reads text and HTML files, refuses binaries and oversize text, takes images', async () => {
    const md = await readAttachment(file('steps.md', '# Steps\n1. plan'));
    expect(md).toEqual({ ok: true, attachment: { kind: 'text', name: 'steps.md', text: '# Steps\n1. plan' } });
    const html = await readAttachment(file('flow.html', `<style>${'x'.repeat(5000)}</style><p>Plan</p>`));
    expect(html).toMatchObject({ ok: true, attachment: { kind: 'text', text: 'Plan' }, note: expect.stringMatching(/sent as 0 KB of text/) });
    expect(await readAttachment(file('x.zip', new Uint8Array([80, 75, 3, 4]), 'application/zip'))).toMatchObject({ ok: false, error: expect.stringMatching(/not a text file or an image/) });
    expect(await readAttachment(file('big.txt', 'a'.repeat(MAX_TEXT + 1)))).toMatchObject({ ok: false, error: expect.stringMatching(/FLOWBENCH_READ_DIRS/) });
    const png = await readAttachment(file('s.png', new Uint8Array([137, 80, 78, 71])));
    expect(png).toEqual({ ok: true, attachment: { kind: 'image', name: 's.png', mediaType: 'image/png', data: 'iVBORw==' } });
    if (png.ok) expect(attachmentLabel(png.attachment)).toBe('s.png · image');
  });
});

describe('chat with attachments', () => {
  it('sends the files with the message and lists them on it', async () => {
    const ed = createEditor(exampleDoc());
    let sent: TurnRequest | undefined;
    const chat = createChat({
      editorApi: () => ed,
      backend: memoryBackend(),
      runTurn: async (req, on) => {
        sent = req;
        on({ type: 'done', ok: true });
      },
    });
    await chat.getState().send('Build this', [{ kind: 'text', name: 'flow.html', text: 'Plan, then build' }]);
    expect(sent!.attachments).toEqual([{ kind: 'text', name: 'flow.html', text: 'Plan, then build' }]);
    expect(chat.getState().messages[0]).toMatchObject({ role: 'you', text: 'Build this', files: ['flow.html'] });
    await chat.getState().send('No files');
    expect(sent!.attachments).toBeUndefined();
  });
});
