/**
 * Hand-written old runs, as the retired studio engine and fb.sh left them on disk: a studio record
 * (`.flowbench/runs/<rid>.json` + `.ndjson`) and run folders (`.work/runs/<id>/`). Written into a
 * fresh temporary folder per test.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkflowDocument } from '@flowbench/contracts';
import { NODE_MINIMUM } from '@flowbench/contracts';
import { openCompiler, type Compiler } from '@flowbench/compiler';
import type { OldFolder, OldRun } from '../src/old.js';

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const MINI = readFileSync(join(ROOT, 'examples/dogfood/mini.workflow.json'), 'utf8');
export const COPIES = readFileSync(join(ROOT, 'examples/dogfood/copies.workflow.json'), 'utf8');

export async function compiler(): Promise<Compiler> {
  const name = '@flowbench/kit';
  const m = (await import(/* @vite-ignore */ name)) as { KIT: unknown };
  const c = openCompiler({ nodeVersion: NODE_MINIMUM, env: {}, kit: m.KIT, onError: (e) => { throw e; }, version: '0.1.0' });
  if (!c.ok) throw new Error(c.error.message);
  return c.value;
}

export const compileWith =
  (c: Compiler): ((doc: WorkflowDocument) => ReturnType<Compiler['plan']>) =>
  (doc) =>
    c.plan(doc);

export const tmp = (): string => mkdtempSync(join(tmpdir(), 'fb-import-'));

export function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** A finished run of the Mini workflow: written, approved, done. */
export const MINI_LOG = [
  '# Run 20260105-1000-ab12',
  '- 2026-01-05T10:00:00Z run started',
  '- 2026-01-05T10:00:01Z STEP main.start done',
  '- 2026-01-05T10:00:02Z STEP main.write start',
  '- 2026-01-05T10:03:00Z STEP main.write done: wrote note.md',
  '- 2026-01-05T10:03:01Z STEP main.ok start',
  '- 2026-01-05T10:05:00Z GATE main.ok approve: looks right',
  '- 2026-01-05T10:05:01Z STEP main.done done: branch=flowbench/run-ab12',
  '- 2026-01-05T10:05:02Z Run finished: success',
  '',
].join('\n');

type Loose<T> = { [K in keyof T]?: T[K] | undefined };
const defined = <T>(o: Loose<T>): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

export function miniFolder(over: Loose<OldFolder> = {}): OldFolder {
  return defined<OldFolder>({
    log: MINI_LOG,
    steps: { 'main.start': 'done\n', 'main.write': 'done\n', 'main.ok': 'done\n', 'main.done': 'done\n' },
    gates: { 'main.ok': { decision: 'approve', comment: 'looks right' } },
    loops: {},
    waits: {},
    definition: MINI,
    files: ['log.md', 'definition.json', 'note.md'],
    ...over,
  });
}

export function folderRun(over: Loose<OldRun> = {}): OldRun {
  return defined<OldRun>({ kind: 'folder', rid: 'a1b2c3-20260105-1000-ab12', runId: '20260105-1000-ab12', folder: '/repos/notes', repo: 'notes', talks: 0, dir: miniFolder(), ...over });
}

export function record(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    v: 1,
    rid: 'a1b2c3-20260105-1000-ab12',
    runId: '20260105-1000-ab12',
    folder: '/repos/notes',
    command: '/mini',
    skill: 'mini',
    workflowId: 'main',
    agent: 'claude',
    startedAt: '2026-01-05T10:00:00.000Z',
    endedAt: '2026-01-05T10:05:02.000Z',
    items: [
      {
        id: 'a1b2c3-20260105-1000-ab12:gate:main.ok:2026-01-05T10:03:01Z',
        rid: 'a1b2c3-20260105-1000-ab12',
        kind: 'gate',
        key: 'main.ok',
        step: 'Approve note',
        question: 'Is the note right?',
        answers: [{ id: 'approve', label: 'Approve' }, { id: 'reject', label: 'Reject', needsComment: true }],
        show: [{ path: 'note.md', name: 'note.md' }],
        since: '2026-01-05T10:03:01Z',
        answered: { answer: 'approve', label: 'Approve', comment: 'looks right', at: '2026-01-05T10:05:00Z', by: 'you' },
      },
    ],
    costUsd: 0.42,
    tokens: { input: 100, output: 50, cacheRead: 10, total: 160 },
    project: 'notes',
    version: 3,
    harnessHash: 'abc123',
    inputs: { request: '', topic: 'Write a note about bees\nwith detail' },
    title: 'Write a note about bees',
    n: 7,
    lanes: [{ id: 'd-main.write', key: 'main.write', kind: 'agent', who: 'writer', state: 'done' }],
    restartOf: 'a1b2c3-20260104-0900-zz99',
    ...over,
  });
}

export const TRANSCRIPT = [
  JSON.stringify({ at: '2026-01-05T10:00:02.000Z', kind: 'milestone', text: 'Write note started', verb: 'step', key: 'main.write' }),
  JSON.stringify({ at: '2026-01-05T10:01:00.000Z', kind: 'tool', text: 'Write note.md', ok: true, tool: 'Write', paths: ['note.md'], lane: 'd-main.write', by: 'writer' }),
  JSON.stringify({ at: '2026-01-05T10:02:00.000Z', kind: 'text', text: 'Done: the note is written.', lane: 'd-main.write' }),
  '',
].join('\n');

export function studioRun(over: Loose<OldRun> = {}): OldRun {
  return defined<OldRun>({ kind: 'studio', rid: 'a1b2c3-20260105-1000-ab12', runId: '20260105-1000-ab12', folder: '/repos/notes', repo: 'notes', record: record(), transcript: TRANSCRIPT, talks: 2, dir: miniFolder(), ...over });
}

/** Writes a run folder's files under `<repo>/.work/runs/<runId>/`. */
export function writeFolder(repo: string, runId: string, f: OldFolder): string {
  const dir = join(repo, '.work', 'runs', runId);
  mkdirSync(dir, { recursive: true });
  if (f.log !== undefined) put(join(dir, 'log.md'), f.log);
  if (f.definition !== undefined) put(join(dir, 'definition.json'), f.definition);
  if (f.abandoned !== undefined) put(join(dir, 'abandoned'), f.abandoned);
  for (const [k, v] of Object.entries(f.steps)) put(join(dir, 'steps', `${k}.status`), v);
  for (const [k, v] of Object.entries(f.gates)) {
    put(join(dir, 'gates', `${k}.decision`), `${v.decision}\n`);
    if (v.comment !== undefined) put(join(dir, 'gates', `${k}.comment`), `${v.comment}\n`);
  }
  for (const [k, v] of Object.entries(f.loops)) {
    if (v.count !== undefined) put(join(dir, 'loops', `${k}.count`), `${v.count}\n`);
    if (v.target !== undefined) put(join(dir, 'loops', `${k}.target`), `${v.target}\n`);
  }
  for (const [k, v] of Object.entries(f.waits)) put(join(dir, 'waits', `${k}.wait`), v);
  return dir;
}
