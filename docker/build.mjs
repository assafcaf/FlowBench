// Builds what the images run (ADR-0054, the tech lead's follow-up to #149): each service's main,
// with the FlowBench workspace packages it imports, bundled into one JavaScript file in
// packages/stack/dist/, and the web app (`vite build`, apps/web/dist). The containers then start
// `node packages/stack/dist/<service>.mjs`: no tsx, esbuild or Vite runs there, so nothing starts
// before the service drops to its user, and nothing compiles at start.
//
// Third-party packages stay in node_modules (imported as they are); only `@flowbench/*` (which
// export TypeScript sources) are bundled. The bundles sit at the same depth as the sources
// (packages/<pkg>/dist beside packages/<pkg>/src), so paths worked out from a module's own
// location (the repository's root, the skills) mean the same in both.
//
// Run: node docker/build.mjs [--no-web]   (the Dockerfile's app stage runs it)
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'packages', 'stack', 'dist');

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
};

/** Files the bundled code finds beside its own module (engine-node's shell helpers). */
const ASSETS = ['packages/engine-node/src/run-kit.sh', 'packages/engine-node/src/exact-args.sh'];

/** Bundle @flowbench/* and relative imports; leave every other package to node_modules. */
const thirdPartyExternal = {
  name: 'third-party-external',
  setup(b) {
    b.onResolve({ filter: /^[^./]/ }, (a) => (a.path.startsWith('@flowbench/') || a.kind === 'entry-point' ? undefined : { path: a.path, external: true }));
  },
};

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
await build({
  entryPoints: Object.fromEntries(Object.entries(ENTRIES).map(([k, v]) => [k, join(ROOT, v)])),
  outdir: OUT,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: 'linked',
  legalComments: 'none',
  logLevel: 'warning',
  plugins: [thirdPartyExternal],
});
for (const a of ASSETS) copyFileSync(join(ROOT, a), join(OUT, a.split('/').pop()));
process.stdout.write(`built ${Object.keys(ENTRIES).map((k) => `${k}.mjs`).join(', ')} in ${OUT}\n`);

if (!process.argv.includes('--no-web')) {
  const r = spawnSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: join(ROOT, 'apps', 'web'), stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
