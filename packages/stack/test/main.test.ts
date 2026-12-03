/** APP4: `npm run app`, the process: it names what is missing, says where the web app is, and stops in order. */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const MOCK = fileURLToPath(new URL('../../testkit/src/acp/mock-agent.mjs', import.meta.url));
const TMP = mkdtempSync(join(tmpdir(), 'fb-main-'));
afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});

interface Proc {
  out: string;
  err: string;
  ended: Promise<number | null>;
  says: (text: string) => Promise<void>;
  kill: () => void;
}

function start(env: Record<string, string>): Proc {
  const child = spawn(process.execPath, ['--import', 'tsx', MAIN], { env: { PATH: process.env['PATH'] ?? '', ...(process.env['SystemRoot'] !== undefined ? { SystemRoot: process.env['SystemRoot'] } : {}), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const p: Proc = {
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
          reject(new Error(`the app ended before saying "${text}": ${p.err}`));
        });
        look();
      }),
    kill: () => child.kill('SIGTERM'),
  };
  child.stdout.on('data', (d: Buffer) => (p.out += d.toString('utf8')));
  child.stderr.on('data', (d: Buffer) => (p.err += d.toString('utf8')));
  return p;
}

describe('npm run app (APP4)', { timeout: 120_000 }, () => {
  it('refuses to start without its variables, naming each, with exit code 78 (APP4)', async () => {
    const p = start({ FLOWBENCH_ENGINE_DATA_DIR: join(TMP, 'x') });
    expect(await p.ended).toBe(78);
    expect(p.err).toContain('Set FLOWBENCH_GATEWAY_DATA_DIR, FLOWBENCH_REGISTRY_DATA_DIR, FLOWBENCH_LIBRARY_DATA_DIR, FLOWBENCH_ENGINE_AGENT (see .env.app.example).');
  });

  it('a start that fails after that ends with exit code 70, saying why (APP4)', async () => {
    const d = join(TMP, 'bad');
    const p = start({ FLOWBENCH_ENGINE_DATA_DIR: join(d, 'e'), FLOWBENCH_GATEWAY_DATA_DIR: join(d, 'g'), FLOWBENCH_REGISTRY_DATA_DIR: join(d, 'r'), FLOWBENCH_LIBRARY_DATA_DIR: join(d, 'l'), FLOWBENCH_ENGINE_AGENT: '{}', FLOWBENCH_ENGINE_REPOS: 'not json' });
    expect(await p.ended).toBe(70);
    expect(p.err).toContain('FlowBench could not start: FLOWBENCH_ENGINE_REPOS is not JSON');
  });

  // Windows has no SIGTERM to handle: a killed process ends at once, so the orderly stop is proven here
  it.skipIf(process.platform === 'win32')('starts everything, says where the web app is, and stops in order on SIGTERM (APP4)', async () => {
    const shop = join(TMP, 'shop');
    mkdirSync(shop);
    const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: shop, encoding: 'utf8' });
    git('init', '-q');
    writeFileSync(join(shop, 'README.md'), '# Shop\n');
    git('add', '.');
    git('commit', '-qm', 'one');
    const d = join(TMP, 'one');
    const p = start({
      FLOWBENCH_ENGINE_DATA_DIR: join(d, 'engine'),
      FLOWBENCH_GATEWAY_DATA_DIR: join(d, 'gateway'),
      FLOWBENCH_REGISTRY_DATA_DIR: join(d, 'registry'),
      FLOWBENCH_LIBRARY_DATA_DIR: join(d, 'library'),
      FLOWBENCH_ENGINE_REPOS: JSON.stringify({ shop }),
      FLOWBENCH_ENGINE_AGENT: JSON.stringify({ command: process.execPath, args: [MOCK], env: {} }),
      FLOWBENCH_WEB_PORT: '0',
      FLOWBENCH_CLAUDE: 'off',
    });
    try {
      await p.says('Ctrl+C stops it.');
      const url = /running at (\S+) /.exec(p.out)?.[1] ?? '';
      expect(p.out).toContain('(signed in as me)');
      expect(p.out).toContain(`the person's token is in ${join(d, 'gateway', 'web.token')}.`);
      const me = await fetch(`${url}/__flowbench/gateway/v1/me`, { headers: { 'flowbench-client': 'web' } });
      expect(await me.json()).toMatchObject({ person: 'me' });
    } finally {
      p.kill();
    }
    expect(await p.ended).toBe(0);
    expect(p.err).toContain('SIGTERM: stopping');
    expect(p.err).toContain('stopped');
  });
});
