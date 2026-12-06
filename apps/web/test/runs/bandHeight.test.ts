import { describe, expect, it } from 'vitest';
import { BAND_MIN, clampHeight, maxHeight, parseHeight } from '../../src/runs/bandHeight';

describe('the run graph height', () => {
  it('stays between the minimum and what leaves room for the rest of the run', () => {
    expect(clampHeight(50, 900)).toBe(BAND_MIN);
    expect(clampHeight(480.6, 900)).toBe(481);
    expect(clampHeight(2000, 900)).toBe(660);
    expect(maxHeight(300)).toBe(BAND_MIN);
  });
  it('reads a stored height, or none for the usual one', () => {
    expect(parseHeight('520')).toBe(520);
    expect(parseHeight(null)).toBeUndefined();
    expect(parseHeight('')).toBeUndefined();
    expect(parseHeight('wide')).toBeUndefined();
    expect(parseHeight('-4')).toBeUndefined();
  });
});
