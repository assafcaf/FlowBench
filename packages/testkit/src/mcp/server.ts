/** The mock MCP tool server (P7-3), by path, and one started over HTTP for a test. */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const MOCK_MCP = fileURLToPath(new URL('./mock-server.mjs', import.meta.url));

/** Starts the mock over HTTP on a free port (`token`: it answers 401 without it); resolves once it listens. */
export function startMockMcp(o: { token?: string } = {}): Promise<{ url: string; stop: () => Promise<void> }> {
  const proc = spawn(process.execPath, [MOCK_MCP, '--http', '0', ...(o.token !== undefined ? ['--token', o.token] : [])], { stdio: ['ignore', 'pipe', 'inherit'] });
  const stop = (): Promise<void> =>
    new Promise((resolve) => {
      if (proc.exitCode !== null) resolve();
      else {
        proc.once('exit', () => {
          resolve();
        });
        proc.kill();
      }
    });
  return new Promise((resolve, reject) => {
    proc.stdout.on('data', (d: Buffer) => {
      const m = /listening (\d+)/u.exec(d.toString('utf8'));
      if (m?.[1] !== undefined) resolve({ url: `http://127.0.0.1:${m[1]}/mcp`, stop });
    });
    proc.once('error', reject);
    proc.once('exit', (code) => {
      reject(new Error(`the mock MCP server exited (${String(code)}) before it listened`));
    });
  });
}
