/**
 * A run started in a terminal (`flowbench run <repo> <command> [<input>…]`) is walked by the same
 * engine the app runs (docs/engine.md): the run manager, in this process, with no server and no
 * orchestrator agent. The terminal shows what the agents say and asks the person what a card would
 * ask in the app (a gate, an agent's question, a halt, a permission), one at a time.
 *
 * Nothing here talks to an agent: every word an agent hears is the workflow's (its brief) or the
 * person's, as typed. The record lives where the app keeps its records, so the app shows the run too.
 */
import { createRunManager, type RunManagerOptions } from './manager.js';
import { isOpen } from './derive.js';
import type { NeedsItem, RunEvent, RunView, TranscriptLine } from './types.js';
import { agentOf, type AgentId } from '../agents.js';
import { readManifest } from './common.js';

export interface TerminalIO {
  out: (line: string) => void;
  /** Ask the person one line; undefined when there is no one to ask (input closed) or `signal`
   *  aborted the question (it was answered elsewhere meanwhile). */
  ask: (prompt: string, signal?: AbortSignal) => Promise<string | undefined>;
}

export interface TerminalRun {
  /** Where records live (`<root>/.flowbench/runs/`): the app's, so it lists the run too. */
  root: string;
  /** The dressed repo the run starts in. */
  repo: string;
  /** Its entry command (`/ship` or `ship`). */
  command: string;
  /** The trigger's inputs by port; a port left out is asked for. */
  inputs: Record<string, string>;
  /** Words typed after the command: the first input left out, when there is one. */
  words?: string;
  io: TerminalIO;
  agent?: AgentId;
  model?: string;
  /** For tests: an in-process ACP agent, and how often the run is looked at. */
  connect?: RunManagerOptions['connect'];
  fb?: RunManagerOptions['fb'];
  pollMs?: number;
}

const FINISHED = new Set(['done', 'failed', 'abandoned']);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One transcript line as the terminal shows it, or undefined for the engine's own bookkeeping. */
export function terminalLine(l: TranscriptLine): string | undefined {
  if (l.kind === 'text') return `${l.by ?? 'run'}: ${l.text.trim()}`;
  if (l.kind === 'notice') return `· ${l.text}`;
  if (l.kind === 'tool' && l.by) return `  ${l.ok === false ? '✗' : '·'} ${l.by}: ${l.text}`;
  return undefined;
}

/** What the person is asked for one open item, and how their reply becomes an answer. */
async function answerItem(it: NeedsItem, io: TerminalIO, signal?: AbortSignal): Promise<{ answer: string; comment?: string } | undefined> {
  io.out('');
  const head = it.kind === 'gate' ? `${it.step ?? 'A gate'} asks` : it.kind === 'halt' ? `${it.step ?? 'A step'} halted` : it.kind === 'permission' ? `${it.asks ?? 'An agent'} asks to use a tool` : `${it.asks ?? 'An agent'} asks (${it.step ?? 'its step'})`;
  io.out(`── ${head} ──`);
  io.out(it.question);
  if (it.tool) io.out(`${it.tool.title}${it.tool.detail ? `\n  ${it.tool.detail}` : ''}`);
  if (it.show.length) io.out(`Files: ${it.show.map((f) => f.path).join(', ')}`);
  if (it.kind === 'question') {
    const text = (await io.ask('Your answer: ', signal))?.trim();
    if (text === undefined) return undefined;
    return text ? { answer: it.answers[0]?.id ?? 'reply', comment: text } : answerItem(it, io, signal);
  }
  it.answers.forEach((a, i) => io.out(`  ${i + 1}. ${a.label}${a.consequence ? ` · ${a.consequence}` : ''}`));
  for (;;) {
    const got = (await io.ask(`Pick 1-${it.answers.length}: `, signal))?.trim();
    if (got === undefined) return undefined;
    const a = it.answers[Number(got) - 1] ?? it.answers.find((x) => x.id === got || x.label.toLowerCase() === got.toLowerCase());
    if (!a) continue;
    if (!a.needsComment) return { answer: a.id };
    const comment = (await io.ask(a.id === 'abandon' ? 'Why? ' : 'Say what must change: ', signal))?.trim();
    if (comment === undefined) return undefined;
    if (comment) return { answer: a.id, comment };
  }
}

/** The trigger's inputs: as given, the typed words for the first one left out, the rest asked for. */
async function inputsOf(o: TerminalRun): Promise<Record<string, string> | undefined> {
  const m = readManifest(o.repo);
  const entry = m?.entries.find((e) => e.command === o.command || e.command === `/${o.command.replace(/^\//, '')}`);
  const ports = (entry && m?.workflows.find((w) => w.id === entry.workflow)?.steps.find((s) => s.id === entry.trigger)?.outputs) ?? [];
  const inputs = { ...o.inputs };
  let words = o.words?.trim();
  for (const p of ports) {
    if (inputs[p.port]?.trim()) continue;
    if (words) {
      inputs[p.port] = words;
      words = undefined;
      continue;
    }
    const v = (await o.io.ask(`${p.artifact ?? p.port}: `))?.trim();
    if (v === undefined) return undefined;
    inputs[p.port] = v;
  }
  return inputs;
}

/**
 * Start the run and walk it to its end in this terminal. Returns the exit code: 0 done, 1 failed,
 * abandoned or stopped, 2 when the person could not be asked (the run waits; the app can answer).
 */
export async function runInTerminal(o: TerminalRun): Promise<number> {
  const agent = agentOf(o.agent ?? 'claude');
  if (!agent) throw new Error(`Unknown agent ${o.agent}.`);
  const runs = createRunManager({
    root: o.root,
    readDirs: [o.repo],
    agent: () => ({ agent, ...(o.model ? { model: o.model } : {}) }),
    streams: new Set(),
    ...(o.connect ? { connect: o.connect } : {}),
    ...(o.fb ? { fb: o.fb } : {}),
  });
  runs.init();
  let rid = '';
  const early: TranscriptLine[] = [];
  const off = runs.subscribe((e: RunEvent) => {
    if (e.type !== 'line') return;
    if (!rid) return void early.push(e.line);
    if (e.rid !== rid) return;
    const s = terminalLine(e.line);
    if (s) o.io.out(s);
  });
  try {
    const inputs = await inputsOf(o);
    if (!inputs) return 2;
    rid = await runs.start(o.repo, o.command, inputs);
    return await follow();
  } catch (e) {
    // once started, the run is in the app whatever happens to this terminal
    if (!rid) throw e;
    o.io.out(`This terminal stops following the run: ${(e as Error).message} The run is still in the app (Runs).`);
    return 1;
  } finally {
    off();
  }

  async function follow(): Promise<number> {
    for (const l of early) {
      const s = terminalLine(l);
      if (s) o.io.out(s);
    }
    const first = await runs.refresh(rid);
    o.io.out(`Run ${first.runId} of ${first.workflow}${first.branch ? ` on ${first.branch}` : ''}.`);
    let now = '';
    let v: RunView = first;
    for (;;) {
      v = await runs.refresh(rid);
      if (v.current && v.current !== now) {
        now = v.current;
        o.io.out(`▸ ${now}`);
      }
      if (FINISHED.has(v.state)) break;
      const open = v.items.find(isOpen);
      if (open) {
        // the item may be answered in the app while this terminal waits: say so at once, ask no more
        const gone = new AbortController();
        const watch = setInterval(() => {
          void runs.refresh(rid).then(
            (x) => {
              const it = x.items.find((i) => i.id === open.id);
              if (!it || !isOpen(it)) gone.abort();
            },
            () => undefined,
          );
        }, o.pollMs ?? 1000);
        let a: Awaited<ReturnType<typeof answerItem>>;
        try {
          a = await answerItem(open, o.io, gone.signal);
        } finally {
          clearInterval(watch);
        }
        if (gone.signal.aborted) {
          o.io.out('');
          o.io.out(`· Answered in the app${answeredWord(await runs.refresh(rid), open.id)}; the run goes on.`);
          continue;
        }
        if (!a) {
          o.io.out(`The run waits for an answer. Answer it in the app (Runs), or run this again.`);
          return 2;
        }
        try {
          await runs.answer(rid, open.id, a.answer, a.comment);
        } catch (e) {
          // answered in the app (or by another terminal) while this one waited for the person
          const still = (await runs.refresh(rid)).items.find((i) => i.id === open.id);
          if (still && isOpen(still)) throw e;
          o.io.out('· That was answered elsewhere already; the run goes on.');
        }
        continue;
      }
      if (v.state === 'stopped' && !runs.working(rid)) {
        o.io.out(`The run stopped${v.note ? `: ${v.note}` : ''}.`);
        return 1;
      }
      await sleep(o.pollMs ?? 1000);
    }
    await runs.idle();
    o.io.out(v.state === 'done' ? `Done${v.note ? `: ${v.note}` : ''}.${v.branch ? ` The work is on ${v.branch}.` : ''}` : `The run ${v.state === 'failed' ? 'failed' : 'was abandoned'}${v.note ? `: ${v.note}` : ''}.`);
    return v.state === 'done' ? 0 : 1;
  }
}

/** ": Approve" when the run says which answer an item got, else nothing. */
function answeredWord(v: RunView, id: string): string {
  const label = v.items.find((i) => i.id === id)?.answered?.label;
  return label ? `: ${label}` : '';
}
