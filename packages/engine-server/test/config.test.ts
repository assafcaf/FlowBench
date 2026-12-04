import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_EFFECT_DEADLINE_MS, DEFAULT_HOST, DEFAULT_LEASE_MS, DEFAULT_PORT, DEFAULT_SHUTDOWN_MS, DEFAULT_TURN_DEADLINE_MS, engineConfig } from '../src/index.js';

const root = process.platform === 'win32' ? 'C:\\fb' : '/fb';
const AGENT = JSON.stringify({ command: 'my-agent' });
const base = { FLOWBENCH_ENGINE_DATA_DIR: join(root, 'data'), FLOWBENCH_ENGINE_TOKEN_FILE: join(root, 'token'), FLOWBENCH_ENGINE_AGENT: AGENT };

describe('the engine configuration (ES1)', () => {
  it('fills every default from the register, and names the instance by host, pid and suffix', () => {
    const r = engineConfig(base, 42, 'abcd', 'linux');
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value).toMatchObject({
      dataDir: join(root, 'data'),
      host: DEFAULT_HOST,
      port: DEFAULT_PORT,
      secretsDir: join(root, 'data', 'secrets'),
      repos: {},
      reposRoot: undefined,
      leaseMs: DEFAULT_LEASE_MS,
      turnDeadlineMs: DEFAULT_TURN_DEADLINE_MS,
      effectDeadlineMs: DEFAULT_EFFECT_DEADLINE_MS,
      shutdownMs: DEFAULT_SHUTDOWN_MS,
      bash: 'bash',
      python: undefined,
      agent: { command: 'my-agent', args: [], env: {} },
      agents: {},
      servers: {},
      user: undefined,
    });
    expect(r.value.instance).toMatch(/:42:abcd$/);
  });

  it('reads every setting it is given', () => {
    const r = engineConfig(
      {
        ...base,
        FLOWBENCH_ENGINE_HOST: '0.0.0.0',
        FLOWBENCH_ENGINE_PORT: '9000',
        FLOWBENCH_ENGINE_SECRETS_DIR: join(root, 's'),
        FLOWBENCH_ENGINE_REPOS: JSON.stringify({ 'org/app': join(root, 'app') }),
        FLOWBENCH_ENGINE_REPOS_ROOT: join(root, 'repos'),
        FLOWBENCH_ENGINE_LEASE_MS: '5000',
        FLOWBENCH_ENGINE_TURN_DEADLINE_MS: '2000',
        FLOWBENCH_ENGINE_EFFECT_DEADLINE_MS: '3000',
        FLOWBENCH_ENGINE_SHUTDOWN_MS: '1000',
        FLOWBENCH_ENGINE_INSTANCE: 'engine-1',
        FLOWBENCH_ENGINE_BASH: 'C:\\Git\\bin\\bash.exe',
        FLOWBENCH_ENGINE_PYTHON: 'python3',
        FLOWBENCH_ENGINE_SERVERS: JSON.stringify({ tracker: { type: 'http', url: 'https://t.example/mcp' } }),
        FLOWBENCH_ENGINE_USER: 'node',
      },
      1,
      'x',
      'win32',
    );
    expect(r).toMatchObject({ ok: true, value: { host: '0.0.0.0', port: 9000, secretsDir: join(root, 's'), repos: { 'org/app': join(root, 'app') }, reposRoot: join(root, 'repos'), leaseMs: 5000, turnDeadlineMs: 2000, effectDeadlineMs: 3000, shutdownMs: 1000, instance: 'engine-1', bash: 'C:\\Git\\bin\\bash.exe', python: 'python3', servers: { tracker: { type: 'http', url: 'https://t.example/mcp', headers: {} } }, user: 'node' } });
  });

  it('refuses what is missing, misspelt, out of range or not absolute, by name and never by value', () => {
    const r = engineConfig({ FLOWBENCH_ENGINE_DATA_DIR: 'relative/secret-path', FLOWBENCH_ENGINE_PORT: '70000', FLOWBENCH_ENGINE_LEASEMS: '1', FLOWBENCH_ENGINE_LEASE_MS: '10' }, 1, 'x', 'linux');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const names = (r.error.details?.['problems'] as Array<{ name: string }>).map((p) => p.name).sort();
    expect(names).toEqual(['FLOWBENCH_ENGINE_AGENT', 'FLOWBENCH_ENGINE_DATA_DIR', 'FLOWBENCH_ENGINE_LEASEMS', 'FLOWBENCH_ENGINE_LEASE_MS', 'FLOWBENCH_ENGINE_PORT', 'FLOWBENCH_ENGINE_TOKEN_FILE']);
    expect(r.error.message).not.toContain('secret-path');
  });

  it('refuses repositories that are not a JSON object of names to absolute folders', () => {
    for (const v of ['nope', '[1]', JSON.stringify({ app: 'relative' }), JSON.stringify({ '../x': join(root, 'x') })]) {
      const r = engineConfig({ ...base, FLOWBENCH_ENGINE_REPOS: v }, 1, 'x', 'linux');
      expect(r).toMatchObject({ ok: false, error: { code: 'invalid', message: expect.stringContaining('FLOWBENCH_ENGINE_REPOS') as string } });
    }
  });

  it('reads more agents, one per harness (ADR-0043)', () => {
    const r = engineConfig({ ...base, FLOWBENCH_ENGINE_AGENTS: JSON.stringify({ codex: { command: 'codex-acp', options: { mode: 'auto' } } }) }, 1, 'x', 'linux');
    expect(r).toMatchObject({ ok: true, value: { agents: { codex: { command: 'codex-acp', args: [], env: {}, options: { mode: 'auto' } } } } });
  });

  it('refuses an agent or tool servers it cannot read, naming the variable only', () => {
    for (const [k, v] of [['FLOWBENCH_ENGINE_AGENT', '{"args": []}'], ['FLOWBENCH_ENGINE_AGENT', 'not json'], ['FLOWBENCH_ENGINE_SERVERS', '{"t": {"type": "ftp"}}'], ['FLOWBENCH_ENGINE_AGENTS', '{"Codex": {"command": "codex-acp"}}'], ['FLOWBENCH_ENGINE_AGENTS', '{"claude": {"command": "another"}}']]) {
      const r = engineConfig({ ...base, [k ?? '']: v }, 1, 'x', 'linux');
      expect(r).toMatchObject({ ok: false, error: { message: expect.stringContaining(k ?? '') as string } });
    }
  });

  it('on Windows, needs Git Bash named (P13)', () => {
    expect(engineConfig(base, 1, 'x', 'win32')).toMatchObject({ ok: false, error: { message: expect.stringContaining('FLOWBENCH_ENGINE_BASH') as string } });
  });
});
