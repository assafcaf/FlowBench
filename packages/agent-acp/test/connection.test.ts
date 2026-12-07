/**
 * Closing an agent's connection waits for its process to exit (bug 16 of the integrations stress
 * test): on Windows a process holds its working folder until it has exited, so a folder removed
 * right after a close that only killed the process failed with EPERM.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { client } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { spawnAgent } from '../src/index.js';

describe('an agent connection', () => {
  it('has its process exited once close resolves, so its working folder can be removed at once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fb-conn-'));
    // a process that never ends on its own, working in the folder
    const conn = spawnAgent(client({ name: 'test' }), { command: process.execPath, args: ['-e', 'setInterval(() => undefined, 1000)'], cwd: dir, env: { PATH: process.env['PATH'] ?? '' } });
    let exited = false;
    conn.exited.catch(() => {
      exited = true;
    });
    await conn.close();
    expect(exited).toBe(true);
    // no retries: the folder is free as soon as close has resolved
    rmSync(dir, { recursive: true });
    // closing again is harmless
    await conn.close();
  });
});
