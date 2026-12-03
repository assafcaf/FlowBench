/** What the editor adds to a turn (context line, attachments) and the profile's status and read grants. */
import { describe, expect, it } from 'vitest';
import { allEvents, assistantStatus, contextLine, EDIT_ON, forgetReadDir, isRef, LOCKED_WORDS, pathsInMessage, toWire, withoutContext } from '../../src/claude/client';
import { ServerError } from '../../src/server/http';
import { FakeAssistant } from './fake';

describe('the context line', () => {
  it('names the workflow, the selection, the paths in the message, and whether it may change the workflow', () => {
    const edit = contextLine('Look at /home/me/specs/gate.md and file:///D:/a%20b/c.html, also D:\\pad\\x.md. 1/2 /x', { workflow: 'main', selection: { kind: 'step', id: 'spec' }, mode: 'edit' });
    expect(edit).toBe(`[Editor: the canvas shows workflow "main"; the selected block is "spec"; local paths named in the message: D:/a b/c.html, D:\\pad\\x.md, /home/me/specs/gate.md; ${EDIT_ON}.]\n\n`);
    expect(EDIT_ON).toBe('Edit is on: you may change the workflow (a draft until they press Update)');
    const ask = contextLine('Why?', { selection: { kind: 'connection', id: 'w1' }, mode: 'ask' });
    expect(ask).toBe(`[Editor: the selected connection is "w1"; ${LOCKED_WORDS}.]\n\n`);
    expect(withoutContext(`${edit}Look at it`)).toBe('Look at it');
    expect(withoutContext('[Editor: no end')).toBe('[Editor: no end');
    expect(pathsInMessage('file:///tmp/a.md file://host/x file:///bad%zz')).toEqual(['/tmp/a.md']);
  });

  it('sends attachments in the contract shape; a ref is a Registry id', () => {
    expect(toWire({ kind: 'file', name: 'a.pdf', data: 'AAAA', size: 3 })).toEqual({ kind: 'file', name: 'a.pdf', data: 'AAAA' });
    expect(toWire({ kind: 'text', name: 'a.md', text: 'x' })).toEqual({ kind: 'text', name: 'a.md', text: 'x' });
    expect(toWire({ kind: 'image', name: 'a.png', mediaType: 'image/png', data: 'AA==' })).toEqual({ kind: 'image', name: 'a.png', mediaType: 'image/png', data: 'AA==' });
    expect([isRef('p1'), isRef(''), isRef(undefined), isRef('has space')]).toEqual([true, false, false, false]);
  });
});

describe('status and read grants', () => {
  it("is available when the service has the editor's profile; reads its folders and the person's grants", async () => {
    const a = new FakeAssistant();
    expect(await assistantStatus(a.port)).toEqual({ available: true, readDirs: ['/work'], allowedDirs: ['/home/me/notes', '/home/me/specs'] });
    a.refuse.set('readGrants', 'down');
    expect(await assistantStatus(a.port)).toEqual({ available: true, readDirs: ['/work'], allowedDirs: [] });
    a.profileList = [{ name: 'editor', description: 'no reads' }];
    expect((await assistantStatus(a.port)).readDirs).toEqual([]);
    a.profileList = [{ name: 'run-ask', description: 'Ask' }];
    expect((await assistantStatus(a.port)).available).toBe(false);
    a.refuse.set('profiles', 'down');
    expect(await assistantStatus(a.port)).toEqual({ available: false, readDirs: [], allowedDirs: [] });
  });

  it('forgets a folder, with a key, and answers the folders left', async () => {
    const a = new FakeAssistant();
    expect(await forgetReadDir('/home/me/notes', a.port)).toEqual(['/home/me/specs']);
    expect(a.calls[0]?.args[1]).toBe('/home/me/notes');
    expect(typeof a.calls[0]?.args[0]).toBe('string');
  });

  it("reads a conversation's events page by page; a refusal is the app's error", async () => {
    const a = new FakeAssistant();
    a.conversation('c1');
    for (let i = 0; i < 5; i++) a.push('c1', 't1', { type: 'notice', text: `n${String(i)}` });
    expect((await allEvents(a.port, 'c1')).map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(a.calls.filter((c) => c.call === 'events').map((c) => c.args[1])).toEqual([0, 2, 4]);
    expect(await allEvents(a.port, 'none')).toEqual([]);
    const port = { ...a.port, events: async () => ({ ok: false as const, error: { code: 'not_found' as const, message: 'No such conversation.', retryable: false } }) };
    await expect(allEvents(port, 'c1')).rejects.toBeInstanceOf(ServerError);
  });
});
