/**
 * ADR-0061: how much this machine does at once. A workflow's fan-out is its intent and the engine
 * runs it exactly; how many agent and script steps run at the same time on this machine is the
 * platform's, and the person sets it (Settings › Runs). Every run on this engine shares one room:
 *
 * - `slots` steps at once: the person's number, else one worked out from the cores and memory the
 *   engine sees (`derivedSlots`). A step asks for a slot before it starts; with none free it waits.
 * - A step also waits while the memory available is under the floor. A step already running is
 *   never stopped for memory: the kernel's OOM choice falls on step processes first (their
 *   oom_score_adj, `STEP_OOM_SCORE`), and the crash-mid-turn halt reports it.
 * - Waiting steps are served in the order they first asked: nothing is dropped or reordered.
 *
 * Per-run controls (ADR-0060, proposed: a run's own "at most N at once", priority between runs)
 * plug in through `RunPolicy` and nowhere else: a step starts when its run is under its cap and a
 * slot is free for it, after every waiting step of a higher priority (then by first ask). With no
 * policy every run is uncapped and of one priority, so the order is first come, first served.
 */
import { availableParallelism, freemem, totalmem } from 'node:os';
import type { Admission } from '@flowbench/engine';

const MB = 1024 * 1024;
/** Memory one step takes, roughly (an agent and the build it runs), for the derived number. */
export const STEP_MEMORY_MB = 2048;
/** Below this much available memory, a step waits (`FLOWBENCH_ENGINE_MEMORY_FLOOR_MB` overrides it). */
export const MEMORY_FLOOR_MB = 1024;
/** How often a step waiting for memory looks again. */
export const MEMORY_POLL_MS = 5000;

/** What the engine sees of this machine: its cores, and the memory it may use (its container's limit when it has one). */
export interface MachineSize {
  cores: number;
  memoryMb: number;
}

export function machineSize(): MachineSize {
  const limit = process.constrainedMemory();
  const total = totalmem();
  const bytes = limit > 0 && limit < total ? limit : total;
  return { cores: Math.max(1, availableParallelism()), memoryMb: Math.floor(bytes / MB) };
}

/** The memory available now, in MB: what the process may still take (its container's limit counted). */
export function availableMb(): number {
  const a = process.availableMemory();
  return Math.floor((a > 0 ? a : freemem()) / MB);
}

/** The steps at once a machine of this size takes: half its cores (a step builds as well as thinks), and no more than its memory holds. */
export function derivedSlots(m: MachineSize): number {
  return Math.max(1, Math.min(Math.floor(m.cores / 2), Math.floor(m.memoryMb / STEP_MEMORY_MB)));
}

/** A run's own limits on this machine (ADR-0060's live run controls plug in here; none today). */
export interface RunPolicy {
  /** At most this many of the run's steps at once; undefined: no cap of its own. */
  capOf(run: string): number | undefined;
  /** Higher goes first among waiting steps; equal ones keep their order. */
  priorityOf(run: string): number;
}

const NO_POLICY: RunPolicy = { capOf: () => undefined, priorityOf: () => 0 };

/** The run a ticket is for (tickets are `<run>/<effect>`). */
function runOf(ticket: string): string {
  const i = ticket.indexOf('/');
  return i < 0 ? ticket : ticket.slice(0, i);
}

export interface RoomOptions {
  /** Per-run caps and priorities; defaults to none. */
  runs?: RunPolicy;
  /** The steps at once in force now (read on every ask, so a change in Settings takes effect at once). */
  slots: () => number;
  floorMb: number;
  available: () => number;
  pollMs?: number;
  /** Timers (tests drive them); defaults to the process's own. */
  every?: (f: () => void, ms: number) => () => void;
}

const everyMs = (f: () => void, ms: number): (() => void) => {
  const t = setInterval(f, ms);
  t.unref();
  return () => clearInterval(t);
};

export class MachineRoom implements Admission {
  private readonly busy = new Set<string>();
  private queue: string[] = [];
  private listeners = new Set<() => void>();
  private stopPoll: (() => void) | undefined;

  constructor(private readonly o: RoomOptions) {}

  take(ticket: string): { release(): void } | { wait: string } {
    if (!this.queue.includes(ticket)) this.queue.push(ticket);
    const n = this.o.slots();
    const policy = this.o.runs ?? NO_POLICY;
    const under = (t: string): boolean => {
      const cap = policy.capOf(runOf(t));
      return cap === undefined || [...this.busy].filter((b) => runOf(b) === runOf(t)).length < cap;
    };
    const run = runOf(ticket);
    const cap = policy.capOf(run);
    if (!under(ticket)) return { wait: `Waiting: this run runs at most ${String(cap)} at once` };
    // effective = min(fan-out, the run's cap, free slots): a ticket starts only when every waiting
    // ticket ahead of it (higher priority, then first ask) that its run lets start can start too
    const mine = policy.priorityOf(run);
    const ahead = this.queue.filter((t, i) => {
      if (t === ticket || !under(t)) return false;
      const p = policy.priorityOf(runOf(t));
      return p > mine || (p === mine && i < this.queue.indexOf(ticket));
    }).length;
    if (ahead >= n - this.busy.size) return { wait: `Waiting for a slot on this machine (${String(this.busy.size)} of ${String(n)} busy)` };
    const free = this.o.available();
    if (free < this.o.floorMb) {
      this.pollMemory();
      return { wait: `Waiting for memory on this machine (${String(free)} MB available; a step starts above ${String(this.o.floorMb)} MB)` };
    }
    this.queue = this.queue.filter((t) => t !== ticket);
    this.busy.add(ticket);
    let given = false;
    return {
      release: () => {
        if (given) return;
        given = true;
        this.busy.delete(ticket);
        this.room();
      },
    };
  }

  drop(ticket: string): void {
    const before = this.queue.length;
    this.queue = this.queue.filter((t) => t !== ticket);
    if (this.queue.length !== before) this.room();
  }

  onRoom(f: () => void): () => void {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }

  /** The person changed the steps at once: whoever waits looks again. */
  changed(): void {
    this.room();
  }

  /** Steps holding a slot, and steps waiting for room. */
  load(): { busy: number; waiting: number } {
    return { busy: this.busy.size, waiting: this.queue.length };
  }

  close(): void {
    this.stopPoll?.();
    this.stopPoll = undefined;
    this.listeners.clear();
  }

  /** Room may have come back: each listener is told once. */
  private room(): void {
    if (this.queue.length === 0) {
      this.stopPoll?.();
      this.stopPoll = undefined;
    }
    const ls = [...this.listeners];
    this.listeners.clear();
    for (const f of ls) f();
  }

  /** Memory comes back without any event of ours: while a step waits for it, look again now and then. */
  private pollMemory(): void {
    if (this.stopPoll !== undefined) return;
    this.stopPoll = (this.o.every ?? everyMs)(() => this.room(), this.o.pollMs ?? MEMORY_POLL_MS);
  }
}
