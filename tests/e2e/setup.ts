/** Build what the e2e tests run: the kit (bin/dress.mjs), the CLI (dist/cli.js), the web app (dist/). */
import { execFileSync } from 'node:child_process';
import { ROOT } from './helpers.js';

export default function setup(): void {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  for (const w of ['@flowbench/kit', '@flowbench/cli', '@flowbench/web'])
    // .cmd files need a shell on Windows (Node refuses to spawn them directly since 18.20/20.12).
    execFileSync(npm, ['run', 'build', '-w', w], { cwd: ROOT, stdio: 'pipe', shell: process.platform === 'win32' });
}
