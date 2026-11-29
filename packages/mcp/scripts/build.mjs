// Build @flowbench/mcp: bundle src/main.ts (with the MCP SDK, schema, core, kit and cli) into
// dist/server.js, an executable node script (the flowbench-mcp bin). Deterministic: the same sources give the same bytes.
import { chmodSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const OUT = join(root, 'dist/server.js');

await build({
  absWorkingDir: root,
  entryPoints: [join(root, 'src/main.ts')],
  outfile: OUT,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  legalComments: 'none',
  charset: 'utf8',
  banner: {
    js:
      `#!/usr/bin/env node\n// flowbench-mcp ${pkg.version} (@flowbench/mcp). Generated: do not edit.\n` +
      // CommonJS dependencies (yaml) call require() for node builtins; give them one.
      `import { createRequire as __fbCreateRequire } from 'node:module';\nconst require = __fbCreateRequire(import.meta.url);` },
  logLevel: 'warning',
});
chmodSync(OUT, 0o755);
console.log(`mcp ${pkg.version}: ${(readFileSync(OUT).length / 1024).toFixed(1)} KB → dist/server.js`);
