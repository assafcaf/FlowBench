/**
 * Who a person's commit on a run's branch is by, as this browser was given it: the commit of what
 * a run left (QA P10-1) and taking FlowBench's run files off a branch (ADR-0049 amendment 2).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KEYS } from '../../src/storage';
import { givenAuthor, savedAuthor } from '../../src/runs/author';
import { memoryStorage } from '../registry/support';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the author this browser was given', () => {
  it('gives a saved name and address git takes, trimmed; nothing when none, half of one, or something unreadable is saved', () => {
    vi.stubGlobal('localStorage', memoryStorage({ [KEYS.commitAuthor]: { name: ' Dana Q ', email: 'dana@example.com ' } }));
    expect(givenAuthor()).toEqual({ name: 'Dana Q', email: 'dana@example.com' });
    vi.stubGlobal('localStorage', memoryStorage({ [KEYS.commitAuthor]: { name: 'Dana Q' } }));
    expect(savedAuthor()).toEqual({ name: 'Dana Q', email: '' });
    expect(givenAuthor()).toBeUndefined();
    vi.stubGlobal('localStorage', memoryStorage({ [KEYS.commitAuthor]: '{not json' }));
    expect(savedAuthor()).toEqual({ name: '', email: '' });
    vi.stubGlobal('localStorage', memoryStorage());
    expect(givenAuthor()).toBeUndefined();
  });
});
