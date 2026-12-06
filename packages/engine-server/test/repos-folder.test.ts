import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { clone, command, engine, placeOf, settled, startBody, tmp } from './support.js';

describe('repositories from the repositories folder (ADR-0044)', () => {
  it('runs in a repository put in the folder after it started, by the folder\'s name, and refuses one that is not there', async () => {
    const root = tmp('fb-repos-');
    const e = await engine({ cfg: { repos: {}, reposRoot: root } });
    try {
      const shop = clone(join(root, 'shop'));
      expect((await e.send(command('start', 'r1', startBody(shop.base, undefined, { place: { repo: 'shop', base: shop.base, branch: 'flowbench/run-1' } })))).status).toBe(200);
      await settled(e, 'r1');
      expect(existsSync(placeOf(e.cfg.dataDir, 'r1'))).toBe(true);
      const no = await e.send(command('start', 'r2', startBody(shop.base, undefined, { place: { repo: 'ghost', base: shop.base, branch: 'flowbench/run-2' } })));
      expect(JSON.stringify(no.body)).toContain('This engine has no clone of the repository \\"ghost\\". Add it from the Run dialog, put it in the repositories folder');
    } finally {
      await e.close();
    }
  });
});
