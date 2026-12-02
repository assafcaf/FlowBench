/**
 * A run's life: start (preflight, run-start in its own worktree, the inputs, the first drive),
 * stop, resume, abandon, restart from scratch and delete.
 */
import { basename } from 'node:path';
import { fbMessage, FINISHED, lastLine, lockHarness, NEEDS_CLAUDE, NEEDS_DRESS, OLD_RUN, preflightArgs, readManifest, ridOf, RunError, type LaunchMeta } from './common.js';
import { isOpen } from './derive.js';
import { discardNew, runWorktree } from './files.js';
import { deleteOnDisk, deletePlan, keepInputs, number, readInputs, runTitle, type DeleteResult } from './history.js';
import { dressedDefinition, pinDefinition, pinnedDefinition } from './protocol.js';
import type { RunCtx } from './records.js';
import type { DeletePlan, RunRecord } from './types.js';

export interface LifecycleDeps {
  /** Whether the folder is open to runs: its real path, else undefined. */
  known(folder: string): string | undefined;
  startDrive(rid: string): unknown;
  /** A talk of the run is in a turn. */
  talking(rid: string): boolean;
}

export function createLifecycle(ctx: RunCtx, d: LifecycleDeps) {
  const { o, fb, records, lives, busy, views, lastSent, lastEvent, chains, now, send, init, rec, save, line, refresh, backfill, store, state } = ctx;
  const { known, startDrive } = d;

  /**
   * A run started by the old orchestrator agent (a record from before the app walked every run) is
   * walked by the engine from here, from its run state and the definition it was pinned to. One
   * started from a repo dressed before that has none: it cannot go on (Restart it after a dress).
   */
  function adopt(rid: string): void {
    const r = rec(rid);
    if (r.driver === 'engine') return;
    if (pinnedDefinition(r.folder, r.runId) === undefined) throw new RunError(409, OLD_RUN);
    r.driver = 'engine';
    delete r.pending;
    save(r);
    line(rid, { kind: 'notice', text: 'This run was started by the old orchestrator; the app walks it from here.' });
  }

  /** Hold a folder while a launch dresses and commits it, so no run starts or works in its checkout meanwhile. */
  function hold(folder: string): () => void {
    if (busy.has(folder)) throw new RunError(409, `Another run is working in ${basename(folder)}. Wait for it or stop it.`);
    busy.set(folder, '');
    return () => {
      if (busy.get(folder) === '') busy.delete(folder);
    };
  }

  async function start(folder: string, command: string, inputs: Record<string, unknown>, launch: LaunchMeta = {}): Promise<string> {
    init();
    const dir = known(folder);
    if (!dir) throw new RunError(400, 'That folder is not open to FlowBench. Add it in the Run dialog (Add a repo).');
    const m = readManifest(dir);
    if (!m) throw new RunError(400, `${basename(dir)} is not dressed with a FlowBench harness yet.`);
    const entry = m.entries.find((e) => e.command === command || e.command === `/${String(command).replace(/^\//, '')}`);
    if (!entry) throw new RunError(400, `${basename(dir)} has no command ${command}. It has ${m.entries.map((e) => e.command).join(', ') || 'none'}.`);
    const { agent, model } = o.agent();
    if (!agent.step) throw new RunError(400, NEEDS_CLAUDE);
    const trig = m.workflows.find((w) => w.id === entry.workflow)?.steps.find((s) => s.id === entry.trigger);
    const ports = trig?.outputs ?? [];
    for (const p of ports) {
      const v = inputs?.[p.port];
      if (typeof v !== 'string' || !v.trim()) throw new RunError(400, `Write the ${p.artifact ?? p.port} first.`);
    }
    // the workflow the engine walks: the launch's, else the one dressed into the repo, so a run started
    // without the app's dialog (MCP, POST /runs, a restart) is walked by the app too. A repo dressed
    // before the definition was dressed with it has none: dress it again.
    const definition = launch.definition ?? dressedDefinition(dir);
    if (definition === undefined) throw new RunError(409, NEEDS_DRESS(basename(dir)));
    if (!launch.held) {
      if (busy.has(dir)) throw new RunError(409, `Another run is working in ${basename(dir)}. Wait for it or stop it.`);
      busy.set(dir, '');
    }
    let runId: string;
    let runDir: string;
    try {
      const pre = launch.preflighted ? undefined : await fb(dir, preflightArgs(m, entry.workflow));
      if (pre && /^PREFLIGHT FAILED/.test(lastLine(pre.stdout))) throw new RunError(409, 'The harness check failed. Fix what it names, then start again.', pre.stdout + pre.stderr);
      // each run gets its own worktree (.work/run-wt/<id>) on its own branch, so runs go side by side
      const rs = await fb(dir, ['run-start', entry.command, '--new', '--worktree']);
      const id = rs.stdout.match(/^RUN (\S+)$/m)?.[1];
      if (!id) {
        const msg = fbMessage(rs.stderr) || fbMessage(rs.stdout);
        throw new RunError(409, /uncommitted change/.test(rs.stderr) ? 'Commit or stash your changes first: a run starts on its own branch.' : msg || 'The run could not start.', rs.stderr || rs.stdout);
      }
      runId = id;
      runDir = runWorktree(dir, id, rs.stdout.match(/^DIR (.+)$/m)?.[1]?.trim());
      if (launch.continues) {
        try {
          await launch.continues.prepare(id, runDir);
        } catch (e) {
          discardNew(dir, id, runDir);
          throw e;
        }
      }
      pinDefinition(dir, id, definition);
      for (const p of ports) {
        const rel = (p.path ?? `${p.port}.md`).replaceAll('{run}', id);
        const put = await state(dir, ['put', id, rel], String(inputs[p.port]));
        if (put.code !== 0) throw new RunError(409, fbMessage(put.stderr) || `Could not write ${rel}.`, put.stderr);
      }
    } finally {
      busy.delete(dir);
    }
    const rid = ridOf(dir, runId);
    const skill = m.workflows.find((w) => w.id === entry.workflow)?.skill || entry.skill;
    const r: RunRecord = {
      v: 1,
      rid,
      runId,
      folder: dir,
      dir: runDir,
      command: entry.command,
      skill,
      workflowId: entry.workflow,
      agent: agent.id,
      ...(model ? { model } : {}),
      startedAt: now(),
      items: [],
      ...(launch.project ? { project: launch.project } : {}),
      ...(launch.version !== undefined ? { version: launch.version } : {}),
      ...(launch.harnessHash ? { harnessHash: launch.harnessHash } : {}),
      inputs: keepInputs(inputs),
      ...(launch.restartOf ? { restartOf: launch.restartOf } : {}),
      ...(launch.continues ? { continues: launch.continues.rid } : {}),
      driver: 'engine',
    };
    const title = runTitle(r.inputs);
    if (title) r.title = title;
    records.set(rid, r);
    number([...records.values()]);
    save(r);
    if (launch.continues) {
      const x = rec(launch.continues.rid);
      x.continuedAs = rid;
      save(x);
      void refresh(x.rid).catch(() => undefined);
    }
    startDrive(rid);
    return rid;
  }

  async function stop(rid: string): Promise<void> {
    rec(rid);
    const live = lives.get(rid);
    if (!live) throw new RunError(409, 'The run is not working.');
    live.abort.abort();
    await live.finished;
  }

  async function resume(rid: string): Promise<void> {
    const v = await refresh(rid);
    if (v.state === 'running' || lives.has(rid)) throw new RunError(409, 'The run is working already.');
    if (v.state === 'done' || v.state === 'failed' || v.state === 'abandoned') throw new RunError(409, 'The run is finished.');
    adopt(rid);
    startDrive(rid);
  }

  async function abandon(rid: string, reason: unknown, before?: (r: RunRecord) => void): Promise<void> {
    const r = rec(rid);
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (!why) throw new RunError(400, 'Say why the run is abandoned.');
    const live = lives.get(rid);
    if (live) {
      live.abort.abort();
      await live.finished;
    }
    const res = await state(r, ['abandon', r.runId, why]);
    if (res.code !== 0) throw new RunError(409, fbMessage(res.stderr) || 'The run could not be abandoned.', res.stderr);
    const x = rec(rid);
    before?.(x);
    for (const i of x.items) if ((i.kind === 'question' || i.kind === 'permission') && isOpen(i)) i.expired = true;
    x.endedAt = now();
    save(x);
    await refresh(rid);
  }

  /**
   * Restart from scratch (docs/runs-history.md §Restart): a new run of the same workflow in the same
   * folder with the same inputs, on a new branch from the base. The old run stays in history, linked
   * both ways; when it was not finished it is stopped and abandoned once the new one has started.
   */
  async function restart(rid: string): Promise<string> {
    const old = rec(rid);
    const v = await refresh(rid);
    const live = lives.get(rid);
    if (live) {
      live.abort.abort();
      await live.finished;
    }
    if (busy.has(old.folder)) throw new RunError(409, `Another run is working in ${basename(old.folder)}. Wait for it or stop it.`);
    const m = readManifest(old.folder);
    backfill(old, m);
    const inputs = old.inputs && Object.keys(old.inputs).length ? old.inputs : readInputs(m, old);
    // the same workflow again: the definition the old run is pinned to (the engine walks it and renders
    // its agents from it), whatever the repo has installed since; its version label goes with it
    const pinned = pinnedDefinition(old.folder, old.runId);
    const same = !old.harnessHash || lockHarness(old.folder)?.hash === old.harnessHash;
    const nrid = await start(old.folder, old.command, inputs, {
      ...(old.project ? { project: old.project } : {}),
      ...(old.version !== undefined && (pinned !== undefined || same) ? { version: old.version } : {}),
      ...(same && old.harnessHash ? { harnessHash: old.harnessHash } : {}),
      ...(pinned !== undefined ? { definition: pinned } : {}),
      restartOf: rid,
    });
    const x = rec(rid);
    x.restartedAs = nrid;
    save(x);
    if (!FINISHED.has(v.state)) {
      const res = await state(x, ['abandon', x.runId, `Restarted from scratch as ${rec(nrid).runId}`]);
      if (res.code === 0) {
        for (const i of x.items) if (isOpen(i)) i.expired = true;
        x.endedAt = now();
        save(x);
      }
    }
    views.delete(rid);
    await refresh(rid).catch(() => undefined);
    return nrid;
  }

  /** What Delete would remove (nothing is changed). */
  function planDelete(rid: string): DeletePlan {
    const r = rec(rid);
    const working = lives.has(rid) || busy.get(r.folder) === rid || d.talking(rid) || [...ctx.asides.keys()].some((k) => k.startsWith(`${rid}:`));
    return deletePlan(r, { working, folderName: basename(r.folder) });
  }

  /**
   * Delete a run (docs/runs-history.md §Delete): its record, transcript and talks, its run files and
   * worktrees; its branches only with `branches` (they may hold the result, so they stay by default).
   */
  async function remove(rid: string, o: { branches?: unknown } = {}): Promise<DeleteResult> {
    const plan = planDelete(rid);
    if (plan.blocked) throw new RunError(409, plan.blocked);
    const r = rec(rid);
    if (o.branches === true && plan.keepBranches) throw new RunError(409, plan.keepBranches);
    const res = deleteOnDisk(r, plan, { branches: o.branches === true });
    store.remove(rid);
    records.delete(rid);
    views.delete(rid);
    lastSent.delete(rid);
    lastEvent.delete(rid);
    chains.delete(rid);
    for (const x of records.values()) {
      let changed = false;
      if (x.restartOf === rid) {
        delete x.restartOf;
        changed = true;
      }
      if (x.restartedAs === rid) {
        delete x.restartedAs;
        changed = true;
      }
      if (changed) {
        save(x);
        views.delete(x.rid);
      }
    }
    send({ type: 'removed', rid });
    return res;
  }

  return { hold, start, stop, resume, abandon, restart, planDelete, remove, adopt };
}
