/**
 * The Assistant's configuration (src/config.ts): proven from the environment before anything opens,
 * each problem named by variable and never by value.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_HOST, DEFAULT_MAX_TURNS, DEFAULT_PORT, DEFAULT_QUESTION_DEADLINE_MS, DEFAULT_SHUTDOWN_MS, DEFAULT_TURN_DEADLINE_MS, assistantConfig } from '../src/config.js';

const SECRET = 'sk-live-0123456789abcdef';

function env(over: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    FLOWBENCH_ASSISTANT_DATA_DIR: '/srv/assistant',
    FLOWBENCH_ASSISTANT_TOKEN_FILE: '/srv/assistant/token',
    FLOWBENCH_ASSISTANT_AGENT: JSON.stringify({ command: 'claude-agent-acp' }),
    FLOWBENCH_ASSISTANT_PROFILES: JSON.stringify({ editor: { description: 'Helps edit a workflow.' } }),
    PATH: '/bin',
    ...over,
  };
}

function problem(e: Record<string, string | undefined>): string {
  const r = assistantConfig(e);
  if (r.ok) throw new Error('the configuration was accepted');
  return r.error.message;
}

describe('assistantConfig', () => {
  it('fills every default', () => {
    const r = assistantConfig(env());
    expect(r).toEqual({
      ok: true,
      value: {
        dataDir: '/srv/assistant',
        host: DEFAULT_HOST,
        port: DEFAULT_PORT,
        tokenFile: '/srv/assistant/token',
        agent: { command: 'claude-agent-acp', args: [], env: {} },
        servers: {},
        profiles: { editor: { description: 'Helps edit a workflow.', via: 'prompt', servers: [], needsRef: false, allow: [] } },
        maxTurns: DEFAULT_MAX_TURNS,
        turnDeadlineMs: DEFAULT_TURN_DEADLINE_MS,
        questionDeadlineMs: DEFAULT_QUESTION_DEADLINE_MS,
        shutdownMs: DEFAULT_SHUTDOWN_MS,
      },
    });
    expect(DEFAULT_HOST).toBe('127.0.0.1');
  });

  it('reads what it is given', () => {
    const r = assistantConfig(
      env({
        FLOWBENCH_ASSISTANT_HOST: '0.0.0.0',
        FLOWBENCH_ASSISTANT_PORT: '0',
        FLOWBENCH_ASSISTANT_MAX_TURNS: '2',
        FLOWBENCH_ASSISTANT_TURN_DEADLINE_MS: '5000',
        FLOWBENCH_ASSISTANT_QUESTION_DEADLINE_MS: '2000',
        FLOWBENCH_ASSISTANT_SHUTDOWN_MS: '100',
        FLOWBENCH_ASSISTANT_SERVERS: JSON.stringify({ fb: { type: 'stdio', command: 'fb-mcp' } }),
        FLOWBENCH_ASSISTANT_PROFILES: JSON.stringify({ editor: { description: 'Edits.', instructions: '/srv/editor.md', servers: ['fb'], needsRef: true } }),
      }),
    );
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value).toMatchObject({ host: '0.0.0.0', port: 0, maxTurns: 2, turnDeadlineMs: 5000, questionDeadlineMs: 2000, shutdownMs: 100 });
    expect(r.value.servers).toEqual({ fb: { type: 'stdio', command: 'fb-mcp', args: [], env: {} } });
    expect(r.value.profiles['editor']).toEqual({ description: 'Edits.', instructions: '/srv/editor.md', via: 'prompt', servers: ['fb'], needsRef: true, allow: [] });
  });

  it('refuses a misspelt variable of its own', () => {
    const m = problem(env({ FLOWBENCH_ASSISTANT_PROFILE: 'x' }));
    expect(m).toContain('FLOWBENCH_ASSISTANT_PROFILE');
    expect(m).toContain('check the spelling');
  });

  it('names a missing variable', () => {
    const m = problem(env({ FLOWBENCH_ASSISTANT_DATA_DIR: undefined, FLOWBENCH_ASSISTANT_AGENT: undefined }));
    expect(m).toContain('FLOWBENCH_ASSISTANT_DATA_DIR');
    expect(m).toContain('FLOWBENCH_ASSISTANT_AGENT');
  });

  it('names bad JSON by variable, never echoing its value', () => {
    for (const name of ['FLOWBENCH_ASSISTANT_AGENT', 'FLOWBENCH_ASSISTANT_SERVERS', 'FLOWBENCH_ASSISTANT_PROFILES']) {
      const notJson = problem(env({ [name]: `{"token": "${SECRET}"` }));
      expect(notJson).toContain(name);
      expect(notJson).toContain('is not JSON');
      expect(notJson).not.toContain(SECRET);
      const wrongShape = problem(env({ [name]: JSON.stringify({ token: SECRET, n: [SECRET] }) }));
      expect(wrongShape).toContain(name);
      expect(wrongShape).toContain('must be');
      expect(wrongShape).not.toContain(SECRET);
    }
  });

  it('refuses a profile that binds a server it does not have', () => {
    const m = problem(env({ FLOWBENCH_ASSISTANT_PROFILES: JSON.stringify({ editor: { description: 'Edits.', servers: ['fb'] } }) }));
    expect(m).toContain('FLOWBENCH_ASSISTANT_PROFILES');
    expect(m).toContain('profile "editor" binds the tool server "fb", which FLOWBENCH_ASSISTANT_SERVERS does not name');
  });

  it('refuses instructions through _meta when the agent\'s meta has no {instructions}, and takes them when it has', () => {
    const profiles = JSON.stringify({ editor: { description: 'Edits.', instructions: '/srv/editor.md', via: 'meta' } });
    const none = problem(env({ FLOWBENCH_ASSISTANT_PROFILES: profiles }));
    expect(none).toContain('profile "editor" gives its instructions through the agent\'s _meta, and FLOWBENCH_ASSISTANT_AGENT\'s meta has no {instructions}');
    const other = problem(env({ FLOWBENCH_ASSISTANT_PROFILES: profiles, FLOWBENCH_ASSISTANT_AGENT: JSON.stringify({ command: 'a', meta: { x: '{cwd}' } }) }));
    expect(other).toContain('no {instructions}');
    const r = assistantConfig(env({ FLOWBENCH_ASSISTANT_PROFILES: profiles, FLOWBENCH_ASSISTANT_AGENT: JSON.stringify({ command: 'a', meta: { claudeCode: { options: [{ systemPrompt: 'Rules: {instructions}' }] } } }) }));
    expect(r.ok).toBe(true);
    // via meta with no instructions file needs no place for them
    expect(assistantConfig(env({ FLOWBENCH_ASSISTANT_PROFILES: JSON.stringify({ editor: { description: 'Edits.', via: 'meta' } }) })).ok).toBe(true);
  });

  it('refuses paths that are not absolute', () => {
    for (const [name, value] of [
      ['FLOWBENCH_ASSISTANT_DATA_DIR', 'data'],
      ['FLOWBENCH_ASSISTANT_TOKEN_FILE', './token'],
    ] as const) {
      const m = problem(env({ [name]: value }));
      expect(m).toContain(name);
      expect(m).toContain('must be an absolute path');
    }
    const m = problem(env({ FLOWBENCH_ASSISTANT_PROFILES: JSON.stringify({ editor: { description: 'Edits.', instructions: 'editor.md' } }) }));
    expect(m).toContain('FLOWBENCH_ASSISTANT_PROFILES');
  });

  it('refuses numbers out of bounds and bad profile names', () => {
    expect(problem(env({ FLOWBENCH_ASSISTANT_PORT: '70000' }))).toContain('FLOWBENCH_ASSISTANT_PORT');
    expect(problem(env({ FLOWBENCH_ASSISTANT_MAX_TURNS: '0' }))).toContain('FLOWBENCH_ASSISTANT_MAX_TURNS');
    expect(problem(env({ FLOWBENCH_ASSISTANT_SHUTDOWN_MS: '5' }))).toContain('FLOWBENCH_ASSISTANT_SHUTDOWN_MS');
    expect(problem(env({ FLOWBENCH_ASSISTANT_PROFILES: JSON.stringify({ Editor: { description: 'Edits.' } }) }))).toContain('FLOWBENCH_ASSISTANT_PROFILES');
    expect(problem(env({ FLOWBENCH_ASSISTANT_PROFILES: '{}' }))).toContain('FLOWBENCH_ASSISTANT_PROFILES');
  });
});

describe('assistantConfig placeholders', () => {
  it('refuses {instructions} outside the agent\'s meta (AS-C3)', () => {
    expect(problem(env({ FLOWBENCH_ASSISTANT_AGENT: JSON.stringify({ command: 'agent', args: ['--system', '{instructions}'] }) }))).toMatch(/FLOWBENCH_ASSISTANT_AGENT: names \{instructions\} in its command, args or env/);
  });

  it('refuses a tool server param no turn fills, and takes the four it does (AS-C4)', () => {
    const bad = { wf: { type: 'stdio', command: 'wf', args: ['{param:refs}'] } };
    expect(problem(env({ FLOWBENCH_ASSISTANT_SERVERS: JSON.stringify(bad) }))).toMatch(/server "wf" names \{param:refs\}/);
    const good = { wf: { type: 'stdio', command: 'wf', args: ['{param:ref}', '{param:person}', '{param:conversation}'], env: { G: '{param:grantFile}' } } };
    expect(assistantConfig(env({ FLOWBENCH_ASSISTANT_SERVERS: JSON.stringify(good) })).ok).toBe(true);
  });
});

describe('assistantConfig permissions', () => {
  const servers = JSON.stringify({ fb: { type: 'stdio', command: 'fb', args: ['--mode-file', '{param:modeFile}'] }, other: { type: 'stdio', command: 'o' } });

  it('takes what a profile allows, reads and gates, and its agent settings', () => {
    const editor = { description: 'Edits.', servers: ['fb'], allow: ['fb'], reads: { folders: ['/repos'], ask: true }, gate: { server: 'fb', reads: ['describe'] }, meta: { claudeCode: { options: { tools: ['Read'] } } } };
    const r = assistantConfig(env({ FLOWBENCH_ASSISTANT_SERVERS: servers, FLOWBENCH_ASSISTANT_PROFILES: JSON.stringify({ editor }) }));
    expect(r.ok && r.value.profiles['editor']).toEqual({ ...editor, via: 'prompt', needsRef: false });
  });

  it('refuses allowing or gating a server the profile does not bind (AS-C5)', () => {
    const p = { editor: { description: 'Edits.', servers: ['fb'], allow: ['other'] } };
    expect(problem(env({ FLOWBENCH_ASSISTANT_SERVERS: servers, FLOWBENCH_ASSISTANT_PROFILES: JSON.stringify(p) }))).toMatch(/allows or gates the tool server "other", which it does not bind/);
  });

  it('refuses gating a server that cannot learn the turn\'s mode (AS-C6), and read folders that are not absolute', () => {
    const p = { editor: { description: 'Edits.', servers: ['other'], gate: { server: 'other', reads: [] } } };
    expect(problem(env({ FLOWBENCH_ASSISTANT_SERVERS: servers, FLOWBENCH_ASSISTANT_PROFILES: JSON.stringify(p) }))).toMatch(/gates the tool server "other", whose configuration has no \{param:modeFile\}/);
    const q = { editor: { description: 'Edits.', reads: { folders: ['repos'], ask: false } } };
    expect(problem(env({ FLOWBENCH_ASSISTANT_PROFILES: JSON.stringify(q) }))).toContain('FLOWBENCH_ASSISTANT_PROFILES');
  });
});
