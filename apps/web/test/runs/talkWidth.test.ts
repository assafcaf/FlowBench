import { describe, expect, it } from 'vitest';
import { clampWidth, pushWidth, TALK_MIN, wideWidth } from '../../src/runs/talkWidth';

describe('the Talk panel width', () => {
  it('stays between the minimum and what leaves the run readable', () => {
    expect(clampWidth(100, 1440)).toBe(TALK_MIN);
    expect(clampWidth(600.4, 1440)).toBe(600);
    expect(clampWidth(2000, 1440)).toBe(1080);
    expect(clampWidth(500, 500)).toBe(TALK_MIN);
  });
  it('wide mode takes most of the window, up to a reading measure', () => {
    expect(wideWidth(1440)).toBe(1037);
    expect(wideWidth(2560)).toBe(1100);
    expect(wideWidth(800)).toBe(440);
  });
  it('moves the run aside up to 45% of the window, then the panel lies over it', () => {
    expect(pushWidth(400, 1440)).toBe(400);
    expect(pushWidth(900, 1440)).toBe(648);
    expect(pushWidth(500, 800)).toBe(400);
  });
});
