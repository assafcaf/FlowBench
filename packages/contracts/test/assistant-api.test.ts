import { describe, expect, it } from 'vitest';
import { ASSISTANT_CONTRACT, ASSISTANT_LIMITS, AssistantDelta, AssistantEvent, AssistantEventPageQuery, Attachment, ConversationPageQuery, NewConversation, Ref, SendMessage, parseVersion } from '../src/index.js';

const head = { seq: 1, at: '2026-12-02T10:00:00.000Z', conversation: 'c1', turn: 't1' };

describe('assistant-api/1', () => {
  it('names itself as a service contract', () => {
    // the minor is worked out from the change files (ADR-0055 item 7), never typed here
    expect(parseVersion(ASSISTANT_CONTRACT)).toMatchObject({ service: 'assistant-api', major: 1 });
  });

  it('a conversation names a profile and maybe a ref, never a path', () => {
    expect(NewConversation.parse({ profile: 'editor', ref: 'p1' })).toEqual({ profile: 'editor', ref: 'p1' });
    expect(NewConversation.safeParse({ profile: 'Editor' }).success).toBe(false);
    expect(NewConversation.safeParse({ profile: 'editor', agent: 'claude' }).success).toBe(false);
    expect(Ref.safeParse('../etc').success).toBe(false);
    expect(Ref.safeParse('run-1').success).toBe(true);
  });

  it('a message is bounded, and so are its attachments, one by one and together', () => {
    expect(SendMessage.parse({ text: ' hi ' })).toEqual({ text: 'hi', attachments: [], mode: 'ask' });
    expect(SendMessage.parse({ text: 'hi', mode: 'edit' }).mode).toBe('edit');
    expect(SendMessage.safeParse({ text: 'hi', mode: 'write' }).success).toBe(false);
    expect(SendMessage.safeParse({ text: '   ' }).success).toBe(false);
    expect(SendMessage.safeParse({ text: 'x'.repeat(ASSISTANT_LIMITS.messageChars + 1) }).success).toBe(false);
    const big = { kind: 'file' as const, name: 'a.pdf', data: 'A'.repeat(ASSISTANT_LIMITS.fileAttachmentChars) };
    expect(SendMessage.safeParse({ text: 'hi', attachments: [big] }).success).toBe(true);
    const r = SendMessage.safeParse({ text: 'hi', attachments: [big, big] });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['attachments']);
    expect(SendMessage.safeParse({ text: 'hi', attachments: Array.from({ length: ASSISTANT_LIMITS.attachments + 1 }, () => ({ kind: 'text', name: 'a', text: '' })) }).success).toBe(false);
  });

  it('an attachment has a plain name, a known image type and base64 data', () => {
    expect(Attachment.safeParse({ kind: 'image', name: 'a.png', mediaType: 'image/png', data: 'iVBORw0KGgo=' }).success).toBe(true);
    expect(Attachment.safeParse({ kind: 'image', name: 'a.svg', mediaType: 'image/svg+xml', data: 'AA==' }).success).toBe(false);
    expect(Attachment.safeParse({ kind: 'file', name: '../a', data: 'AA==' }).success).toBe(false);
    expect(Attachment.safeParse({ kind: 'file', name: 'a', data: 'not base64!' }).success).toBe(false);
  });

  it('proves every kind of event, and refuses one with fields it does not know', () => {
    const events: unknown[] = [
      { ...head, type: 'turn.started', by: 'assaf', text: 'hi', attachments: [{ name: 'a.md', kind: 'text', chars: 3 }] },
      { ...head, type: 'session', session: 's1', resumed: false },
      { ...head, type: 'text', text: 'hello', thought: false },
      { ...head, type: 'plan', entries: [{ text: 'read', state: 'done' }] },
      { ...head, type: 'tool', call: 'c1', title: 'Read a.md', status: 'completed' },
      { ...head, type: 'question', question: 'q1', title: 'Run ls?', options: [{ id: 'allow', label: 'Allow' }] },
      { ...head, type: 'answered', question: 'q1', option: null, by: 'deadline' },
      { ...head, type: 'notice', text: 'note' },
      { ...head, type: 'turn.ended', outcome: 'interrupted' },
    ];
    for (const e of events) expect(AssistantEvent.safeParse(e).success).toBe(true);
    expect(AssistantEvent.safeParse({ ...head, type: 'notice', text: 'n', secret: 'x' }).success).toBe(false);
    expect(AssistantEvent.safeParse({ ...head, seq: 0, type: 'notice', text: 'n' }).success).toBe(false);
    expect(AssistantDelta.safeParse({ conversation: 'c1', turn: 't1', text: 'he', thought: false }).success).toBe(true);
  });

  it('pages are bounded and read numbers from text', () => {
    expect(AssistantEventPageQuery.parse({ after: '5' })).toEqual({ after: 5, limit: ASSISTANT_LIMITS.defaultPage });
    expect(AssistantEventPageQuery.safeParse({ limit: String(ASSISTANT_LIMITS.page + 1) }).success).toBe(false);
    expect(ConversationPageQuery.parse({})).toEqual({ limit: ASSISTANT_LIMITS.defaultConversationPage });
  });
});
