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
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, readdir, rm, stat, watch, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { planSetup, reposOf } from './docker-setup.ts';
import {
  CHANGES_DIR,
  DEPLOYMENT_SOURCE,
  deploymentIn,
  engineLimits,
  infoArgs,
  CODE_FILE,
  VERSIONS_SCRIPT,
  DEV_PID_FILE,
  SETUP_DIRS,
  composeDeployment,
  createPruner,
  danglingArgs,
  eventsArgs,
  idsOf,
  inspectArgs,
  isSetupFile,
  parseCommand,
  pruneArgs,
  restartNote,
  runningArgs,
  runningInspectArgs,
  runningOf,
  setupChanges,
  setupOf,
  staleNotes,
  unlabelledFlowBench,
  updateGate,
  updatePlan,
  waitNote,
  workingArgs,
  workingOf,
  WORKING_POLL_MS,
  USAGE,
  type Running,
} from './docker-images.ts';

/** How long file events settle before the setup is read again (a git pull writes many files). */
const SETUP_SETTLE_MS = 2_000;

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

/** The setup files as they are now, read from this checkout. */
async function readSetup(dir: string): Promise<Readonly<Record<string, string>>> {
  const files: Record<string, string | undefined> = {};
  for (const d of SETUP_DIRS) {
    const names = await readdir(join(dir, d)).catch(() => [] as string[]);
    for (const n of names) {
      const rel = d === '.' ? n : `${d}/${n}`;
      if (isSetupFile(rel)) files[rel] = await readFile(join(dir, rel), 'utf8').catch(() => undefined);
    }
  }
  return setupOf(files);
}

/** Works out the contracts' versions from their change files (packages/contracts/versions.mjs, ADR-0055 item 7). */
function writeVersions(dir: string): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(dir, VERSIONS_SCRIPT)], { stdio: 'inherit', windowsHide: true });
    child.on('error', (e) => {
      say(`the contracts' versions could not be worked out: ${e.message}`);
      resolve();
    });
    child.on('close', () => {
      resolve();
    });
  });
}

/** Writes this checkout's commit where the dev containers read it as the code they run (`code` on /readyz). */
async function writeCode(dir: string): Promise<void> {
  const commit = await commitOf(dir);
  if (commit === undefined) return;
  const file = join(dir, CODE_FILE);
  const was = await readFile(file, 'utf8').catch(() => '');
  if (was.trim() !== commit) await writeFile(file, `${commit}\n`);
}

/** Watches each folder until `stop` aborts; `on` hears the path (relative to `dir`) of what changed. A folder that cannot be watched is said. */
function watchAll(dir: string, folders: readonly string[], stop: AbortSignal, on: (rel: string) => void, recursive = false): void {
  for (const d of folders) {
    void (async () => {
      try {
        for await (const e of watch(join(dir, d), { signal: stop, recursive })) if (e.filename !== null) on(d === '.' ? e.filename : `${d}/${e.filename}`);
      } catch (e) {
        if (!stop.aborted) say(`cannot watch ${d} (${e instanceof Error ? e.message : String(e)}): start docker:dev again after changing its setup`);
      }
    })();
  }
}

/**
 * Dev mode, supervised (ADR-0055 item 5): `up --build --watch` syncs the code and rebuilds images;
 * this process also watches the setup (compose files, .env, the tool servers' env file, the code's
 * deployment version) and, when it changed, starts the stack again from this checkout, saying so.
 * A run in progress waits through the restart and goes on (the engine gives its leases back and
 * takes them again). It writes the checkout's commit for /readyz `code`, and its process id so
 * `npm run update` knows it runs.
 */
async function dev(compose: readonly string[]): Promise<number> {
  const dir = process.cwd();
  await prune();
  const pruner = createPruner(async () => {
    await prune();
  }, { set: (run, ms) => setTimeout(run, ms), clear: (h) => { clearTimeout(h); } });
  const events = spawn('docker', eventsArgs(), { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  // set by the signal and the end; read after awaits, so kept in an object TypeScript does not narrow
  const life = { stopping: false };
  const stopping = (): boolean => life.stopping;
  events.stdout.setEncoding('utf8').on('data', () => {
    pruner.poke();
  });
  events.on('error', (e) => {
    say(`docker events cannot be started (${e.message}); old images are not removed until the next prune`);
  });
  events.on('close', (code) => {
    if (!stopping()) say(`docker events stopped (exit ${String(code)}); old images are not removed until the next prune`);
  });
  say('dev mode: old FlowBench images are removed after each rebuild; FlowBench starts again by itself when its setup changes');
  await mkdir(dirname(join(dir, DEV_PID_FILE)), { recursive: true });
  await writeFile(join(dir, DEV_PID_FILE), `${String(process.pid)}\n`);
  await writeCode(dir);
  await writeVersions(dir);

  let kept = await readSetup(dir);
  let stack: ChildProcess | undefined;
  let restarting = false;
  return new Promise((resolve) => {
    const watching = new AbortController();
    const end = (code: number): void => {
      life.stopping = true;
      pruner.stop();
      changes.stop();
      code_.stop();
      versions_.stop();
      watching.abort();
      events.kill();
      void rm(join(dir, DEV_PID_FILE), { force: true }).then(() => {
        resolve(code);
      });
    };
    const start = (): void => {
      // FLOWBENCH_COMMIT, the build's label, is the checkout's commit at this start: freshness() read it just before (QA P8-5)
      const child = spawn('docker', compose, { stdio: 'inherit', windowsHide: true });
      stack = child;
      child.on('error', (e) => {
        say(`docker compose cannot be started: ${e.message}`);
        if (stack === child) end(69);
      });
      child.on('close', (code) => {
        if (stack === child && !restarting) end(code ?? 1);
      });
    };
    // what a restart would cut off: the steps the engine works on now; undefined when it cannot say (not up)
    const working = async (): Promise<number | undefined> => {
      const r = await docker(workingArgs(compose), false);
      return r.code === 0 ? workingOf(r.out) : undefined;
    };
    const restartOnce = async (): Promise<void> => {
      const first = setupChanges(kept, await readSetup(dir));
      if (first.length === 0 || stopping()) return;
      say(restartNote(first, await commitOf(dir)));
      // a setup that cannot start (no .env) is said, and the stack keeps running as it was
      if ((await setup()) === undefined) {
        say('FlowBench keeps running with its old setup until the setup above is fixed.');
        return;
      }
      // an update never interrupts a working run: a turn cut off mid-way halts its step
      let said: number | undefined;
      for (let n = await working(); n !== undefined && n > 0 && !stopping(); n = await working()) {
        if (n !== said) say(waitNote(n));
        said = n;
        await new Promise((r) => setTimeout(r, WORKING_POLL_MS));
      }
      if (stopping()) return;
      // read again: the setup may have changed more while the steps ran
      kept = await readSetup(dir);
      restarting = true;
      const old = stack;
      if (old !== undefined && old.exitCode === null) {
        const closed = new Promise<void>((r) => old.once('close', () => { r(); }));
        old.kill('SIGINT');
        await closed;
      }
      await freshness(true);
      restarting = false;
      if (!stopping()) start();
    };
    // one restart at a time; a change that comes during one is taken in by the next
    const queue = { busy: false, again: false };
    // set by a change during an await; a getter, so TypeScript does not narrow it to its last write
    const again = (): boolean => queue.again;
    const restart = async (): Promise<void> => {
      if (queue.busy) {
        queue.again = true;
        return;
      }
      queue.busy = true;
      try {
        do {
          queue.again = false;
          await restartOnce();
        } while (again() && !stopping());
      } finally {
        queue.busy = false;
      }
    };
    const changes = createPruner(restart, { set: (run, ms) => setTimeout(run, ms), clear: (h) => { clearTimeout(h); } }, SETUP_SETTLE_MS);
    const code_ = createPruner(() => writeCode(dir), { set: (run, ms) => setTimeout(run, ms), clear: (h) => { clearTimeout(h); } }, SETUP_SETTLE_MS);
    watchAll(dir, SETUP_DIRS, watching.signal, (rel) => {
      if (isSetupFile(rel)) changes.poke();
    });
    // a pull, a checkout or a commit moves HEAD: the code's commit is written again
    watchAll(dir, ['.git'], watching.signal, () => {
      code_.poke();
    });
    // a change file came (a pull): the contracts' versions are worked out again, and the sync takes them in
    const versions_ = createPruner(() => writeVersions(dir), { set: (run, ms) => setTimeout(run, ms), clear: (h) => { clearTimeout(h); } }, SETUP_SETTLE_MS);
    watchAll(dir, [CHANGES_DIR], watching.signal, () => {
      versions_.poke();
    }, true);
    const forward = (signal: NodeJS.Signals): void => {
      life.stopping = true;
      stack?.kill(signal);
    };
    process.on('SIGINT', forward);
    process.on('SIGTERM', forward);
    start();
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
  // ADR-0061: the engine's limits, from what docker has, unless the person set them
  const info = await docker(infoArgs(), false);
  const env = await readFile(join(dir, '.env'), 'utf8').catch(() => undefined);
  const limits = info.code === 0 ? engineLimits(info.out, env, process.env) : {};
  for (const [key, value] of Object.entries(limits)) process.env[key] = value;
  const cpus = limits['FLOWBENCH_ENGINE_CPUS'];
  const memory = limits['FLOWBENCH_ENGINE_MEMORY'];
  if (cpus !== undefined && memory !== undefined) say(`Runs may use ${cpus} cores and ${memory.replace(/m$/u, ' MB')} of memory; the rest stays with the Gateway and the web app (set FLOWBENCH_ENGINE_CPUS and FLOWBENCH_ENGINE_MEMORY in .env to choose).`);
  const compose = await readFile(join(dir, 'compose.yaml'), 'utf8').catch(() => '');
  const ids = await docker(runningArgs(process.env['COMPOSE_PROJECT_NAME'] ?? 'flowbench'), false);
  const found = ids.code === 0 ? idsOf(ids.out) : [];
  if (found.length === 0) return;
  const inspected = await docker(runningInspectArgs(found), false);
  if (inspected.code !== 0) return;
  for (const note of staleNotes(runningOf(inspected.out), { commit, deployment: composeDeployment(compose) }, dev)) process.stdout.write(`[flowbench] ${note}\n`);
}

/** Whether the `docker:dev` that wrote its process id still runs. */
async function devAlive(dir: string): Promise<boolean> {
  const pid = Number((await readFile(join(dir, DEV_PID_FILE), 'utf8').catch(() => '')).trim());
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it runs, as another user
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The FlowBench containers that run now, or none when docker cannot say. */
async function running(): Promise<readonly Running[]> {
  const ids = await docker(runningArgs(process.env['COMPOSE_PROJECT_NAME'] ?? 'flowbench'), false);
  const found = ids.code === 0 ? idsOf(ids.out) : [];
  if (found.length === 0) return [];
  const inspected = await docker(runningInspectArgs(found), false);
  return inspected.code === 0 ? runningOf(inspected.out) : [];
}

/** A file at a commit (`<ref>:<path>`), or undefined when git can't show it. */
function gitShow(dir: string, spec: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = spawn('git', ['show', spec], { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.on('error', () => {
      resolve(undefined);
    });
    child.on('close', (code) => {
      resolve(code === 0 ? out : undefined);
    });
  });
}

/** Waits until the engine works on no step (an update never interrupts a working run); at once when it does not answer (not up). */
async function untilIdle(ask: readonly string[]): Promise<void> {
  let said: number | undefined;
  for (;;) {
    const r = await docker(ask, false);
    const n = r.code === 0 ? workingOf(r.out) : undefined;
    if (n === undefined || n === 0) return;
    if (n !== said) say(waitNote(n));
    said = n;
    await new Promise((r2) => setTimeout(r2, WORKING_POLL_MS));
  }
}

/** Runs git in this checkout, its output on this terminal. */
function git(args: readonly string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn('git', args, { stdio: 'inherit', windowsHide: true });
    child.on('error', (e) => {
      say(`git cannot be started: ${e.message}`);
      resolve(69);
    });
    child.on('close', (code) => {
      resolve(code ?? 1);
    });
  });
}

/**
 * `npm run update` (ADR-0055 item 5, QA P16-1): the one way to bring FlowBench to the latest
 * checkout. It fetches, and reads the deployment version of what it fetched before it applies it:
 * a change of setup, or a start that recreates the engine, waits until running steps finish. Then
 * it fast-forwards (a checkout with its own commits is left for the person) and starts the stack
 * from it (`up`: build, start, prune) or, when `docker:dev` runs, leaves the restart to it.
 */
async function update(upArgs: readonly string[], devArgs: readonly string[]): Promise<number> {
  const dir = process.cwd();
  say('fetching the latest FlowBench');
  const fetched = await git(['fetch']);
  if (fetched !== 0) {
    process.stderr.write('[flowbench] git fetch did not finish (see above): FlowBench was not updated. Once this checkout fetches cleanly, run npm run update again.\n');
    return fetched;
  }
  if ((await git(['merge-base', '--is-ancestor', 'HEAD', '@{u}'])) !== 0) {
    process.stderr.write('[flowbench] this checkout has commits of its own, or follows no branch: FlowBench was not updated. Once git pull --ff-only would work here, run npm run update again.\n');
    return 1;
  }
  const plan = updatePlan(await running(), await devAlive(dir));
  const gate = updateGate(deploymentIn(await gitShow(dir, `HEAD:${DEPLOYMENT_SOURCE}`)), deploymentIn(await gitShow(dir, `@{u}:${DEPLOYMENT_SOURCE}`)), plan);
  if (gate.note !== undefined) say(gate.note);
  if (gate.wait) await untilIdle(workingArgs(plan === 'up' ? upArgs : devArgs));
  const pulled = await git(['merge', '--ff-only', '@{u}']);
  if (pulled !== 0) {
    process.stderr.write('[flowbench] git merge --ff-only did not finish (see above): FlowBench was not updated. Once this checkout pulls cleanly, run npm run update again.\n');
    return pulled;
  }
  if (plan === 'dev-runs') {
    await writeCode(dir);
    say('docker:dev is running: it syncs the code now, and starts FlowBench again by itself if the setup changed.');
    return 0;
  }
  const url = await setup();
  if (url === undefined) return 78;
  if (plan === 'dev') {
    say('FlowBench runs in dev mode, started before it could restart itself: dev mode starts here and takes it over.');
    await freshness(true);
    return dev(devArgs);
  }
  await freshness(false);
  const up = await docker(upArgs, true);
  if (up.code !== 0) return up.code;
  const pruned = await prune();
  process.stdout.write(`[flowbench] FlowBench is running at ${url}\n`);
  return pruned;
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
    case 'update':
      return update(command.up, command.dev);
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
