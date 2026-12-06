import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AgentCommand, acpRunner, envSetup } from '../src/index.js';
import { ctx } from './fake.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/agent.mjs', import.meta.url));

function runner(how: string) {
  return acpRunner({ setup: envSetup(AgentCommand.parse({ command: process.execPath, args: [FIXTURE, how], env: { WHO: '{agent}' } }), {}, process.env), servers: {}, secretsOf: () => new Map(), env: process.env, installed: () => Promise.resolve(true) });
}

describe('an agent as a real process', () => {
  it('starts it in the turn\'s folder with its environment, and reads its words over stdio', async () => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'fb-acp-')));
    const end = await runner('ok').run({ runId: 'r1', inst: 'main:a', agent: 'writer', step: 'a', cwd, text: 'Go.', brief: 'Go.', readDirs: [cwd], env: {}, ctx: ctx() });
    expect(end).toEqual({ stopReason: 'end_turn', last: `I am writer in ${cwd}`, session: 'p1' });
  });

  it('an agent that exits mid-turn fails it with its exit code and its last words on stderr', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'fb-acp-'));
    await expect(runner('crash').run({ runId: 'r1', inst: 'main:a', agent: 'writer', step: 'a', cwd, text: 'Go.', brief: 'Go.', readDirs: [cwd], env: {}, ctx: ctx() })).rejects.toThrow('The agent stopped (exit 3). something broke out of memory');
  });

  it('an agent that ends its turn as a success but says on stderr why it did nothing: the turn keeps those words, as written', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'fb-acp-'));
    const end = await runner('quiet').run({ runId: 'r1', inst: 'main:a', agent: 'writer', step: 'a', cwd, text: 'Go.', brief: 'Go.', readDirs: [cwd], env: {}, ctx: ctx() });
    expect(end).toEqual({ stopReason: 'end_turn', last: '', session: 'p1', stderr: 'banner line\nYou have no credits remaining.' });
  });

  it('a program that cannot start fails the turn naming it', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'fb-acp-'));
    const r = acpRunner({ setup: envSetup(AgentCommand.parse({ command: join(cwd, 'no-such-agent') }), {}, process.env), servers: {}, secretsOf: () => new Map(), env: process.env, installed: () => Promise.resolve(false) });
    await expect(r.run({ runId: 'r1', inst: 'main:a', agent: 'writer', step: 'a', cwd, text: 'Go.', brief: 'Go.', readDirs: [cwd], env: {}, ctx: ctx() })).rejects.toThrow(/could not be started|stopped/);
  });
});
