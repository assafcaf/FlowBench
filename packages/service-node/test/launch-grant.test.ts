import { describe, expect, it } from 'vitest';
import { LAUNCH_GRANT_MS, checkLaunchGrant, mintLaunchGrant } from '../src/index.js';

const KEY = 'k'.repeat(43);
const T = Date.UTC(2026, 11, 3, 12);
const req = { method: 'POST', path: '/runs/launch' };

describe('launch grants (ADR-0033)', () => {
  it('LG1, LG2: a grant names its person, and is checked with the key alone', () => {
    const g = mintLaunchGrant(KEY, { person: 'assaf', method: 'post', path: '/runs/launch' }, T);
    expect(g).toMatch(/^lg1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(checkLaunchGrant(KEY, g, req, T + 1)).toEqual({ ok: true, person: 'assaf' });
  });

  it('LG3: another key, request, a late or changed grant is refused, saying why', () => {
    const g = mintLaunchGrant(KEY, { person: 'assaf', ...req }, T);
    expect(checkLaunchGrant('other-key', g, req, T)).toEqual({ ok: false, why: expect.stringContaining('not signed') as unknown });
    expect(checkLaunchGrant(KEY, g, { method: 'GET', path: '/runs/launch' }, T)).toEqual({ ok: false, why: 'The grant was made for another request.' });
    expect(checkLaunchGrant(KEY, g, { method: 'POST', path: '/runs/launch?x=1' }, T)).toEqual({ ok: false, why: 'The grant was made for another request.' });
    expect(checkLaunchGrant(KEY, g, req, T + LAUNCH_GRANT_MS)).toEqual({ ok: false, why: 'The grant has ended. Try again.' });
    const [p, , sig] = g.split('.');
    const forged = Buffer.from(JSON.stringify({ person: 'dana', method: 'POST', path: '/runs/launch', until: T + 1000 })).toString('base64url');
    expect(checkLaunchGrant(KEY, `${String(p)}.${forged}.${String(sig)}`, req, T).ok).toBe(false);
    expect(checkLaunchGrant(KEY, 'fbt_token', req, T)).toEqual({ ok: false, why: 'This is not a launch grant.' });
    expect(checkLaunchGrant(KEY, 'x'.repeat(5000), req, T).ok).toBe(false);
  });

  it('refuses a grant whose end is far ahead (a clock or key misuse), and incomplete claims', () => {
    const g = mintLaunchGrant(KEY, { person: 'assaf', ...req }, T + 10 * LAUNCH_GRANT_MS);
    expect(checkLaunchGrant(KEY, g, req, T).ok).toBe(false);
    const g2 = mintLaunchGrant(KEY, { person: '', ...req }, T);
    expect(checkLaunchGrant(KEY, g2, req, T)).toEqual({ ok: false, why: 'The grant\'s claims are incomplete.' });
  });
});
