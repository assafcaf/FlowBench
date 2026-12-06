import type { HarnessSignIn } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { SIGNED_IN_KEEP_MS, engineAgent } from '../src/index.js';

const base = { target: 'claude', harnesses: ['claude', 'codex'] };

describe('the engine\'s agents and their sign-in (ES28, engine-api/1.6)', () => {
  it('is the configuration alone when the engine cannot ask', async () => {
    expect(await engineAgent(base, undefined, () => 0)()).toEqual(base);
  });

  it('keeps an all-signed-in answer a while, and asks again after any other, so a sign-in shows at once', async () => {
    let now = 0;
    let answer: HarnessSignIn[] = [{ harness: 'claude', state: 'signed-out' }];
    let asks = 0;
    const agent = engineAgent(base, () => {
      asks += 1;
      return Promise.resolve(answer);
    }, () => now);
    expect(await agent()).toEqual({ ...base, signIn: [{ harness: 'claude', state: 'signed-out' }] });
    answer = [{ harness: 'claude', state: 'signed-in' }];
    expect(await agent()).toEqual({ ...base, signIn: answer });
    expect(asks).toBe(2);
    now = SIGNED_IN_KEEP_MS - 1;
    await agent();
    expect(asks).toBe(2);
    now = SIGNED_IN_KEEP_MS + 1;
    await agent();
    expect(asks).toBe(3);
  });

  it('shares one check among asks that come at once', async () => {
    let asks = 0;
    let done: (v: HarnessSignIn[]) => void = () => undefined;
    const agent = engineAgent(base, () => {
      asks += 1;
      return new Promise((r) => (done = r));
    }, () => 0);
    const both = Promise.all([agent(), agent()]);
    done([{ harness: 'claude', state: 'unknown' }]);
    expect(await both).toEqual([
      { ...base, signIn: [{ harness: 'claude', state: 'unknown' }] },
      { ...base, signIn: [{ harness: 'claude', state: 'unknown' }] },
    ]);
    expect(asks).toBe(1);
  });
});
