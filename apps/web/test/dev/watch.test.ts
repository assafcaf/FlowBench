/** A workspace file replaced by a new one (a docker compose watch sync, some git pulls) reaches the page every time. */
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, normalizePath, type ViteDevServer } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import { watchDirs } from '../../vite-watch';

// the long, real path (Windows gives a short 8.3 temp path that Vite resolves differently)
const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'fb-watch-')));
let server: ViteDevServer | undefined;
afterAll(async () => {
  await server?.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Replace the file as tar does: remove it, then create a new one. */
const replace = (file: string, text: string) => {
  rmSync(file);
  writeFileSync(file, text);
};

const served = async (url: string): Promise<string | undefined> => (await server!.transformRequest(url))?.code.match(/v = \d/)?.[0];

describe('dev server watch', () => {
  it('sees every replacement of a file outside its root, not only the first', async () => {
    mkdirSync(join(dir, 'root'));
    mkdirSync(join(dir, 'pkg'));
    const m = join(dir, 'pkg', 'm.ts');
    writeFileSync(m, 'export const v = 1;\n');
    writeFileSync(join(dir, 'root', 'main.ts'), 'import { v } from "../pkg/m.ts";\nconsole.log(v);\n');
    server = await createServer({ configFile: false, root: join(dir, 'root'), logLevel: 'silent', plugins: [watchDirs([join(dir, 'pkg')])], server: { middlewareMode: true, fs: { allow: [dir] } }, optimizeDeps: { noDiscovery: true } });
    await server.transformRequest('/main.ts');
    const url = `/@fs/${normalizePath(m).replace(/^\//, '')}`;
    expect(await served(url)).toBe('v = 1');
    for (const n of [2, 3, 4]) {
      replace(m, `export const v = ${n};\n`);
      await expect.poll(() => served(url), { timeout: 5000, interval: 100 }).toBe(`v = ${n}`);
    }
  }, 30_000);
});
