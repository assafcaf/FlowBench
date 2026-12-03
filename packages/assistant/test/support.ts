/**
 * What the Assistant's tests share: a runner the test drives turn by turn, files kept in memory,
 * timers fired by hand, a clock moved by hand, and an Assistant built from them on a store in
 * memory. Nothing waits on time (R8): a test waits on what the code signals.
 */
import type { ServerDefs } from '@flowbench/agent-acp';
import type { AssistantEvent, SendMessage } from '@flowbench/contracts';
import { afterEach, expect } from 'vitest';
import { Assistant, type Publisher } from '../src/assistant.js';
import type { Profiles } from '../src/config.js';
import type { Files } from '../src/files.js';
import { AssistantStore } from '../src/store.js';
import type { AgentChecker, Ask, CheckFound, PromptBlock, TurnCall, TurnEnd, TurnRunner, Update } from '../src/turns.js';

/** Errors the service reported; each test ends with none unless it takes them. */
export const reported: Array<{ what: string; error: unknown }> = [];
afterEach(() => {
  expect(reported.splice(0)).toEqual([]);
});
export const report = (what: string, error: unknown): void => {
  reported.push({ what, error });
};

/** One turn, as the test drives it. */
export class TurnHandle {
  private settle: { resolve: (e: TurnEnd) => void; reject: (e: Error) => void } | undefined;
  readonly done: Promise<TurnEnd>;
  constructor(readonly call: TurnCall) {
    this.done = new Promise<TurnEnd>((resolve, reject) => {
      this.settle = { resolve, reject };
    });
    // like a real agent: a stopped turn rejects
    call.signal.addEventListener('abort', () => {
      this.fail(new Error('Stopped.'));
    });
  }
  report(...u: Update[]): void {
    for (const x of u) this.call.report(x);
  }
  ask(q: Ask): Promise<string | null> {
    return this.call.ask(q);
  }
  finish(e: TurnEnd = { stopReason: 'end_turn' }): void {
    this.settle?.resolve(e);
  }
  fail(e: Error): void {
    this.settle?.reject(e);
  }
}

/** A runner whose turns the test takes one by one. */
export class Driven {
  readonly calls: TurnCall[] = [];
  private readonly ready: TurnHandle[] = [];
  private readonly waiting: Array<(h: TurnHandle) => void> = [];
  readonly run: TurnRunner = (c) => {
    this.calls.push(c);
    const h = new TurnHandle(c);
    const w = this.waiting.shift();
    if (w !== undefined) w(h);
    else this.ready.push(h);
    return h.done;
  };
  /** The next turn the Assistant starts. */
  next(): Promise<TurnHandle> {
    const h = this.ready.shift();
    if (h !== undefined) return Promise.resolve(h);
    return new Promise((resolve) => this.waiting.push(resolve));
  }
}

/** The agent check, answered by the test: each call that reaches it counts as one agent process started. */
export class Checks {
  started = 0;
  found: CheckFound = { ok: true, name: 'Mock agent', version: '1.0.0', models: { current: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'fast', name: 'Fast', description: 'Quicker answers' }] }, signIn: ['Subscription'] };
  private held: Array<() => void> = [];
  private holding = false;
  readonly check: AgentChecker = () => {
    this.started++;
    if (!this.holding) return Promise.resolve(this.found);
    return new Promise((resolve) => {
      this.held.push(() => {
        resolve(this.found);
      });
    });
  };
  /** Checks from now on wait for `release`. */
  hold(): void {
    this.holding = true;
  }
  release(): void {
    this.holding = false;
    for (const r of this.held.splice(0)) r();
  }
}

/** Timers the test fires by hand. */
export class Timers {
  private n = 0;
  readonly pending = new Map<number, { ms: number; f: () => void }>();
  readonly after = (ms: number, f: () => void): (() => void) => {
    const id = ++this.n;
    this.pending.set(id, { ms, f });
    return () => {
      this.pending.delete(id);
    };
  };
  /** Fire every pending timer of `ms`. Answers how many. */
  fire(ms: number): number {
    const due = [...this.pending].filter(([, t]) => t.ms === ms);
    for (const [id, t] of due) {
      this.pending.delete(id);
      t.f();
    }
    return due.length;
  }
}

/** Files kept in memory. */
export class MemoryFiles implements Files {
  readonly folders = new Set<string>();
  readonly grants = new Map<string, string>();
  readonly removed: string[] = [];
  instructionsText = 'You are the editor assistant.';
  failPrompt: Error | undefined;
  failRemove: Error | undefined;
  folder(c: string): Promise<string> {
    this.folders.add(c);
    return Promise.resolve(`/data/conversations/${c}`);
  }
  prompt(_c: string, _turn: string, m: SendMessage): Promise<PromptBlock[]> {
    if (this.failPrompt !== undefined) return Promise.reject(this.failPrompt);
    return Promise.resolve([{ type: 'text', text: m.text }]);
  }
  instructions(path: string): Promise<string> {
    return Promise.resolve(`${this.instructionsText} (${path})`);
  }
  grant(turn: string, grant: string): Promise<string> {
    this.grants.set(turn, grant);
    return Promise.resolve(`/data/grants/${turn}`);
  }
  dropGrant(turn: string): Promise<void> {
    this.grants.delete(turn);
    return Promise.resolve();
  }
  readonly modes = new Map<string, string>();
  mode(turn: string, mode: 'ask' | 'edit'): Promise<string> {
    this.modes.set(turn, mode);
    return Promise.resolve(`/data/modes/${turn}`);
  }
  dropMode(turn: string): Promise<void> {
    this.modes.delete(turn);
    return Promise.resolve();
  }
  /** Links: `links[path]` is where a path really is. */
  readonly links = new Map<string, string>();
  real(path: string): Promise<string> {
    for (const [from, to] of this.links) if (path === from || path.startsWith(`${from}/`)) return Promise.resolve(to + path.slice(from.length));
    return Promise.resolve(path);
  }
  remove(c: string): Promise<void> {
    this.removed.push(c);
    return this.failRemove === undefined ? Promise.resolve() : Promise.reject(this.failRemove);
  }
}

/** What reached the hub. */
export class Recorder implements Publisher {
  readonly events: AssistantEvent[] = [];
  readonly deltas: Array<{ conversation: string; turn: string; text: string; thought: boolean; parent?: string }> = [];
  readonly ended: string[] = [];
  private readonly waiting: Array<{ test: () => boolean; go: () => void }> = [];
  publish(_c: string, events: readonly AssistantEvent[]): void {
    this.events.push(...events);
    this.changed();
  }
  delta(d: { conversation: string; turn: string; text: string; thought: boolean; parent?: string }): void {
    this.deltas.push(d);
  }
  end(c: string): void {
    this.ended.push(c);
  }
  /** Resolves once an event of `type` (for `turn`, when given) was published. */
  when(type: AssistantEvent['type'], turn?: string): Promise<AssistantEvent> {
    const find = (): AssistantEvent | undefined => this.events.find((e) => e.type === type && (turn === undefined || e.turn === turn));
    return new Promise((resolve) => {
      const test = (): boolean => find() !== undefined;
      const go = (): void => {
        const e = find();
        if (e !== undefined) resolve(e);
      };
      if (test()) go();
      else this.waiting.push({ test, go });
    });
  }
  /** Resolves once the `n`th (from 1) event of `type` was published. */
  nth(type: AssistantEvent['type'], n: number): Promise<AssistantEvent> {
    const find = (): AssistantEvent | undefined => this.events.filter((e) => e.type === type)[n - 1];
    return new Promise((resolve) => {
      const go = (): void => {
        const e = find();
        if (e !== undefined) resolve(e);
      };
      if (find() !== undefined) go();
      else this.waiting.push({ test: () => find() !== undefined, go });
    });
  }
  types(): string[] {
    return this.events.map((e) => e.type);
  }
  private changed(): void {
    for (const w of [...this.waiting])
      if (w.test()) {
        this.waiting.splice(this.waiting.indexOf(w), 1);
        w.go();
      }
  }
}

export const PROFILES: Profiles = {
  editor: { description: 'The editor Assistant.', instructions: '/etc/flowbench/editor.md', via: 'prompt', servers: ['workflow'], needsRef: true, allow: [] },
  ask: { description: 'Ask anything.', via: 'prompt', servers: [], needsRef: false, allow: [] },
};

export const T0 = Date.UTC(2026, 11, 2, 10);

export interface World {
  assistant: Assistant;
  store: AssistantStore;
  runner: Driven;
  files: MemoryFiles;
  timers: Timers;
  hub: Recorder;
  clock: { t: number };
  checks: Checks;
}

export function world(o: { maxTurns?: number; store?: AssistantStore; profiles?: Profiles; servers?: ServerDefs } = {}): World {
  const store = o.store ?? new AssistantStore(':memory:');
  const runner = new Driven();
  const files = new MemoryFiles();
  const timers = new Timers();
  const hub = new Recorder();
  const clock = { t: T0 };
  const checks = new Checks();
  let n = 0;
  const assistant = new Assistant({
    store,
    hub,
    runner: runner.run,
    check: checks.check,
    files,
    profiles: o.profiles ?? PROFILES,
    servers: o.servers ?? { workflow: { type: 'stdio', command: 'wf-tools', args: ['--project', '{param:ref}'], env: { GRANT: '{param:grantFile}', WHO: '{param:person}' } } },
    maxTurns: o.maxTurns ?? 4,
    turnDeadlineMs: 3_600_000,
    questionDeadlineMs: 1_800_000,
    now: () => clock.t,
    id: () => `id${String(++n)}`,
    after: timers.after,
    report,
  });
  return { assistant, store, runner, files, timers, hub, clock, checks };
}

/** Unwrap a Result a test expects to be ok. */
export function must<T>(r: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error.message}`);
  return r.value;
}
