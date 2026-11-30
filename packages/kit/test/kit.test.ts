/** The KIT object is the files on disk plus the bundled dresser, and every script parses. */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ENGINE, KIT } from '../src/index.js';
import { BASH, KIT_ROOT } from './helpers.js';

const pkg = JSON.parse(readFileSync(join(KIT_ROOT, 'package.json'), 'utf8')) as { version: string };

function walk(dir: string, rel = ''): string[] {
  return readdirSync(join(dir, rel))
    .sort()
    .flatMap((n) => {
      const r = rel ? `${rel}/${n}` : n;
      return statSync(join(dir, r)).isDirectory() ? walk(dir, r) : [r];
    });
}

describe('KIT', () => {
  it('has the version of the package and the files compile and install rely on', () => {
    expect(KIT.version).toBe(pkg.version);
    expect(Object.keys(KIT.files).sort()).toEqual(
      ['.gitattributes', 'bin/dress.mjs', 'install.sh', 'payload/flowbench/bin/fb.sh', 'uninstall.sh'].sort(),
    );
    expect(KIT.files['payload/flowbench/bin/fb.sh']!.executable).toBe(true);
    expect(KIT.files['install.sh']!.executable).toBe(true);
    expect(KIT.files['uninstall.sh']!.executable).toBe(true);
    expect(KIT.files['bin/dress.mjs']!.executable).toBe(false);
    // the harness carries only the entry point; the engine ships with the app (docs/engine.md)
    expect(KIT.files['payload/flowbench/bin/fb.sh']!.content).not.toContain('FB_KIT_VERSION');
    expect(ENGINE.version).toBe(pkg.version);
    expect(ENGINE.content).toContain(`FB_KIT_VERSION="${pkg.version}"`);
  });

  it('is up to date with files/** and dist/bin/dress.mjs (run npm run build -w @flowbench/kit)', () => {
    const files = join(KIT_ROOT, 'files');
    for (const p of walk(files)) expect(KIT.files[p]?.content, p).toBe(readFileSync(join(files, p), 'utf8'));
    const dist = join(KIT_ROOT, 'dist/bin/dress.mjs'); // dist/ is not committed; the build writes both
    if (existsSync(dist)) expect(KIT.files['bin/dress.mjs']!.content).toBe(readFileSync(dist, 'utf8'));
  });

  it('every text file uses LF and ends with a newline', () => {
    for (const [p, f] of Object.entries(KIT.files)) {
      expect(f.content.includes('\r'), p).toBe(false);
      expect(f.content.endsWith('\n'), p).toBe(true);
    }
  });

  it('the bundled dresser carries no zod and no compiler', () => {
    const js = KIT.files['bin/dress.mjs']!.content;
    expect(js.length).toBeLessThan(200_000);
    expect(js).not.toMatch(/node_modules\/zod/);
    expect(js).not.toMatch(/core\/src\/compile/);
  });

  it('the bundled dresser names no build path, so its bytes (and the harness hash) are the same on every machine', () => {
    const js = KIT.files['bin/dress.mjs']!.content;
    // esbuild's per-module `// <path>` comments (relative to the build directory and npm's layout).
    expect(js).not.toMatch(/^\/\/ \S+\.(?:[cm]?[jt]sx?|json)$/m);
    expect(js).not.toMatch(/(?:\.\.\/)+(?:node_modules|core|schema)\//);
    expect(js).not.toMatch(/(?:packages|src)\/(?:core|schema|kit|dress)\//);
    // No absolute path: POSIX home or temp dirs, or a Windows drive.
    expect(js).not.toMatch(/(?:^|["'`\s(])\/(?:home|Users|tmp|private|var|root|opt|mnt|workspace)\//m);
    expect(js).not.toMatch(/\b[A-Za-z]:[\\/]{1,2}(?:Users|a|work|src|home)\b/i);
    expect(js).not.toContain(KIT_ROOT);
  });
});

describe('scripts parse', () => {
  const scripts = Object.entries(KIT.files).filter(([p]) => p.endsWith('.sh'));
  const hasShellcheck = spawnSync('shellcheck', ['--version']).status === 0;

  it.each(scripts.map(([p]) => p))('bash -n %s', (p) => {
    const r = spawnSync(BASH, ['-n'], { input: KIT.files[p]!.content, encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
  });

  it.runIf(hasShellcheck).each(scripts.map(([p]) => p))('shellcheck %s', (p) => {
    const r = spawnSync('shellcheck', ['-s', 'bash', '-S', 'warning', '-'], { input: KIT.files[p]!.content, encoding: 'utf8' });
    expect(r.stdout).toBe('');
    expect(r.status).toBe(0);
  });

  it('fb.sh uses no GNU-only flags or jq', () => {
    const sh = ENGINE.content + KIT.files['payload/flowbench/bin/fb.sh']!.content;
    const code = sh.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');
    expect(code).not.toMatch(/\bjq\b/);
    expect(code).not.toMatch(/\breadlink -f\b|\bsed -i\b|\bdate -d\b|\bstat -c\b|\bgrep -P\b|\btimeout \d/);
  });
});
