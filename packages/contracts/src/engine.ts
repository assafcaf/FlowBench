/**
 * The engine's contract, `engine/1` (docs/engine-spec.md): what a client may ask the engine
 * (commands, queries), what the engine records (events), and what it asks its workers to do
 * (effects, each answered by one result event).
 *
 * Identity (one serializer, @flowbench/engine ids.ts):
 * - a scope is one running copy of a workflow: `main`, a nested block `main/build`, a copy
 *   `main/build#2`, a copy inside a copy `main/build#2/tests#1`;
 * - an instance is one step in a scope: `main/build#2:implement`, an item of it `…:implement#3`.
 */
import { z } from 'zod';

export const ENGINE_CONTRACT = 'engine/1.0';

export type ScopeId = string;
export type InstanceId = string;

/* ─────────── commands ─────────── */

export const StartRun = z.object({
  runId: z.string().min(1),
  /** The compiled run plan the run is pinned to (flowbench.runplan/v1), frozen into the log. */
  plan: z.unknown(),
  /** The hash of the definition the plan was compiled from, and its version label when it has one. */
  versionHash: z.string().min(1),
  version: z.number().int().positive().optional(),
  /** The root workflow it runs. */
  workflow: z.string().min(1),
  inputs: z.record(z.string(), z.string()).default({}),
  /** Repository values a brief names (`{param:<name>}`), resolved by Repos before the start. */
  params: z.record(z.string(), z.string()).default({}),
});
export type StartRun = z.infer<typeof StartRun>;

export const Answer = z.object({ item: z.string().min(1), answer: z.string().min(1), comment: z.string().optional() });
export type Answer = z.infer<typeof Answer>;

export const Retry = z.object({ inst: z.string().min(1), note: z.string().optional() });
export type Retry = z.infer<typeof Retry>;

/** Words for an agent while it works (steering); refused when it is not working. */
export const Message = z.object({ inst: z.string().min(1), text: z.string().min(1) });
export type Message = z.infer<typeof Message>;

export const Stop = z.object({});
export const Resume = z.object({});

export const EngineCommands = { start: StartRun, answer: Answer, retry: Retry, message: Message, stop: Stop, resume: Resume } as const;

/* ─────────── effects: what the engine asks a worker to do ─────────── */

export type EffectInput =
  /** Commit the run checkout (before a step that works in its own worktree). */
  | { kind: 'commit'; message: string }
  /** A git worktree for an instance; answers its folder and branch. */
  | { kind: 'worktree'; inst: InstanceId }
  /** The outputs as they are now (content hashes, null = missing), where the instance works. */
  | { kind: 'snapshot'; inst: InstanceId; paths: string[]; cwd?: string }
  /** One agent turn: a new session from `prompt`, or the session `session` told `say`. */
  | { kind: 'turn'; inst: InstanceId; agent: string; step: string; fresh: boolean; prompt: string; say?: string; session?: string; item?: string; needs?: string[]; outputs: string[]; cwd?: string }
  /** A check that proves an agent's outputs, run where it worked. */
  | { kind: 'check'; inst: InstanceId; name: string; script: string; args: string[]; cwd?: string }
  /** A script or check step. */
  | { kind: 'script'; inst: InstanceId; script: string; args: string[]; timeout?: number; stdout?: string; check: boolean; report?: string; try: number }
  /** An item list, one line per item. */
  | { kind: 'list'; inst: InstanceId; list: string; match?: string }
  /** Files a nested workflow or copy starts from. */
  | { kind: 'files'; inst: InstanceId; copy: Array<{ from: string; to: string }>; write: Array<{ to: string; text: string }> }
  /** Commit an instance's work in its worktree; answers its branch. */
  | { kind: 'save'; inst: InstanceId; message: string; cwd: string }
  /** Merge instances' branches into the run branch. */
  | { kind: 'integrate'; inst: InstanceId; branches: string[] }
  /** Merge what each copy wrote (`tpl` with `{n}`) into the block's output, in copy order, each under its item. */
  | { kind: 'gather'; inst: InstanceId; out: string; tpl: string; copies: Array<{ n: number; line?: string }> }
  /** What the repository holds as the run ends. */
  | { kind: 'work' };

export type EffectKind = EffectInput['kind'];

export type EffectResult =
  | { kind: 'commit' }
  | { kind: 'worktree'; dir: string; branch: string }
  | { kind: 'snapshot'; hashes: Record<string, string | null> }
  | { kind: 'turn'; stopReason: string; last: string; session?: string; error?: string; hashes: Record<string, string | null>; tokens?: { input: number; output: number } }
  | { kind: 'check'; passed: boolean; output: string }
  | { kind: 'script'; passed: boolean; output: string; report?: string }
  | { kind: 'list'; lines: string[] | null }
  | { kind: 'files' }
  | { kind: 'save'; branch: string | null }
  | { kind: 'integrate'; ok: true } | { kind: 'integrate'; ok: false; branch: string; files: string[] }
  | { kind: 'gather'; ok: boolean; error?: string }
  | { kind: 'work'; branch?: string; commits?: number; dirty: number };

/**
 * What a worker reports while an effect is under way: the run page's live story. It never changes
 * what the engine decides, except a permission, which is a question to the person inside a turn.
 */
export type Progress =
  /** The agent session the turn runs in (known before it ends). */
  | { kind: 'session'; session: string }
  | { kind: 'text'; text: string; thought?: boolean }
  | { kind: 'tool'; name: string; ok?: boolean; tool?: string; act?: string; paths?: string[]; error?: string }
  /** How full its context is, and tokens so far (its harness's own count). */
  | { kind: 'usage'; used?: number; size?: number; tokens?: { input: number; output: number } }
  | { kind: 'plan'; entries: Array<{ content: string; status: string }> }
  /** The agent asks to use a tool: an item for the person; their answer goes back into the turn. */
  | { kind: 'permission'; item: string; title: string; detail?: string; options: Array<{ id: string; label: string; kind?: string }> }
  | { kind: 'notice'; text: string };

/* ─────────── events ─────────── */

export type EngineEventBody =
  | { type: 'RunStarted'; runId: string; plan: unknown; versionHash: string; version?: number; workflow: string; inputs: Record<string, string>; params: Record<string, string> }
  | { type: 'ScopeOpened'; scope: ScopeId; workflow: string; parent?: InstanceId; copy?: { id: string; n: number; line?: string; list?: string; own?: string } }
  | { type: 'StepSkipped'; inst: InstanceId }
  | { type: 'InstanceReady'; inst: InstanceId; attempt: number; line?: string }
  | { type: 'WaitingForSlot'; inst: InstanceId; group: string; max: number }
  | { type: 'SlotTaken'; inst: InstanceId; group: string }
  | { type: 'SlotGiven'; inst: InstanceId; group: string }
  | { type: 'EffectRequested'; id: string; inst?: InstanceId; input: EffectInput }
  | { type: 'EffectDone'; id: string; result: EffectResult }
  /** The worker could not do it (not the step's failure: the platform's). */
  | { type: 'EffectFailed'; id: string; error: string }
  | { type: 'EffectProgress'; id: string; progress: Progress }
  /** The person's words reached a working agent. */
  | { type: 'Messaged'; inst: InstanceId; text: string; by?: string }
  /** `cause`: what the question is about (its text unless given); the same cause again and again halts. */
  | { type: 'AskedPerson'; item: string; inst: InstanceId; kind: 'gate' | 'question'; question: string; answers: string[]; commentOn: string[]; show: string[]; cause?: string }
  | { type: 'Answered'; item: string; answer: string; comment?: string; by?: string }
  | { type: 'InstanceDone'; inst: InstanceId; branch?: string }
  /** `from`: the step that sent it back. Every loop sent from a step it resets starts its count again. */
  | { type: 'LoopWentBack'; loop: string; count: number; max: number; from: InstanceId; to: InstanceId; resets: InstanceId[]; feedback?: string }
  | { type: 'Jumped'; from: InstanceId; to: InstanceId; skipped: InstanceId[] }
  | { type: 'Halted'; inst: InstanceId; why: string; loop?: string; redo?: InstanceId }
  | { type: 'RetryPressed'; inst: InstanceId; note?: string }
  | { type: 'ScopeEnded'; scope: ScopeId; result: string }
  | { type: 'Stopped' }
  | { type: 'Resumed' }
  | { type: 'RunEnded'; result: string; notice: string };

export type EngineEventType = EngineEventBody['type'];

/** One line of a run's log: the body plus its place. */
export type EngineEvent = EngineEventBody & { seq: number; at: string };
