/**
 * Old images do not pile up (ADR-0039, docs/docker.md "Old images"), against a real Docker:
 *
 * 1. Every image the compose file builds carries FlowBench's label (run after `docker:smoke`, which
 *    built them; an image not on this machine is a failure, not a skip).
 * 2. `npm run docker:prune` removes an untagged image with the label, and keeps: a tagged one, an
 *    untagged one with the label that a container still uses, and another project's untagged image.
 * 3. `--unlabelled` also removes an untagged image built before the label (it sets FLOWBENCH_
 *    variables), and still keeps another project's.
 *
 * The test images are imported from a one-file archive, so no registry is reached. Everything it
 * made is removed at the end. Run: npx tsx tests/docker/images.ts
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const LABEL = 'io.flowbench.project=flowbench';
const TAG = process.env['FLOWBENCH_TAG'] ?? 'local';
const RUN = `fbimg${String(process.pid)}`;

function step(what: string): void {
  process.stdout.write(`\n── ${what}\n`);
}
function check(ok: boolean, what: string): void {
  if (!ok) throw new Error(`Images test failed: ${what}`);
  process.stdout.write(`   ✓ ${what}\n`);
}
function docker(...args: string[]): string {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function exists(id: string): boolean {
  try {
    docker('image', 'inspect', '--format', '{{.Id}}', id);
    return true;
  } catch {
    return false;
  }
}
function images(...args: string[]): string {
  return execFileSync(process.execPath, [join(ROOT, 'packages/stack/src/docker-images-main.ts'), ...args], { cwd: ROOT, encoding: 'utf8' });
}

const dir = mkdtempSync(join(tmpdir(), 'fb-img-'));
writeFileSync(join(dir, 'f'), 'flowbench images test\n');
execFileSync('tar', ['-cf', join(dir, 'r.tar'), '-C', dir, 'f']);
const archive = join(dir, 'r.tar');

/** Imports the archive as `repo:tag` with these Dockerfile changes, twice, so the first copy is left untagged. Returns [untagged, tagged]. */
function twice(repo: string, ...changes: string[]): [string, string] {
  const change = changes.flatMap((c) => ['--change', c]);
  // a different file name in the message keeps the two ids apart
  const first = docker('image', 'import', ...change, '--message', `${RUN} first`, archive, `${repo}:${TAG}`);
  const second = docker('image', 'import', ...change, '--message', `${RUN} second`, archive, `${repo}:${TAG}`);
  if (first === second) throw new Error('the two imports made the same image');
  return [first, second];
}

const made: string[] = [];
const containers: string[] = [];
try {
  step('1. every FlowBench image carries the label');
  for (const target of ['gateway', 'engine', 'assistant', 'web']) {
    const labels = docker('image', 'inspect', '--format', '{{json .Config.Labels}}', `flowbench/${target}:${TAG}`);
    check(labels.includes('"io.flowbench.project":"flowbench"'), `flowbench/${target}:${TAG} is labelled ${LABEL}`);
  }

  step('2. docker:prune removes only FlowBench\'s untagged, unused images');
  const [oldOurs, ours] = twice(`${RUN}/ours`, `LABEL ${LABEL}`);
  const [usedOld, usedNew] = twice(`${RUN}/used`, `LABEL ${LABEL}`);
  const [theirsOld, theirs] = twice(`${RUN}/theirs`, 'LABEL other.project=x', 'ENV APP=1');
  made.push(oldOurs, ours, usedOld, usedNew, theirsOld, theirs);
  containers.push(docker('create', '--name', `${RUN}-user`, usedOld, '/f'));
  process.stdout.write(images('prune'));
  check(!exists(oldOurs), 'an old FlowBench image is removed');
  check(exists(ours), 'the tagged FlowBench image is kept');
  check(exists(usedOld), 'an old FlowBench image a container uses is kept');
  check(exists(theirsOld), 'another project\'s untagged image is kept');

  step('3. --unlabelled also removes images built before the label');
  const [preLabel, preLabelNew] = twice(`${RUN}/prelabel`, 'ENV FLOWBENCH_ENGINE_PORT=7431');
  made.push(preLabel, preLabelNew);
  process.stdout.write(images('prune'));
  check(exists(preLabel), 'without --unlabelled an image with no label is kept');
  process.stdout.write(images('prune', '--unlabelled'));
  check(!exists(preLabel), 'with --unlabelled an old FlowBench image with no label is removed');
  check(exists(preLabelNew), 'its tagged image is kept');
  check(exists(theirsOld), 'another project\'s untagged image is still kept');
  check(exists(usedOld), 'the image a container uses is still kept');
} finally {
  for (const c of containers) execFileSync('docker', ['rm', '-f', c], { stdio: 'ignore' });
  for (const id of made) {
    try {
      execFileSync('docker', ['image', 'rm', '-f', id], { stdio: 'ignore' });
    } catch {
      // already removed by the test
    }
  }
  rmSync(dir, { recursive: true, force: true });
}
process.stdout.write('\nImages test passed.\n');
