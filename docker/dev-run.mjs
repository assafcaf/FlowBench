// Dev mode's runner for one service (compose.dev.yaml): starts `node --import tsx <entry>` and
// starts it again when a file it is built from changes (ADR-0055 item 4, QA P14-1).
//
// What it watches is the service's import graph, as the images bundle it (graph.mjs), never a hand
// list: a change to packages/contracts restarts every service that imports it. It watches the
// folders of those files, not the files: `docker compose watch` syncs a file by unpacking a tar
// (remove, then create), which leaves a watch on the old file blind to every later change, the
// reason `tsx watch` restarted a service once and then no more. After each restart the graph is
// worked out again, so a new import is watched from then on.
//
// Run: node docker/dev-run.mjs <entry> [args…]
import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import { ROOT, sourcesOf } from './graph.mjs';

/** Edits come in bursts (a pull, a sync of several files): one restart after they settle. */
export const SETTLE_MS = 300;
/** How long a service has to end after SIGTERM, as `docker stop` gives it; then it is killed, and that is said as the bug it is. */
export const STOP_GRACE_MS = 10_000;

const say = (line) => process.stdout.write(`[dev] ${line}\n`);

export async function devRun(entry, args = [], o = {}) {
  const root = o.root ?? ROOT;
  const settle = o.settleMs ?? SETTLE_MS;
  const grace = o.graceMs ?? STOP_GRACE_MS;
  let child;
  let watchers = [];
  let files = new Set();
  let timer;
  let changed = [];
  let stopping = false;

  const start = () => {
    child = spawn(process.execPath, ['--import', 'tsx', isAbsolute(entry) ? entry : join(root, entry), ...args], { cwd: root, stdio: 'inherit' });
    const it = child;
    it.on('exit', (code, signal) => {
      if (it !== child || stopping) return;
      say(`${entry} ended (${signal ?? `exit ${String(code)}`}); it starts again when one of its files changes`);
      child = undefined;
    });
  };
  const stop = () =>
    new Promise((r) => {
      const it = child;
      child = undefined;
      if (it === undefined || it.exitCode !== null || it.signalCode !== null) return r();
      const late = setTimeout(() => {
        say(`${entry} did not end within ${String(grace / 1000)} s of SIGTERM, so it was killed: a service must end once it has stopped`);
        it.kill('SIGKILL');
      }, grace);
      it.once('exit', () => {
        clearTimeout(late);
        r();
      });
      it.kill('SIGTERM');
    });
  const watchGraph = async () => {
    for (const w of watchers) w.close();
    let now;
    try {
      now = await sourcesOf(entry, root);
    } catch (e) {
      // a file that does not parse yet: keep the last graph, the next save tries again
      say(`its imports cannot be read (${e instanceof Error ? e.message.split('\n')[0] : String(e)}); watching the files it had`);
      now = [...files];
    }
    files = new Set(now);
    const dirs = [...new Set(now.map((f) => dirname(f)))];
    watchers = dirs.map((d) =>
      watch(d, (_event, name) => {
        if (name === null) return;
        const file = join(d, name.toString());
        if (!files.has(file)) return;
        changed.push(relative(root, file));
        clearTimeout(timer);
        timer = setTimeout(() => void restart(), settle);
      }),
    );
    o.onWatch?.(files);
  };
  const restart = async () => {
    const what = [...new Set(changed)].sort();
    changed = [];
    say(`${what.join(', ')} changed: starting ${entry} again`);
    await stop();
    await watchGraph();
    if (!stopping) start();
  };

  await watchGraph();
  start();
  return {
    files: () => files,
    async close() {
      stopping = true;
      clearTimeout(timer);
      for (const w of watchers) w.close();
      await stop();
    },
  };
}

if (process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const [entry, ...args] = process.argv.slice(2);
  if (entry === undefined) {
    process.stderr.write('Usage: node docker/dev-run.mjs <entry> [args…]\n');
    process.exit(64);
  }
  const run = await devRun(entry, args);
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => void run.close().then(() => process.exit(0)));
}
