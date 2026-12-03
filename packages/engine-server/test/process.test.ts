/**
 * The engine as a real process (ES1, ES3): started the way it is deployed, with a real ACP agent
 * process; a run goes from start to end over HTTP; SIGTERM shuts it down in order.
 */
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENGINE_API_CONTRACT } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { TOKEN, clone, command, startBody, tmp } from './support.js';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const AGENT = fileURLToPath(new URL('./fixtures/agent.mjs', import.meta.url));

interface Proc {
  child: ChildProcessByStdio<null, Readable, Readable>;
  out: string;
  err: string;
  /** Resolves with the exit code (null when ended by a signal). */
  ended: Promise<number | null>;
  /** Resolves when stdout holds `text`. */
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
          reject(new Error(`the engine ended before saying "${text}": ${p.err}`));
        });
        look();
      }),
  };
  child.stdout.on('data', (d: Buffer) => (p.out += d.toString('utf8')));
  child.stderr.on('data', (d: Buffer) => (p.err += d.toString('utf8')));
  return p;
}

/** On Windows the engine needs Git Bash named; elsewhere bash on PATH will do. */
const bash: Record<string, string> = process.platform === 'win32' ? { FLOWBENCH_ENGINE_BASH: process.env['FLOWBENCH_BASH'] ?? 'C:\\Program Files\\Git\\bin\\bash.exe' } : {};

describe('the engine process', () => {
  it('refuses to start without a valid configuration, naming the variables, with exit code 78', async () => {
    const p = start({ FLOWBENCH_ENGINE_PORT: 'many' });
    expect(await p.ended).toBe(78);
    expect(p.err).toContain('FLOWBENCH_ENGINE_DATA_DIR');
    expect(p.err).toContain('FLOWBENCH_ENGINE_PORT');
    const data = tmp();
    const noToken = start({ FLOWBENCH_ENGINE_DATA_DIR: data, FLOWBENCH_ENGINE_TOKEN_FILE: join(data, 'none'), FLOWBENCH_ENGINE_AGENT: JSON.stringify({ command: process.execPath }), ...bash });
    expect(await noToken.ended).toBe(78);
    expect(noToken.err).toContain('FLOWBENCH_ENGINE_TOKEN_FILE');
  });

  it('runs a run to its end with a real agent process, then shuts down in order on SIGTERM', async () => {
    const c = clone();
    const data = tmp();
    mkdirSync(join(data, 'secrets'), { recursive: true });
    const tokenFile = join(data, 'token');
    writeFileSync(tokenFile, `${TOKEN}\n`);
    chmodSync(tokenFile, 0o600);
    const p = start({
      FLOWBENCH_ENGINE_DATA_DIR: data,
      FLOWBENCH_ENGINE_PORT: '0',
      FLOWBENCH_ENGINE_TOKEN_FILE: tokenFile,
      FLOWBENCH_ENGINE_REPOS: JSON.stringify({ demo: c.dir }),
      FLOWBENCH_ENGINE_AGENT: JSON.stringify({ command: process.execPath, args: [AGENT, '{agent}'] }),
      ...bash,
    });
    try {
      await p.says('"listening"');
      const url = (JSON.parse(p.out.split('\n')[0] ?? '{}') as { url: string }).url;
      const headers = { authorization: `Bearer ${TOKEN}`, 'flowbench-contract': ENGINE_API_CONTRACT, 'content-type': 'application/json' };
      expect((await fetch(`${url}/readyz`)).status).toBe(200);
      const r = await fetch(`${url}/v1/commands`, { method: 'POST', headers, body: JSON.stringify(command('start', 'run1', startBody(c.base))) });
      expect(r.status).toBe(200);
      // follow the stream until the run ends (R8: on the engine's own words, never a timer)
      const s = await fetch(`${url}/v1/runs/run1/stream`, { headers });
      const reader = s.body?.getReader();
      if (reader === undefined) throw new Error('no stream');
      let text = '';
      while (!text.includes('"type":"RunEnded"')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += new TextDecoder().decode(chunk.value as Uint8Array);
      }
      expect(text).toContain('Wrote write.md.');
      expect(text).toContain('"result":"success"');
      await reader.cancel();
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
