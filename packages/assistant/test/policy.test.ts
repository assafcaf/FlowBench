/** The profile's permissions (src/policy.ts, AS14–AS16): what is allowed, refused or asked. */
import { describe, expect, it } from 'vitest';
import type { Profile } from '../src/config.js';
import { decide, inside, optionOf, pathsInMessage } from '../src/policy.js';
import type { Ask } from '../src/turns.js';

const OPTIONS = [
  { id: 'a1', label: 'Allow', kind: 'allow_once' },
  { id: 'a2', label: 'Always', kind: 'allow_always' },
  { id: 'r1', label: 'Reject', kind: 'reject_once' },
];
const ask = (o: Partial<Ask> = {}): Ask => ({ title: 'A tool', options: OPTIONS, paths: [], ...o });
const EDITOR: Profile = { description: 'e', via: 'prompt', servers: ['fb', 'web'], needsRef: true, allow: ['web'], reads: { folders: ['/repos'], ask: true }, gate: { server: 'fb', reads: ['describe'] } };
const at = (mode: 'ask' | 'edit', paths: string[] = [], files: string[] = []) => ({ mode, open: ['/repos', '/data/c1'], files, paths });

describe('the permission policy', () => {
  it('asks to open edit mode for a change while the turn may only read, and lets its reads and edit turns run', () => {
    expect(decide(EDITOR, ask({ server: 'fb', tool: 'add_step' }), at('ask'))).toEqual({ act: 'edit-mode' });
    expect(decide(EDITOR, ask({ server: 'fb', tool: 'describe' }), at('ask'))).toEqual({ act: 'answer', option: 'a1' });
    expect(decide(EDITOR, ask({ server: 'fb', tool: 'add_step' }), at('edit'))).toEqual({ act: 'answer', option: 'a1' });
  });

  it('lets an allowed server run, and asks the agent\'s own question for anything else', () => {
    expect(decide(EDITOR, ask({ server: 'web', tool: 'fetch' }), at('ask'))).toEqual({ act: 'answer', option: 'a1' });
    expect(decide(EDITOR, ask({ toolKind: 'execute' }), at('edit'))).toEqual({ act: 'ask' });
    // an allowed server whose call offers no allow option is asked
    expect(decide(EDITOR, ask({ server: 'web', options: [{ id: 'x', label: 'X' }] }), at('ask'))).toEqual({ act: 'ask' });
  });

  it('reads inside the open folders and named files run; elsewhere the person is asked, or it is refused', () => {
    expect(decide(EDITOR, ask({ toolKind: 'read' }), at('ask', ['/repos/a/b.md']))).toEqual({ act: 'answer', option: 'a1' });
    expect(decide(EDITOR, ask({ toolKind: 'search' }), at('ask', []))).toEqual({ act: 'answer', option: 'a1' });
    expect(decide(EDITOR, ask({ toolKind: 'read' }), at('ask', ['/home/x/spec.md'], ['/home/x/spec.md']))).toEqual({ act: 'answer', option: 'a1' });
    expect(decide(EDITOR, ask({ toolKind: 'read' }), at('ask', ['/home/x/spec.md', '/etc/y']))).toEqual({ act: 'read', folder: '/home/x/spec.md', shown: '/home/x/spec.md, /etc/y' });
    const refuse = { ...EDITOR, reads: { folders: [], ask: false } };
    expect(decide(refuse, ask({ toolKind: 'read' }), at('ask', ['/etc/passwd']))).toEqual({ act: 'answer', option: 'r1', notice: 'Refused a read outside the open folders: /etc/passwd.' });
    // a profile with no read policy leaves reads to the person
    const none: Profile = { description: 'n', via: 'prompt', servers: [], needsRef: false, allow: [] };
    expect(decide(none, ask({ toolKind: 'read' }), at('ask', ['/etc/passwd']))).toEqual({ act: 'ask' });
  });

  it('finds the agent\'s own allow and reject options, once before always', () => {
    expect(optionOf(ask(), 'allow')).toBe('a1');
    expect(optionOf(ask({ options: [{ id: 'z', label: 'Z', kind: 'allow_always' }] }), 'allow')).toBe('z');
    expect(optionOf(ask({ options: [{ id: 'z', label: 'Z' }] }), 'reject')).toBeNull();
  });

  it('tells inside from beside, either separator, drive letters in any case', () => {
    expect(inside('/repos/a', '/repos')).toBe(true);
    expect(inside('/repos', '/repos/')).toBe(true);
    expect(inside('/repos2/a', '/repos')).toBe(false);
    expect(inside('C:\\Work\\a.md', 'c:/work')).toBe(true);
    expect(inside('/anything', '/')).toBe(true);
  });

  it('finds the absolute paths and file links a message names, at most 20', () => {
    expect(pathsInMessage('Build it from /home/a/spec.md, and "C:\\docs\\b.txt" or file:///D:/a%20b/c.html.')).toEqual(['/home/a/spec.md', 'C:\\docs\\b.txt', 'D:/a b/c.html']);
    expect(pathsInMessage('see file:///srv/x.md')).toEqual(['/srv/x.md']);
    expect(pathsInMessage('a/b and http://x/y')).toEqual([]);
    expect(pathsInMessage(Array.from({ length: 30 }, (_v, i) => `/p${String(i)}`).join(' '))).toHaveLength(20);
  });
});
