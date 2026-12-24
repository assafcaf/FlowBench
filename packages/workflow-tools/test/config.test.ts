import { describe, expect, it } from 'vitest';
import { DEFAULT_TIMEOUT_MS, toolsConfig, withArgs } from '../src/index.js';

const BASE = { FLOWBENCH_TOOLS_GATEWAY_URL: 'http://127.0.0.1:7430/', FLOWBENCH_TOOLS_PROJECT: 'demo', FLOWBENCH_TOOLS_GRANT_FILE: '/run/grant' };

describe('the tool server\'s configuration (WT15)', () => {
  it('fills every default, and keeps the Gateway URL without a trailing slash', () => {
    expect(toolsConfig(BASE)).toEqual({ ok: true, value: { gatewayUrl: 'http://127.0.0.1:7430', project: 'demo', grantFile: '/run/grant', readOnly: false, timeoutMs: DEFAULT_TIMEOUT_MS } });
    for (const [v, want] of [['true', true], ['1', true], ['false', false], ['0', false]] as const) {
      const r = toolsConfig({ ...BASE, FLOWBENCH_TOOLS_READ_ONLY: v });
      expect(r.ok ? r.value.readOnly : undefined).toBe(want);
    }
  });

  it('refuses what is missing, misspelt, out of range, not absolute or not a plain Gateway URL, by name and never by value', () => {
    const r = toolsConfig({ FLOWBENCH_TOOLS_GATEWAY_URL: 'http://user:hunter2@gw:1/path', FLOWBENCH_TOOLS_PROJECT: '-Bad_Project', FLOWBENCH_TOOLS_GRANT_FILE: 'relative', FLOWBENCH_TOOLS_TIMEOUT_MS: '5', FLOWBENCH_TOOLS_READ_ONLY: 'yes', FLOWBENCH_TOOLS_GRANTFILE: 'sekrit' });
    expect(r.ok).toBe(false);
    const text = JSON.stringify(r);
    for (const name of ['FLOWBENCH_TOOLS_GATEWAY_URL', 'FLOWBENCH_TOOLS_PROJECT', 'FLOWBENCH_TOOLS_GRANT_FILE', 'FLOWBENCH_TOOLS_TIMEOUT_MS', 'FLOWBENCH_TOOLS_READ_ONLY', 'FLOWBENCH_TOOLS_GRANTFILE']) expect(text).toContain(name);
    for (const value of ['hunter2', 'Bad_Project', 'sekrit']) expect(text).not.toContain(value);
    expect(toolsConfig({ ...BASE, FLOWBENCH_TOOLS_GATEWAY_URL: 'ftp://gw' }).ok).toBe(false);
    expect(toolsConfig({}).ok).toBe(false);
  });
});

describe('the command line over the environment (WT15)', () => {
  it('sets the variables its flags name, in either form, and --read-only', () => {
    const r = withArgs({ FLOWBENCH_TOOLS_PROJECT: 'old', OTHER: 'kept' }, ['--project', 'demo', '--gateway=http://gw:1', '--grant-file', '/g', '--read-only']);
    expect(r).toEqual({ ok: true, value: { OTHER: 'kept', FLOWBENCH_TOOLS_PROJECT: 'demo', FLOWBENCH_TOOLS_GATEWAY_URL: 'http://gw:1', FLOWBENCH_TOOLS_GRANT_FILE: '/g', FLOWBENCH_TOOLS_READ_ONLY: 'true' } });
    expect(withArgs({}, [])).toEqual({ ok: true, value: {} });
    const m = withArgs(BASE, ['--mode-file', '/run/mode']);
    expect(m.ok && toolsConfig(m.value)).toMatchObject({ ok: true, value: { modeFile: '/run/mode' } });
    expect(toolsConfig({ ...BASE, FLOWBENCH_TOOLS_MODE_FILE: 'mode' }).ok).toBe(false);
  });

  it('takes the proposal to act on instead of the draft, by name (WT18)', () => {
    const p = withArgs(BASE, ['--proposal', 'tighter-judge']);
    expect(p.ok && toolsConfig(p.value)).toMatchObject({ ok: true, value: { proposal: 'tighter-judge' } });
    expect(toolsConfig({ ...BASE, FLOWBENCH_TOOLS_PROPOSAL: 'Not A Name' }).ok).toBe(false);
    expect('proposal' in (toolsConfig(BASE) as { value: object }).value).toBe(false);
  });

  it('refuses an unknown argument by its position, never echoing it, and a flag with no value by its name', () => {
    const r = withArgs({}, ['--project', 'demo', 'fbg_secret']);
    expect(r.ok ? '' : r.error.message).toContain('Argument 3');
    expect(JSON.stringify(r)).not.toContain('fbg_secret');
    expect(withArgs({}, ['--project']).ok ? '' : 'refused').toBe('refused');
    const empty = withArgs({}, ['--grant-file=']);
    expect(empty.ok ? '' : empty.error.message).toBe('The flag --grant-file needs a value.');
  });
});
