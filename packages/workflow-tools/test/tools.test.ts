import { describe, expect, it } from 'vitest';
import { REASONS, fail, refuse } from '@flowbench/contracts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ASK_MODE, DRAFT_MOVED, ONLY_THE_DRAFT, PROTECTED_NOTE, PROTECTED_REFUSED, READ_ONLY, draftTools, modeFromFile, runTool, type ToolLoopOptions } from '../src/index.js';
import { DOC, FAKE_TOOLS, FakeDrafts } from './support.js';

const loop = (drafts: FakeDrafts, extra: Partial<ToolLoopOptions> = {}): ToolLoopOptions => ({ tools: FAKE_TOOLS, drafts, project: 'demo', readOnly: false, newKey: () => 'k1', ...extra });

describe('the tool loop over the shared draft', () => {
  it('an edit saves the changed draft from the revision it read, with a fresh key (WT3)', async () => {
    const d = new FakeDrafts();
    d.bump(DOC);
    const r = await runTool(loop(d), 'rename', { file: 'workflow.json', name: 'second' });
    expect(r).toEqual({ ok: true, did: 'renamed', revision: 3 });
    expect(d.saves).toEqual([{ doc: { ...DOC, name: 'second' }, expectedRevision: 2, key: 'k1' }]);
    expect(d.doc['name']).toBe('second');
  });

  it('each save gets its own random key when none is given (WT3)', async () => {
    const d = new FakeDrafts();
    await runTool({ tools: FAKE_TOOLS, drafts: d, project: 'demo', readOnly: false }, 'rename', { file: 'workflow.json', name: 'a' });
    await runTool({ tools: FAKE_TOOLS, drafts: d, project: 'demo', readOnly: false }, 'rename', { file: 'workflow.json', name: 'b' });
    const [a, b] = d.saves.map((s) => s.key);
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(b).toMatch(/^[0-9a-f-]{36}$/);
    expect(a).not.toBe(b);
  });

  it('a draft that moved since it was read is answered as a tool error, and nothing is overwritten (WT5)', async () => {
    const d = new FakeDrafts();
    d.meanwhile = () => {
      d.meanwhile = undefined;
      d.bump({ ...DOC, name: 'theirs' });
    };
    const r = await runTool(loop(d), 'rename', { file: 'workflow.json', name: 'mine' });
    expect(r).toEqual({ ok: false, error: DRAFT_MOVED, code: 'conflict' });
    expect(r['error']).toContain('describe');
    expect(d.doc['name']).toBe('theirs');
    expect(d.revision).toBe(2);
    expect(d.saves).toHaveLength(1);
  });

  it('read-only refuses every edit tool before reading anything, and still reads (WT6)', async () => {
    const d = new FakeDrafts();
    const o = loop(d, { readOnly: true });
    expect(await runTool(o, 'rename', { file: 'workflow.json', name: 'x' })).toEqual({ ok: false, error: READ_ONLY });
    expect(d.reads).toBe(0);
    expect(await runTool(o, 'describe', { file: 'workflow.json' })).toEqual({ ok: true, doc: DOC });
    expect(d.saves).toHaveLength(0);
  });

  it('edits only while the turn\'s mode file says edit, and reads in any mode (WT16)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fb-tools-mode-'));
    try {
      const file = join(dir, 'mode');
      const d = new FakeDrafts();
      const o = loop(d, { editing: modeFromFile(file) });
      // no file yet: read only
      expect(await runTool(o, 'rename', { file: 'workflow.json', name: 'x' })).toEqual({ ok: false, error: ASK_MODE });
      writeFileSync(file, 'ask');
      expect(await runTool(o, 'rename', { file: 'workflow.json', name: 'x' })).toEqual({ ok: false, error: ASK_MODE });
      expect(d.reads).toBe(0);
      expect((await runTool(o, 'describe', { file: 'workflow.json' })).ok).toBe(true);
      writeFileSync(file, 'edit\n');
      expect((await runTool(o, 'rename', { file: 'workflow.json', name: 'x' })).ok).toBe(true);
      expect(d.saves).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('read tools, refused edits and edits that change nothing never save (WT7)', async () => {
    const d = new FakeDrafts();
    expect((await runTool(loop(d), 'describe', { file: 'workflow.json' })).ok).toBe(true);
    expect(await runTool(loop(d), 'touch', { file: 'workflow.json' })).toEqual({ ok: true, did: 'nothing' });
    expect(await runTool(loop(d), 'half', { file: 'workflow.json' })).toEqual({ ok: false, error: 'This edit was refused.' });
    expect(d.saves).toHaveLength(0);
    expect(d.reads).toBe(3);
  });

  it('a tool that takes no file never reads the draft (WT7)', async () => {
    const d = new FakeDrafts();
    expect(await runTool(loop(d), 'help', {})).toEqual({ ok: true, help: 'Use describe.', exists: false });
    expect(d.reads).toBe(0);
  });

  it('leaves out the disk-only tools and refuses unknown ones, naming the tools there are (WT4)', async () => {
    expect(draftTools(FAKE_TOOLS).map((t) => t.name)).not.toContain('diff');
    const r = await runTool(loop(new FakeDrafts()), 'diff', { file: 'workflow.json', against: 'x' });
    expect(r.ok).toBe(false);
    expect(r['validNames']).toEqual(['describe', 'rename', 'touch', 'half', 'help']);
  });

  it('refuses any file but the draft, without saving (WT4)', async () => {
    const d = new FakeDrafts();
    expect(await runTool(loop(d), 'rename', { file: 'other.json', name: 'x' })).toEqual({ ok: false, error: ONLY_THE_DRAFT });
    expect(await runTool(loop(d), 'describe', { file: '../etc/passwd' })).toEqual({ ok: false, error: ONLY_THE_DRAFT });
    expect(d.saves).toHaveLength(0);
  });

  it('a draft that cannot be read, or not saved, is the answer, with its code (WT8)', async () => {
    const d = new FakeDrafts();
    d.refuseRead = fail('not_found', 'There is no project demo.');
    expect(await runTool(loop(d), 'describe', { file: 'workflow.json' })).toEqual({ ok: false, error: 'There is no project demo.', code: 'not_found' });
    d.refuseRead = undefined;
    d.refuseSave = fail('unavailable', 'The Gateway does not answer.');
    expect(await runTool(loop(d), 'rename', { file: 'workflow.json', name: 'x' })).toEqual({ ok: false, error: 'The edit was not saved: The Gateway does not answer.', code: 'unavailable' });
    expect(d.doc['name']).toBe('first');
  });

  it('a draft that is not a workflow the tools can read is refused, naming at most five findings (WT9)', async () => {
    const d = new FakeDrafts({ format: 'other' });
    const r = await runTool(loop(d), 'describe', { file: 'workflow.json' });
    expect(r.ok).toBe(false);
    expect(r['error']).toContain('p1. p2. p3. p4. p5. And 2 more.');
    expect(r['error']).not.toContain('p6.');
    expect(d.saves).toHaveLength(0);
  });

  it('a draft path given the Windows way is still the draft (WT4)', async () => {
    const d = new FakeDrafts();
    const winCwd = { ...FAKE_TOOLS, call: (ctx: Parameters<typeof FAKE_TOOLS.call>[0], name: string, args: Record<string, unknown>) => FAKE_TOOLS.call({ ...ctx, cwd: 'C:\\flowbench-draft' }, name, { ...args, file: 'workflow.json' }) };
    expect(await runTool(loop(d, { tools: winCwd }), 'describe', { file: 'workflow.json' })).toEqual({ ok: true, doc: DOC });
  });

  it('describe names the parts a person protected, and a save refused for touching one says which to keep (WT17)', async () => {
    const d = new FakeDrafts();
    const o = loop(d);
    // nothing protected: describe answers as it always did
    expect(await runTool(o, 'describe', { file: 'workflow.json' })).toEqual({ ok: true, doc: DOC });
    d.protected = [{ kind: 'entity', collection: 'agents', name: 'judge' }, { kind: 'step', workflow: 'main', step: 'review' }];
    expect(await runTool(o, 'describe', { file: 'workflow.json' })).toEqual({
      ok: true,
      doc: DOC,
      protected: ['agents "judge"', 'step "review" in workflow "main" (with its connections)'],
      protectedNote: PROTECTED_NOTE,
    });
    d.refuseSave = refuse(REASONS.protectedPart, 'refused', 'This save changes agents "judge".', { parts: [d.protected[0], { kind: 'later' }] });
    expect(await runTool(o, 'rename', { file: 'workflow.json', name: 'x' })).toEqual({ ok: false, error: `${PROTECTED_REFUSED} agents "judge".`, code: 'refused' });
    d.refuseSave = refuse(REASONS.protectedPart, 'refused', 'This save changes a part.');
    expect(await runTool(o, 'rename', { file: 'workflow.json', name: 'x' })).toEqual({ ok: false, error: `${PROTECTED_REFUSED} the protected parts describe lists.`, code: 'refused' });
  });
});
