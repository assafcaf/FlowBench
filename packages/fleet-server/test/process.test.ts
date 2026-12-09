/**
 * Fleet as a real process: started the way it is deployed, with its two token files; each client
 * says hello; SIGTERM shuts it down in order. A configuration or token file it cannot use is exit 78.
 */
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ENGINE_TOKEN, GATEWAY_TOKEN, headers, helloBody, tmp } from './support.js';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));

interface Proc {
  child: ChildProcessByStdio<null, Readable, Readable>;
  out: string;
  err: string;
  ended: Promise<number | null>;
  says: (text: string) => Promise<void>;
}

function start(env: Record<string, string>): Proc {
  const child = spawn(process.execPath, ['--import', 'tsx', MAIN], { env: { PATH: process.env['PATH'] ?? '', ...(process.env['SystemRoot'] !== undefined ? { SystemRoot: process.env['SystemRoot'] } : {}), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const p: Proc = {
    child,
    out: '',
    err: '',
    ended: new Promise((r) => {
      child.on('exit', (code) => {
        r(code);
      });
    }),
    says: (text) =>
      new Promise((resolve, reject) => {
        const look = () => {
          if (p.out.includes(text)) resolve();
        };
        child.stdout.on('data', look);
        child.on('exit', () => {
          reject(new Error(`Fleet ended before saying "${text}": ${p.err}`));
        });
        look();
      }),
  };
  child.stdout.on('data', (d: Buffer) => (p.out += d.toString('utf8')));
  child.stderr.on('data', (d: Buffer) => (p.err += d.toString('utf8')));
  return p;
}

/** A token file only its owner can read. */
function secret(dir: string, name: string, text: string): string {
  const f = join(dir, name);
  writeFileSync(f, text);
  chmodSync(f, 0o600);
  return f;
}

function env(dir: string, gateway: string, engine: string): Record<string, string> {
  return { FLOWBENCH_FLEET_DATA_DIR: join(dir, 'data'), FLOWBENCH_FLEET_PORT: '0', FLOWBENCH_FLEET_GATEWAY_TOKEN_FILE: gateway, FLOWBENCH_FLEET_ENGINE_TOKEN_FILE: engine };
}

describe('the Fleet process', () => {
  it('refuses a configuration it cannot use with exit 78, naming the variables', async () => {
    const p = start({ FLOWBENCH_FLEET_PORT: 'many' });
    expect(await p.ended).toBe(78);
    expect(p.err).toContain('FLOWBENCH_FLEET_DATA_DIR');
    expect(p.err).toContain('FLOWBENCH_FLEET_PORT');
  });

  it('refuses a missing token file with exit 78, naming its variable', async () => {
    const dir = tmp();
    const p = start(env(dir, join(dir, 'none'), secret(dir, 'engine', ENGINE_TOKEN)));
    expect(await p.ended).toBe(78);
    expect(p.err).toContain('FLOWBENCH_FLEET_GATEWAY_TOKEN_FILE');
  });

  it('refuses a token file that is too large or readable by others with exit 78, naming its variable', async () => {
    const dir = tmp();
    const big = start(env(dir, secret(dir, 'gateway', GATEWAY_TOKEN), secret(dir, 'engine', 'x'.repeat(65 * 1024))));
    expect(await big.ended).toBe(78);
    expect(big.err).toContain('FLOWBENCH_FLEET_ENGINE_TOKEN_FILE');
    expect(big.err).not.toContain('xxxxxxxx');
    if (process.platform !== 'win32') {
      const open = secret(dir, 'open', ENGINE_TOKEN);
      chmodSync(open, 0o644);
      const p = start(env(dir, secret(dir, 'gateway2', GATEWAY_TOKEN), open));
      expect(await p.ended).toBe(78);
      expect(p.err).toContain('FLOWBENCH_FLEET_ENGINE_TOKEN_FILE');
      expect(p.err).not.toContain(ENGINE_TOKEN);
    }
  });

  it('refuses one token for both clients with exit 78 (FL2)', async () => {
    const dir = tmp();
    const p = start(env(dir, secret(dir, 'gateway', `${GATEWAY_TOKEN}\n`), secret(dir, 'engine', GATEWAY_TOKEN)));
    expect(await p.ended).toBe(78);
    expect(p.err).toContain('the same service token');
    expect(p.err).not.toContain(GATEWAY_TOKEN);
  });

  it('answers each client by its own token, then shuts down in order on SIGTERM', async () => {
    const dir = tmp();
    const p = start(env(dir, secret(dir, 'gateway', `${GATEWAY_TOKEN}\n`), secret(dir, 'engine', ENGINE_TOKEN)));
    try {
      await p.says('"listening"');
      const url = (JSON.parse(p.out.split('\n')[0] ?? '{}') as { url: string }).url;
      expect((await fetch(`${url}/readyz`)).status).toBe(200);
      for (const [token, client] of [[GATEWAY_TOKEN, 'gateway'], [ENGINE_TOKEN, 'engine']] as const) {
        const r = await fetch(`${url}/v1/hello`, { method: 'POST', headers: headers(token), body: helloBody(client) });
        expect(r.status).toBe(200);
      }
      expect((await fetch(`${url}/v1/hello`, { method: 'POST', headers: headers('nobody'), body: helloBody('gateway') })).status).toBe(401);
    } finally {
      p.child.kill('SIGTERM');
    }
    const code = await p.ended;
    // Windows has no SIGTERM: the process is ended at once, without its handler
    if (process.platform !== 'win32') {
      expect(code).toBe(0);
      expect(p.err).toContain('"what":"stopped"');
    }
  });
});
