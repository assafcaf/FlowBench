import { describe, expect, it } from 'vitest';
import { DEFAULT_WINDOWS, spentInWindow, subscriptionState, matchLimit, reprobeDue } from '../src/index.js';

const now = Date.parse('2026-12-06T12:00:00.000Z');
const hoursAgo = (h: number) => new Date(now - h * 3600_000).toISOString();

describe('usage windows', () => {
  it('defaults to 5 h and 7 d', () => {
    expect(DEFAULT_WINDOWS).toEqual([{ label: '5 h', hours: 5 }, { label: '7 d', hours: 168 }]);
  });

  it('sums only what fell inside the window', () => {
    const usage = [{ at: hoursAgo(1), amount: 10 }, { at: hoursAgo(4), amount: 5 }, { at: hoursAgo(6), amount: 100 }];
    expect(spentInWindow(usage, 5, now)).toBe(15);
    expect(spentInWindow(usage, 168, now)).toBe(115);
  });
});

describe('subscription state', () => {
  const limit = { window: 5, amount: 100 };
  it('is available below 90 %', () => {
    expect(subscriptionState({ spent: 89, limit, atLimitUntil: undefined, canTell: true }, now)).toEqual({ state: 'available' });
  });
  it('is near limit from 90 %', () => {
    expect(subscriptionState({ spent: 90, limit, atLimitUntil: undefined, canTell: true }, now)).toEqual({ state: 'near limit' });
  });
  it('is at limit with its reset while the reset is ahead', () => {
    const until = new Date(now + 3600_000).toISOString();
    expect(subscriptionState({ spent: 10, limit, atLimitUntil: until, canTell: true }, now)).toEqual({ state: 'at limit', resetsAt: until });
  });
  it('is available again once the reset has passed', () => {
    expect(subscriptionState({ spent: 0, limit, atLimitUntil: hoursAgo(1), canTell: true }, now).state).toBe('available');
  });
  it("can't tell when the limit text was not understood", () => {
    expect(subscriptionState({ spent: 0, limit: undefined, atLimitUntil: undefined, canTell: false }, now)).toEqual({ state: "can't tell" });
  });
});

describe('limit pattern', () => {
  it("matches Claude's limit text and captures the reset time", () => {
    const m = matchLimit('Claude AI usage limit reached|1796560800');
    expect(m).toEqual({ limited: true, resetsAt: new Date(1796560800 * 1000).toISOString() });
  });
  it('matches a limit with no reset time', () => {
    expect(matchLimit("You've hit your limit")).toEqual({ limited: true, resetsAt: undefined });
  });
  it('does not match ordinary errors', () => {
    expect(matchLimit('ECONNRESET')).toEqual({ limited: false });
  });
  it('re-probes hourly when there is no reset time', () => {
    const at = now - 3600_000;
    expect(reprobeDue({ limitedAt: new Date(at).toISOString(), resetsAt: undefined }, now)).toBe(true);
    expect(reprobeDue({ limitedAt: new Date(now - 59 * 60_000).toISOString(), resetsAt: undefined }, now)).toBe(false);
    expect(reprobeDue({ limitedAt: new Date(at).toISOString(), resetsAt: new Date(now + 1000).toISOString() }, now)).toBe(false);
  });
});
