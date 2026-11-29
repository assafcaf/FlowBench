/**
 * "Run it": how a dressed repo is started and what a run does, read from the compiled
 * `.flowbench/manifest.json` and nothing else (devtools-dx F2: never a simulated run). Pure.
 */
import type { FileTree, StepKind } from '@flowbench/schema';
import type { TargetId } from '../targets/targets';

interface MStep {
  id: string;
  kind: StepKind;
  name: string;
  stage: number;
  agent?: string;
  workflow?: string;
}
interface MConn {
  kind: string;
  to: { step: string };
  fanOut?: number;
  forEach?: string;
}
interface MWorkflow {
  id: string;
  name: string;
  steps: MStep[];
  connections?: MConn[];
  loops?: Array<{ from: string; to: string; maxAttempts: number }>;
  gates?: Array<{ step: string; question?: string }>;
}
interface Manifest {
  runDir?: string;
  entries?: Array<{ command: string; skill: string; workflow: string }>;
  workflows?: MWorkflow[];
}

export function manifestOf(tree: FileTree): Manifest | undefined {
  const f = tree.files.find((x) => x.target === '.flowbench/manifest.json') ?? tree.files.find((x) => x.path === 'manifest.json');
  if (!f) return undefined;
  try {
    return JSON.parse(f.content) as Manifest;
  } catch {
    return undefined;
  }
}

/** One stop of a run, in order. */
export interface RunStop {
  id: string;
  kind: StepKind;
  name: string;
  /** Agent steps: the agent that runs it. */
  agent?: string;
  /** Gates: the question you answer. */
  asks?: string;
  /** A loop back from this stop: to which stop, at most how many tries. */
  loop?: { to: string; max: number };
  /** Started once per item, several at once. */
  fanOut?: number;
  /** Workflow blocks: the stops inside. */
  inner?: RunStop[];
}

export interface RunEntry {
  /** The workflow's name. */
  workflow: string;
  /** "/ship" */
  command: string;
  /** The skill a Codex session names ("$ship"). */
  skill: string;
  stops: RunStop[];
}

function stopsOf(m: Manifest, id: string, seen: Set<string>): RunStop[] {
  const w = m.workflows?.find((x) => x.id === id);
  if (!w || seen.has(id)) return [];
  const inside = new Set([...seen, id]);
  const fan = new Map<string, number>();
  for (const c of w.connections ?? []) if (c.kind === 'dispatch') fan.set(c.to.step, c.fanOut ?? 1);
  const name = (sid: string) => w.steps.find((s) => s.id === sid)?.name ?? sid;
  return [...w.steps]
    .sort((a, b) => a.stage - b.stage)
    .map((s) => {
      const loop = w.loops?.find((l) => l.from === s.id);
      const gate = w.gates?.find((g) => g.step === s.id);
      const stop: RunStop = { id: s.id, kind: s.kind, name: s.name };
      if (s.agent) stop.agent = s.agent;
      if (gate?.question) stop.asks = gate.question;
      if (loop) stop.loop = { to: name(loop.to), max: loop.maxAttempts };
      if (fan.has(s.id)) stop.fanOut = fan.get(s.id)!;
      if (s.kind === 'workflow' && s.workflow) stop.inner = stopsOf(m, s.workflow, inside);
      return stop;
    });
}

/** Each way into the harness (a slash command people type) with the run it starts. */
export function runEntries(tree: FileTree): RunEntry[] {
  const m = manifestOf(tree);
  if (!m) return [];
  return (m.entries ?? []).map((e) => ({
    workflow: m.workflows?.find((w) => w.id === e.workflow)?.name ?? e.workflow,
    command: e.command,
    skill: e.skill,
    stops: stopsOf(m, e.workflow, new Set()),
  }));
}

/** Where a run writes (the manifest's run folder, `{run}` = the run id). */
export const runDirOf = (tree: FileTree): string => manifestOf(tree)?.runDir ?? '.work/runs/{run}';

/** How each target is started on an entry: the CLI, then what to type in it. */
export function startCommand(target: TargetId, e: Pick<RunEntry, 'command' | 'skill'>): { cli: string; type: string } {
  switch (target) {
    case 'claude':
      return { cli: 'claude', type: `${e.command} <request>` };
    case 'codex':
      return { cli: 'codex', type: `$${e.skill} <request>` };
    case 'pi':
      return { cli: 'pi', type: `${e.command} <request>` };
  }
}
