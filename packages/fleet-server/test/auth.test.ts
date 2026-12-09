import { describe, expect, it } from 'vitest';
import { tokens } from '../src/auth.js';
import { ENGINE_TOKEN, GATEWAY_TOKEN } from './support.js';

describe('the two service tokens (FL2)', () => {
  it('refuses one token for both clients, naming both variables and never the token', () => {
    const r = tokens(GATEWAY_TOKEN, GATEWAY_TOKEN);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe('invalid');
    expect(r.error.message).toContain('FLOWBENCH_FLEET_GATEWAY_TOKEN_FILE');
    expect(r.error.message).toContain('FLOWBENCH_FLEET_ENGINE_TOKEN_FILE');
    expect(r.error.message).not.toContain(GATEWAY_TOKEN);
  });

  it('refuses an empty token', () => {
    expect(tokens('', ENGINE_TOKEN).ok).toBe(false);
    expect(tokens(GATEWAY_TOKEN, '').ok).toBe(false);
  });

  it('knows each client by its token, and nothing near it', () => {
    const r = tokens(GATEWAY_TOKEN, ENGINE_TOKEN);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.clientOf(GATEWAY_TOKEN)).toBe('gateway');
    expect(r.value.clientOf(ENGINE_TOKEN)).toBe('engine');
    for (const near of ['', GATEWAY_TOKEN.slice(0, -1), `${GATEWAY_TOKEN} `, `${ENGINE_TOKEN}x`, ENGINE_TOKEN.toUpperCase()]) expect(r.value.clientOf(near)).toBeUndefined();
  });
});
