// The import graph of FlowBench's services, as the images bundle it (docker/build.mjs) and as dev
// mode watches it (docker/dev-run.mjs): one definition, so a file a service is built from is a
// file that restarts it in dev (ADR-0055 item 4, QA P14-1).
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Each service's main, by the name its bundle takes. */
export const ENTRIES = {
  engine: 'packages/engine-server/src/main.ts',
  assistant: 'packages/assistant/src/main.ts',
  gateway: 'packages/stack/src/gateway-main.ts',
  keys: 'packages/stack/src/keys-main.ts',
  editor: 'packages/stack/src/editor-main.ts',
  web: 'apps/web/server/main.ts',
  // the workflow tools the Assistant's editor profile starts (FLOWBENCH_ASSISTANT_SERVERS)
  draft: 'packages/mcp/src/draft-main.ts',
  // the run tools the Assistant's run-ask profile starts (ADR-0060)
  runtools: 'packages/run-tools/src/main.ts',
};

/** Bundle @flowbench/* and relative imports; leave every other package to node_modules. */
export const thirdPartyExternal = {
  name: 'third-party-external',
  setup(b) {
    b.onResolve({ filter: /^[^./]/ }, (a) => (a.path.startsWith('@flowbench/') || a.kind === 'entry-point' ? undefined : { path: a.path, external: true }));
  },
};

/** The options both the images' bundles and the dev watch use, so their graphs are one. */
export const BUNDLE = { bundle: true, platform: 'node', format: 'esm', target: 'node24', plugins: [thirdPartyExternal] };

/**
 * Every source file `entry` is built from (absolute paths): the entry, the FlowBench packages and
 * relative files it imports, as esbuild resolves them for the images. Third-party packages are not
 * in it: they change only with the lockfile, which rebuilds the images.
 */
export async function sourcesOf(entry, root = ROOT) {
  const r = await build({ ...BUNDLE, entryPoints: [isAbsolute(entry) ? entry : join(root, entry)], write: false, metafile: true, logLevel: 'silent', absWorkingDir: root });
  return Object.keys(r.metafile.inputs)
    .filter((p) => !p.includes('node_modules/') && !p.startsWith('<'))
    .map((p) => resolve(root, p))
    .sort();
}
