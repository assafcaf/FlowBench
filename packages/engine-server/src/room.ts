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
 * A run's own controls (ADR-0060: its cap, a step's cap, paused, a held copy, its priority) come
 * with each ask (`StepAsk.controls`, from the run's fold) and are decided here and nowhere else:
 * effective = min(fan-out, cap, step cap, copies caps, free slots). A cap on a copies step counts
 * open copies, and every capped copies step above the ask binds (ADR-0061 amendment 1). A held copy
 * or a paused run waits and holds nobody else back; waiting asks go by priority (higher first), then
 * by first ask. With no controls every run is uncapped and of one priority: first come, first served.
 */
import { availableParallelism, freemem, totalmem } from 'node:os';
import type { Admission, StepAsk } from '@flowbench/engine';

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

export interface RoomOptions {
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
  return () => {
    clearInterval(t);
  };
};

export class MachineRoom implements Admission {
  /** Asks holding a slot, and asks waiting, by ticket (the latest controls each came with). */
  private readonly busy = new Map<string, StepAsk>();
  private queue: StepAsk[] = [];
  private listeners = new Set<() => void>();
  private stopPoll: (() => void) | undefined;

  constructor(private readonly o: RoomOptions) {}

  take(ask: StepAsk): { release(): void } | { wait: string } {
    const ticket = ask.ticket;
    const at = this.queue.findIndex((q) => q.ticket === ticket);
    if (at < 0) this.queue.push(ask);
    else this.queue[at] = ask;
    const n = this.o.slots();
    const why = this.held(ask);
    if (why !== undefined) return { wait: why };
    // a ticket starts only when every waiting ask ahead of it (higher priority, then first ask)
    // that could start itself can start too
    const mine = ask.controls.priority ?? 0;
    const order = (q: StepAsk): number => this.queue.findIndex((x) => x.ticket === q.ticket);
    const ahead = this.queue.filter((q) => {
      if (q.ticket === ticket || this.held(q) !== undefined) return false;
      const p = q.controls.priority ?? 0;
      return p > mine || (p === mine && order(q) < order(ask));
    }).length;
    if (ahead >= n - this.busy.size) return { wait: `Waiting for a slot on this machine (${String(this.busy.size)} of ${String(n)} busy)` };
    const free = this.o.available();
    if (free < this.o.floorMb) {
      this.pollMemory();
      return { wait: `Waiting for memory on this machine (${String(free)} MB available; a step starts above ${String(this.o.floorMb)} MB)` };
    }
    this.queue = this.queue.filter((q) => q.ticket !== ticket);
    this.busy.set(ticket, ask);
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
    this.queue = this.queue.filter((q) => q.ticket !== ticket);
    if (this.queue.length !== before) this.room();
  }

  onRoom(f: () => void): () => void {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }

  /** The person changed the steps at once, or a run its priority: whoever waits looks again. */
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

  /** Why the run's own controls hold this ask, whatever the machine has free. */
  private held(ask: StepAsk): string | undefined {
    const c = ask.controls;
    if (c.held === true) return 'Waiting: this copy is held';
    if (c.paused === true) return 'Waiting: the run is paused';
    const mine = [...this.busy.values()].filter((b) => b.run === ask.run);
    if (c.cap !== undefined && mine.length >= c.cap) return `Waiting: this run runs at most ${String(c.cap)} at once`;
    if (c.stepCap !== undefined && mine.filter((b) => b.step === ask.step).length >= c.stepCap) return `Waiting: this step runs at most ${String(c.stepCap)} at once`;
    // a cap on a copies step counts copies (ADR-0061 amendment 1): those the run's fold shows open,
    // and those of the run's asks given a slot here (taken before the fold hears they started, so
    // one pass of asks cannot let a copy too many in). A copy already counted goes on.
    for (const cc of c.copyCaps ?? []) {
      const counted = new Set(cc.open);
      for (const b of mine) for (const o of b.controls.copyCaps ?? []) if (o.key === cc.key) counted.add(o.copy);
      if (!counted.has(cc.copy) && counted.size >= cc.at) return `Waiting: ${cc.name} runs at most ${String(cc.at)} ${cc.at === 1 ? 'copy' : 'copies'} at once`;
    }
    return undefined;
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
    this.stopPoll = (this.o.every ?? everyMs)(() => {
      this.room();
    }, this.o.pollMs ?? MEMORY_POLL_MS);
  }
}
