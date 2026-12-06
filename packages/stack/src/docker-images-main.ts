/**
 * `npm run docker:prune | docker:up | docker:dev` (docs/docker.md "Old images", ADR-0039): runs the
 * docker commands `docker-images.ts` builds, on this machine, with an argument list (no shell).
 * Needs only Node on the machine (it runs this file directly, types stripped) and the docker CLI.
 *
 * Before `up` and `dev` it checks the setup (`docker-setup.ts`): no `.env` stops it, a missing
 * repositories folder is made, a missing agent sign-in is said; after `up` it says where FlowBench is.
 * Both always build, with this checkout's commit as `FLOWBENCH_COMMIT` (each image's label and
 * `/readyz` build), and say first when the running FlowBench has older images or an older setup
 * (ADR-0055): it is then started again from this checkout, never left running stale.
 *
 * Exit codes: docker's own, or 64 (`EX_USAGE`) for an unknown command, 69 (`EX_UNAVAILABLE`) when
 * docker cannot be started, 78 (`EX_CONFIG`) when the setup is not done.
 */
import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { planSetup, reposOf } from './docker-setup.ts';
import { composeDeployment, createPruner, danglingArgs, eventsArgs, idsOf, inspectArgs, parseCommand, pruneArgs, runningArgs, runningInspectArgs, runningOf, staleNotes, unlabelledFlowBench, USAGE } from './docker-images.ts';

interface Done {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

function docker(args: readonly string[], inherit: boolean): Promise<Done> {
  return new Promise((resolve) => {
    const child = spawn('docker', args, { stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    child.stdout?.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.stderr?.setEncoding('utf8').on('data', (d: string) => (err += d));
    child.on('error', (e) => {
      resolve({ code: 69, out, err: `docker cannot be started: ${e.message}` });
    });
    child.on('close', (code) => {
      resolve({ code: code ?? 1, out, err });
    });
  });
}

function say(line: string): void {
  process.stdout.write(`[flowbench images] ${line}\n`);
}

/** Prunes once; says how much it freed or why it could not. Returns docker's exit code. */
async function prune(): Promise<number> {
  const done = await docker(pruneArgs(), false);
  if (done.code !== 0) {
    say(`old images not removed: ${done.err.trim()}`);
    return done.code;
  }
  const images = done.out.split(/\r?\n/u).filter((l) => l.startsWith('untagged:')).length;
  const total = /Total reclaimed space:\s*(.+)/u.exec(done.out)?.[1]?.trim() ?? '0B';
  say(images === 0 ? 'no old FlowBench images to remove' : `removed ${String(images)} old FlowBench image(s), ${total} freed`);
  return 0;
}

/** Images built before the label: found by their FLOWBENCH_ settings, removed one by one (never forced). */
async function pruneUnlabelled(): Promise<number> {
  const listed = await docker(danglingArgs(), false);
  if (listed.code !== 0) {
    say(`untagged images not listed: ${listed.err.trim()}`);
    return listed.code;
  }
  const ids = idsOf(listed.out);
  if (ids.length === 0) return 0;
  const inspected = await docker(inspectArgs(ids), false);
  if (inspected.code !== 0) {
    say(`untagged images not inspected: ${inspected.err.trim()}`);
    return inspected.code;
  }
  const ours = unlabelledFlowBench(inspected.out);
  let kept = 0;
  for (const id of ours) {
    const rm = await docker(['image', 'rm', id], false);
    if (rm.code !== 0) {
      kept += 1;
      say(`kept ${id.slice(0, 19)}: ${rm.err.trim()}`);
    }
  }
  say(`removed ${String(ours.length - kept)} unlabelled old FlowBench image(s)${kept > 0 ? `, kept ${String(kept)} still in use` : ''}`);
  return 0;
}

async function dev(compose: readonly string[]): Promise<number> {
  await prune();
  const pruner = createPruner(async () => {
    await prune();
  }, { set: (run, ms) => setTimeout(run, ms), clear: (h) => { clearTimeout(h); } });
  const events = spawn('docker', eventsArgs(), { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  let stopping = false;
  events.stdout.setEncoding('utf8').on('data', () => {
    pruner.poke();
  });
  events.on('error', (e) => {
    say(`docker events cannot be started (${e.message}); old images are not removed until the next prune`);
  });
  events.on('close', (code) => {
    if (!stopping) say(`docker events stopped (exit ${String(code)}); old images are not removed until the next prune`);
  });
  say('dev mode: old FlowBench images are removed after each rebuild');
  const stack = spawn('docker', compose, { stdio: 'inherit', windowsHide: true });
  const forward = (signal: NodeJS.Signals): void => {
    stack.kill(signal);
  };
  process.on('SIGINT', forward);
  process.on('SIGTERM', forward);
  return new Promise((resolve) => {
    const end = (code: number): void => {
      stopping = true;
      pruner.stop();
      events.kill();
      resolve(code);
    };
    stack.on('error', (e) => {
      say(`docker compose cannot be started: ${e.message}`);
      end(69);
    });
    stack.on('close', (code) => {
      end(code ?? 1);
    });
  });
}

/** This checkout's commit, or undefined outside a git checkout. */
function commitOf(dir: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = spawn('git', ['rev-parse', 'HEAD'], { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.on('error', () => {
      resolve(undefined);
    });
    child.on('close', (code) => {
      resolve(code === 0 && /^[0-9a-f]{40}$/u.test(out.trim()) ? out.trim() : undefined);
    });
  });
}

/** Names this checkout's commit for the build, and says what is stale in the running FlowBench. */
async function freshness(dev: boolean): Promise<void> {
  const dir = process.cwd();
  const commit = await commitOf(dir);
  if (commit !== undefined) process.env['FLOWBENCH_COMMIT'] = commit;
  const compose = await readFile(join(dir, 'compose.yaml'), 'utf8').catch(() => '');
  const ids = await docker(runningArgs(process.env['COMPOSE_PROJECT_NAME'] ?? 'flowbench'), false);
  const found = ids.code === 0 ? idsOf(ids.out) : [];
  if (found.length === 0) return;
  const inspected = await docker(runningInspectArgs(found), false);
  if (inspected.code !== 0) return;
  for (const note of staleNotes(runningOf(inspected.out), { commit, deployment: composeDeployment(compose) }, dev)) process.stdout.write(`[flowbench] ${note}\n`);
}

/** The setup checks before the stack starts; the web app's address, or undefined after saying why it cannot start. */
async function setup(): Promise<string | undefined> {
  const dir = process.cwd();
  const env = await readFile(join(dir, '.env'), 'utf8').catch(() => undefined);
  // whether the repositories folder is there is read first: the plan itself is pure
  const there = env === undefined || (await stat(reposOf(dir, env, process.env)).then((s) => s.isDirectory(), () => false));
  const plan = planSetup({ dir, env, shell: process.env, exists: () => there });
  if (!plan.ok) {
    process.stderr.write(`[flowbench] ${plan.error}\n`);
    return undefined;
  }
  for (const note of plan.notes) process.stdout.write(`[flowbench] ${note}\n`);
  return plan.url;
}

async function main(): Promise<number> {
  const command = parseCommand(process.argv.slice(2));
  if (command === undefined) {
    process.stderr.write(`${USAGE}\n`);
    return 64;
  }
  switch (command.kind) {
    case 'prune': {
      if (command.unlabelled) {
        const older = await pruneUnlabelled();
        if (older !== 0) return older;
      }
      return prune();
    }
    case 'up': {
      const url = await setup();
      if (url === undefined) return 78;
      await freshness(false);
      const up = await docker(command.compose, true);
      if (up.code !== 0) return up.code;
      const pruned = await prune();
      process.stdout.write(`[flowbench] FlowBench is running at ${url}\n`);
      return pruned;
    }
    case 'dev': {
      const url = await setup();
      if (url === undefined) return 78;
      await freshness(true);
      process.stdout.write(`[flowbench] FlowBench will answer at ${url} once the services are up.\n`);
      return dev(command.compose);
    }
  }
}

main().then(
  (code) => {
    process.exit(code);
  },
  (e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(70);
  },
);
