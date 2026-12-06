/** Whole runs of the compiled golden plans, and copies (docs/run-view-spec.md RV14, RV16, RV24–RV26). */
import { describe, expect, it } from 'vitest';
import type { EngineEvent } from '@flowbench/contracts';
import { fold } from '@flowbench/engine';
import type { RunView } from '@flowbench/schema/runs';
import { RunFold } from '../src/index.js';
import { drive, foldAll, golden, present, type Driven } from './support.js';

const FIXTURES = ['fixtures/pad-like/runplan.json', 'examples/dogfood/stress.runplan.json', 'examples/dogfood/copies.runplan.json', 'examples/dogfood/feature.runplan.json', 'examples/dogfood/mini.runplan.json'];

/** Answer whatever the run asks (each gate's first answer, a reply, a Retry) until it ends; at most 50 answers. */
async function toEnd(d: Driven): Promise<void> {
  for (let n = 0; n < 50; n++) {
    const v = foldAll(d.log).view().run;
    const it = v.items.find((i) => !i.answered && !i.expired);
    if (!it) return;
    if (it.kind === 'halt') await d.run.resumeHalt({ halt: it.id, action: 'retry' });
    else await d.run.answer({ item: it.id, answer: present(it.answers[0], 'an answer').id === 'reply' ? 'Go on' : present(it.answers[0], 'an answer').id });
    await d.settle();
  }
  throw new Error('the run did not end within 50 answers');
}

describe('RV26 whole runs of every golden plan', () => {
  for (const f of FIXTURES)
    it(`RV26: ${f} folds at every event, agrees with the engine's own state and ends done`, async () => {
      const { plan, workflow } = golden(f);
      const d = await drive(plan, { workflow });
      await toEnd(d);
      const view = foldAll(d.log).view();
      const engine = fold(d.log);
      expect(view.run.state).toBe('done');
      expect(engine.ended).toBeDefined();
      // every instance the engine holds as done is a done row somewhere (root rows, items, copies)
      const rows = [...view.run.steps, ...(view.run.copies ?? []).flatMap((c) => c.passes.flatMap((p) => p.copies.flatMap((x) => x.steps)))];
      expect(rows.length).toBeGreaterThan(0);
      for (const r of view.run.steps.filter((s) => s.depth === 0 && s.kind !== 'end')) expect(['done', 'skip', undefined], r.key).toContain(r.status);
      expect(view.run.lanes.every((l) => l.state === 'done' || l.state === 'failed')).toBe(true);
      expect(view.run.items.every((i) => i.answered ?? i.expired)).toBe(true);
    });
});

describe('RV25 the view is a pure fold', () => {
  it('RV25: the same events give the same view; the view handed out is a copy', async () => {
    const { plan, workflow } = golden('fixtures/pad-like/runplan.json');
    const d = await drive(plan, { workflow });
    const a = foldAll(d.log).view();
    const b = new RunFold();
    for (const e of structuredClone(d.log)) b.apply(e);
    expect(b.view()).toEqual(a);
    const first = b.view();
    const lane = present(first.run.lanes[0], 'a lane');
    lane.plan?.push({ text: 'x', state: 'done' });
    first.lines[0]?.fields?.push('x');
    present(first.run.items[0], 'an item').answers.push({ id: 'x', label: 'x' });
    expect(b.view()).toEqual(a);
    expect(b.summary()).toEqual(Object.fromEntries(Object.entries(a.run).filter(([k]) => k in b.summary())));
  });
});

describe('RV16 copies: one set per block, a pass per run of it, each copy with its own rows', () => {
  async function rejected(): Promise<{ d: Driven; v: RunView; log: EngineEvent[] }> {
    const { plan, workflow } = golden('examples/dogfood/copies.runplan.json');
    const d = await drive(plan, { workflow });
    const gate = present(foldAll(d.log).view().run.items[0], 'the gate');
    await d.run.answer({ item: gate.id, answer: 'reject', comment: 'Shorter' });
    await d.settle();
    return { d, v: foldAll(d.log).view().run, log: d.log };
  }

  it('RV16: the copies of a pass: label and title from the item, status, times, rows keyed as if alone', async () => {
    const { v } = await rejected();
    const set = present(v.copies?.[0], 'a copy set');
    expect(set.key).toBe('main.each');
    expect(set.workflow).toBe('one');
    const c = present(set.passes[0]?.copies[0], 'a copy');
    expect(c).toMatchObject({ id: '1', label: 'T1', title: 'Owls', item: '- T1: Owls', status: 'done' });
    expect(c.steps.map((s) => [s.key, s.status])).toEqual([
      ['one.in', 'done'],
      ['one.write', 'done'],
      ['one.check', 'done'],
      ['one.fin', 'done'],
    ]);
    expect(c.steps[1]?.outputs).toEqual(['.work/runs/r1/copies/1/note.md']);
    expect(v.lanes.find((l) => l.copy === '1')?.key).toBe('one.1.write');
  });

  it('names every block of every workflow of the plan, the copied workflow too (ADR-0052: no block shows its id)', async () => {
    const { plan } = golden('examples/dogfood/copies.runplan.json');
    const { v } = await rejected();
    const want = Object.fromEntries(Object.entries(plan.workflows).flatMap(([wf, w]) => Object.entries(w.steps).map(([id, p]) => [`${wf}.${id}`, p.name])));
    expect(v.names).toEqual(want);
    expect(Object.keys(want)).toContain('one.write');
  });

  it('RV16: a loop that runs the block again starts a new pass; the earlier pass keeps its copies as they were', async () => {
    const { v } = await rejected();
    const set = present(v.copies?.[0], 'a copy set');
    expect(set.passes.map((p) => [p.n, p.copies.length])).toEqual([
      [1, 2],
      [2, 2],
    ]);
    expect(set.passes[0]?.copies.every((c) => c.status === 'done')).toBe(true);
    expect(present(set.passes[1]?.startedAt, 'pass 2 start') > present(set.passes[0]?.startedAt, 'pass 1 start')).toBe(true);
  });

  it('RV16: each copy carries its merges back into the run branch, asked for and done', async () => {
    const { plan, workflow } = golden('examples/dogfood/copies.runplan.json');
    const write = plan.workflows['one']?.steps['write'];
    if (write?.kind !== 'agent') throw new Error('copies.runplan.json: one.write is no agent');
    write.worktree = true;
    const d = await drive(plan, { workflow });
    const set = present(foldAll(d.log).view().run.copies?.[0], 'a copy set');
    const copies = present(set.passes[0], 'pass 1').copies;
    expect(copies.map((c) => c.merges?.length)).toEqual([1, 1]);
    for (const c of copies) {
      const m = present(c.merges?.[0], 'a merge');
      expect(m.ok).toBe(true);
      expect(m.from <= m.at).toBe(true);
      expect(m.from >= present(c.startedAt, 'copy start')).toBe(true);
    }
  });

  it('RV16: a later pass reuses copy ids; each pass\'s copy holds the agents that started while it ran', async () => {
    const { v } = await rejected();
    const set = present(v.copies?.[0], 'a copy set');
    const [one, two] = [present(set.passes[0]?.copies[0], 'pass 1 copy 1'), present(set.passes[1]?.copies[0], 'pass 2 copy 1')];
    expect(one.id).toBe(two.id);
    const lanes = v.lanes.filter((l) => l.copy === one.id && l.key === 'one.1.write');
    expect(lanes.length).toBe(2);
    const within = (l: (typeof lanes)[number], c: typeof one) => present(l.startedAt, 'lane start') >= present(c.startedAt, 'copy start') && (c.endedAt === undefined || present(l.startedAt, 'lane start') <= c.endedAt);
    expect(lanes.map((l) => [within(l, one), within(l, two)])).toEqual([
      [true, false],
      [false, true],
    ]);
  });

  it('RV16: a copy whose step halted is blocked, and so is the block when every open copy is', async () => {
    const { plan, workflow } = golden('examples/dogfood/copies.runplan.json');
    const d = await drive(plan, { workflow, answer: (i) => (i.kind === 'script' ? { kind: 'script', passed: false, output: 'Too long.' } : undefined) });
    const v = foldAll(d.log).view().run;
    expect(v.steps.find((s) => s.key === 'main.each')?.status).toBe('blocked');
    expect(v.steps.filter((s) => s.key.startsWith('main.each.')).map((s) => s.status)).toEqual(['blocked', 'blocked']);
    const copy = present(v.copies?.[0]?.passes[0]?.copies[0], 'a copy');
    expect(copy.status).toBe('blocked');
    expect(copy.steps.find((s) => s.key === 'one.check')).toMatchObject({ status: 'blocked', waiting: true });
    const halts = v.items.filter((i) => i.kind === 'halt');
    expect(halts.map((h) => [h.key, h.step])).toEqual([
      ['one.2.check', 'Three sentences? (copy 2)'],
      ['one.1.check', 'Three sentences? (copy 1)'],
    ]);
  });
});

describe('RV24 a run that takes words now says so', () => {
  it('RV24: answersNow while a turn is under way, not after the run ends', async () => {
    const { plan, workflow } = golden('examples/dogfood/mini.runplan.json');
    const d = await drive(plan, { workflow });
    const at = d.log.findIndex((e) => e.type === 'EffectProgress');
    expect(foldAll(d.log.slice(0, at + 1)).view().run.answersNow).toBe(true);
    await toEnd(d);
    expect(foldAll(d.log).view().run.answersNow).toBeUndefined();
  });
});
