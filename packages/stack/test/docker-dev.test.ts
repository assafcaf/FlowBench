/**
 * IMG16 (QA P8-5): docker:dev works out the commit at each rebuild it starts, so an image rebuilt
 * after a commit is labelled with that commit, not the one docker:dev started at. `docker` is a
 * fake on PATH that writes each call with the FLOWBENCH_COMMIT it got (the Dockerfile's build arg).
 */
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';

const MAIN = fileURLToPath(new URL('../src/docker-images-main.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const TMP = mkdtempSync(join(tmpdir(), 'fb-dev-'));
afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});

// a shell script stands in for docker: Windows has no SIGINT to send it, so the restart is proven here
describe.skipIf(process.platform === 'win32')('docker:dev rebuilds with the commit of the moment (QA P8-5)', () => {
  it('IMG16: a rebuild after a commit labels the new image with the new commit', async () => {
    const co = join(TMP, 'co');
    const bin = join(TMP, 'bin');
    const log = join(TMP, 'docker.log');
    mkdirSync(join(co, 'packages', 'service-node', 'src'), { recursive: true });
    mkdirSync(join(co, 'docker'), { recursive: true });
    mkdirSync(join(co, 'repos'));
    mkdirSync(bin);
    for (const f of ['compose.yaml', 'compose.dev.yaml', 'packages/service-node/src/deployment.ts']) writeFileSync(join(co, f), readFileSync(join(ROOT, f)));
    writeFileSync(join(co, '.env'), 'FLOWBENCH_REPOS_DIR=./repos\nCLAUDE_CODE_OAUTH_TOKEN=x\n');
    writeFileSync(join(co, 'package.json'), '{"name":"fb","version":"1.0.0"}\n');
    const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: co, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('add', '-A');
    git('commit', '-qm', 'one');
    const first = git('rev-parse', 'HEAD');
    writeFileSync(join(bin, 'docker'), [
      '#!/bin/sh',
      `echo "$FLOWBENCH_COMMIT $*" >> '${log}'`,
      'case "$1" in',
      '  events) exec sleep 600;;',
      "  compose) trap 'exit 0' INT TERM; while :; do sleep 0.1; done;;",
      'esac',
      'exit 0',
      '',
    ].join('\n'));
    chmodSync(join(bin, 'docker'), 0o755);
    const ups = (): string[] => (readFileSync(log, { encoding: 'utf8', flag: 'a+' })).split('\n').filter((l) => l.includes(' compose ') && l.includes(' up '));

    const child = spawn(process.execPath, [MAIN, 'dev'], { cwd: co, env: { ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}` }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { out += d; });
    const ended = new Promise<number | null>((r) => child.on('exit', (code) => { r(code); }));
    try {
      await vi.waitFor(() => { expect(ups()).toHaveLength(1); }, { timeout: 15_000, interval: 100 });
      expect(ups()[0]).toMatch(new RegExp(`^${first} compose .* up --build --watch$`, 'u'));

      writeFileSync(join(co, 'package.json'), '{"name":"fb","version":"1.0.1"}\n');
      git('commit', '-qam', 'two');
      const second = git('rev-parse', 'HEAD');
      await vi.waitFor(() => { expect(ups()).toHaveLength(2); }, { timeout: 15_000, interval: 100 });
      expect(ups()[1]).toMatch(new RegExp(`^${second} compose .* up --build --watch$`, 'u'));
      expect(out).toContain(`the setup changed (package.json): building the images again and starting FlowBench again from this checkout (${second.slice(0, 7)})`);
      expect(readFileSync(join(co, 'packages', '.flowbench-code'), 'utf8').trim()).toBe(second);
    } finally {
      child.kill('SIGTERM');
    }
    await ended;
  }, 40_000);
});
