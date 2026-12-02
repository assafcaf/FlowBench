/**
 * The engine's events as the contract publishes them (`engine/1`, packages/contracts/src/engine.ts),
 * checked at run time. The oracle reads only these shapes, never the engine's own state, so it is
 * a second, independent reading of a run's log.
 *
 * Kept as a mirror on purpose: when the contract changes, a test here fails and says which
 * event moved, instead of the oracle quietly following the engine.
 */
export type Ev = { type: string; seq: number; at: string } & Record<string, unknown>;

type Field = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'string?' | 'number?' | 'boolean?' | 'object?' | 'array?' | 'any';

/** Required fields per event type (engine/1). Unknown extra fields are allowed: a minor version only adds. */
export const EVENT_SHAPES: Record<string, Record<string, Field>> = {
  RunStarted: { runId: 'string', plan: 'object', versionHash: 'string', version: 'number?', workflow: 'string', inputs: 'object', params: 'object' },
  ScopeOpened: { scope: 'string', workflow: 'string', parent: 'string?', copy: 'object?' },
  StepSkipped: { inst: 'string' },
  InstanceReady: { inst: 'string', attempt: 'number', line: 'string?' },
  WaitingForSlot: { inst: 'string', group: 'string', max: 'number' },
  SlotTaken: { inst: 'string', group: 'string' },
  SlotGiven: { inst: 'string', group: 'string' },
  EffectRequested: { id: 'string', inst: 'string?', input: 'object' },
  EffectDone: { id: 'string', result: 'object' },
  EffectFailed: { id: 'string', error: 'string' },
  EffectProgress: { id: 'string', progress: 'object' },
  Messaged: { inst: 'string', text: 'string', by: 'string?' },
  AskedPerson: { item: 'string', inst: 'string', kind: 'string', question: 'string', answers: 'array', commentOn: 'array', show: 'array', cause: 'string?' },
  Answered: { item: 'string', answer: 'string', comment: 'string?', by: 'string?' },
  InstanceDone: { inst: 'string', branch: 'string?' },
  LoopWentBack: { loop: 'string', count: 'number', max: 'number', from: 'string', to: 'string', resets: 'array', feedback: 'string?' },
  Jumped: { from: 'string', to: 'string', skipped: 'array' },
  Halted: { inst: 'string', why: 'string', loop: 'string?', redo: 'string?' },
  RetryPressed: { inst: 'string', note: 'string?' },
  ScopeEnded: { scope: 'string', result: 'string' },
  Stopped: {},
  Resumed: {},
  RunEnded: { result: 'string', notice: 'string' },
};

export const EFFECT_KINDS = ['commit', 'worktree', 'snapshot', 'turn', 'check', 'script', 'list', 'files', 'save', 'integrate', 'gather', 'work'] as const;

function typeOk(v: unknown, f: Field): boolean {
  const opt = f.endsWith('?');
  if (v === undefined) return opt || f === 'any';
  const base = f.replace('?', '');
  if (base === 'any') return true;
  if (base === 'array') return Array.isArray(v);
  if (base === 'object') return typeof v === 'object' && v !== null && !Array.isArray(v);
  return typeof v === base;
}

/** Shape problems in one event, in plain words (empty when it matches the contract). */
export function shapeProblems(e: unknown): string[] {
  if (typeof e !== 'object' || e === null) return ['an event is not an object'];
  const ev = e as Ev;
  const out: string[] = [];
  if (typeof ev.seq !== 'number' || !Number.isInteger(ev.seq) || ev.seq < 1) out.push(`event ${String(ev.type)} has no whole seq ≥ 1`);
  if (typeof ev.at !== 'string' || Number.isNaN(Date.parse(ev.at))) out.push(`event ${String(ev.type)} #${ev.seq} has no ISO time`);
  const shape = EVENT_SHAPES[ev.type];
  if (!shape) return [...out, `event #${ev.seq} has a type the contract does not list: ${String(ev.type)}`];
  for (const [k, f] of Object.entries(shape)) if (!typeOk(ev[k], f)) out.push(`${ev.type} #${ev.seq}: ${k} should be ${f}, is ${JSON.stringify(ev[k])?.slice(0, 60)}`);
  if (ev.type === 'EffectRequested') {
    const kind = (ev.input as { kind?: unknown })?.kind;
    if (!EFFECT_KINDS.includes(kind as never)) out.push(`EffectRequested #${ev.seq}: unknown effect kind ${String(kind)}`);
  }
  if (ev.type === 'EffectDone') {
    const kind = (ev.result as { kind?: unknown })?.kind;
    if (!EFFECT_KINDS.includes(kind as never)) out.push(`EffectDone #${ev.seq}: unknown result kind ${String(kind)}`);
  }
  if (ev.type === 'AskedPerson' && ev.kind !== 'gate' && ev.kind !== 'question' && ev.kind !== 'permission') out.push(`AskedPerson #${ev.seq}: kind is ${String(ev.kind)}`);
  if (ev.type === 'EffectProgress') {
    const kind = (ev.progress as { kind?: unknown })?.kind;
    if (!PROGRESS_KINDS.includes(kind as never)) out.push(`EffectProgress #${ev.seq}: unknown progress kind ${String(kind)}`);
  }
  return out;
}

export const PROGRESS_KINDS = ['session', 'text', 'tool', 'usage', 'plan', 'permission', 'notice'] as const;
